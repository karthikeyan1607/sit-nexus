import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { 
  X, 
  ChevronLeft, 
  ChevronRight, 
  CheckCircle2, 
  AlertTriangle, 
  Hash, 
  User,
  Check,
  FileEdit,
  RefreshCw,
  FolderGit2,
  Trash2
} from 'lucide-react';
import { ResourceGroup, ResourceRecord, WorkItemStory, StoryStatus } from '../types';
import { DailyUpdateRecord, SaveStatusState } from '../types/dailyUpdates';
import { dailyUpdatesDb } from '../services/dailyUpdatesDb';
import {
  buildUpdateId,
  extractDistinctProjectTagsForResource,
  isAllRegionsFilter,
  resolveResourceId,
} from '../utils/dailyUpdates';
import { useLocalCalendarDate } from '../utils/useLocalCalendarDate';
import { normalize } from '../utils/normalize';
import { SitNexusBrandLockup } from './SitNexusBrandLockup';
import { Footer } from './Footer';
import { ChildTasksPanel, ChildTasksToggleButton } from './ChildTasksSection';
import {
  buildStandupResourceKey,
  INITIAL_STANDUP_COLLAPSE_STATE,
  isStandupStoryExpanded,
  StandupChildTasksCollapseState,
  toggleStandupStoryExpanded,
} from '../utils/childTasks';

interface StandupRunnerModalProps {
  resources: ResourceGroup[];
  resourceMaster?: ResourceRecord[];
  availableProjects?: string[];
  selectedRegion?: string;
  onClose: () => void;
  onFinish?: () => void;
  onUpdateStatus: (storyId: number, newStatus: StoryStatus) => void;
  onToggleReviewed: (resourceName: string) => void;
  onSelectStory: (story: WorkItemStory) => void;
  onRetryChildTasks?: (storyId: number) => void;
}

const AUTOSAVE_DEBOUNCE_MS = 400;

