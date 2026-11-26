import { ResourceGroup, ResourceRecord, WorkItemStory } from '../types';
import {
  DailyReportRecord,
  DailyUpdateRecord,
  GroupedProjectUpdates,
} from '../types/dailyUpdates';
import { normalize } from './normalize';

export const PRIORITY_PROJECT_NAME = 'Admin Tool';
export const PRIORITY_ADMIN_TOOL_RESOURCE_NAME = 'Karthikeyan R';
const KNOWN_PRIORITY_RESOURCE_EMAILS = ['karthikeyan.r@cat.com', 'karthikeyanr1607@gmail.com'];
const DEFAULT_PRIORITY_RESOURCE_ID = 'res-in-01';

export interface ReportOrderingOptions {
  resourceMaster?: ResourceRecord[];
  priorityResourceIds?: string[];
  priorityResourceEmails?: string[];
}

export interface PriorityResourceIdentity {
  resourceIds: Set<string>;
  resourceEmails: Set<string>;
  hasExplicitMaster: boolean;
}

/**
 * Resolve stable Resource Master IDs and emails for Karthikeyan R.
 * Strictly uses exact Resource Master identity matching — never partial substring matching.
 */
export function resolvePriorityAdminToolIdentity(
  options?: ReportOrderingOptions
): PriorityResourceIdentity {
  const resourceIds = new Set<string>();
  const resourceEmails = new Set<string>();
  const hasExplicitMaster = Boolean(options?.resourceMaster && options.resourceMaster.length > 0);

  if (options?.resourceMaster) {
    for (const r of options.resourceMaster) {
      if (!r) continue;
      const normName = normalize(r.name);
      const normEmail = normalize(r.email);
      if (
        normName === 'karthikeyan r' ||
        (normEmail && KNOWN_PRIORITY_RESOURCE_EMAILS.includes(normEmail))
      ) {
        if (r.id) resourceIds.add(normalize(r.id));
        if (normEmail) resourceEmails.add(normEmail);
      }
    }
  }

  if (options?.priorityResourceIds) {
    for (const id of options.priorityResourceIds) {
      const norm = normalize(id);
      if (norm) resourceIds.add(norm);
    }
  }

  if (options?.priorityResourceEmails) {
    for (const email of options.priorityResourceEmails) {
      const norm = normalize(email);
      if (norm) resourceEmails.add(norm);
    }
  }

  return { resourceIds, resourceEmails, hasExplicitMaster };
}

export function isPriorityProjectTag(projectTag: string): boolean {
  return normalize(projectTag) === normalize(PRIORITY_PROJECT_NAME);
}

/**
 * Determine whether a report entry belongs to Karthikeyan R using stable Resource Master identity
 * (exact resourceId or exact resourceEmail from Resource Master, or exact full-name fallback
 * when no conflicting Resource Master record exists). Never matches partial names like "Karthikeyan S".
 */
export function isPriorityAdminToolResource(
  entry: {
    resourceId?: string;
    resourceName?: string;
    resourceEmail?: string;
  },
  identity: PriorityResourceIdentity
): boolean {
  const normId = normalize(entry.resourceId);
  const normEmail = normalize(entry.resourceEmail);
  const normName = normalize(entry.resourceName);

  // 1. Exact stable Resource Master ID match
  if (normId && identity.resourceIds.has(normId)) {
    return true;
  }

  // 2. Exact Resource Master email match (including email:-scoped fallback IDs)
  if (normEmail && identity.resourceEmails.has(normEmail)) {
    return true;
  }
  if (normId.startsWith('email:')) {
    const idEmail = normId.slice('email:'.length);
    if (identity.resourceEmails.has(idEmail) || KNOWN_PRIORITY_RESOURCE_EMAILS.includes(idEmail)) {
      return true;
    }
  }

  // 3. When Resource Master already matched an explicit identity, do NOT fall back to a different ID
  if (identity.hasExplicitMaster && identity.resourceIds.size > 0) {
    return false;
  }

  // 4. Fallback when Resource Master list is unavailable (e.g., server-side or historical snapshot):
  // exact known email, default Resource Master ID with exact full name, or exact full name match only
  if (normEmail && KNOWN_PRIORITY_RESOURCE_EMAILS.includes(normEmail)) {
    return true;
  }
  if (normId === DEFAULT_PRIORITY_RESOURCE_ID && normName === 'karthikeyan r') {
    return true;
  }
  return normName === 'karthikeyan r';
}

