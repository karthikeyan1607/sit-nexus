/**
 * SIT Nexus — Azure DevOps Child Tasks Retrieval & Caching Service
 *
 * Retrieves actual linked child Tasks for User Stories using Azure DevOps
 * parent-child work item relations (`System.LinkTypes.Hierarchy-Forward`),
 * validates reverse-hierarchy / System.Parent integrity to prevent unrelated Tasks,
 * uses batch work item APIs (no N+1 requests), handles partial failures & missing
 * items safely without ever hiding parent User Stories, and caches Task data
 * with explicit invalidation on Dashboard query refresh.
 *
 * SECURITY: Never logs or exposes the Azure DevOps PAT.
 */

import crypto from 'crypto';
import { StoredChildTask, StoredStory } from '../db';
import { extractAssigneeInfo, normalize } from './normalize';
import {
  AzureClient,
  AzureWorkItem,
  AzureWorkItemRelation,
  BatchRelationsChunkResult,
  WorkItemService,
} from '../../backend/src/integrations/azureDevOps';

export const HIERARCHY_FORWARD_REL = 'System.LinkTypes.Hierarchy-Forward';
export const HIERARCHY_REVERSE_REL = 'System.LinkTypes.Hierarchy-Reverse';
export const CHILD_TASK_RETRIEVAL_ERROR_MESSAGE =
  'Unable to retrieve child Tasks from Azure DevOps. Please refresh the query.';

export interface WorkItemRelationsBatchFetcher {
  getWorkItemsWithRelationsBatch(
    ids: number[],
    pat: string,
    chunkSize?: number
  ): Promise<BatchRelationsChunkResult>;
}

export interface ChildTaskFetchContext {
  organization: string;
  project: string;
  pat: string;
  forceRefresh?: boolean;
  chunkSize?: number;
}

export interface ChildTaskFetchMetrics {
  totalTasks: number;
  batchRequests: number;
  cacheHits: number;
  errorStoryCount: number;
}

export interface ChildTaskFetchResult {
  tasksByStoryId: Map<number, StoredChildTask[]>;
  statusByStoryId: Map<number, 'loaded' | 'error'>;
  errorByStoryId: Map<number, string>;
  metrics: ChildTaskFetchMetrics;
}

interface CacheEntry {
  tasks: StoredChildTask[];
  cachedAt: number;
}

const DEFAULT_CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes
const MAX_CACHE_ENTRIES = 5000;
const DEFAULT_BATCH_CHUNK_SIZE = 100;

/**
 * Extract numeric Work Item ID from an Azure DevOps work item relation URL.
 * Example: https://dev.azure.com/org/project/_apis/wit/workItems/3430819 -> 3430819
 */
