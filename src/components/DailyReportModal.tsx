import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  X,
  FileText,
  Sparkles,
  Save,
  Download,
  History,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  Database,
  Play,
  Info,
  Clock,
  Eye,
  FileSpreadsheet,
  FolderKanban,
  Search,
  ArrowLeft,
  Trash2,
} from 'lucide-react';
import { ResourceRecord } from '../types';
import {
  DailyUpdateRecord,
  DailyReportRecord,
  ReportHistoryRecord,
  ReportSourceMode,
} from '../types/dailyUpdates';
import {
  dailyUpdatesDb,
  computeRetentionExpiry,
} from '../services/dailyUpdatesDb';
import {
  buildReportId,
  filterDailyUpdatesForScope,
  formatDisplayDate,
  generateOriginalReportText,
  groupUpdatesByProject,
  isAllProjectsFilter,
  isAllRegionsFilter,
  isDailyReportOutdated,
  resolvePriorityAdminToolIdentity,
} from '../utils/dailyUpdates';
import {
  exportReportToDocx,
  exportReportToPdf,
  exportDailyUpdatesBackupJson,
  exportDailyUpdatesBackupCsv,
} from '../utils/reportExport';
import { enhanceDailyReportApi } from '../utils/api';
import { normalize } from '../utils/normalize';

interface DailyReportModalProps {
  isOpen: boolean;
  initialTab?: 'editor' | 'history';
  date: string;
  regionFilter: string;
  projectFilter: string;
  resourceMaster?: ResourceRecord[];
  refreshKey?: number;
  onClose: () => void;
  onNotify: (msg: string) => void;
  onOpenStandupFacilitator?: () => void;
}

type PendingRegenAction = 'original' | 'enhanced' | null;