/**
 * Shared project comparator:
 * 1. "Admin Tool" ALWAYS appears first regardless of alphabetical order.
 * 2. All remaining projects follow in consistent case-insensitive alphabetical order.
 */
export function compareReportProjectTags(a: string, b: string): number {
  const aIsPriority = isPriorityProjectTag(a);
  const bIsPriority = isPriorityProjectTag(b);
  if (aIsPriority && !bIsPriority) return -1;
  if (!aIsPriority && bIsPriority) return 1;
  const ci = a.localeCompare(b, undefined, { sensitivity: 'base' });
  return ci !== 0 ? ci : a.localeCompare(b);
}

/**
 * Shared resource comparator within a project:
 * - Inside "Admin Tool", Karthikeyan R (matched by stable Resource Master identity) appears first.
 * - All other resources (and all resources in other projects) follow in consistent alphabetical order.
 */
export function compareReportEntries<
  T extends { resourceId?: string; resourceName: string; resourceEmail?: string }
>(projectTag: string, a: T, b: T, identity: PriorityResourceIdentity): number {
  if (isPriorityProjectTag(projectTag)) {
    const aIsPriority = isPriorityAdminToolResource(a, identity);
    const bIsPriority = isPriorityAdminToolResource(b, identity);
    if (aIsPriority && !bIsPriority) return -1;
    if (!aIsPriority && bIsPriority) return 1;
  }
  const nameCmp = a.resourceName.localeCompare(b.resourceName, undefined, {
    sensitivity: 'base',
  });
  if (nameCmp !== 0) return nameCmp;
  return (a.resourceId || '').localeCompare(b.resourceId || '');
}

/**
 * Single shared report ordering function used consistently across:
 * - Report preview
 * - Original Report
 * - AI Enhanced Report
 * - Report Editor
 * - Finalized reports
 * - PDF/DOCX exports
 * - Historical source rendering
 */
export function orderGroupedReportUpdates<
  TEntry extends { resourceId?: string; resourceName: string; resourceEmail?: string },
  TGroup extends { projectTag: string; entries: TEntry[] }
>(groups: TGroup[], options?: ReportOrderingOptions): TGroup[] {
  const identity = resolvePriorityAdminToolIdentity(options);

  return [...groups]
    .filter((g) => g && g.projectTag.trim().length > 0 && g.entries.length > 0)
    .sort((a, b) => compareReportProjectTags(a.projectTag, b.projectTag))
    .map((group) => ({
      ...group,
      entries: [...group.entries].sort((a, b) =>
        compareReportEntries(group.projectTag, a, b, identity)
      ),
    }));
}

/**
 * Returns local calendar date as YYYY-MM-DD (avoids UTC date-shift issues during regional standups).
 */