export function extractWorkItemIdFromRelationUrl(url: unknown): number | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  const adoMatch = trimmed.match(/\/_apis\/wit\/workItems\/(\d+)(?:[/?#]|$)/i);
  const trailingMatch = adoMatch || trimmed.match(/\/(\d+)(?:[/?#]|$)/);
  if (!trailingMatch) return null;

  const parsed = Number(trailingMatch[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Extract deduplicated child work item IDs strictly from `System.LinkTypes.Hierarchy-Forward` relations.
 * Ignores Related, Dependency, Parent/Reverse, Attachment, and Artifact links.
 */
export function extractChildIdsFromRelations(
  relations?: AzureWorkItemRelation[]
): number[] {
  if (!Array.isArray(relations) || relations.length === 0) {
    return [];
  }

  const seen = new Set<number>();
  const childIds: number[] = [];

  for (const rel of relations) {
    if (!rel || typeof rel.rel !== 'string') continue;
    if (normalize(rel.rel) !== normalize(HIERARCHY_FORWARD_REL)) continue;

    const targetId = extractWorkItemIdFromRelationUrl(rel.url);
    if (targetId !== null && !seen.has(targetId)) {
      seen.add(targetId);
      childIds.push(targetId);
    }
  }

  return childIds;
}

/**
 * Validate that a candidate child work item is:
 * 1. Strictly an Azure DevOps `Task` (excludes Bugs, Test Cases, User Stories, etc.).
 * 2. Truly linked to `parentStoryId` whenever `System.Parent` or `System.LinkTypes.Hierarchy-Reverse`
 *    metadata is present, preventing unrelated or reparented Tasks from leaking under a User Story.
 */
export function validateParentChildRelation(
  parentStoryId: number,
  childItem: AzureWorkItem | undefined | null
): boolean {
  if (!childItem || !childItem.fields) {
    return false;
  }

  // Must strictly be a Task work item
  const workItemType = normalize(childItem.fields['System.WorkItemType']);
  if (workItemType !== 'task') {
    return false;
  }

  // Prevent self-linking
  const childId = Number(childItem.fields['System.Id'] ?? childItem.id);
  if (!Number.isInteger(childId) || childId <= 0 || childId === parentStoryId) {
    return false;
  }

  // Validate System.Parent field when supplied by Azure DevOps
  const rawParentField = childItem.fields['System.Parent'];
  if (rawParentField !== undefined && rawParentField !== null && String(rawParentField).trim() !== '') {
    const numericParent = Number(rawParentField);
    if (Number.isInteger(numericParent) && numericParent > 0 && numericParent !== parentStoryId) {
      return false;
    }
  }

  // Validate Hierarchy-Reverse link(s) when relations are present on the child item
  if (Array.isArray(childItem.relations)) {
    const reverseParentIds: number[] = [];
    for (const rel of childItem.relations) {
      if (!rel || typeof rel.rel !== 'string') continue;
      if (normalize(rel.rel) !== normalize(HIERARCHY_REVERSE_REL)) continue;
      const revId = extractWorkItemIdFromRelationUrl(rel.url);
      if (revId !== null) {
        reverseParentIds.push(revId);
      }
    }

    if (reverseParentIds.length > 0 && !reverseParentIds.includes(parentStoryId)) {
      return false;
    }
  }

  return true;
}

/**
 * Map a validated Azure DevOps Task work item to StoredChildTask.
 * Preserves actual Azure DevOps `System.State` verbatim without conversion or fabrication.
 */
export function mapRawTaskToChildTask(
  parentStoryId: number,
  rawTask: AzureWorkItem
): StoredChildTask {
  const fields = rawTask.fields || ({} as AzureWorkItem['fields']);
  const id = Number(fields['System.Id'] ?? rawTask.id);
  const title = String(fields['System.Title'] ?? `Task #${id}`).trim() || `Task #${id}`;
  const state = String(fields['System.State'] ?? '').trim() || 'Unknown';
  const assignee = extractAssigneeInfo(fields['System.AssignedTo']);
  const lastUpdatedDate = fields['System.ChangedDate']
    ? String(fields['System.ChangedDate'])
    : undefined;

  return {
    id,
    parentStoryId,
    title,
    state,
    workItemType: 'Task',
    ...(assignee.displayName && assignee.displayName !== 'Unassigned'
      ? { assignedTo: assignee.displayName }
      : {}),
    ...(lastUpdatedDate ? { lastUpdatedDate } : {}),
  };
}

function hashPatForCacheKey(pat: string): string {
  return crypto
    .createHash('sha256')
    .update(String(pat || '').trim())
    .digest('hex')
    .slice(0, 16);
}

export class ChildTaskService {
  private cache = new Map<string, CacheEntry>();
  private ttlMs: number;

  constructor(ttlMs = DEFAULT_CACHE_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  private buildCacheKey(org: string, project: string, patHash: string, storyId: number): string {
    return `${normalize(org)}::${normalize(project)}::${patHash}::${storyId}`;
  }

  private getCachedTasks(key: string, now = Date.now()): StoredChildTask[] | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (now - entry.cachedAt > this.ttlMs) {
      this.cache.delete(key);
      return null;
    }
    return entry.tasks.map((t) => ({ ...t }));
  }

  private setCachedTasks(key: string, tasks: StoredChildTask[], now = Date.now()): void {
    if (this.cache.size >= MAX_CACHE_ENTRIES && !this.cache.has(key)) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, {
      tasks: tasks.map((t) => ({ ...t })),
      cachedAt: now,
    });
  }

  public invalidateStories(
    organization: string,
    project: string,
    pat: string,
    storyIds: number[]
  ): void {
    const patHash = hashPatForCacheKey(pat);
    for (const storyId of storyIds) {
      this.cache.delete(this.buildCacheKey(organization, project, patHash, storyId));
    }
  }

  public clearCache(): void {
    this.cache.clear();
  }

  public getCacheSize(): number {
    return this.cache.size;
  }

  /**
   * Batch-retrieve validated child Tasks for a list of User Story IDs.
   * Uses two batched phases (parent relations batch -> deduplicated child Tasks batch),
   * avoiding N+1 requests and isolating partial chunk or missing-item failures.
   */
  public async fetchChildTasksForStoryIds(
    storyIds: number[],
    context: ChildTaskFetchContext,
    fetcher?: WorkItemRelationsBatchFetcher
  ): Promise<ChildTaskFetchResult> {
    const uniqueStoryIds = Array.from(
      new Set(
        (storyIds || [])
          .map((id) => Number(id))
          .filter((id) => Number.isInteger(id) && id > 0)
      )
    );

    const tasksByStoryId = new Map<number, StoredChildTask[]>();
    const statusByStoryId = new Map<number, 'loaded' | 'error'>();
    const errorByStoryId = new Map<number, string>();
    const metrics: ChildTaskFetchMetrics = {
      totalTasks: 0,
      batchRequests: 0,
      cacheHits: 0,
      errorStoryCount: 0,
    };

    if (uniqueStoryIds.length === 0) {
      return { tasksByStoryId, statusByStoryId, errorByStoryId, metrics };
    }

    const pat = String(context.pat || '').trim();
    if (!pat) {
      for (const id of uniqueStoryIds) {
        tasksByStoryId.set(id, []);
        statusByStoryId.set(id, 'error');
        errorByStoryId.set(id, CHILD_TASK_RETRIEVAL_ERROR_MESSAGE);
      }
      metrics.errorStoryCount = uniqueStoryIds.length;
      return { tasksByStoryId, statusByStoryId, errorByStoryId, metrics };
    }

    const org = String(context.organization || '').trim();
    const proj = String(context.project || '').trim();
    const patHash = hashPatForCacheKey(pat);
    const chunkSize = context.chunkSize ?? DEFAULT_BATCH_CHUNK_SIZE;
    const now = Date.now();

    // Step 1: Resolve cache hits or invalidate on explicit refresh
    const uncachedStoryIds: number[] = [];
    for (const storyId of uniqueStoryIds) {
      const key = this.buildCacheKey(org, proj, patHash, storyId);
      if (context.forceRefresh) {
        this.cache.delete(key);
        uncachedStoryIds.push(storyId);
      } else {
        const cached = this.getCachedTasks(key, now);
        if (cached !== null) {
          tasksByStoryId.set(storyId, cached);
          statusByStoryId.set(storyId, 'loaded');
          metrics.cacheHits++;
          metrics.totalTasks += cached.length;
        } else {
          uncachedStoryIds.push(storyId);
        }
      }
    }

    if (uncachedStoryIds.length === 0) {
      return { tasksByStoryId, statusByStoryId, errorByStoryId, metrics };
    }

    const activeFetcher: WorkItemRelationsBatchFetcher =
      fetcher ?? new WorkItemService(new AzureClient(org, proj));

    try {
      // Step 2: Batch-fetch parent User Stories with `$expand: 'Relations'`
      const parentBatch = await activeFetcher.getWorkItemsWithRelationsBatch(
        uncachedStoryIds,
        pat,
        chunkSize
      );
      metrics.batchRequests += parentBatch.batchRequestCount;

      const failedParentSet = new Set(parentBatch.failedIds);
      const parentItemsById = new Map<number, AzureWorkItem>();
      for (const item of parentBatch.items) {
        const itemId = Number(item.fields?.['System.Id'] ?? item.id);
        if (Number.isInteger(itemId) && itemId > 0) {
          parentItemsById.set(itemId, item);
        }
      }

      // Collect candidate child IDs strictly from Hierarchy-Forward relations
      const parentToCandidateChildIds = new Map<number, number[]>();
      const allCandidateChildIdsSet = new Set<number>();

      for (const storyId of uncachedStoryIds) {
        if (failedParentSet.has(storyId)) {
          tasksByStoryId.set(storyId, []);
          statusByStoryId.set(storyId, 'error');
          errorByStoryId.set(storyId, CHILD_TASK_RETRIEVAL_ERROR_MESSAGE);
          metrics.errorStoryCount++;
          continue;
        }

        const parentItem = parentItemsById.get(storyId);
        const childIds = extractChildIdsFromRelations(parentItem?.relations);
        parentToCandidateChildIds.set(storyId, childIds);
        for (const cid of childIds) {
          allCandidateChildIdsSet.add(cid);
        }
      }

      // Step 3: Batch-fetch all unique candidate child work items (single deduplicated batch sequence)
      const allCandidateChildIds = Array.from(allCandidateChildIdsSet);
      const childItemsById = new Map<number, AzureWorkItem>();
      const failedChildSet = new Set<number>();

      if (allCandidateChildIds.length > 0) {
        const childBatch = await activeFetcher.getWorkItemsWithRelationsBatch(
          allCandidateChildIds,
          pat,
          chunkSize
        );
        metrics.batchRequests += childBatch.batchRequestCount;

        for (const failedId of childBatch.failedIds) {
          failedChildSet.add(failedId);
        }
        for (const item of childBatch.items) {
          const itemId = Number(item.fields?.['System.Id'] ?? item.id);
          if (Number.isInteger(itemId) && itemId > 0) {
            childItemsById.set(itemId, item);
          }
        }
      }

      // Step 4: Validate parent-child relationship & map Tasks back to each parent User Story
      const fetchedAt = Date.now();
      for (const [storyId, candidateIds] of parentToCandidateChildIds.entries()) {
        const hadChildBatchFailure = candidateIds.some((cid) => failedChildSet.has(cid));
        const validatedTasks: StoredChildTask[] = [];
        const seenTaskIds = new Set<number>();

        for (const cid of candidateIds) {
          const rawChild = childItemsById.get(cid);
          // Omitted/deleted/inaccessible work items are skipped safely without breaking the Dashboard
          if (!rawChild) continue;
          if (!validateParentChildRelation(storyId, rawChild)) continue;

          const mapped = mapRawTaskToChildTask(storyId, rawChild);
          if (!seenTaskIds.has(mapped.id)) {
            seenTaskIds.add(mapped.id);
            validatedTasks.push(mapped);
          }
        }

        // Deterministic ascending ordering by Work Item ID
        validatedTasks.sort((a, b) => a.id - b.id);
        tasksByStoryId.set(storyId, validatedTasks);
        metrics.totalTasks += validatedTasks.length;

        if (hadChildBatchFailure) {
          statusByStoryId.set(storyId, 'error');
          errorByStoryId.set(storyId, CHILD_TASK_RETRIEVAL_ERROR_MESSAGE);
          metrics.errorStoryCount++;
          // Never cache error results so subsequent refresh/retry fetches fresh data
        } else {
          statusByStoryId.set(storyId, 'loaded');
          const key = this.buildCacheKey(org, proj, patHash, storyId);
          this.setCachedTasks(key, validatedTasks, fetchedAt);
        }
      }
    } catch {
      // Never throw and hide parent User Stories; mark remaining uncached stories with clear retrieval error
      for (const storyId of uncachedStoryIds) {
        if (!statusByStoryId.has(storyId)) {
          tasksByStoryId.set(storyId, []);
          statusByStoryId.set(storyId, 'error');
          errorByStoryId.set(storyId, CHILD_TASK_RETRIEVAL_ERROR_MESSAGE);
          metrics.errorStoryCount++;
        }
      }
    }

    return { tasksByStoryId, statusByStoryId, errorByStoryId, metrics };
  }

  /**
   * Enrich a list of parent User Stories with their verified child Tasks.
   * Preserves all parent User Story attributes (including status and storyPoints) untouched.
   */
  public async enrichStoriesWithChildTasks(
    stories: StoredStory[],
    context: ChildTaskFetchContext,
    fetcher?: WorkItemRelationsBatchFetcher
  ): Promise<{ stories: StoredStory[]; metrics: ChildTaskFetchMetrics }> {
    if (!Array.isArray(stories) || stories.length === 0) {
      return {
        stories: [],
        metrics: { totalTasks: 0, batchRequests: 0, cacheHits: 0, errorStoryCount: 0 },
      };
    }

    const storyIds = stories.map((s) => s.id);
    const result = await this.fetchChildTasksForStoryIds(storyIds, context, fetcher);

    const enriched = stories.map((story) => {
      const childTasks = result.tasksByStoryId.get(story.id) ?? [];
      const childTasksStatus = result.statusByStoryId.get(story.id) ?? 'loaded';
      const childTasksError = result.errorByStoryId.get(story.id);

      return {
        ...story,
        childTasks,
        childTasksStatus,
        ...(childTasksError ? { childTasksError } : { childTasksError: undefined }),
      };
    });

    return { stories: enriched, metrics: result.metrics };
  }
}

export const childTaskService = new ChildTaskService();