export const DailyReportModal: React.FC<DailyReportModalProps> = ({
  isOpen,
  initialTab = 'editor',
  date,
  regionFilter,
  projectFilter,
  resourceMaster = [],
  refreshKey = 0,
  onClose,
  onNotify,
  onOpenStandupFacilitator,
}) => {
  const [activeTab, setActiveTab] = useState<'editor' | 'history'>(initialTab);
  const [isLoading, setIsLoading] = useState(true);
  const [storageError, setStorageError] = useState<string | null>(null);

  // Today's matching updates from IndexedDB
  const [matchingUpdates, setMatchingUpdates] = useState<DailyUpdateRecord[]>([]);
  const [allSavedUpdatesCount, setAllSavedUpdatesCount] = useState<number>(0);

  // Active report editing state
  const [reportRecord, setReportRecord] = useState<DailyReportRecord | null>(null);
  const [editorText, setEditorText] = useState<string>('');
  const [activeSourceMode, setActiveSourceMode] = useState<ReportSourceMode>('original');
  const [hasManualEdits, setHasManualEdits] = useState<boolean>(false);
  const [hasNewerSourceNotes, setHasNewerSourceNotes] = useState<boolean>(false);

  // AI Enhancement state
  const [isEnhancing, setIsEnhancing] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [isSavingFinal, setIsSavingFinal] = useState<boolean>(false);

  // Overwrite protection dialog
  const [pendingRegenAction, setPendingRegenAction] = useState<PendingRegenAction>(null);

  // Collapsible original notes panel
  const [showOriginalNotesPanel, setShowOriginalNotesPanel] = useState<boolean>(false);

  // History state (12 months)
  const [historyRecords, setHistoryRecords] = useState<ReportHistoryRecord[]>([]);
  const [historySearch, setHistorySearch] = useState<string>('');
  const [reopenedHistory, setReopenedHistory] = useState<ReportHistoryRecord | null>(null);
  const [reopenedEditorText, setReopenedEditorText] = useState<string>('');
  const [showReopenedSourceNotes, setShowReopenedSourceNotes] = useState<boolean>(false);
  const [isSavingReopenedVersion, setIsSavingReopenedVersion] = useState<boolean>(false);

  // Clear Previous Day Reports confirmation state
  const [isClearPrevDialogOpen, setIsClearPrevDialogOpen] = useState<boolean>(false);
  const [isClearingPrevReports, setIsClearingPrevReports] = useState<boolean>(false);

  const regionLabel = isAllRegionsFilter(regionFilter) ? 'All Regions' : regionFilter;
  const projectLabel = isAllProjectsFilter(projectFilter) ? 'All Projects' : projectFilter;
  const currentReportId = useMemo(
    () => buildReportId(date, regionFilter, projectFilter),
    [date, regionFilter, projectFilter]
  );

  const orderingOptions = useMemo(() => ({ resourceMaster }), [resourceMaster]);

  const groupedMatchingUpdates = useMemo(
    () => groupUpdatesByProject(matchingUpdates, orderingOptions),
    [matchingUpdates, orderingOptions]
  );

  const freshOriginalReport = useMemo(
    () =>
      generateOriginalReportText(
        matchingUpdates,
        {
          date,
          regionFilter,
          projectFilter,
        },
        orderingOptions
      ),
    [matchingUpdates, date, regionFilter, projectFilter, orderingOptions]
  );

  // Load updates, existing report draft/finalized, and 12-month history on open
  const loadWorkspaceData = useCallback(async () => {
    setIsLoading(true);
    setStorageError(null);
    setAiError(null);

    try {
      // Enforce 12-month retention policy before displaying history
      await dailyUpdatesDb.purgeExpiredReportHistory();

      const [dateUpdates, allUpdates, existingReport, historyList] = await Promise.all([
        dailyUpdatesDb.getDailyUpdatesByDate(date),
        dailyUpdatesDb.getAllDailyUpdates(),
        dailyUpdatesDb.getDailyReport(currentReportId),
        dailyUpdatesDb.getAllReportHistory(),
      ]);

      const filtered = filterDailyUpdatesForScope(
        dateUpdates,
        {
          date,
          regionFilter,
          projectFilter,
        },
        orderingOptions
      );

      setMatchingUpdates(filtered);
      setAllSavedUpdatesCount(allUpdates.filter((u) => u.originalNote.trim().length > 0).length);
      setHistoryRecords(historyList);

      const generatedOriginal = generateOriginalReportText(
        filtered,
        {
          date,
          regionFilter,
          projectFilter,
        },
        orderingOptions
      );

      if (existingReport) {
        const outdated = isDailyReportOutdated(existingReport, filtered, {
          date,
          regionFilter,
          projectFilter,
        });
        setReportRecord(existingReport);
        setEditorText(existingReport.finalizedReport || existingReport.originalReport || generatedOriginal);
        setActiveSourceMode(existingReport.activeSourceMode || 'original');
        setHasManualEdits(Boolean(existingReport.hasManualEdits));
        setHasNewerSourceNotes(outdated);
      } else if (filtered.length > 0) {
        const nowIso = new Date().toISOString();
        const grouped = groupUpdatesByProject(filtered, orderingOptions);
        const initialDraft: DailyReportRecord = {
          reportId: currentReportId,
          date,
          regionFilter: regionLabel,
          projectFilter: projectLabel,
          originalReport: generatedOriginal,
          enhancedReport: null,
          finalizedReport: generatedOriginal,
          activeSourceMode: 'original',
          hasManualEdits: false,
          reportVersion: 0,
          sourceUpdatesCount: filtered.length,
          includedProjects: grouped.map((g) => g.projectTag),
          includedResources: Array.from(new Set(filtered.map((u) => u.resourceName))),
          createdAt: nowIso,
          updatedAt: nowIso,
          finalizedAt: null,
        };
        setReportRecord(initialDraft);
        setEditorText(generatedOriginal);
        setActiveSourceMode('original');
        setHasManualEdits(false);
        setHasNewerSourceNotes(false);
      } else {
        setReportRecord(null);
        setEditorText('');
        setActiveSourceMode('original');
        setHasManualEdits(false);
        setHasNewerSourceNotes(false);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load daily updates from IndexedDB.';
      setStorageError(msg);
    } finally {
      setIsLoading(false);
    }
  }, [date, regionFilter, projectFilter, currentReportId, regionLabel, projectLabel, orderingOptions]);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setReopenedHistory(null);
      setPendingRegenAction(null);
      setIsClearPrevDialogOpen(false);
      loadWorkspaceData();
    }
  }, [isOpen, initialTab, refreshKey, loadWorkspaceData]);

  // Execute Button 1: Original Report
  const executeGenerateOriginal = useCallback(async () => {
    setAiError(null);
    setStorageError(null);

    if (matchingUpdates.length === 0 || !freshOriginalReport) {
      return;
    }

    const nowIso = new Date().toISOString();
    const updatedRecord: DailyReportRecord = {
      reportId: currentReportId,
      date,
      regionFilter: regionLabel,
      projectFilter: projectLabel,
      originalReport: freshOriginalReport,
      enhancedReport: reportRecord?.enhancedReport ?? null,
      finalizedReport: freshOriginalReport,
      activeSourceMode: 'original',
      hasManualEdits: false,
      reportVersion: reportRecord?.reportVersion ?? 0,
      sourceUpdatesCount: matchingUpdates.length,
      includedProjects: groupedMatchingUpdates.map((g) => g.projectTag),
      includedResources: Array.from(new Set(matchingUpdates.map((u) => u.resourceName))),
      createdAt: reportRecord?.createdAt || nowIso,
      updatedAt: nowIso,
      finalizedAt: reportRecord?.finalizedAt ?? null,
      isOutdated: false,
      outdatedReason: null,
    };

    try {
      await dailyUpdatesDb.saveDailyReport(updatedRecord);
      setReportRecord(updatedRecord);
      setEditorText(freshOriginalReport);
      setActiveSourceMode('original');
      setHasManualEdits(false);
      setHasNewerSourceNotes(false);
      onNotify('Original Report generated from saved resource notes.');
    } catch (err: unknown) {
      setStorageError(err instanceof Error ? err.message : 'Failed to save generated report.');
    }
  }, [
    matchingUpdates,
    freshOriginalReport,
    currentReportId,
    date,
    regionLabel,
    projectLabel,
    reportRecord,
    groupedMatchingUpdates,
    onNotify,
  ]);

  // Execute Button 2: AI Enhance Report
  const executeAiEnhance = useCallback(async () => {
    if (groupedMatchingUpdates.length === 0) return;

    setIsEnhancing(true);
    setAiError(null);
    setStorageError(null);

    try {
      const priorityIdentity = resolvePriorityAdminToolIdentity(orderingOptions);
      const response = await enhanceDailyReportApi({
        date,
        regionFilter: regionLabel,
        projectFilter: projectLabel,
        priorityResourceIds: Array.from(priorityIdentity.resourceIds),
        priorityResourceEmails: Array.from(priorityIdentity.resourceEmails),
        groupedUpdates: groupedMatchingUpdates.map((g) => ({
          projectTag: g.projectTag,
          entries: g.entries.map((e) => ({
            resourceId: e.resourceId,
            resourceName: e.resourceName,
            resourceEmail: e.resourceEmail,
            region: e.region,
            originalNote: e.originalNote,
          })),
        })),
      });

      const enhancedText = response.enhancedReport;
      const nowIso = new Date().toISOString();

      const updatedRecord: DailyReportRecord = {
        reportId: currentReportId,
        date,
        regionFilter: regionLabel,
        projectFilter: projectLabel,
        originalReport: freshOriginalReport,
        enhancedReport: enhancedText,
        finalizedReport: enhancedText,
        activeSourceMode: 'enhanced',
        hasManualEdits: false,
        reportVersion: reportRecord?.reportVersion ?? 0,
        sourceUpdatesCount: matchingUpdates.length,
        includedProjects: groupedMatchingUpdates.map((g) => g.projectTag),
        includedResources: Array.from(new Set(matchingUpdates.map((u) => u.resourceName))),
        createdAt: reportRecord?.createdAt || nowIso,
        updatedAt: nowIso,
        finalizedAt: reportRecord?.finalizedAt ?? null,
        isOutdated: false,
        outdatedReason: null,
      };

      await dailyUpdatesDb.saveDailyReport(updatedRecord);
      setReportRecord(updatedRecord);
      setEditorText(enhancedText);
      setActiveSourceMode('enhanced');
      setHasManualEdits(false);
      setHasNewerSourceNotes(false);
      onNotify('AI-Enhanced Report generated. Review and edit before finalizing.');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'AI enhancement failed.';
      setAiError(msg);
    } finally {
      setIsEnhancing(false);
    }
  }, [
    groupedMatchingUpdates,
    date,
    regionLabel,
    projectLabel,
    currentReportId,
    freshOriginalReport,
    reportRecord,
    matchingUpdates,
    orderingOptions,
    onNotify,
  ]);

  // Guarded handlers with Regeneration & Overwrite Protection (Section 10)
  const handleClickOriginalReport = () => {
    if (hasManualEdits && editorText.trim() !== freshOriginalReport.trim()) {
      setPendingRegenAction('original');
      return;
    }
    executeGenerateOriginal();
  };

  const handleClickAiEnhance = () => {
    if (hasManualEdits) {
      setPendingRegenAction('enhanced');
      return;
    }
    executeAiEnhance();
  };

  const handleConfirmRegenerate = () => {
    const action = pendingRegenAction;
    setPendingRegenAction(null);
    if (action === 'original') {
      executeGenerateOriginal();
    } else if (action === 'enhanced') {
      executeAiEnhance();
    }
  };

  // Manual text editing (never modifies daily_updates original notes!)
  const handleEditorChange = (nextText: string) => {
    setEditorText(nextText);
    const baseText =
      activeSourceMode === 'enhanced'
        ? reportRecord?.enhancedReport || ''
        : reportRecord?.originalReport || freshOriginalReport;
    setHasManualEdits(nextText.trim() !== baseText.trim());
  };

  // Save Finalized Report + immutable snapshot to 12-month report_history
  const handleSaveFinalizedReport = async () => {
    if (!editorText.trim()) return;
    setIsSavingFinal(true);
    setStorageError(null);

    try {
      const now = new Date();
      const nowIso = now.toISOString();
      const nextVersion = (reportRecord?.reportVersion || 0) + 1;

      const finalizedRecord: DailyReportRecord = {
        reportId: currentReportId,
        date,
        regionFilter: regionLabel,
        projectFilter: projectLabel,
        originalReport: reportRecord?.originalReport || freshOriginalReport,
        enhancedReport: reportRecord?.enhancedReport ?? null,
        finalizedReport: editorText,
        activeSourceMode,
        hasManualEdits,
        reportVersion: nextVersion,
        sourceUpdatesCount: matchingUpdates.length,
        includedProjects: groupedMatchingUpdates.map((g) => g.projectTag),
        includedResources: Array.from(new Set(matchingUpdates.map((u) => u.resourceName))),
        createdAt: reportRecord?.createdAt || nowIso,
        updatedAt: nowIso,
        finalizedAt: nowIso,
        isOutdated: false,
        outdatedReason: null,
      };

      const historySnapshot: ReportHistoryRecord = {
        historyId: `hist_${currentReportId}_v${nextVersion}_${now.getTime()}`,
        reportId: currentReportId,
        date,
        regionFilter: regionLabel,
        projectFilter: projectLabel,
        reportVersion: nextVersion,
        sourceMode: activeSourceMode,
        originalReport: finalizedRecord.originalReport,
        enhancedReport: finalizedRecord.enhancedReport,
        finalizedReport: finalizedRecord.finalizedReport,
        sourceUpdatesSnapshot: matchingUpdates.map((u) => ({ ...u })),
        createdAt: finalizedRecord.createdAt,
        finalizedAt: nowIso,
        expiresAt: computeRetentionExpiry(now),
      };

      await dailyUpdatesDb.saveDailyReport(finalizedRecord);
      await dailyUpdatesDb.addReportHistory(historySnapshot);

      const updatedHistory = await dailyUpdatesDb.getAllReportHistory();
      setReportRecord(finalizedRecord);
      setHistoryRecords(updatedHistory);
      onNotify(`Finalized report saved (v${nextVersion}) and archived to 12-month Report History.`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save finalized report.';
      setStorageError(msg);
    } finally {
      setIsSavingFinal(false);
    }
  };

  // Save edited version of a reopened historical report (preserves old version in history)
  const handleSaveReopenedAsNewVersion = async () => {
    if (!reopenedHistory || !reopenedEditorText.trim()) return;
    setIsSavingReopenedVersion(true);
    setStorageError(null);

    try {
      const now = new Date();
      const nowIso = now.toISOString();
      const sameReportHistory = historyRecords.filter(
        (h) => h.reportId === reopenedHistory.reportId
      );
      const maxVersion = sameReportHistory.reduce(
        (max, h) => Math.max(max, h.reportVersion),
        reopenedHistory.reportVersion
      );
      const nextVersion = maxVersion + 1;

      const newHistoryRecord: ReportHistoryRecord = {
        historyId: `hist_${reopenedHistory.reportId}_v${nextVersion}_${now.getTime()}`,
        reportId: reopenedHistory.reportId,
        date: reopenedHistory.date,
        regionFilter: reopenedHistory.regionFilter,
        projectFilter: reopenedHistory.projectFilter,
        reportVersion: nextVersion,
        sourceMode: reopenedHistory.sourceMode,
        originalReport: reopenedHistory.originalReport,
        enhancedReport: reopenedHistory.enhancedReport,
        finalizedReport: reopenedEditorText,
        sourceUpdatesSnapshot: reopenedHistory.sourceUpdatesSnapshot.map((u) => ({ ...u })),
        createdAt: reopenedHistory.createdAt,
        finalizedAt: nowIso,
        expiresAt: computeRetentionExpiry(now),
      };

      await dailyUpdatesDb.addReportHistory(newHistoryRecord);
      const updatedHistory = await dailyUpdatesDb.getAllReportHistory();
      setHistoryRecords(updatedHistory);
      setReopenedHistory(newHistoryRecord);
      onNotify(`Saved revised historical report as v${nextVersion} (previous version preserved).`);
    } catch (err: unknown) {
      setStorageError(err instanceof Error ? err.message : 'Failed to save revised historical report.');
    } finally {
      setIsSavingReopenedVersion(false);
    }
  };

  // Export handlers (require regeneration first if current generated report is outdated)
  const handleExportCurrentDocx = () => {
    if (!editorText.trim() || hasNewerSourceNotes) return;
    const filename = exportReportToDocx(editorText, {
      date,
      regionFilter,
      projectFilter,
      reportVersion: reportRecord?.reportVersion || undefined,
      sourceMode: activeSourceMode,
      finalizedAt: reportRecord?.finalizedAt,
    });
    onNotify(`Exported report: ${filename}`);
  };

  const handleExportCurrentPdf = () => {
    if (!editorText.trim() || hasNewerSourceNotes) return;
    const filename = exportReportToPdf(editorText, {
      date,
      regionFilter,
      projectFilter,
      reportVersion: reportRecord?.reportVersion || undefined,
      sourceMode: activeSourceMode,
      finalizedAt: reportRecord?.finalizedAt,
    });
    onNotify(`Exported PDF report: ${filename}`);
  };

  const handleExportHistoryDocx = (rec: ReportHistoryRecord, contentOverride?: string) => {
    const filename = exportReportToDocx(contentOverride ?? rec.finalizedReport, {
      date: rec.date,
      regionFilter: rec.regionFilter,
      projectFilter: rec.projectFilter,
      reportVersion: rec.reportVersion,
      sourceMode: rec.sourceMode,
      finalizedAt: rec.finalizedAt,
    });
    onNotify(`Exported historical report: ${filename}`);
  };

  const handleExportHistoryPdf = (rec: ReportHistoryRecord, contentOverride?: string) => {
    const filename = exportReportToPdf(contentOverride ?? rec.finalizedReport, {
      date: rec.date,
      regionFilter: rec.regionFilter,
      projectFilter: rec.projectFilter,
      reportVersion: rec.reportVersion,
      sourceMode: rec.sourceMode,
      finalizedAt: rec.finalizedAt,
    });
    onNotify(`Exported historical PDF report: ${filename}`);
  };

  const handleBackupUpdates = async (format: 'json' | 'csv', scope: 'today' | 'all') => {
    try {
      const source =
        scope === 'today'
          ? await dailyUpdatesDb.getDailyUpdatesByDate(date)
          : await dailyUpdatesDb.getAllDailyUpdates();
      const nonEmpty = source.filter((u) => u.originalNote.trim().length > 0);
      if (nonEmpty.length === 0) {
        onNotify('No saved daily updates available to back up.');
        return;
      }
      const label = scope === 'today' ? date : `All_${date}`;
      const filename =
        format === 'json'
          ? exportDailyUpdatesBackupJson(
              nonEmpty,
              label,
              scope === 'today' ? `Daily Updates (${date})` : 'All Saved Daily Updates'
            )
          : exportDailyUpdatesBackupCsv(nonEmpty, label);
      onNotify(`Backup exported (${nonEmpty.length} original notes): ${filename}`);
    } catch (err: unknown) {
      setStorageError(err instanceof Error ? err.message : 'Failed to export daily updates backup.');
    }
  };

  const previousDayHistoryCount = useMemo(
    () => historyRecords.filter((h) => h.date < date).length,
    [historyRecords, date]
  );

  const handleConfirmClearPreviousDayReports = async () => {
    setIsClearingPrevReports(true);
    setStorageError(null);

    try {
      const { deletedHistoryCount } = await dailyUpdatesDb.clearPreviousDayReports(date);
      const refreshedHistory = await dailyUpdatesDb.getAllReportHistory();
      setHistoryRecords(refreshedHistory);
      if (reopenedHistory && reopenedHistory.date < date) {
        setReopenedHistory(null);
      }
      setIsClearPrevDialogOpen(false);

      if (deletedHistoryCount > 0) {
        onNotify(
          `Cleared ${deletedHistoryCount} previous-day historical report${deletedHistoryCount === 1 ? '' : 's'}. Today's report and all original resource updates were preserved.`
        );
      } else {
        onNotify('No previous-day historical reports found to clear.');
      }
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to clear previous day reports from IndexedDB.';
      setStorageError(msg);
      setIsClearPrevDialogOpen(false);
    } finally {
      setIsClearingPrevReports(false);
    }
  };

  const filteredHistory = useMemo(() => {
    const q = normalize(historySearch);
    if (!q) return historyRecords;
    return historyRecords.filter(
      (h) =>
        normalize(h.date).includes(q) ||
        normalize(h.regionFilter).includes(q) ||
        normalize(h.projectFilter).includes(q) ||
        normalize(h.finalizedReport).includes(q)
    );
  }, [historyRecords, historySearch]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-3 sm:p-5">
      <div className="bg-white border border-[#E5E7EB] rounded-2xl shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Top Modal Header */}
        <div className="px-5 py-3.5 border-b border-[#E5E7EB] bg-[#FAFAFA] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#1C1C1C] text-[#FFCC00] flex items-center justify-center shrink-0">
              <FileText className="w-4.5 h-4.5" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-[#111827] tracking-tight">
                Daily Updates &amp; Report Generator
              </h2>
              <p className="text-[11px] font-mono text-[#6B7280]">
                {formatDisplayDate(date)} ({date}) · Scope: {regionLabel} · {projectLabel}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Tab Switcher: Report Editor | Report History (12 Months) */}
            <div className="flex items-center bg-[#F3F4F6] border border-[#E5E7EB] rounded-lg p-0.5">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('editor');
                  setReopenedHistory(null);
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                  activeTab === 'editor'
                    ? 'bg-white text-[#111827] shadow-xs font-bold'
                    : 'text-[#6B7280] hover:text-[#111827]'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Today&apos;s Report</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('history')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                  activeTab === 'history'
                    ? 'bg-white text-[#111827] shadow-xs font-bold'
                    : 'text-[#6B7280] hover:text-[#111827]'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                <span>Report History</span>
                <span className="text-[10px] font-mono bg-[#FEF9C3] text-[#854D0E] border border-[#FFCD11]/60 px-1.5 py-0.2 rounded-full">
                  {historyRecords.length}
                </span>
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-[#F3F4F6] hover:bg-[#E5E7EB] text-[#4B5563] hover:text-[#111827] transition-colors cursor-pointer"
              aria-label="Close Daily Updates Report Generator"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Storage Error Banner */}
        {storageError && (
          <div className="mx-5 mt-3 p-3 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2.5 text-xs text-red-800 shrink-0">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <div className="flex-1">
              <span className="font-bold block">Local Storage Error</span>
              <p className="mt-0.5">{storageError}</p>
            </div>
            <button
              type="button"
              onClick={loadWorkspaceData}
              className="px-2.5 py-1 bg-white border border-red-300 text-red-700 rounded-lg font-semibold hover:bg-red-50 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {/* Main Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-4">
          {isLoading ? (
            <div className="py-16 text-center">
              <RefreshCw className="w-6 h-6 animate-spin text-[#FFCC00] mx-auto mb-2" />
              <p className="text-xs font-mono text-[#6B7280]">Loading saved updates from IndexedDB...</p>
            </div>
          ) : activeTab === 'editor' ? (
            /* ============================================================ */
            /* TAB 1: TODAY'S REPORT GENERATOR & EDITOR                     */
            /* ============================================================ */
            <>
              {/* Scope Summary Strip */}
              <div className="bg-[#F9FAFB] border border-[#E5E7EB] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span className="font-mono font-bold text-[#111827] bg-white border border-[#E5E7EB] px-2.5 py-1 rounded-lg">
                    Date: {date}
                  </span>
                  <span className="font-mono font-semibold text-[#374151] bg-[#FEF9C3]/70 border border-[#FFCD11] px-2.5 py-1 rounded-lg">
                    Region: {regionLabel}
                  </span>
                  <span className="font-mono font-semibold text-[#374151] bg-white border border-[#E5E7EB] px-2.5 py-1 rounded-lg">
                    Project: {projectLabel}
                  </span>
                  <span className="text-[#6B7280] font-mono text-[11px]">
                    {matchingUpdates.length} update{matchingUpdates.length === 1 ? '' : 's'} ·{' '}
                    {groupedMatchingUpdates.length} project{groupedMatchingUpdates.length === 1 ? '' : 's'}
                  </span>
                </div>

                {/* Daily Updates Backup Controls (Section 12) */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleBackupUpdates('json', 'all')}
                    className="px-2.5 py-1.5 bg-white hover:bg-[#F3F4F6] border border-[#D1D5DB] rounded-lg text-[11px] font-semibold text-[#374151] flex items-center gap-1.5 transition-colors cursor-pointer"
                    title="Export original resource-level Daily Updates backup as JSON"
                  >
                    <Database className="w-3.5 h-3.5 text-[#4B5563]" />
                    <span>Export Daily Updates Backup (JSON)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBackupUpdates('csv', 'all')}
                    className="px-2.5 py-1.5 bg-white hover:bg-[#F3F4F6] border border-[#D1D5DB] rounded-lg text-[11px] font-semibold text-[#374151] flex items-center gap-1 transition-colors cursor-pointer"
                    title="Export original resource-level Daily Updates backup as CSV"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-[#4B5563]" />
                    <span>CSV</span>
                  </button>
                </div>
              </div>

              {matchingUpdates.length === 0 ? (
                /* Empty State (Section 7) */
                <div className="bg-white border border-[#E5E7EB] rounded-xl p-10 text-center flex flex-col items-center my-2">
                  <div className="w-12 h-12 rounded-full bg-[#F5F6F7] border border-[#E5E7EB] flex items-center justify-center mb-3">
                    <FolderKanban className="w-5 h-5 text-[#6B7280]" />
                  </div>
                  <h3 className="text-sm font-bold text-[#111827]">
                    No Matching Daily Updates Found for {date}
                  </h3>
                  <p className="text-xs text-[#6B7280] mt-1.5 max-w-md leading-relaxed">
                    There are no non-empty saved updates matching{' '}
                    <strong>{regionLabel}</strong> and <strong>{projectLabel}</strong> for today.
                    Collect updates during standup in the Live Standup Facilitator, or switch Dashboard
                    region/project filters.
                  </p>
                  {reportRecord && hasNewerSourceNotes && (
                    <div className="mt-4 max-w-lg p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 text-left flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <span>
                        A previously generated report for today is now outdated because all matching
                        daily updates were cleared. Add new updates to regenerate, or view previously
                        finalized versions in <strong>Report History</strong>.
                      </span>
                    </div>
                  )}
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                    {onOpenStandupFacilitator && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenStandupFacilitator();
                        }}
                        className="px-4 py-2 bg-[#FFCD11] hover:bg-[#F2C200] text-[#1C1C1C] font-bold text-xs rounded-lg flex items-center gap-1.5 shadow-xs cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 fill-[#1C1C1C]" />
                        <span>Open Standup Facilitator</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveTab('history')}
                      className="px-4 py-2 bg-white hover:bg-[#F9FAFB] border border-[#D1D5DB] text-[#374151] font-semibold text-xs rounded-lg flex items-center gap-1.5 cursor-pointer"
                    >
                      <History className="w-3.5 h-3.5" />
                      <span>Browse Report History ({historyRecords.length})</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {/* Outdated report warning (requires regeneration before exporting updated report) */}
                  {hasNewerSourceNotes && (
                    <div
                      className="p-3.5 bg-amber-50 border border-amber-300 rounded-xl flex items-start justify-between gap-3 text-xs text-amber-950"
                      role="alert"
                    >
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-bold text-amber-900">
                            Report Potentially Outdated — Regeneration Required
                          </p>
                          <p className="mt-0.5 leading-relaxed text-amber-900/90">
                            {reportRecord?.outdatedReason ||
                              'Daily updates for today were cleared or modified after this report was generated.'}{' '}
                            Click <strong>Original Report</strong> or{' '}
                            <strong>AI Enhance Report</strong> to regenerate before exporting an
                            updated report. Previously finalized reports in Report History remain
                            unchanged.
                          </p>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Two Separate Generation Buttons (Section 8) */}
                  <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-[#E5E7EB] rounded-xl p-3.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                      {/* Button 1: Original Report */}
                      <button
                        type="button"
                        onClick={handleClickOriginalReport}
                        disabled={isEnhancing}
                        className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer border ${
                          activeSourceMode === 'original'
                            ? 'bg-[#1C1C1C] text-[#FFCC00] border-[#1C1C1C] shadow-xs'
                            : 'bg-white text-[#1F2937] border-[#D1D5DB] hover:bg-[#F9FAFB]'
                        } disabled:opacity-50`}
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>Original Report</span>
                      </button>

                      {/* Button 2: AI Enhance Report */}
                      <button
                        type="button"
                        onClick={handleClickAiEnhance}
                        disabled={isEnhancing}
                        className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer border ${
                          activeSourceMode === 'enhanced'
                            ? 'bg-[#FFCD11] text-[#1C1C1C] border-[#EAB308] shadow-xs'
                            : 'bg-[#FEF9C3] text-[#1C1C1C] border-[#FFCD11] hover:bg-[#FFCD11]'
                        } disabled:opacity-60`}
                      >
                        {isEnhancing ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                        <span>{isEnhancing ? 'Enhancing with AI...' : 'AI Enhance Report'}</span>
                      </button>
                    </div>

                    {/* Clear Status Distinction Indicators (Section 9) */}
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                      <span
                        className={`px-2 py-0.5 rounded-md border font-semibold ${
                          activeSourceMode === 'enhanced'
                            ? 'bg-amber-50 text-amber-900 border-amber-300'
                            : 'bg-gray-100 text-gray-800 border-gray-200'
                        }`}
                      >
                        Base: {activeSourceMode === 'enhanced' ? 'AI-Enhanced' : 'Original'}
                      </span>
                      {hasNewerSourceNotes && (
                        <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300 font-bold flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" />
                          <span>Outdated</span>
                        </span>
                      )}
                      {hasManualEdits && (
                        <span className="px-2 py-0.5 rounded-md bg-blue-50 text-blue-800 border border-blue-200 font-semibold">
                          Manually Edited
                        </span>
                      )}
                      {reportRecord?.finalizedAt && reportRecord.reportVersion > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" />
                          <span>Finalized v{reportRecord.reportVersion}</span>
                        </span>
                      )}
                    </div>
                  </div>

                  {/* AI Error Alert */}
                  {aiError && (
                    <div className="p-3 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2.5 text-xs text-red-800">
                      <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <div className="flex-1">
                        <span className="font-bold block">AI Enhancement Unavailable</span>
                        <p className="mt-0.5">{aiError}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setAiError(null)}
                        className="text-red-500 hover:text-red-800 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}

                  {/* Overwrite Protection Confirmation Dialog (Section 10) */}
                  {pendingRegenAction && (
                    <div
                      className="p-4 bg-amber-50 border-2 border-[#FFCD11] rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      role="alertdialog"
                      aria-label="Confirm report regeneration"
                    >
                      <div className="flex items-start gap-2.5 text-xs text-[#1F2937]">
                        <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-bold text-[#111827]">
                            Overwrite current manual edits?
                          </p>
                          <p className="text-[#4B5563] mt-0.5 leading-relaxed">
                            Regenerating the{' '}
                            <strong>
                              {pendingRegenAction === 'enhanced'
                                ? 'AI-Enhanced Report'
                                : 'Original Report'}
                            </strong>{' '}
                            will replace the manually edited content currently in the editor. Your
                            original resource notes and any previously finalized report versions in
                            Report History remain untouched.
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                        <button
                          type="button"
                          onClick={() => setPendingRegenAction(null)}
                          className="px-3 py-1.5 bg-white border border-[#D1D5DB] hover:bg-[#F9FAFB] text-[#374151] text-xs font-semibold rounded-lg cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={handleConfirmRegenerate}
                          className="px-3.5 py-1.5 bg-[#1C1C1C] hover:bg-neutral-800 text-[#FFCC00] text-xs font-bold rounded-lg cursor-pointer"
                        >
                          Confirm &amp; Regenerate
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Editable Report Textarea (Section 9) */}
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <label
                        htmlFor="daily-report-editor-textarea"
                        className="font-mono uppercase tracking-wider text-[11px] font-bold text-[#4B5563]"
                      >
                        Editable Daily Standup Report
                      </label>
                      <span className="text-[11px] text-[#6B7280]">
                        Edits here never alter original resource notes.
                      </span>
                    </div>
                    <textarea
                      id="daily-report-editor-textarea"
                      value={editorText}
                      onChange={(e) => handleEditorChange(e.target.value)}
                      rows={14}
                      spellCheck={true}
                      className="w-full p-4 bg-white border border-[#D1D5DB] focus:border-[#FFCD11] focus:ring-2 focus:ring-[#FFCD11]/40 rounded-xl text-xs sm:text-[13px] leading-relaxed font-mono text-[#1F2937] outline-none resize-y whitespace-pre-wrap"
                      placeholder="Generated report content will appear here..."
                    />
                  </div>

                  {/* Collapsible Original Source Notes Inspector (Preserved Separately) */}
                  <div className="border border-[#E5E7EB] rounded-xl overflow-hidden bg-[#FAFAFA]">
                    <button
                      type="button"
                      onClick={() => setShowOriginalNotesPanel((prev) => !prev)}
                      className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-semibold text-[#374151] hover:bg-[#F3F4F6] transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <Eye className="w-3.5 h-3.5 text-[#6B7280]" />
                        <span>
                          View Preserved Original Resource Notes ({matchingUpdates.length} saved
                          entries)
                        </span>
                      </span>
                      {showOriginalNotesPanel ? (
                        <ChevronUp className="w-4 h-4 text-[#6B7280]" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-[#6B7280]" />
                      )}
                    </button>
                    {showOriginalNotesPanel && (
                      <div className="p-4 border-t border-[#E5E7EB] bg-white flex flex-col gap-3 max-h-60 overflow-y-auto">
                        {groupedMatchingUpdates.map((group) => (
                          <div key={group.projectTag} className="flex flex-col gap-1.5">
                            <div className="text-xs font-bold text-[#1C1C1C] bg-[#F3F4F6] px-2.5 py-1 rounded-md">
                              {group.projectTag}
                            </div>
                            {group.entries.map((entry) => (
                              <div
                                key={entry.updateId}
                                className="pl-3 border-l-2 border-[#FFCD11] py-1 text-xs"
                              >
                                <p className="text-[#374151] whitespace-pre-wrap">
                                  <span className="font-semibold text-[#111827]">
                                    {entry.resourceName}:
                                  </span>{' '}
                                  {entry.originalNote}
                                </p>
                              </div>
                            ))}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Browser-Local Storage Notice (Section 14) */}
              <div className="bg-[#FFFBEB] border border-[#FEF3C7] rounded-xl p-3 flex items-start gap-2.5 text-[11px] text-[#92400E]">
                <Info className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <strong>Browser-Local Storage (IndexedDB):</strong> Daily updates and 12-month
                  report history are stored locally in this browser profile only. Other managers or
                  devices cannot automatically view them, and clearing browser site data permanently
                  deletes stored records. Use <strong>Export Daily Updates Backup</strong> regularly
                  to preserve or share original notes.
                </div>
              </div>
            </>
          ) : reopenedHistory ? (
            /* ============================================================ */
            /* TAB 2B: REOPENED HISTORICAL REPORT VIEWER & EDITOR           */
            /* ============================================================ */
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-[#F9FAFB] border border-[#E5E7EB] rounded-xl px-4 py-3">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setReopenedHistory(null)}
                    className="px-2.5 py-1.5 bg-white border border-[#D1D5DB] hover:bg-[#F3F4F6] text-xs font-semibold text-[#374151] rounded-lg flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back to History</span>
                  </button>
                  <div>
                    <div className="text-xs font-bold text-[#111827] flex items-center gap-2">
                      <span>
                        {reopenedHistory.date} · {reopenedHistory.regionFilter} ·{' '}
                        {reopenedHistory.projectFilter}
                      </span>
                      <span className="text-[10px] font-mono bg-[#FEF9C3] text-[#854D0E] border border-[#FFCD11] px-1.5 py-0.2 rounded">
                        v{reopenedHistory.reportVersion}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-[#6B7280]">
                      Finalized {new Date(reopenedHistory.finalizedAt).toLocaleString()} · Retained
                      until {reopenedHistory.expiresAt.slice(0, 10)}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleExportHistoryDocx(reopenedHistory, reopenedEditorText)}
                    className="px-3 py-1.5 bg-[#1C1C1C] hover:bg-neutral-800 text-[#FFCC00] text-xs font-bold rounded-lg flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export DOCX</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportHistoryPdf(reopenedHistory, reopenedEditorText)}
                    className="px-3 py-1.5 bg-white border border-[#D1D5DB] hover:bg-[#F9FAFB] text-[#374151] text-xs font-semibold rounded-lg flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export PDF</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label className="font-mono uppercase tracking-wider text-[11px] font-bold text-[#4B5563]">
                    Finalized Historical Report Content
                  </label>
                  <span className="text-[11px] text-[#6B7280]">
                    Editing and saving creates a new version while preserving v
                    {reopenedHistory.reportVersion}.
                  </span>
                </div>
                <textarea
                  value={reopenedEditorText}
                  onChange={(e) => setReopenedEditorText(e.target.value)}
                  rows={13}
                  className="w-full p-4 bg-white border border-[#D1D5DB] focus:border-[#FFCD11] focus:ring-2 focus:ring-[#FFCD11]/40 rounded-xl text-xs sm:text-[13px] leading-relaxed font-mono text-[#1F2937] outline-none resize-y whitespace-pre-wrap"
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowReopenedSourceNotes((prev) => !prev)}
                  className="text-xs font-semibold text-[#4B5563] hover:text-[#111827] flex items-center gap-1.5 cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>
                    {showReopenedSourceNotes ? 'Hide' : 'View'} Preserved Source Updates (
                    {reopenedHistory.sourceUpdatesSnapshot.length})
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleSaveReopenedAsNewVersion}
                  disabled={
                    isSavingReopenedVersion ||
                    reopenedEditorText.trim() === reopenedHistory.finalizedReport.trim()
                  }
                  className="px-4 py-2 bg-[#FFCD11] hover:bg-[#F2C200] disabled:opacity-40 text-[#1C1C1C] font-bold text-xs rounded-lg flex items-center gap-1.5 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>
                    {isSavingReopenedVersion ? 'Saving...' : 'Save Revision as New Version'}
                  </span>
                </button>
              </div>

              {showReopenedSourceNotes && (
                <div className="p-4 border border-[#E5E7EB] rounded-xl bg-[#FAFAFA] flex flex-col gap-3 max-h-56 overflow-y-auto text-xs">
                  {reopenedHistory.sourceUpdatesSnapshot.length === 0 ? (
                    <p className="text-[#6B7280] italic">No source update snapshot recorded.</p>
                  ) : (
                    groupUpdatesByProject(
                      reopenedHistory.sourceUpdatesSnapshot,
                      orderingOptions
                    ).map((group) => (
                      <div key={group.projectTag} className="flex flex-col gap-1.5">
                        <div className="font-bold text-[#111827] bg-[#F3F4F6] px-2.5 py-1 rounded-md flex items-center justify-between">
                          <span>{group.projectTag}</span>
                          <span className="text-[10px] font-mono text-[#6B7280]">
                            {reopenedHistory.date}
                          </span>
                        </div>
                        {group.entries.map((entry) => (
                          <div
                            key={entry.updateId}
                            className="bg-white border border-[#E5E7EB] p-2.5 rounded-lg"
                          >
                            <p className="text-[#374151] whitespace-pre-wrap">
                              <span className="font-semibold text-[#111827]">
                                {entry.resourceName}:
                              </span>{' '}
                              {entry.originalNote}
                            </p>
                          </div>
                        ))}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          ) : (
            /* ============================================================ */
            /* TAB 2A: 12-MONTH REPORT HISTORY LIST & BACKUP CENTER         */
            /* ============================================================ */
            <div className="flex flex-col gap-4">
              {/* Top Search & Backup Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 bg-[#F9FAFB] border border-[#E5E7EB] p-3.5 rounded-xl">
                <div className="relative flex-1 min-w-[220px] max-w-md">
                  <Search className="w-3.5 h-3.5 text-[#9CA3AF] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="Filter history by date, region, project, or text..."
                    className="w-full h-8 pl-8 pr-3 bg-white border border-[#D1D5DB] rounded-lg text-xs text-[#1F2937] focus:border-[#FFCD11] focus:ring-1 focus:ring-[#FFCD11] outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-mono text-[#6B7280]">
                    12-Month Retention · {allSavedUpdatesCount} saved notes
                  </span>
                  <button
                    type="button"
                    onClick={() => handleBackupUpdates('json', 'all')}
                    className="px-3 py-1.5 bg-white hover:bg-[#F3F4F6] border border-[#D1D5DB] rounded-lg text-xs font-semibold text-[#374151] flex items-center gap-1.5 cursor-pointer"
                  >
                    <Database className="w-3.5 h-3.5" />
                    <span>Backup All Notes (JSON)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBackupUpdates('csv', 'all')}
                    className="px-3 py-1.5 bg-white hover:bg-[#F3F4F6] border border-[#D1D5DB] rounded-lg text-xs font-semibold text-[#374151] flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Backup (CSV)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsClearPrevDialogOpen(true)}
                    disabled={isClearingPrevReports || previousDayHistoryCount === 0}
                    className="px-3 py-1.5 bg-red-50 hover:bg-red-100 disabled:opacity-45 disabled:cursor-not-allowed border border-red-200 rounded-lg text-xs font-semibold text-red-700 flex items-center gap-1.5 transition-colors cursor-pointer"
                    title={
                      previousDayHistoryCount > 0
                        ? `Delete ${previousDayHistoryCount} historical generated report(s) from previous dates`
                        : 'No previous-day historical reports to clear'
                    }
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Clear Previous Day Reports</span>
                  </button>
                </div>
              </div>

              {/* Confirmation Dialog for Clear Previous Day Reports */}
              {isClearPrevDialogOpen && (
                <div
                  className="p-4 bg-red-50 border-2 border-red-300 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  role="alertdialog"
                  aria-labelledby="clear-prev-reports-title"
                >
                  <div className="flex items-start gap-2.5 text-xs text-red-950">
                    <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                    <div>
                      <p id="clear-prev-reports-title" className="font-bold text-red-900 text-sm">
                        Clear Previous Day Reports?
                      </p>
                      <p className="text-red-800 mt-0.5 leading-relaxed">
                        This action will permanently delete all historical generated reports from
                        previous dates. Today&apos;s report and original resource updates will
                        remain unchanged.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                    <button
                      type="button"
                      onClick={() => setIsClearPrevDialogOpen(false)}
                      disabled={isClearingPrevReports}
                      className="px-3 py-1.5 bg-white border border-[#D1D5DB] hover:bg-[#F9FAFB] text-[#374151] text-xs font-semibold rounded-lg cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleConfirmClearPreviousDayReports()}
                      disabled={isClearingPrevReports}
                      className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold rounded-lg flex items-center gap-1.5 cursor-pointer"
                    >
                      {isClearingPrevReports ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {isClearingPrevReports ? 'Clearing...' : 'Clear Previous Day Reports'}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              {/* History List (Zero fake/sample records) */}
              {filteredHistory.length === 0 ? (
                <div className="bg-white border border-[#E5E7EB] rounded-xl p-10 text-center flex flex-col items-center">
                  <div className="w-11 h-11 rounded-full bg-[#F5F6F7] border border-[#E5E7EB] flex items-center justify-center mb-3">
                    <History className="w-5 h-5 text-[#6B7280]" />
                  </div>
                  <h3 className="text-sm font-bold text-[#111827]">
                    {historyRecords.length === 0
                      ? 'No Finalized Reports Yet'
                      : 'No Historical Reports Match Your Search'}
                  </h3>
                  <p className="text-xs text-[#6B7280] mt-1.5 max-w-md leading-relaxed">
                    {historyRecords.length === 0
                      ? 'Finalized reports are automatically archived here for 12 months when you click "Save Finalized Report" in the Report Editor.'
                      : 'Try clearing your search term to see all retained historical reports.'}
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {filteredHistory.map((rec) => (
                    <div
                      key={rec.historyId}
                      className="bg-white border border-[#E5E7EB] hover:border-[#D1D5DB] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-all"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-mono font-bold text-[#111827]">
                            {rec.date}
                          </span>
                          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-[#FEF9C3] text-[#854D0E] border border-[#FFCD11]">
                            v{rec.reportVersion}
                          </span>
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#F3F4F6] text-[#374151]">
                            {rec.regionFilter}
                          </span>
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#F3F4F6] text-[#374151]">
                            {rec.projectFilter}
                          </span>
                          <span
                            className={`text-[10px] font-mono px-2 py-0.5 rounded border ${
                              rec.sourceMode === 'enhanced'
                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                : 'bg-gray-50 text-gray-700 border-gray-200'
                            }`}
                          >
                            {rec.sourceMode === 'enhanced' ? 'AI Enhanced' : 'Original'}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#6B7280] font-mono mt-1.5 flex items-center gap-2">
                          <Clock className="w-3 h-3" />
                          <span>Finalized: {new Date(rec.finalizedAt).toLocaleString()}</span>
                          <span>·</span>
                          <span>{rec.sourceUpdatesSnapshot.length} source notes</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                        <button
                          type="button"
                          onClick={() => {
                            setReopenedHistory(rec);
                            setReopenedEditorText(rec.finalizedReport);
                            setShowReopenedSourceNotes(false);
                          }}
                          className="px-3 py-1.5 bg-[#FFCD11] hover:bg-[#F2C200] text-[#1C1C1C] text-xs font-bold rounded-lg cursor-pointer"
                        >
                          Reopen
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExportHistoryDocx(rec)}
                          className="px-2.5 py-1.5 bg-white border border-[#D1D5DB] hover:bg-[#F9FAFB] text-[#374151] text-xs font-semibold rounded-lg flex items-center gap-1 cursor-pointer"
                          title="Export historical report as DOCX"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>DOCX</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExportHistoryPdf(rec)}
                          className="px-2.5 py-1.5 bg-white border border-[#D1D5DB] hover:bg-[#F9FAFB] text-[#374151] text-xs font-semibold rounded-lg flex items-center gap-1 cursor-pointer"
                          title="Export historical report as PDF"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>PDF</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Browser-Local Storage Notice (Section 14) */}
              <div className="bg-[#FFFBEB] border border-[#FEF3C7] rounded-xl p-3 flex items-start gap-2.5 text-[11px] text-[#92400E]">
                <Info className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <strong>12-Month Browser-Local Retention:</strong> Historical reports are retained
                  in browser IndexedDB for 12 months from finalization and expired records are
                  removed automatically. Because browser-local data is not shared across devices or
                  managers and can be lost if site data is cleared, export backups regularly.
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Bottom Sticky Footer Action Bar (Editor Tab) */}
        {activeTab === 'editor' && !isLoading && matchingUpdates.length > 0 && (
          <div className="px-5 py-3.5 border-t border-[#E5E7EB] bg-[#FAFAFA] flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportCurrentDocx}
                disabled={!editorText.trim() || hasNewerSourceNotes}
                title={
                  hasNewerSourceNotes
                    ? 'Regenerate report with latest daily updates before exporting'
                    : 'Export report as Word document (.docx)'
                }
                className="px-3.5 py-2 bg-[#1C1C1C] hover:bg-neutral-800 disabled:opacity-40 disabled:cursor-not-allowed text-[#FFCC00] text-xs font-bold rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export Report (DOCX)</span>
              </button>
              <button
                type="button"
                onClick={handleExportCurrentPdf}
                disabled={!editorText.trim() || hasNewerSourceNotes}
                title={
                  hasNewerSourceNotes
                    ? 'Regenerate report with latest daily updates before exporting'
                    : 'Export report as PDF document (.pdf)'
                }
                className="px-3 py-2 bg-white hover:bg-[#F3F4F6] border border-[#D1D5DB] disabled:opacity-40 disabled:cursor-not-allowed text-[#374151] text-xs font-semibold rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export PDF</span>
              </button>
              {hasNewerSourceNotes && (
                <span className="text-[11px] font-mono text-amber-800">
                  Regenerate required before export
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 bg-white hover:bg-[#F3F4F6] border border-[#D1D5DB] text-[#374151] text-xs font-semibold rounded-lg cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={handleSaveFinalizedReport}
                disabled={isSavingFinal || !editorText.trim()}
                className="px-4 py-2 bg-[#FFCD11] hover:bg-[#F2C200] disabled:opacity-50 text-[#1C1C1C] font-black text-xs uppercase tracking-wider rounded-lg flex items-center gap-1.5 shadow-xs transition-all cursor-pointer"
              >
                {isSavingFinal ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                <span>{isSavingFinal ? 'Saving...' : 'Save Finalized Report'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