export function getTodayLocalDateString(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Format a YYYY-MM-DD date string for clean UI headers.
 */
export function formatDisplayDate(dateStr: string): string {
  if (!dateStr) return '';
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return dateStr;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return d.toLocaleDateString('en-US', {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/**
 * Resolve a stable resource identifier using Resource Master first, falling back
 * to normalized email or region-scoped identity — never raw display name alone.
 */
export function resolveResourceId(
  resource: Pick<ResourceGroup, 'name' | 'email' | 'region'>,
  resourceMaster: ResourceRecord[]
): string {
  const normEmail = normalize(resource.email);
  const normName = normalize(resource.name);

  if (normEmail) {
    const byEmail = resourceMaster.find((r) => normalize(r.email) === normEmail);
    if (byEmail?.id) return byEmail.id;
  }

  if (normName) {
    const byName = resourceMaster.find((r) => normalize(r.name) === normName);
    if (byName?.id) return byName.id;
  }

  if (normEmail) {
    return `email:${normEmail}`;
  }

  return `ado:${normalize(resource.region || 'unknown')}:${normName || 'unassigned'}`;
}

/**
 * Build deterministic composite key for a daily update record:
 * date + region + resourceId + projectTag
 */
export function buildUpdateId(
  date: string,
  region: string,
  resourceId: string,
  projectTag: string
): string {
  return `${date.trim()}::${normalize(region)}::${normalize(resourceId)}::${normalize(projectTag)}`;
}

/**
 * Build deterministic composite key for a scoped daily report record:
 * date + regionFilter + projectFilter
 */
export function buildReportId(
  date: string,
  regionFilter: string,
  projectFilter: string
): string {
  const normRegion = isAllRegionsFilter(regionFilter) ? 'all' : normalize(regionFilter);
  const normProject = isAllProjectsFilter(projectFilter) ? 'all_projects' : normalize(projectFilter);
  return `${date.trim()}::${normRegion}::${normProject}`;
}

export function isAllRegionsFilter(regionFilter: string): boolean {
  const n = normalize(regionFilter);
  return !n || n === 'all' || n === 'all regions';
}

export function isAllProjectsFilter(projectFilter: string): boolean {
  const n = normalize(projectFilter);
  return !n || n === 'all' || n === 'all projects';
}

function titleCaseIfLowercase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed !== trimmed.toLowerCase()) {
    return trimmed;
  }
  return trimmed
    .split(/\s+/)
    .map((word) => (word.length > 0 ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ');
}

/**
 * Dynamically identify distinct Azure DevOps project tags for a resource
 * strictly from their currently loaded stories.
 *
 * Reuses existing Azure DevOps tag delimiter parsing ([;,]) and avoids
 * hardcoding project names or inventing a project when stories have no tags.
 */
export function extractDistinctProjectTagsForResource(
  stories: WorkItemStory[],
  knownProjectNames: string[] = []
): string[] {
  const canonicalMap = new Map<string, string>();
  for (const name of knownProjectNames) {
    const trimmed = String(name || '').trim();
    const norm = normalize(trimmed);
    if (norm && !canonicalMap.has(norm)) {
      canonicalMap.set(norm, trimmed);
    }
  }

  const distinct = new Map<string, string>();

  const registerCandidate = (rawTag: unknown, allowGeneralFallback: boolean) => {
    const text = String(rawTag ?? '').trim();
    if (!text) return;
    const parts = text
      .split(/[;,]/)
      .map((p) => p.trim())
      .filter(Boolean);

    for (const part of parts) {
      const norm = normalize(part);
      if (!norm || norm === 'none' || norm === 'untagged' || norm === 'n/a') {
        continue;
      }
      if (!allowGeneralFallback && norm === 'general') {
        continue;
      }
      if (!distinct.has(norm)) {
        const display = canonicalMap.get(norm) || titleCaseIfLowercase(part);
        distinct.set(norm, display);
      }
    }
  };

  for (const story of stories || []) {
    if (!story) continue;
    const rawWithTags = story as WorkItemStory & { tags?: string[] | string };

    if (Array.isArray(rawWithTags.tags)) {
      if (rawWithTags.tags.length > 0) {
        // Real ADO tags present on the story
        for (const t of rawWithTags.tags) {
          registerCandidate(t, true);
        }
      } else {
        // Explicit empty tags array from normalizeAdoStory: only accept non-fallback tag/project
        registerCandidate(story.tag, false);
        registerCandidate(story.project, false);
      }
    } else if (typeof rawWithTags.tags === 'string' && rawWithTags.tags.trim().length > 0) {
      registerCandidate(rawWithTags.tags, true);
    } else {
      // Fallback to story.tag / story.project when tags array is absent
      if (story.tag && normalize(story.tag) !== 'general') {
        registerCandidate(story.tag, false);
      } else if (story.project && normalize(story.project) !== 'general') {
        registerCandidate(story.project, false);
      }
    }
  }

  const tags = Array.from(distinct.values()).sort((a, b) => a.localeCompare(b));
  // Automatically classify under General only when no valid project tags exist
  return tags.length > 0 ? tags : ['General'];
}

/**
 * Filter saved daily updates strictly by Dashboard scope (date, region, project)
 * and exclude empty notes, skipped resources, and duplicates.
 */
export function filterDailyUpdatesForScope(
  updates: DailyUpdateRecord[],
  scope: {
    date: string;
    regionFilter: string;
    projectFilter: string;
  },
  orderingOptions?: ReportOrderingOptions
): DailyUpdateRecord[] {
  const allRegions = isAllRegionsFilter(scope.regionFilter);
  const allProjects = isAllProjectsFilter(scope.projectFilter);
  const normRegionFilter = normalize(scope.regionFilter);
  const normProjectFilter = normalize(scope.projectFilter);

  const deduped = new Map<string, DailyUpdateRecord>();

  for (const u of updates || []) {
    if (!u) continue;
    if (u.date !== scope.date) continue;

    const noteText = String(u.originalNote ?? '').trim();
    if (!noteText) continue;

    if (!allRegions && normalize(u.region) !== normRegionFilter) {
      continue;
    }

    if (!allProjects && normalize(u.projectTag) !== normProjectFilter) {
      continue;
    }

    const existing = deduped.get(u.updateId);
    if (!existing || u.updatedAt >= existing.updatedAt) {
      deduped.set(u.updateId, {
        ...u,
        originalNote: u.originalNote.trim(),
      });
    }
  }

  const identity = resolvePriorityAdminToolIdentity(orderingOptions);

  return Array.from(deduped.values()).sort((a, b) => {
    const projCmp = compareReportProjectTags(a.projectTag, b.projectTag);
    if (projCmp !== 0) return projCmp;
    return compareReportEntries(a.projectTag, a, b, identity);
  });
}

/**
 * Group non-empty filtered updates by project tag, excluding empty projects,
 * and apply the single shared priority ordering function.
 */
export function groupUpdatesByProject(
  updates: DailyUpdateRecord[],
  orderingOptions?: ReportOrderingOptions
): GroupedProjectUpdates[] {
  const projectMap = new Map<string, GroupedProjectUpdates>();

  for (const u of updates) {
    const trimmedNote = String(u.originalNote ?? '').trim();
    if (!trimmedNote) continue;

    const normProj = normalize(u.projectTag);
    if (!normProj) continue;

    let group = projectMap.get(normProj);
    if (!group) {
      group = {
        projectTag: u.projectTag.trim(),
        entries: [],
      };
      projectMap.set(normProj, group);
    }

    // Prevent duplicate entries for the same resource inside the same project
    const existingIdx = group.entries.findIndex((e) => e.updateId === u.updateId);
    const entry = {
      updateId: u.updateId,
      resourceId: u.resourceId,
      resourceName: u.resourceName,
      resourceEmail: u.resourceEmail || '',
      region: u.region,
      originalNote: trimmedNote,
      updatedAt: u.updatedAt,
    };

    if (existingIdx >= 0) {
      group.entries[existingIdx] = entry;
    } else {
      group.entries.push(entry);
    }
  }

  return orderGroupedReportUpdates(Array.from(projectMap.values()), orderingOptions);
}

/**
 * Shared plain-text report renderer used for both Original Report and AI Enhanced Report.
 * Guarantees consistent header metadata, priority project/resource ordering,
 * zero "PROJECT:" prefixes, and zero "(Region)" suffixes.
 */
export function formatStructuredStandupReport<
  TEntry extends {
    resourceId?: string;
    resourceName: string;
    resourceEmail?: string;
    text: string;
  }
>(
  groups: { projectTag: string; entries: TEntry[] }[],
  meta: {
    date: string;
    regionFilter: string;
    projectFilter: string;
  },
  options?: ReportOrderingOptions & {
    multilineEntry?: boolean;
  }
): string {
  const ordered = orderGroupedReportUpdates(
    groups
      .map((g) => ({
        projectTag: g.projectTag.trim(),
        entries: g.entries.filter((e) => e.resourceName.trim().length > 0 && e.text.trim().length > 0),
      }))
      .filter((g) => g.projectTag.length > 0 && g.entries.length > 0),
    options
  );

  if (ordered.length === 0) {
    return '';
  }

  const regionLabel = isAllRegionsFilter(meta.regionFilter)
    ? 'All Regions'
    : meta.regionFilter.trim();
  const projectLabel = isAllProjectsFilter(meta.projectFilter)
    ? 'All Projects'
    : meta.projectFilter.trim();

  const lines: string[] = [
    'SIT NEXUS – DAILY STANDUP REPORT',
    '',
    `Date: ${meta.date} | Region: ${regionLabel} | Project Scope: ${projectLabel}`,
    '',
  ];

  const multilineEntry = Boolean(options?.multilineEntry);

  ordered.forEach((group, idx) => {
    lines.push(group.projectTag);
    lines.push('');
    group.entries.forEach((entry) => {
      if (multilineEntry) {
        lines.push(`${entry.resourceName.trim()}:`);
        lines.push(entry.text.trim());
      } else {
        lines.push(`${entry.resourceName.trim()}: ${entry.text.trim()}`);
      }
      lines.push('');
    });
    if (idx < ordered.length - 1) {
      lines.push('');
    }
  });

  return lines.join('\n').trimEnd();
}

/**
 * Button 1 — Original Report Generator:
 * Builds a clean project-wise report directly from saved original notes,
 * preserving exact wording, terminology, defect counts, story IDs, and line breaks.
 * Uses the single shared priority ordering function and never invents or shows empty projects.
 */
export function generateOriginalReportText(
  updates: DailyUpdateRecord[],
  meta: {
    date: string;
    regionFilter: string;
    projectFilter: string;
  },
  orderingOptions?: ReportOrderingOptions
): string {
  const grouped = groupUpdatesByProject(updates, orderingOptions);
  if (grouped.length === 0) {
    return '';
  }

  return formatStructuredStandupReport(
    grouped.map((g) => ({
      projectTag: g.projectTag,
      entries: g.entries.map((e) => ({
        resourceId: e.resourceId,
        resourceName: e.resourceName,
        resourceEmail: e.resourceEmail,
        text: e.originalNote,
      })),
    })),
    meta,
    {
      ...orderingOptions,
      multilineEntry: false,
    }
  );
}

/**
 * Sanitize filename token for safe cross-platform downloads.
 */
function sanitizeFilenameSegment(value: string): string {
  return String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'All';
}

/**
 * Suggested filename format from Section 11:
 * SIT_Nexus_Daily_Report_India_Admin_Tool_2026-11-26
 */
export function buildReportFilename(
  regionFilter: string,
  projectFilter: string,
  date: string,
  extension: 'docx' | 'pdf' | 'txt' = 'docx'
): string {
  const regionPart = isAllRegionsFilter(regionFilter)
    ? 'All_Regions'
    : sanitizeFilenameSegment(regionFilter);
  const projectPart = isAllProjectsFilter(projectFilter)
    ? 'All_Projects'
    : sanitizeFilenameSegment(projectFilter);
  const datePart = sanitizeFilenameSegment(date);

  return `SIT_Nexus_Daily_Report_${regionPart}_${projectPart}_${datePart}.${extension}`;
}

export function buildBackupFilename(
  dateLabel: string,
  extension: 'json' | 'csv'
): string {
  const safeLabel = sanitizeFilenameSegment(dateLabel);
  return `SIT_Nexus_Daily_Updates_Backup_${safeLabel}.${extension}`;
}

/**
 * Determine whether a scoped DailyReportRecord covers a specific (region, projectTag) update.
 */
export function doesReportScopeMatchUpdate(
  report: Pick<DailyReportRecord, 'regionFilter' | 'projectFilter'>,
  region: string,
  projectTag: string
): boolean {
  const regionMatches =
    isAllRegionsFilter(report.regionFilter) ||
    normalize(report.regionFilter) === normalize(region);
  const projectMatches =
    isAllProjectsFilter(report.projectFilter) ||
    normalize(report.projectFilter) === normalize(projectTag);
  return regionMatches && projectMatches;
}

/**
 * Determine whether an existing generated DailyReportRecord is potentially outdated
 * compared to the currently saved non-empty Daily Updates for that date/region/project scope
 * (for example, after a manager clears, edits, or adds a note).
 */
export function isDailyReportOutdated(
  report: DailyReportRecord | null,
  currentMatchingUpdates: DailyUpdateRecord[],
  scope: {
    date: string;
    regionFilter: string;
    projectFilter: string;
  }
): boolean {
  if (!report) return false;
  if (report.isOutdated) return true;

  const freshOriginal = generateOriginalReportText(currentMatchingUpdates, scope).trim();
  const storedOriginal = String(report.originalReport ?? '').trim();

  if (freshOriginal !== storedOriginal) {
    return true;
  }

  if (report.sourceUpdatesCount !== currentMatchingUpdates.length) {
    return true;
  }

  return false;
}

