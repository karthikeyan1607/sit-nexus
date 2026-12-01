/**
 * SIT Nexus - Azure DevOps Work Item Service
 * (Specification Section 14, 15, 17, 20)
 * 
 * Handles WIQL queries, batch work item field retrieval, and work item state transitions.
 */

import { AzureClient } from './azureClient';

export interface AzureWorkItemFields {
  'System.Id': number;
  'System.Title': string;
  'System.WorkItemType'?: string;
  'System.Parent'?: number;
  'System.AssignedTo'?: {
    displayName?: string;
    uniqueName?: string;
    mail?: string;
    descriptor?: string;
  } | string;
  'System.State': string;
  'System.Tags'?: string;
  'Microsoft.VSTS.Scheduling.StoryPoints'?: number;
  'System.IterationPath': string;
  'System.AreaPath': string;
  'System.ChangedDate': string;
}

export interface AzureWorkItemRelation {
  rel: string;
  url: string;
  attributes?: Record<string, unknown>;
}

export interface AzureWorkItem {
  id: number;
  rev: number;
  fields: AzureWorkItemFields;
  relations?: AzureWorkItemRelation[];
  url: string;
}

export interface WiqlQueryResult {
  queryType: string;
  queryResultType: string;
  asOf: string;
  workItems: Array<{ id: number; url: string }>;
}

export interface WorkItemsBatchResult {
  count: number;
  value: AzureWorkItem[];
}

export interface BatchRelationsChunkResult {
  items: AzureWorkItem[];
  failedIds: number[];
  batchRequestCount: number;
  errors: string[];
}

export const REQUIRED_WORK_ITEM_FIELDS = [
  'System.Id',
  'System.Title',
  'System.AssignedTo',
  'System.State',
  'System.Tags',
  'Microsoft.VSTS.Scheduling.StoryPoints',
  'System.IterationPath',
  'System.AreaPath',
  'System.ChangedDate',
];

