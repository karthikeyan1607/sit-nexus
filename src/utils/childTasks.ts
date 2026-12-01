import { ChildTask, ResourceGroup, WorkItemStory } from '../types';
import { normalize } from './normalize';

export interface StorySearchMatch {
  matchesStory: boolean;
  matchesChildTask: boolean;
  matchingTaskIds: number[];
}

export interface FilteredResourcesResult {
  resources: ResourceGroup[];
  autoExpandedStoryIds: Set<number>;
  matchingTaskIdsByStory: Map<number, Set<number>>;
}

/**
 * Strip optional leading "task", "#", or whitespace when matching numeric Work Item IDs
 * so searches like "3430819", "#3430819", or "Task #3430819" match cleanly.
 */
function normalizeIdQuery(rawQuery: string): string {
  return normalize(rawQuery).replace(/^task\s*/, '').replace(/^#/, '').trim();
}

/**
 * Check whether a single child Task matches the active search query (by Work Item ID or title).
 */
export function childTaskMatchesQuery(task: ChildTask, rawQuery: string): boolean {
  const q = normalize(rawQuery);
  if (!q) return false;

  const idQuery = normalizeIdQuery(rawQuery);
  const taskIdStr = String(task.id);
  const matchesId =
    taskIdStr.includes(q) ||
    (idQuery.length > 0 && taskIdStr.includes(idQuery)) ||
    normalize(`task #${task.id}`).includes(q);
  const matchesTitle = normalize(task.title).includes(q);
  return matchesId || matchesTitle;
}

/**
 * Evaluate whether a User Story (or any of its linked Azure DevOps child Tasks) matches a search query.
 */
export function evaluateStorySearchMatch(
  story: WorkItemStory,
  rawQuery: string
): StorySearchMatch {
  const q = normalize(rawQuery);
  if (!q) {
    return { matchesStory: true, matchesChildTask: false, matchingTaskIds: [] };
  }

  const idQuery = normalizeIdQuery(rawQuery);
  const storyIdStr = String(story.id);
  const matchesId =
    storyIdStr.includes(q) ||
    (idQuery.length > 0 && storyIdStr.includes(idQuery));
  const matchesTitle = normalize(story.title).includes(q);
  const matchesAssignee = normalize(story.assignedTo).includes(q);
  const matchesTag = normalize(story.tag).includes(q);
  const matchesNotes = normalize(story.standupNotes).includes(q);
  const matchesProject = normalize(story.project).includes(q);

  const matchingTaskIds: number[] = [];
  if (Array.isArray(story.childTasks)) {
    for (const task of story.childTasks) {
      if (childTaskMatchesQuery(task, rawQuery)) {
        matchingTaskIds.push(task.id);
      }
    }
  }

  const matchesStory =
    matchesId ||
    matchesTitle ||
    matchesAssignee ||
    matchesTag ||
    matchesNotes ||
    matchesProject;

  return {
    matchesStory,
    matchesChildTask: matchingTaskIds.length > 0,
    matchingTaskIds,
  };
}

/**
 * Filter grouped resources for Dashboard Resource View while preserving exact parent-child associations,
 * parent User Story points (never adding child Task points), and automatically identifying stories
 * to expand when a search query matches one of their linked child Tasks.
 */
export function filterResourcesWithSearch(
  resources: ResourceGroup[],
  statusFilter: string,
  searchQuery: string
): FilteredResourcesResult {
  const trimmedSearch = String(searchQuery || '').trim();
  const hasStatusFilter = statusFilter && normalize(statusFilter) !== 'all';

  if (!trimmedSearch && !hasStatusFilter) {
    return {
      resources,
      autoExpandedStoryIds: new Set<number>(),
      matchingTaskIdsByStory: new Map<number, Set<number>>(),
    };
  }

  const q = normalize(trimmedSearch);
  const filteredResources: ResourceGroup[] = [];
  const autoExpandedStoryIds = new Set<number>();
  const matchingTaskIdsByStory = new Map<number, Set<number>>();

  for (const group of resources || []) {
    const matchesResourceHeader =
      Boolean(q) &&
      (normalize(group.name).includes(q) || normalize(group.email).includes(q));

    const matchingStories: WorkItemStory[] = [];

    for (const story of group.stories || []) {
      if (hasStatusFilter && normalize(story.status) !== normalize(statusFilter)) {
        continue;
      }

      if (!trimmedSearch) {
        matchingStories.push(story);
        continue;
      }

      const evalMatch = evaluateStorySearchMatch(story, trimmedSearch);
      if (evalMatch.matchingTaskIds.length > 0) {
        autoExpandedStoryIds.add(story.id);
        matchingTaskIdsByStory.set(story.id, new Set(evalMatch.matchingTaskIds));
      }

      if (matchesResourceHeader || evalMatch.matchesStory || evalMatch.matchesChildTask) {
        matchingStories.push(story);
      }
    }

    if (matchingStories.length > 0) {
      // Recalculate resource group totals strictly from parent User Stories (never child Tasks)
      const totalPoints = matchingStories.reduce((acc, s) => acc + (s.storyPoints || 0), 0);
      const activePoints = matchingStories
        .filter((s) => s.status === 'Active')
        .reduce((acc, s) => acc + (s.storyPoints || 0), 0);
      const completedPoints = matchingStories
        .filter((s) => s.status === 'Resolved' || s.status === 'Closed')
        .reduce((acc, s) => acc + (s.storyPoints || 0), 0);
      const blockedPoints = matchingStories
        .filter((s) => s.status === 'Blocked')
        .reduce((acc, s) => acc + (s.storyPoints || 0), 0);

      filteredResources.push({
        ...group,
        stories: matchingStories,
        totalPoints,
        activePoints,
        completedPoints,
        blockedPoints,
      });
    }
  }

  return {
    resources: filteredResources,
    autoExpandedStoryIds,
    matchingTaskIdsByStory,
  };
}

/**
 * Styling helper for actual Azure DevOps Task states (light & dark variants).
 * Always renders the exact Azure DevOps state value verbatim without converting or fabricating states.
 */
export function getChildTaskStateBadgeClasses(
  state: string,
  variant: 'light' | 'dark' = 'light'
): string {
  const norm = normalize(state);

  if (variant === 'dark') {
    if (norm === 'closed' || norm === 'done' || norm === 'resolved') {
      return 'bg-emerald-950/60 text-emerald-300 border-emerald-700/80';
    }
    if (norm === 'active' || norm === 'in progress' || norm === 'doing') {
      return 'bg-amber-950/50 text-amber-300 border-amber-700/80';
    }
    if (norm === 'new' || norm === 'to do') {
      return 'bg-sky-950/50 text-sky-300 border-sky-700/80';
    }
    if (norm === 'removed' || norm === 'blocked') {
      return 'bg-red-950/50 text-red-300 border-red-800/80';
    }
    return 'bg-neutral-800 text-neutral-300 border-neutral-700';
  }

  // Light SIT Nexus palette (Caterpillar yellow/black/white/neutral)
  if (norm === 'closed' || norm === 'done' || norm === 'resolved') {
    return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  }
  if (norm === 'active' || norm === 'in progress' || norm === 'doing') {
    return 'bg-[#FEF9C3] text-[#854D0E] border-[#FFCD11]/80';
  }
  if (norm === 'new' || norm === 'to do') {
    return 'bg-sky-50 text-sky-800 border-sky-200';
  }
  if (norm === 'removed') {
    return 'bg-neutral-100 text-neutral-500 border-neutral-300 line-through';
  }
  if (norm === 'blocked') {
    return 'bg-red-50 text-red-700 border-red-200 font-bold';
  }
  return 'bg-[#F3F4F6] text-[#374151] border-[#D1D5DB]';
}

export interface StandupChildTasksCollapseState {
  resourceKey: string;
  collapsedStoryIds: Record<number, boolean>;
}

export const INITIAL_STANDUP_COLLAPSE_STATE: StandupChildTasksCollapseState = {
  resourceKey: '',
  collapsedStoryIds: {},
};

/**
 * Build a stable per-resource navigation key for Live Standup Facilitator so manually
 * collapsed stories on one resource never leak into another resource when navigating
 * via Next/Previous/Jump To.
 */
export function buildStandupResourceKey(
  resourceIndex: number,
  resourceId: string,
  resourceName: string,
  region: string
): string {
  const identity = (resourceId || resourceName || '').trim();
  if (!identity) return '';
  return `${resourceIndex}::${normalize(identity)}::${normalize(region)}`;
}

/**
 * In Live Standup Facilitator, all User Stories with Child Tasks are expanded by default
 * whenever a resource is opened. Only stories explicitly collapsed by the user for the
 * currently active resource evaluate to collapsed.
 */
export function isStandupStoryExpanded(
  state: StandupChildTasksCollapseState,
  currentResourceKey: string,
  storyId: number
): boolean {
  if (!currentResourceKey || state.resourceKey !== currentResourceKey) {
    return true;
  }
  return !state.collapsedStoryIds[storyId];
}

/**
 * Toggle a single parent User Story's Child Tasks expansion state in Live Standup Facilitator.
 * Preserves independent control for sibling User Stories and isolates state to the current resource.
 */
export function toggleStandupStoryExpanded(
  state: StandupChildTasksCollapseState,
  currentResourceKey: string,
  storyId: number
): StandupChildTasksCollapseState {
  if (!currentResourceKey) {
    return INITIAL_STANDUP_COLLAPSE_STATE;
  }

  const baseCollapsed =
    state.resourceKey === currentResourceKey ? { ...state.collapsedStoryIds } : {};

  if (baseCollapsed[storyId]) {
    delete baseCollapsed[storyId];
  } else {
    baseCollapsed[storyId] = true;
  }

  return {
    resourceKey: currentResourceKey,
    collapsedStoryIds: baseCollapsed,
  };
}