export const StandupRunnerModal: React.FC<StandupRunnerModalProps> = ({
  resources,
  resourceMaster = [],
  availableProjects = [],
  selectedRegion = 'All',
  onClose,
  onFinish,
  onUpdateStatus,
  onToggleReviewed,
  onSelectStory,
  onRetryChildTasks,
}) => {
  // Respect Dashboard region selection strictly for resource scope (Section 3)
  const scopedResources = useMemo(() => {
    if (isAllRegionsFilter(selectedRegion)) {
      return resources;
    }
    const normRegion = normalize(selectedRegion);
    return resources.filter((r) => normalize(r.region) === normRegion);
  }, [resources, selectedRegion]);

  const [currentIndex, setCurrentIndex] = useState(0);
  const [standupCollapseState, setStandupCollapseState] = useState<StandupChildTasksCollapseState>(
    INITIAL_STANDUP_COLLAPSE_STATE
  );
  // Live local calendar date (automatically rolls over at midnight or when tab regains focus next day)
  const todayDate = useLocalCalendarDate();

  // Clamp index if scopedResources shrinks
  useEffect(() => {
    if (currentIndex >= scopedResources.length && scopedResources.length > 0) {
      setCurrentIndex(scopedResources.length - 1);
    }
  }, [scopedResources.length, currentIndex]);

  const currentResource = scopedResources[currentIndex];

  // Stable resource identifier (never display name alone)
  const currentResourceId = useMemo(() => {
    if (!currentResource) return '';
    return resolveResourceId(currentResource, resourceMaster);
  }, [currentResource, resourceMaster]);

  // Scoped key for per-resource Child Tasks default-expanded state (auto-resets on resource navigation)
  const currentResourceKey = useMemo(() => {
    if (!currentResource) return '';
    return buildStandupResourceKey(
      currentIndex,
      currentResourceId,
      currentResource.name,
      currentResource.region
    );
  }, [currentIndex, currentResourceId, currentResource]);

  // Clear previous resource's manual collapse overrides whenever navigating to another resource
  useEffect(() => {
    setStandupCollapseState(INITIAL_STANDUP_COLLAPSE_STATE);
  }, [currentResourceKey]);

  const toggleStoryExpanded = useCallback(
    (storyId: number) => {
      setStandupCollapseState((prev) =>
        toggleStandupStoryExpanded(prev, currentResourceKey, storyId)
      );
    },
    [currentResourceKey]
  );

  // Dynamically identify distinct project tags strictly from current resource's loaded ADO stories (Section 4)
  const currentProjectTags = useMemo(() => {
    if (!currentResource) return [];
    return extractDistinctProjectTagsForResource(currentResource.stories, availableProjects);
  }, [currentResource, availableProjects]);

  // Daily update notes map keyed by projectTag for the currently active resource
  const [notesByProject, setNotesByProject] = useState<Record<string, string>>({});
  const [createdAtByProject, setCreatedAtByProject] = useState<Record<string, string>>({});
  const [saveStatus, setSaveStatus] = useState<SaveStatusState>('idle');
  const [saveErrorMessage, setSaveErrorMessage] = useState<string | null>(null);
  const [lastSavedTime, setLastSavedTime] = useState<string | null>(null);
  const [isLoadingNotes, setIsLoadingNotes] = useState<boolean>(false);
  const [pendingClearProject, setPendingClearProject] = useState<string | null>(null);
  const [isClearingProject, setIsClearingProject] = useState<string | null>(null);

  // Refs for reliable flush-on-navigate, date rollover safety, and debounced auto-save without stale closures
  const dirtyProjectsRef = useRef<Set<string>>(new Set());
  const notesRef = useRef<Record<string, string>>({});
  const createdAtRef = useRef<Record<string, string>>({});
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeContextRef = useRef<{
    date: string;
    resourceId: string;
    resourceName: string;
    resourceEmail: string;
    region: string;
  } | null>(null);

  useEffect(() => {
    notesRef.current = notesByProject;
  }, [notesByProject]);

  useEffect(() => {
    createdAtRef.current = createdAtByProject;
  }, [createdAtByProject]);

  // Persist dirty notes for the active (or provided) date+resource context into browser IndexedDB
  const persistDirtyNotes = useCallback(
    async (
      projectsToSave?: string[],
      contextOverride?: {
        date: string;
        resourceId: string;
        resourceName: string;
        resourceEmail: string;
        region: string;
      } | null,
      notesSnapshot?: Record<string, string>,
      createdAtSnapshot?: Record<string, string>
    ): Promise<boolean> => {
      const ctx = contextOverride ?? activeContextRef.current;
      if (!ctx) return true;

      const targets = projectsToSave
        ? Array.from(new Set(projectsToSave))
        : Array.from(dirtyProjectsRef.current);

      if (targets.length === 0) return true;

      const isCurrentContext =
        !contextOverride ||
        (activeContextRef.current?.date === ctx.date &&
          activeContextRef.current?.resourceId === ctx.resourceId &&
          activeContextRef.current?.region === ctx.region);

      if (isCurrentContext) {
        setSaveStatus('saving');
        setSaveErrorMessage(null);
      }

      const sourceNotes = notesSnapshot ?? notesRef.current;
      const sourceCreatedAt = createdAtSnapshot ?? createdAtRef.current;

      try {
        const nowIso = new Date().toISOString();

        for (const projectTag of targets) {
          const updateId = buildUpdateId(ctx.date, ctx.region, ctx.resourceId, projectTag);
          const noteText = sourceNotes[projectTag] ?? '';

          if (!noteText.trim()) {
            // Remove empty note record for this date+region+resource+project only
            await dailyUpdatesDb.deleteDailyUpdate(updateId);
            if (isCurrentContext) {
              dirtyProjectsRef.current.delete(projectTag);
            }
            continue;
          }

          const existingCreatedAt = sourceCreatedAt[projectTag] || nowIso;
          const record: DailyUpdateRecord = {
            updateId,
            date: ctx.date,
            resourceId: ctx.resourceId,
            resourceName: ctx.resourceName,
            resourceEmail: ctx.resourceEmail || '',
            region: ctx.region,
            projectTag,
            originalNote: noteText,
            createdAt: existingCreatedAt,
            updatedAt: nowIso,
          };

          await dailyUpdatesDb.saveDailyUpdate(record);
          if (isCurrentContext) {
            createdAtRef.current = { ...createdAtRef.current, [projectTag]: existingCreatedAt };
            setCreatedAtByProject((prev) =>
              prev[projectTag] ? prev : { ...prev, [projectTag]: existingCreatedAt }
            );
            dirtyProjectsRef.current.delete(projectTag);
          }
        }

        if (isCurrentContext) {
          setSaveStatus('saved');
          setLastSavedTime(
            new Date().toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })
          );
        }
        return true;
      } catch (err: unknown) {
        if (isCurrentContext) {
          const msg =
            err instanceof Error
              ? err.message
              : 'Failed to save notes to browser IndexedDB. Your text is still preserved on screen.';
          setSaveStatus('error');
          setSaveErrorMessage(msg);
        }
        return false;
      }
    },
    []
  );

  // Flush any pending debounced saves immediately
  const flushPendingSaves = useCallback(async (): Promise<boolean> => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    return persistDirtyNotes();
  }, [persistDirtyNotes]);

  // Load saved notes strictly for the active local calendar date and resource
  useEffect(() => {
    let cancelled = false;

    async function loadResourceNotes() {
      // Cancel pending debounce timer and flush any dirty edits under the PREVIOUS date/resource context
      // so previous-day edits are preserved under their original date and never bleed into today's date
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }

      const prevCtx = activeContextRef.current;
      const pendingDirty = Array.from(dirtyProjectsRef.current);
      if (
        prevCtx &&
        pendingDirty.length > 0 &&
        (prevCtx.date !== todayDate ||
          prevCtx.resourceId !== currentResourceId ||
          prevCtx.region !== (currentResource?.region ?? ''))
      ) {
        const notesSnap = { ...notesRef.current };
        const createdSnap = { ...createdAtRef.current };
        dirtyProjectsRef.current.clear();
        await persistDirtyNotes(pendingDirty, prevCtx, notesSnap, createdSnap);
      }

      if (cancelled) return;

      if (!currentResource || !currentResourceId) {
        activeContextRef.current = null;
        notesRef.current = {};
        createdAtRef.current = {};
        dirtyProjectsRef.current.clear();
        setNotesByProject({});
        setCreatedAtByProject({});
        setPendingClearProject(null);
        return;
      }

      // Immediately bind new date+resource context and reset visible inputs to empty
      // before querying IndexedDB so previous-day or previous-resource text never appears
      activeContextRef.current = {
        date: todayDate,
        resourceId: currentResourceId,
        resourceName: currentResource.name,
        resourceEmail: currentResource.email,
        region: currentResource.region,
      };
      notesRef.current = {};
      createdAtRef.current = {};
      dirtyProjectsRef.current.clear();
      setNotesByProject({});
      setCreatedAtByProject({});
      setPendingClearProject(null);
      setIsLoadingNotes(true);
      setSaveStatus('idle');
      setSaveErrorMessage(null);
      setLastSavedTime(null);

      try {
        const savedRecords = await dailyUpdatesDb.getDailyUpdatesByDateAndResource(
          todayDate,
          currentResourceId
        );
        if (cancelled) return;

        const nextNotes: Record<string, string> = {};
        const nextCreated: Record<string, string> = {};
        let latestUpdated = '';

        // Map saved records strictly to the resource's current dynamic project tags (or General)
        const tagLookup = new Map<string, string>();
        for (const tag of currentProjectTags) {
          tagLookup.set(normalize(tag), tag);
        }

        for (const rec of savedRecords) {
          // Strict date & region isolation: never populate current-day fields from another date or region
          if (rec.date !== todayDate) continue;
          if (normalize(rec.region) !== normalize(currentResource.region)) continue;
          if (!rec.originalNote || !rec.originalNote.trim()) continue;
          const matchedTag = tagLookup.get(normalize(rec.projectTag));
          if (!matchedTag) continue;

          nextNotes[matchedTag] = rec.originalNote;
          nextCreated[matchedTag] = rec.createdAt;
          if (rec.updatedAt > latestUpdated) {
            latestUpdated = rec.updatedAt;
          }
        }

        notesRef.current = nextNotes;
        createdAtRef.current = nextCreated;
        setNotesByProject(nextNotes);
        setCreatedAtByProject(nextCreated);

        if (Object.values(nextNotes).some((val) => val.trim().length > 0)) {
          setSaveStatus('saved');
          if (latestUpdated) {
            setLastSavedTime(
              new Date(latestUpdated).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })
            );
          }
        }
      } catch (err: unknown) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Unable to load saved daily notes.';
        setSaveStatus('error');
        setSaveErrorMessage(msg);
      } finally {
        if (!cancelled) {
          setIsLoadingNotes(false);
        }
      }
    }

    loadResourceNotes();

    return () => {
      cancelled = true;
    };
  }, [currentResource?.name, currentResource?.region, currentResourceId, todayDate, currentProjectTags, persistDirtyNotes]);

  // Flush pending saves on component unmount AND on browser refresh/close (beforeunload / pagehide)
  useEffect(() => {
    const flushNow = () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (dirtyProjectsRef.current.size > 0) {
        void persistDirtyNotes();
      }
    };

    window.addEventListener('beforeunload', flushNow);
    window.addEventListener('pagehide', flushNow);

    return () => {
      window.removeEventListener('beforeunload', flushNow);
      window.removeEventListener('pagehide', flushNow);
      flushNow();
    };
  }, [persistDirtyNotes]);

  // Handle typing inside a project's Daily Update textarea
  const handleNoteChange = (projectTag: string, value: string) => {
    const nextNotes = { ...notesRef.current, [projectTag]: value };
    notesRef.current = nextNotes;
    setNotesByProject(nextNotes);
    dirtyProjectsRef.current.add(projectTag);
    setSaveStatus('saving');
    setSaveErrorMessage(null);

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void persistDirtyNotes();
    }, AUTOSAVE_DEBOUNCE_MS);
  };

  // Confirm and clear ONLY the selected resource's update for the selected project and current date
  const handleConfirmClearProject = useCallback(async () => {
    const targetProject = pendingClearProject;
    const ctx = activeContextRef.current;
    if (!targetProject || !ctx) {
      setPendingClearProject(null);
      return;
    }

    setIsClearingProject(targetProject);
    setSaveErrorMessage(null);

    try {
      // Cancel pending auto-save for the cleared project ONLY (preserve unsaved typing on other projects)
      dirtyProjectsRef.current.delete(targetProject);

      const updateId = buildUpdateId(ctx.date, ctx.region, ctx.resourceId, targetProject);
      await dailyUpdatesDb.deleteDailyUpdate(updateId);

      // Flag any already-generated working report for today in this scope as potentially outdated
      // (never alters finalized report snapshots in report_history)
      await dailyUpdatesDb
        .markScopedDailyReportsOutdated(
          ctx.date,
          ctx.region,
          targetProject,
          `Daily update for ${ctx.resourceName} (${targetProject}) was cleared.`
        )
        .catch(() => {});

      const nextNotes = { ...notesRef.current };
      delete nextNotes[targetProject];
      notesRef.current = nextNotes;
      setNotesByProject(nextNotes);

      const nextCreated = { ...createdAtRef.current };
      delete nextCreated[targetProject];
      createdAtRef.current = nextCreated;
      setCreatedAtByProject(nextCreated);

      setPendingClearProject(null);
      setSaveStatus('cleared');
      setLastSavedTime(
        new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      );

      // If another project on this resource still has unsaved typing, flush it cleanly
      if (dirtyProjectsRef.current.size > 0) {
        void persistDirtyNotes();
      }
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to clear the daily update from IndexedDB. Please try again.';
      setSaveStatus('error');
      setSaveErrorMessage(msg);
      setPendingClearProject(null);
    } finally {
      setIsClearingProject(null);
    }
  }, [pendingClearProject, persistDirtyNotes]);

  const handleSelectSpeaker = useCallback(async (index: number) => {
    await flushPendingSaves();
    setCurrentIndex(index);
  }, [flushPendingSaves]);

  const handleSafeClose = useCallback(async () => {
    await flushPendingSaves();
    onClose();
  }, [flushPendingSaves, onClose]);

  // Complete facilitator session and navigate to Dashboard
  const handleFinish = useCallback(async () => {
    try {
      await flushPendingSaves();
      if (currentResource && !currentResource.isReviewed) {
        onToggleReviewed(currentResource.name);
      }
      if (onFinish) {
        onFinish();
      } else {
        onClose();
      }
    } catch (err) {
      console.error('Error during finish standup:', err);
      onClose();
    }
  }, [flushPendingSaves, currentResource, onToggleReviewed, onFinish, onClose]);

  const handleNext = useCallback(async () => {
    await flushPendingSaves();
    if (currentResource && !currentResource.isReviewed) {
      onToggleReviewed(currentResource.name);
    }
    if (currentIndex < scopedResources.length - 1) {
      setCurrentIndex(currentIndex + 1);
    } else {
      await handleFinish();
    }
  }, [flushPendingSaves, currentResource, onToggleReviewed, currentIndex, scopedResources.length, handleFinish]);

  const handlePrev = useCallback(async () => {
    if (currentIndex > 0) {
      await flushPendingSaves();
      setCurrentIndex(currentIndex - 1);
    }
  }, [currentIndex, flushPendingSaves]);

  // Keyboard navigation (preserves arrows outside text inputs; never hijacks cursor keys inside Daily Update textareas)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // When the Clear confirmation dialog is open, Escape dismisses only the dialog
      if (pendingClearProject) {
        if (e.key === 'Escape' && !isClearingProject) {
          e.preventDefault();
          setPendingClearProject(null);
        }
        return;
      }

      const target = e.target as HTMLElement | null;
      const isEditableField = Boolean(
        target &&
          (['TEXTAREA', 'INPUT', 'SELECT'].includes(target.tagName) || target.isContentEditable)
      );

      if (e.key === 'Escape') {
        void handleSafeClose();
        return;
      }

      if (isEditableField) {
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        void handleNext();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        void handlePrev();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleNext, handlePrev, handleSafeClose, pendingClearProject, isClearingProject]);

  if (!currentResource) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
        <div className="bg-white border border-[#E5E7EB] p-8 rounded-xl shadow-xl text-center max-w-sm w-full">
          <p className="text-[#1E293B] text-sm font-bold">No resources available</p>
          <p className="text-xs text-[#64748B] mt-1.5 leading-relaxed">
            Import Resource Master data or run an Azure DevOps query to populate resources for the standup.
          </p>
          <button 
            type="button"
            onClick={onClose} 
            className="mt-5 px-5 py-2 bg-[#FFCD11] hover:bg-[#F2C200] active:scale-[0.98] text-[#1C1C1C] font-mono font-bold text-xs uppercase rounded-lg transition-all shadow-xs cursor-pointer"
          >
            Return to Dashboard
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#F3F4F6] text-[#1F2937] select-none">
      
      {/* Top Standup Bar */}
      <div className="border-b border-[#E5E7EB] bg-white px-6 py-3.5 flex items-center justify-between shadow-xs">
        
        {/* Left: Brand + Standup Progress */}
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <SitNexusBrandLockup size="sm" showSubtitle={false} />
            <span className="text-[#D1D5DB]">/</span>
            <span className="text-xs font-mono font-bold uppercase tracking-wider text-[#374151]">
              Live Standup Facilitator
            </span>
          </div>

          <div className="hidden sm:flex items-center gap-2 text-xs font-mono text-[#6B7280]">
            <span>Resource {currentIndex + 1} of {scopedResources.length}</span>
            <span className="text-[#D1D5DB]">·</span>
            <span>
              ({scopedResources.filter(r => r.isReviewed).length} reviewed)
            </span>
          </div>
        </div>

        {/* Right: Close Standup & Keyboard Shortcuts */}
        <div className="flex items-center gap-3">
          <span className="hidden md:inline text-[11px] text-[#9CA3AF] font-mono">
            Keys: ← Prev | → Next | Esc Exit
          </span>
          <button
            type="button"
            onClick={() => void handleSafeClose()}
            className="p-1.5 rounded-lg bg-[#F3F4F6] hover:bg-[#E5E7EB] text-[#374151] hover:text-[#111827] transition-colors cursor-pointer"
            title="Exit Standup Facilitator"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

      </div>

      {/* Main Runner Body */}
      <div className="flex-1 max-w-5xl w-full mx-auto p-4 sm:p-8 flex flex-col justify-between overflow-y-auto">
        
        {/* Current Speaker Banner Card */}
        <div className="bg-white border border-[#E5E7EB] rounded-xl p-6 sm:p-8 shadow-[0_1px_3px_rgba(0,0,0,0.05)]">
          
          <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-6 border-b border-[#F1F3F5] gap-4">
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 bg-[#FEF9C3] border-2 border-[#FFCD11] rounded-xl flex items-center justify-center font-mono font-black text-xl text-[#854D0E] shrink-0">
                {currentResource.name.split(' ').map(n => n[0]).join('').slice(0, 2)}
              </div>

              <div>
                <div className="flex items-center gap-3">
                  <h2 className="text-2xl sm:text-3xl font-black tracking-tight text-[#111827]">
                    {currentResource.name}
                  </h2>
                  <span className="text-sm font-mono text-[#6B7280]">
                    · {currentResource.region}
                  </span>
                </div>
                <p className="text-xs text-[#6B7280] font-mono mt-0.5">
                  {currentResource.email}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-4 sm:flex-col sm:items-end">
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-black text-[#1C1C1C] font-mono">
                  {currentResource.totalPoints}
                </span>
                <span className="text-xs font-mono text-[#6B7280] uppercase">Story Points</span>
              </div>
              <span className="text-xs font-mono text-[#6B7280]">
                {currentResource.stories.length} Work Items Assigned
              </span>
            </div>
          </div>

          {/* Stories List for Current Resource */}
          <div className="pt-6">
            <div className="text-xs font-mono uppercase tracking-wider text-[#6B7280] font-bold mb-4 flex items-center justify-between">
              <span>Active Sprint Stories</span>
              <span className="text-[#9CA3AF] font-normal">Click status to update during discussion</span>
            </div>

            <div className="flex flex-col gap-3">
              {currentResource.stories.map((story) => {
                const isStoryExpanded = isStandupStoryExpanded(
                  standupCollapseState,
                  currentResourceKey,
                  story.id
                );
                const hasChildTasksOrState =
                  (story.childTasks && story.childTasks.length > 0) ||
                  story.childTasksStatus === 'loading' ||
                  story.childTasksStatus === 'error';

                return (
                  <div
                    key={story.id}
                    className="bg-[#F9FAFB] hover:bg-white border border-[#E5E7EB] hover:border-[#D1D5DB] p-4 rounded-xl shadow-xs flex flex-col transition-all"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-1 text-xs font-mono text-[#6B7280] flex-wrap">
                          <span className="font-bold text-[#1C1C1C]">#{story.id}</span>
                          <span>·</span>
                          <span className="text-[#4B5563] font-medium">{story.project}</span>
                          <span>·</span>
                          <span>{story.tag}</span>
                          {hasChildTasksOrState && (
                            <ChildTasksToggleButton
                              storyId={story.id}
                              childTasks={story.childTasks}
                              status={story.childTasksStatus}
                              isExpanded={isStoryExpanded}
                              onToggle={() => toggleStoryExpanded(story.id)}
                              variant="light"
                              compact={true}
                            />
                          )}
                        </div>

                        <h4
                          onClick={() => onSelectStory(story)}
                          className="text-base font-semibold text-[#1F2937] hover:text-[#B45309] cursor-pointer transition-colors"
                        >
                          {story.title}
                        </h4>

                        {story.standupNotes && (
                          <p className="text-xs text-[#6B7280] mt-1 italic">
                            &quot;{story.standupNotes}&quot;
                          </p>
                        )}
                      </div>

                      {/* Status & Points Controls */}
                      <div className="flex items-center gap-3 self-end sm:self-center shrink-0">
                        <select
                          value={story.status}
                          onChange={(e) => onUpdateStatus(story.id, e.target.value as StoryStatus)}
                          aria-label="Story Status"
                          className={`text-xs font-mono font-bold py-1.5 px-3 min-w-[110px] rounded-lg border appearance-none cursor-pointer outline-none transition-colors ${
                            story.status === 'Active'
                              ? 'bg-red-50 text-red-700 border-red-300'
                              : story.status === 'New'
                              ? 'bg-sky-50 text-sky-700 border-sky-300'
                              : story.status === 'Internal Review'
                              ? 'bg-amber-50 text-amber-800 border-amber-300'
                              : story.status === 'Resolved'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                              : story.status === 'Closed'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                              : 'bg-red-100 text-red-800 border-red-400 font-bold'
                          }`}
                        >
                          <option value="Active" className="bg-white text-[#1F2937]">In Progress</option>
                          <option value="New" className="bg-white text-[#1F2937]">New</option>
                          <option value="Internal Review" className="bg-white text-[#1F2937]">Internal Review</option>
                          <option value="Resolved" className="bg-white text-[#1F2937]">Resolved</option>
                          <option value="Closed" className="bg-white text-[#1F2937]">Closed</option>
                          <option value="Blocked" className="bg-white text-red-700 font-bold">Blocked</option>
                        </select>

                        <span className="text-xs font-mono font-bold text-[#374151] bg-[#F3F4F6] px-3 py-1.5 rounded-lg border border-[#E5E7EB]">
                          {story.storyPoints ?? 0} pts
                        </span>
                      </div>
                    </div>

                    {/* Expandable Nested Azure DevOps Child Tasks */}
                    {isStoryExpanded && hasChildTasksOrState && (
                      <ChildTasksPanel
                        storyId={story.id}
                        childTasks={story.childTasks}
                        status={story.childTasksStatus}
                        errorMessage={story.childTasksError}
                        onRetry={onRetryChildTasks}
                        variant="light"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* ========================================================== */}
          {/* DAILY UPDATES INPUT SECTION (Section 2A, 4, 5)             */}
          {/* Positioned below Active Sprint Stories & above Prev/Next   */}
          {/* ========================================================== */}
          <div className="mt-6 pt-6 border-t border-[#E5E7EB] select-text">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div className="flex items-center gap-2">
                <FileEdit className="w-4 h-4 text-[#1C1C1C]" />
                <span className="text-xs font-mono uppercase tracking-wider text-[#1F2937] font-bold">
                  Daily Update
                </span>
                <span className="text-[11px] font-mono text-[#6B7280] bg-[#F3F4F6] border border-[#E5E7EB] px-2 py-0.5 rounded-md">
                  {todayDate}
                </span>
              </div>

              {/* Subtle Auto-Save Status Indicator (Section 5) */}
              <div className="flex items-center gap-2 text-[11px] font-mono">
                {saveStatus === 'saving' && (
                  <span className="text-[#854D0E] bg-[#FEF9C3] border border-[#FFCD11]/70 px-2 py-0.5 rounded-md flex items-center gap-1 font-semibold">
                    <RefreshCw className="w-3 h-3 animate-spin" />
                    <span>Saving...</span>
                  </span>
                )}
                {saveStatus === 'saved' && (
                  <span className="text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md flex items-center gap-1 font-semibold">
                    <CheckCircle2 className="w-3 h-3" />
                    <span>Saved{lastSavedTime ? ` · ${lastSavedTime}` : ''}</span>
                  </span>
                )}
                {saveStatus === 'cleared' && (
                  <span className="text-[#374151] bg-[#F3F4F6] border border-[#D1D5DB] px-2 py-0.5 rounded-md flex items-center gap-1 font-semibold">
                    <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                    <span>Cleared{lastSavedTime ? ` · ${lastSavedTime}` : ''}</span>
                  </span>
                )}
                {saveStatus === 'error' && (
                  <span className="text-red-700 bg-red-50 border border-red-200 px-2 py-0.5 rounded-md flex items-center gap-1 font-semibold">
                    <AlertTriangle className="w-3 h-3" />
                    <span>Save Failed</span>
                  </span>
                )}
                {saveStatus === 'idle' && (
                  <span className="text-[#9CA3AF]">
                    Auto-saves locally as you type
                  </span>
                )}
              </div>
            </div>

            {/* Save Failure Error with Retry (Never silently discard notes) */}
            {saveStatus === 'error' && saveErrorMessage && (
              <div
                className="mb-3 p-3 bg-red-50 border border-red-200 rounded-xl flex items-center justify-between gap-3 text-xs text-red-800"
                role="alert"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{saveErrorMessage}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void persistDirtyNotes(currentProjectTags)}
                  className="px-3 py-1 bg-white border border-red-300 hover:bg-red-50 text-red-700 font-bold rounded-lg shrink-0 cursor-pointer"
                >
                  Retry Save
                </button>
              </div>
            )}

            {isLoadingNotes ? (
              <div className="p-4 bg-[#F9FAFB] border border-[#E5E7EB] rounded-xl text-xs font-mono text-[#6B7280] flex items-center gap-2">
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#CA8A04]" />
                <span>Restoring saved daily updates...</span>
              </div>
            ) : (
              <div className="flex flex-col gap-3.5">
                {currentProjectTags.map((projectTag) => {
                  const inputId = `daily-update-${todayDate}-${currentResourceId}-${projectTag}`.replace(/[^a-zA-Z0-9_-]/g, '_');
                  const currentValue = notesByProject[projectTag] ?? '';
                  const hasContent = currentValue.trim().length > 0;
                  return (
                    <div
                      key={`${todayDate}-${projectTag}`}
                      className="bg-[#F9FAFB] border border-[#E5E7EB] rounded-xl p-3.5 flex flex-col gap-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={inputId}
                          className="text-xs font-bold text-[#111827] flex items-center gap-1.5 cursor-pointer"
                        >
                          <FolderGit2 className="w-3.5 h-3.5 text-[#854D0E]" />
                          <span>{projectTag}</span>
                        </label>
                        <div className="flex items-center gap-2">
                          {hasContent && (
                            <span className="text-[10px] font-mono text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.2 rounded">
                              Recorded
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => setPendingClearProject(projectTag)}
                            disabled={!hasContent || isClearingProject !== null}
                            className="px-2 py-0.5 text-[11px] font-mono font-semibold rounded-md border border-[#D1D5DB] bg-white text-[#4B5563] hover:text-red-700 hover:bg-red-50 hover:border-red-200 disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-[#4B5563] disabled:hover:border-[#D1D5DB] disabled:cursor-not-allowed flex items-center gap-1 transition-colors cursor-pointer"
                            title={
                              hasContent
                                ? `Clear today's update for ${projectTag}`
                                : `No update entered for ${projectTag}`
                            }
                            aria-label={`Clear daily update for ${projectTag}`}
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Clear</span>
                          </button>
                        </div>
                      </div>
                      <textarea
                        id={inputId}
                        rows={3}
                        value={currentValue}
                        onChange={(e) => handleNoteChange(projectTag, e.target.value)}
                        onBlur={() => {
                          if (dirtyProjectsRef.current.has(projectTag)) {
                            void flushPendingSaves();
                          }
                        }}
                        placeholder={`Enter daily update for ${projectTag}...`}
                        className="w-full p-3 bg-white border border-[#D1D5DB] focus:border-[#FFCD11] focus:ring-2 focus:ring-[#FFCD11]/40 rounded-lg text-xs sm:text-[13px] text-[#1F2937] placeholder:text-[#9CA3AF] outline-none resize-y leading-relaxed transition-all"
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>

        </div>

        {/* Bottom Navigation Toolbar */}
        <div className="mt-6 flex flex-col sm:flex-row items-center justify-between gap-4 bg-white p-4 border border-[#E5E7EB] rounded-xl shadow-xs">
          
          <button
            type="button"
            onClick={() => void handlePrev()}
            disabled={currentIndex === 0}
            className="w-full sm:w-auto flex items-center justify-center gap-2 px-5 py-2.5 bg-[#F3F4F6] hover:bg-[#E5E7EB] disabled:opacity-40 text-[#374151] text-xs font-mono font-bold uppercase rounded-lg border border-[#D1D5DB] transition-colors cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Previous Resource</span>
          </button>

          {/* Quick Jump Selector */}
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-[#6B7280] uppercase">Jump to:</span>
            <select
              value={currentIndex}
              onChange={(e) => void handleSelectSpeaker(Number(e.target.value))}
              aria-label="Jump to Resource"
              className="bg-white border border-[#D1D5DB] text-xs font-semibold text-[#1F2937] py-1.5 px-3 rounded-lg outline-none cursor-pointer focus:border-[#FFCD11] focus:ring-1 focus:ring-[#FFCD11] transition-all"
            >
              {scopedResources.map((r, i) => (
                <option key={r.name} value={i} className="bg-white text-[#1F2937]">
                  {i + 1}. {r.name} ({r.region}) {r.isReviewed ? '✓' : ''}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={() =>
              void (currentIndex === scopedResources.length - 1 ? handleFinish() : handleNext())
            }
            className="w-full sm:w-auto flex items-center justify-center gap-2 px-6 py-2.5 bg-[#FFCD11] hover:bg-[#F2C200] active:scale-[0.98] text-[#1C1C1C] text-xs font-mono font-black uppercase rounded-lg transition-all shadow-xs cursor-pointer"
            title={currentIndex === scopedResources.length - 1 ? 'Complete standup session and navigate to Dashboard' : 'Move to next resource'}
          >
            <span>{currentIndex === scopedResources.length - 1 ? 'Finish Standup' : 'Next Resource →'}</span>
          </button>

        </div>

        {/* Facilitator Footer using consistent Footer component */}
        <div className="mt-3">
          <Footer className="border-0 bg-transparent py-1 shadow-none" />
        </div>

      </div>

      {/* Confirmation Dialog for Per-Project Clear Operation */}
      {pendingClearProject && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 backdrop-blur-xs p-4 select-text"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="clear-daily-update-title"
          aria-describedby="clear-daily-update-desc"
        >
          <div className="bg-white border border-[#E5E7EB] rounded-xl shadow-2xl max-w-md w-full p-5 flex flex-col gap-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-red-50 border border-red-200 flex items-center justify-center shrink-0 mt-0.5">
                <AlertTriangle className="w-5 h-5 text-red-600" />
              </div>
              <div className="flex-1 min-w-0">
                <h3
                  id="clear-daily-update-title"
                  className="text-sm font-bold text-[#111827]"
                >
                  Clear Daily Update?
                </h3>
                <p
                  id="clear-daily-update-desc"
                  className="text-xs text-[#4B5563] mt-1.5 leading-relaxed"
                >
                  This will permanently clear the update entered for this resource and project for
                  today. Other project updates and historical records will remain unchanged.
                </p>
                <div className="mt-2.5 text-[11px] font-mono text-[#6B7280] bg-[#F9FAFB] border border-[#E5E7EB] rounded-lg px-2.5 py-1.5">
                  {currentResource.name} · {pendingClearProject} · {todayDate}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#F1F3F5]">
              <button
                type="button"
                onClick={() => setPendingClearProject(null)}
                disabled={isClearingProject !== null}
                className="px-3.5 py-1.5 bg-white border border-[#D1D5DB] hover:bg-[#F9FAFB] disabled:opacity-50 text-[#374151] text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmClearProject()}
                disabled={isClearingProject !== null}
                className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                {isClearingProject ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                <span>{isClearingProject ? 'Clearing...' : 'Clear Update'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