const RETRYABLE_STATUS_CODES = new Set([429, 502, 503, 504]);

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class WorkItemService {
  private client: AzureClient;

  constructor(client: AzureClient) {
    this.client = client;
  }

  /**
   * Execute WIQL query to locate candidate work items
   */
  public async queryUserStories(wiql: string, pat: string): Promise<number[]> {
    const result = await this.client.request<WiqlQueryResult>(
      '_apis/wit/wiql',
      pat,
      {
        method: 'POST',
        body: { query: wiql },
      }
    );
    return (result.workItems || []).map((w) => w.id);
  }

  /**
   * Batch retrieve work item fields (Section 14 & 20)
   * Avoids 1 API call per item. Batches in chunks of up to 100 items.
   */
  public async getWorkItemsBatch(
    ids: number[],
    pat: string,
    fields: string[] = REQUIRED_WORK_ITEM_FIELDS
  ): Promise<AzureWorkItem[]> {
    if (!ids || ids.length === 0) {
      return [];
    }

    const CHUNK_SIZE = 100;
    const allItems: AzureWorkItem[] = [];

    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      try {
        const res = await this.client.request<WorkItemsBatchResult>(
          '_apis/wit/workitemsbatch',
          pat,
          {
            method: 'POST',
            body: {
              ids: chunk,
              fields,
            },
          }
        );
        if (res && Array.isArray(res.value)) {
          allItems.push(...res.value);
        }
      } catch (err) {
        // Fallback to minimal core system fields if custom/scheduling fields failed
        const coreFields = [
          'System.Id',
          'System.Title',
          'System.AssignedTo',
          'System.State',
          'System.Tags',
          'System.IterationPath',
          'System.AreaPath',
          'System.ChangedDate',
        ];
        const fallbackRes = await this.client.request<WorkItemsBatchResult>(
          '_apis/wit/workitemsbatch',
          pat,
          {
            method: 'POST',
            body: {
              ids: chunk,
              fields: coreFields,
            },
          }
        );
        if (fallbackRes && Array.isArray(fallbackRes.value)) {
          allItems.push(...fallbackRes.value);
        }
      }
    }

    return allItems;
  }

  /**
   * Execute an Azure DevOps request with short bounded exponential backoff on HTTP 429 / transient 5xx.
   * Never logs PAT or sensitive headers.
   */
  private async requestWithRetry<T>(
    fn: () => Promise<T>,
    maxRetries = 2
  ): Promise<T> {
    let attempt = 0;
    let lastError: unknown;

    while (attempt <= maxRetries) {
      try {
        return await fn();
      } catch (err: unknown) {
        lastError = err;
        const statusCode =
          err && typeof err === 'object' && 'statusCode' in err
            ? Number((err as { statusCode?: number }).statusCode)
            : 0;
        const isRetryable = RETRYABLE_STATUS_CODES.has(statusCode);
        if (!isRetryable || attempt >= maxRetries) {
          throw err;
        }
        const backoff = Math.min(1500, 300 * Math.pow(2, attempt));
        await delayMs(backoff);
        attempt++;
      }
    }

    throw lastError;
  }

  /**
   * Batch retrieve work items INCLUDING parent-child relations (`$expand: 'Relations'`).
   * Uses Azure DevOps `POST _apis/wit/workitemsbatch` with `errorPolicy: 'Omit'` so deleted
   * or inaccessible work items never fail an entire batch, chunked safely (<= 100 per batch,
   * well under ADO's 200-item batch ceiling). Falls back to `GET _apis/wit/workitems` in
   * 50-item chunks if the server rejects `$expand` on workitemsbatch.
   */
  public async getWorkItemsWithRelationsBatch(
    ids: number[],
    pat: string,
    chunkSize = 100
  ): Promise<BatchRelationsChunkResult> {
    const uniqueIds = Array.from(
      new Set((ids || []).map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))
    );

    if (uniqueIds.length === 0) {
      return { items: [], failedIds: [], batchRequestCount: 0, errors: [] };
    }

    const safeChunkSize = Math.max(1, Math.min(200, chunkSize));
    const items: AzureWorkItem[] = [];
    const failedIds: number[] = [];
    const errors: string[] = [];
    let batchRequestCount = 0;

    for (let i = 0; i < uniqueIds.length; i += safeChunkSize) {
      const chunk = uniqueIds.slice(i, i + safeChunkSize);
      try {
        batchRequestCount++;
        const res = await this.requestWithRetry(() =>
          this.client.request<WorkItemsBatchResult>('_apis/wit/workitemsbatch', pat, {
            method: 'POST',
            body: {
              ids: chunk,
              $expand: 'Relations',
              errorPolicy: 'Omit',
            },
          })
        );
        if (res && Array.isArray(res.value)) {
          items.push(...res.value.filter((item): item is AzureWorkItem => Boolean(item && item.id)));
        }
      } catch (primaryErr: unknown) {
        const primaryStatus =
          primaryErr && typeof primaryErr === 'object' && 'statusCode' in primaryErr
            ? Number((primaryErr as { statusCode?: number }).statusCode)
            : 0;

        // If workitemsbatch rejected $expand (HTTP 400), fall back to GET _apis/wit/workitems in smaller chunks
        if (primaryStatus === 400) {
          const GET_CHUNK_SIZE = 50;
          for (let j = 0; j < chunk.length; j += GET_CHUNK_SIZE) {
            const subChunk = chunk.slice(j, j + GET_CHUNK_SIZE);
            try {
              batchRequestCount++;
              const getRes = await this.requestWithRetry(() =>
                this.client.request<WorkItemsBatchResult>(
                  `_apis/wit/workitems?ids=${subChunk.join(',')}&$expand=Relations&errorPolicy=Omit`,
                  pat,
                  { method: 'GET' }
                )
              );
              if (getRes && Array.isArray(getRes.value)) {
                items.push(...getRes.value.filter((item): item is AzureWorkItem => Boolean(item && item.id)));
              }
            } catch (fallbackErr: unknown) {
              failedIds.push(...subChunk);
              const msg =
                fallbackErr && typeof fallbackErr === 'object' && 'message' in fallbackErr
                  ? String((fallbackErr as { message?: unknown }).message)
                  : 'Azure DevOps work item relations request failed.';
              errors.push(msg);
            }
          }
        } else {
          failedIds.push(...chunk);
          const msg =
            primaryErr && typeof primaryErr === 'object' && 'message' in primaryErr
              ? String((primaryErr as { message?: unknown }).message)
              : 'Azure DevOps batch work item relations request failed.';
          errors.push(msg);
        }
      }
    }

    return { items, failedIds, batchRequestCount, errors };
  }

  /**
   * Update work item state (Section 19 & 33)
   * Uses JSON Patch operation to update System.State.
   */
  public async updateWorkItemState(
    id: number,
    newState: string,
    pat: string
  ): Promise<AzureWorkItem> {
    const patchBody = [
      {
        op: 'add',
        path: '/fields/System.State',
        value: newState,
      },
    ];

    return await this.client.request<AzureWorkItem>(
      `_apis/wit/workitems/${id}`,
      pat,
      {
        method: 'PATCH',
        body: patchBody,
        contentType: 'application/json-patch+json',
        includeProject: false,
      }
    );
  }
}
