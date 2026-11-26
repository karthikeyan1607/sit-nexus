export interface DailyUpdateRecord {
  updateId: string; // Stable composite key: date::region::resourceId::projectTag
  date: string; // Local ISO YYYY-MM-DD
  resourceId: string; // Stable resource identifier (from Resource Master or email-scoped key)
  resourceName: string;
  resourceEmail?: string;
  region: string;
  projectTag: string;
  originalNote: string;
  createdAt: string;
  updatedAt: string;
}

export type ReportSourceMode = 'original' | 'enhanced';

export interface DailyReportRecord {
  reportId: string; // Stable scope key: date::regionFilter::projectFilter
  date: string; // YYYY-MM-DD
  regionFilter: string; // e.g., 'India', 'Europe', 'USA', 'All'
  projectFilter: string; // e.g., 'Admin Tool', 'All Projects'
  originalReport: string;
  enhancedReport: string | null;
  finalizedReport: string;
  activeSourceMode: ReportSourceMode;
  hasManualEdits: boolean;
  reportVersion: number;
  sourceUpdatesCount: number;
  includedProjects: string[];
  includedResources: string[];
  createdAt: string;
  updatedAt: string;
  finalizedAt: string | null;
  isOutdated?: boolean;
  outdatedReason?: string | null;
}

export interface ReportHistoryRecord {
  historyId: string; // Unique version snapshot ID
  reportId: string;
  date: string;
  regionFilter: string;
  projectFilter: string;
  reportVersion: number;
  sourceMode: ReportSourceMode;
  originalReport: string;
  enhancedReport: string | null;
  finalizedReport: string;
  sourceUpdatesSnapshot: DailyUpdateRecord[];
  createdAt: string;
  finalizedAt: string;
  expiresAt: string; // finalizedAt + 12 months
}

export interface GroupedProjectUpdates {
  projectTag: string;
  entries: {
    updateId: string;
    resourceId: string;
    resourceName: string;
    resourceEmail?: string;
    region: string;
    originalNote: string;
    updatedAt: string;
  }[];
}

export type SaveStatusState = 'idle' | 'saving' | 'saved' | 'cleared' | 'error';
