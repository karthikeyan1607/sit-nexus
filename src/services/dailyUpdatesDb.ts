import {
  DailyUpdateRecord,
  DailyReportRecord,
  ReportHistoryRecord,
} from '../types/dailyUpdates';
import { doesReportScopeMatchUpdate } from '../utils/dailyUpdates';

export const DAILY_UPDATES_DB_NAME = 'sit_nexus_daily_updates_db';
export const DAILY_UPDATES_DB_VERSION = 1;

export const STORE_DAILY_UPDATES = 'daily_updates';
export const STORE_DAILY_REPORTS = 'daily_reports';
export const STORE_REPORT_HISTORY = 'report_history';

export const REPORT_RETENTION_MONTHS = 12;

export class DailyUpdatesStorageError extends Error {
  public readonly isQuotaError: boolean;
  public readonly cause?: unknown;

  constructor(message: string, isQuotaError = false, cause?: unknown) {
    super(message);
    this.name = 'DailyUpdatesStorageError';
    this.isQuotaError = isQuotaError;
    this.cause = cause;
  }
}

export interface DailyUpdatesStoreAdapter {
  saveDailyUpdate(record: DailyUpdateRecord): Promise<DailyUpdateRecord>;
  getDailyUpdate(updateId: string): Promise<DailyUpdateRecord | null>;
  getDailyUpdatesByDate(date: string): Promise<DailyUpdateRecord[]>;
  getDailyUpdatesByDateAndResource(date: string, resourceId: string): Promise<DailyUpdateRecord[]>;
  getAllDailyUpdates(): Promise<DailyUpdateRecord[]>;
  deleteDailyUpdate(updateId: string): Promise<void>;

  saveDailyReport(record: DailyReportRecord): Promise<DailyReportRecord>;
  getDailyReport(reportId: string): Promise<DailyReportRecord | null>;
  getDailyReportsByDate(date: string): Promise<DailyReportRecord[]>;
  getAllDailyReports(): Promise<DailyReportRecord[]>;
  markScopedDailyReportsOutdated(
    date: string,
    region: string,
    projectTag: string,
    reason?: string
  ): Promise<number>;

  addReportHistory(record: ReportHistoryRecord): Promise<ReportHistoryRecord>;
  getAllReportHistory(): Promise<ReportHistoryRecord[]>;
  getReportHistoryById(historyId: string): Promise<ReportHistoryRecord | null>;
  deleteReportHistory(historyId: string): Promise<void>;
  purgeExpiredReportHistory(referenceDate?: Date): Promise<number>;
  clearPreviousDayReports(
    todayDate: string
  ): Promise<{ deletedHistoryCount: number; deletedReportsCount: number }>;
  clearAllDailyUpdatesForDate(
    todayDate: string
  ): Promise<{ deletedUpdatesCount: number; markedOutdatedReportsCount: number }>;
}

/**
 * Compute expiration ISO timestamp exactly 12 months after a given date.
 */
export function computeRetentionExpiry(fromDate: Date = new Date()): string {
  const expiry = new Date(fromDate.getTime());
  expiry.setMonth(expiry.getMonth() + REPORT_RETENTION_MONTHS);
  return expiry.toISOString();
}

/**
 * Determine whether a report history record has exceeded the 12-month retention policy.
 */
export function isHistoryRecordExpired(
  record: Pick<ReportHistoryRecord, 'finalizedAt' | 'expiresAt'>,
  referenceDate: Date = new Date()
): boolean {
  if (record.expiresAt) {
    const expMs = Date.parse(record.expiresAt);
    if (!Number.isNaN(expMs)) {
      return referenceDate.getTime() > expMs;
    }
  }
  const finMs = Date.parse(record.finalizedAt);
  if (Number.isNaN(finMs)) return false;
  const cutoff = new Date(referenceDate.getTime());
  cutoff.setMonth(cutoff.getMonth() - REPORT_RETENTION_MONTHS);
  return finMs < cutoff.getTime();
}

function classifyIdbError(err: unknown, fallbackMessage: string): DailyUpdatesStorageError {
  const domErr = err as { name?: string; message?: string } | null;
  const errName = domErr?.name || '';
  const errMsg = domErr?.message || '';
  const isQuota =
    errName === 'QuotaExceededError' ||
    errName === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    errMsg.toLowerCase().includes('quota');

  if (isQuota) {
    return new DailyUpdatesStorageError(
      'Browser storage quota exceeded. Please export a Daily Updates Backup and free up browser site storage before retrying.',
      true,
      err
    );
  }

  return new DailyUpdatesStorageError(
    errMsg ? `${fallbackMessage}: ${errMsg}` : fallbackMessage,
    false,
    err
  );
}

/**
 * Browser IndexedDB implementation for SIT Nexus Daily Updates & Report History.
 * Isolated completely from localStorage (PAT & Resource Master remain untouched).
 */
export class IndexedDbDailyUpdatesStore implements DailyUpdatesStoreAdapter {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private openDb(): Promise<IDBDatabase> {
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(
        new DailyUpdatesStorageError(
          'IndexedDB is not available in this browser context. Daily Updates require browser IndexedDB storage.'
        )
      );
    }

    if (this.dbPromise) {
      return this.dbPromise;
    }

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DAILY_UPDATES_DB_NAME, DAILY_UPDATES_DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;

        // 1. daily_updates store
        if (!db.objectStoreNames.contains(STORE_DAILY_UPDATES)) {
          const updatesStore = db.createObjectStore(STORE_DAILY_UPDATES, {
            keyPath: 'updateId',
          });
          updatesStore.createIndex('by_date', 'date', { unique: false });
          updatesStore.createIndex('by_region', 'region', { unique: false });
          updatesStore.createIndex('by_project', 'projectTag', { unique: false });
          updatesStore.createIndex('by_resource', 'resourceId', { unique: false });
          updatesStore.createIndex('by_date_resource', ['date', 'resourceId'], { unique: false });
          updatesStore.createIndex('by_date_region', ['date', 'region'], { unique: false });
        }

        // 2. daily_reports store
        if (!db.objectStoreNames.contains(STORE_DAILY_REPORTS)) {
          const reportsStore = db.createObjectStore(STORE_DAILY_REPORTS, {
            keyPath: 'reportId',
          });
          reportsStore.createIndex('by_date', 'date', { unique: false });
          reportsStore.createIndex('by_region', 'regionFilter', { unique: false });
          reportsStore.createIndex('by_project', 'projectFilter', { unique: false });
          reportsStore.createIndex('by_updated', 'updatedAt', { unique: false });
        }

        // 3. report_history store
        if (!db.objectStoreNames.contains(STORE_REPORT_HISTORY)) {
          const historyStore = db.createObjectStore(STORE_REPORT_HISTORY, {
            keyPath: 'historyId',
          });
          historyStore.createIndex('by_report', 'reportId', { unique: false });
          historyStore.createIndex('by_date', 'date', { unique: false });
          historyStore.createIndex('by_region', 'regionFilter', { unique: false });
          historyStore.createIndex('by_project', 'projectFilter', { unique: false });
          historyStore.createIndex('by_finalized', 'finalizedAt', { unique: false });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        this.dbPromise = null;
        reject(classifyIdbError(request.error, 'Failed to open SIT Nexus IndexedDB storage'));
      };

      request.onblocked = () => {
        this.dbPromise = null;
        reject(
          new DailyUpdatesStorageError(
            'IndexedDB upgrade blocked by another open tab. Please close other tabs and retry.'
          )
        );
      };
    });

    return this.dbPromise;
  }

  private async runTransaction<T>(
    storeName: string,
    mode: IDBTransactionMode,
    executor: (store: IDBObjectStore) => IDBRequest<T>,
    errorContext: string
  ): Promise<T> {
    const db = await this.openDb();
    return new Promise<T>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction(storeName, mode);
      } catch (err) {
        reject(classifyIdbError(err, errorContext));
        return;
      }

      const store = tx.objectStore(storeName);
      let resultValue: T;
      let hasResult = false;

      let req: IDBRequest<T>;
      try {
        req = executor(store);
      } catch (err) {
        reject(classifyIdbError(err, errorContext));
        return;
      }

      req.onsuccess = () => {
        resultValue = req.result;
        hasResult = true;
      };

      req.onerror = () => {
        reject(classifyIdbError(req.error, errorContext));
      };

      tx.oncomplete = () => {
        resolve(hasResult ? resultValue : (undefined as T));
      };

      tx.onerror = () => {
        reject(classifyIdbError(tx.error, errorContext));
      };

      tx.onabort = () => {
        reject(classifyIdbError(tx.error, `${errorContext} (transaction aborted)`));
      };
    });
  }

  // ---- daily_updates ----

  async saveDailyUpdate(record: DailyUpdateRecord): Promise<DailyUpdateRecord> {
    await this.runTransaction(
      STORE_DAILY_UPDATES,
      'readwrite',
      (store) => store.put(record),
      'Failed to save daily update'
    );
    return record;
  }

  async getDailyUpdate(updateId: string): Promise<DailyUpdateRecord | null> {
    const result = await this.runTransaction<DailyUpdateRecord | undefined>(
      STORE_DAILY_UPDATES,
      'readonly',
      (store) => store.get(updateId),
      'Failed to read daily update'
    );
    return result || null;
  }

  async getDailyUpdatesByDate(date: string): Promise<DailyUpdateRecord[]> {
    const cleanDate = date.trim();
    const result = await this.runTransaction<DailyUpdateRecord[]>(
      STORE_DAILY_UPDATES,
      'readonly',
      (store) => store.index('by_date').getAll(IDBKeyRange.only(cleanDate)),
      'Failed to load daily updates for date'
    );
    return (result || []).filter((r) => r.date === cleanDate);
  }

  async getDailyUpdatesByDateAndResource(
    date: string,
    resourceId: string
  ): Promise<DailyUpdateRecord[]> {
    const cleanDate = date.trim();
    const result = await this.runTransaction<DailyUpdateRecord[]>(
      STORE_DAILY_UPDATES,
      'readonly',
      (store) => store.index('by_date_resource').getAll(IDBKeyRange.only([cleanDate, resourceId])),
      'Failed to load daily updates for resource'
    );
    return (result || []).filter((r) => r.date === cleanDate && r.resourceId === resourceId);
  }

  async getAllDailyUpdates(): Promise<DailyUpdateRecord[]> {
    const result = await this.runTransaction<DailyUpdateRecord[]>(
      STORE_DAILY_UPDATES,
      'readonly',
      (store) => store.getAll(),
      'Failed to load all daily updates'
    );
    return (result || []).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async deleteDailyUpdate(updateId: string): Promise<void> {
    await this.runTransaction(
      STORE_DAILY_UPDATES,
      'readwrite',
      (store) => store.delete(updateId),
      'Failed to delete daily update'
    );
  }

  // ---- daily_reports ----

  async saveDailyReport(record: DailyReportRecord): Promise<DailyReportRecord> {
    await this.runTransaction(
      STORE_DAILY_REPORTS,
      'readwrite',
      (store) => store.put(record),
      'Failed to save daily report'
    );
    return record;
  }

  async getDailyReport(reportId: string): Promise<DailyReportRecord | null> {
    const result = await this.runTransaction<DailyReportRecord | undefined>(
      STORE_DAILY_REPORTS,
      'readonly',
      (store) => store.get(reportId),
      'Failed to load daily report'
    );
    return result || null;
  }

  async getDailyReportsByDate(date: string): Promise<DailyReportRecord[]> {
    const result = await this.runTransaction<DailyReportRecord[]>(
      STORE_DAILY_REPORTS,
      'readonly',
      (store) => store.index('by_date').getAll(IDBKeyRange.only(date)),
      'Failed to load daily reports for date'
    );
    return result || [];
  }

  async getAllDailyReports(): Promise<DailyReportRecord[]> {
    const result = await this.runTransaction<DailyReportRecord[]>(
      STORE_DAILY_REPORTS,
      'readonly',
      (store) => store.getAll(),
      'Failed to load daily reports'
    );
    return (result || []).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /**
   * Mark existing working daily_reports for the given date whose scope covers (region, projectTag)
   * as potentially outdated so regeneration is required before exporting.
   * NEVER alters finalized report text or report_history snapshots.
   */
  async markScopedDailyReportsOutdated(
    date: string,
    region: string,
    projectTag: string,
    reason = 'A daily update for today was cleared after this report was generated.'
  ): Promise<number> {
    const cleanDate = date.trim();
    const reportsForDate = await this.getDailyReportsByDate(cleanDate);
    const affected = reportsForDate.filter((r) =>
      doesReportScopeMatchUpdate(r, region, projectTag)
    );
    if (affected.length === 0) return 0;

    const db = await this.openDb();
    return new Promise<number>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction(STORE_DAILY_REPORTS, 'readwrite');
      } catch (err) {
        reject(classifyIdbError(err, 'Failed to mark generated daily report as outdated'));
        return;
      }

      const store = tx.objectStore(STORE_DAILY_REPORTS);
      for (const rec of affected) {
        store.put({
          ...rec,
          isOutdated: true,
          outdatedReason: reason,
        });
      }

      tx.oncomplete = () => resolve(affected.length);
      tx.onerror = () =>
        reject(classifyIdbError(tx.error, 'Failed to mark generated daily report as outdated'));
      tx.onabort = () =>
        reject(
          classifyIdbError(
            tx.error,
            'Outdated report flagging transaction aborted without modifying records'
          )
        );
    });
  }

  // ---- report_history ----

  async addReportHistory(record: ReportHistoryRecord): Promise<ReportHistoryRecord> {
    await this.runTransaction(
      STORE_REPORT_HISTORY,
      'readwrite',
      (store) => store.put(record),
      'Failed to save report history snapshot'
    );
    return record;
  }

  async getAllReportHistory(): Promise<ReportHistoryRecord[]> {
    const result = await this.runTransaction<ReportHistoryRecord[]>(
      STORE_REPORT_HISTORY,
      'readonly',
      (store) => store.getAll(),
      'Failed to load report history'
    );
    return (result || []).sort((a, b) => b.finalizedAt.localeCompare(a.finalizedAt));
  }

  async getReportHistoryById(historyId: string): Promise<ReportHistoryRecord | null> {
    const result = await this.runTransaction<ReportHistoryRecord | undefined>(
      STORE_REPORT_HISTORY,
      'readonly',
      (store) => store.get(historyId),
      'Failed to load historical report'
    );
    return result || null;
  }

  async deleteReportHistory(historyId: string): Promise<void> {
    await this.runTransaction(
      STORE_REPORT_HISTORY,
      'readwrite',
      (store) => store.delete(historyId),
      'Failed to delete expired historical report'
    );
  }

  async purgeExpiredReportHistory(referenceDate: Date = new Date()): Promise<number> {
    const allHistory = await this.getAllReportHistory();
    const expired = allHistory.filter((rec) => isHistoryRecordExpired(rec, referenceDate));
    if (expired.length === 0) return 0;

    const db = await this.openDb();
    return new Promise<number>((resolve, reject) => {
      const tx = db.transaction(STORE_REPORT_HISTORY, 'readwrite');
      const store = tx.objectStore(STORE_REPORT_HISTORY);
      for (const rec of expired) {
        store.delete(rec.historyId);
      }
      tx.oncomplete = () => resolve(expired.length);
      tx.onerror = () =>
        reject(classifyIdbError(tx.error, 'Failed to purge expired historical reports'));
      tx.onabort = () =>
        reject(classifyIdbError(tx.error, 'Expired history cleanup transaction aborted'));
    });
  }

  /**
   * Atomically delete generated reports & report history dated strictly before todayDate.
   * NEVER opens or modifies the daily_updates store — all original resource notes remain intact.
   */
  async clearPreviousDayReports(
    todayDate: string
  ): Promise<{ deletedHistoryCount: number; deletedReportsCount: number }> {
    if (!todayDate || !/^\d{4}-\d{2}-\d{2}$/.test(todayDate.trim())) {
      throw new DailyUpdatesStorageError('Invalid reference date for clearing previous day reports.');
    }

    const cutoffDate = todayDate.trim();
    const [allHistory, allReports] = await Promise.all([
      this.getAllReportHistory(),
      this.getAllDailyReports(),
    ]);

    const historyToDelete = allHistory.filter((rec) => rec.date < cutoffDate);
    const reportsToDelete = allReports.filter((rec) => rec.date < cutoffDate);

    if (historyToDelete.length === 0 && reportsToDelete.length === 0) {
      return { deletedHistoryCount: 0, deletedReportsCount: 0 };
    }

    const db = await this.openDb();
    return new Promise<{ deletedHistoryCount: number; deletedReportsCount: number }>(
      (resolve, reject) => {
        let tx: IDBTransaction;
        try {
          tx = db.transaction([STORE_REPORT_HISTORY, STORE_DAILY_REPORTS], 'readwrite');
        } catch (err) {
          reject(classifyIdbError(err, 'Failed to start previous-day report cleanup transaction'));
          return;
        }

        const historyStore = tx.objectStore(STORE_REPORT_HISTORY);
        const reportsStore = tx.objectStore(STORE_DAILY_REPORTS);

        for (const rec of historyToDelete) {
          historyStore.delete(rec.historyId);
        }
        for (const rec of reportsToDelete) {
          reportsStore.delete(rec.reportId);
        }

        tx.oncomplete = () =>
          resolve({
            deletedHistoryCount: historyToDelete.length,
            deletedReportsCount: reportsToDelete.length,
          });
        tx.onerror = () =>
          reject(classifyIdbError(tx.error, 'Failed to clear previous day reports'));
        tx.onabort = () =>
          reject(
            classifyIdbError(
              tx.error,
              'Previous-day report cleanup transaction aborted without modifying records'
            )
          );
      }
    );
  }

  /**
   * Atomically delete ALL original Daily Update records for todayDate across every
   * region, resource, project tag, and General category, and mark any generated
   * unfinalized working reports for todayDate as outdated.
   *
   * NEVER opens or modifies report_history, NEVER deletes previous-day updates,
   * and NEVER deletes or alters today's finalized report records.
   */
  async clearAllDailyUpdatesForDate(
    todayDate: string
  ): Promise<{ deletedUpdatesCount: number; markedOutdatedReportsCount: number }> {
    if (!todayDate || !/^\d{4}-\d{2}-\d{2}$/.test(todayDate.trim())) {
      throw new DailyUpdatesStorageError(
        'Invalid date provided for clearing today\'s daily updates.'
      );
    }

    const cleanDate = todayDate.trim();
    const [todayUpdates, todayReports] = await Promise.all([
      this.getDailyUpdatesByDate(cleanDate),
      this.getDailyReportsByDate(cleanDate),
    ]);

    const unfinalizedTodayReports = todayReports.filter((r) => !r.finalizedAt);

    if (todayUpdates.length === 0 && unfinalizedTodayReports.length === 0) {
      return { deletedUpdatesCount: 0, markedOutdatedReportsCount: 0 };
    }

    const db = await this.openDb();
    return new Promise<{ deletedUpdatesCount: number; markedOutdatedReportsCount: number }>(
      (resolve, reject) => {
        let tx: IDBTransaction;
        try {
          tx = db.transaction([STORE_DAILY_UPDATES, STORE_DAILY_REPORTS], 'readwrite');
        } catch (err) {
          reject(
            classifyIdbError(err, 'Failed to start transaction to clear today\'s daily updates')
          );
          return;
        }

        const updatesStore = tx.objectStore(STORE_DAILY_UPDATES);
        const reportsStore = tx.objectStore(STORE_DAILY_REPORTS);

        for (const rec of todayUpdates) {
          if (rec.date === cleanDate) {
            updatesStore.delete(rec.updateId);
          }
        }

        for (const rep of unfinalizedTodayReports) {
          reportsStore.put({
            ...rep,
            isOutdated: true,
            outdatedReason: 'All daily updates for today were cleared.',
          });
        }

        tx.oncomplete = () =>
          resolve({
            deletedUpdatesCount: todayUpdates.length,
            markedOutdatedReportsCount: unfinalizedTodayReports.length,
          });
        tx.onerror = () =>
          reject(classifyIdbError(tx.error, 'Failed to clear today\'s daily updates'));
        tx.onabort = () =>
          reject(
            classifyIdbError(
              tx.error,
              'Clear today\'s daily updates transaction aborted without modifying records'
            )
          );
      }
    );
  }
}

/**
 * In-memory adapter used exclusively for automated Node.js unit tests where browser IndexedDB is absent.
 */
export class InMemoryDailyUpdatesStore implements DailyUpdatesStoreAdapter {
  private updates = new Map<string, DailyUpdateRecord>();
  private reports = new Map<string, DailyReportRecord>();
  private history = new Map<string, ReportHistoryRecord>();

  async saveDailyUpdate(record: DailyUpdateRecord): Promise<DailyUpdateRecord> {
    this.updates.set(record.updateId, { ...record });
    return record;
  }

  async getDailyUpdate(updateId: string): Promise<DailyUpdateRecord | null> {
    const found = this.updates.get(updateId);
    return found ? { ...found } : null;
  }

  async getDailyUpdatesByDate(date: string): Promise<DailyUpdateRecord[]> {
    return Array.from(this.updates.values())
      .filter((u) => u.date === date)
      .map((u) => ({ ...u }));
  }

  async getDailyUpdatesByDateAndResource(
    date: string,
    resourceId: string
  ): Promise<DailyUpdateRecord[]> {
    return Array.from(this.updates.values())
      .filter((u) => u.date === date && u.resourceId === resourceId)
      .map((u) => ({ ...u }));
  }

  async getAllDailyUpdates(): Promise<DailyUpdateRecord[]> {
    return Array.from(this.updates.values())
      .map((u) => ({ ...u }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async deleteDailyUpdate(updateId: string): Promise<void> {
    this.updates.delete(updateId);
  }

  async saveDailyReport(record: DailyReportRecord): Promise<DailyReportRecord> {
    this.reports.set(record.reportId, { ...record });
    return record;
  }

  async getDailyReport(reportId: string): Promise<DailyReportRecord | null> {
    const found = this.reports.get(reportId);
    return found ? { ...found } : null;
  }

  async getDailyReportsByDate(date: string): Promise<DailyReportRecord[]> {
    return Array.from(this.reports.values())
      .filter((r) => r.date === date)
      .map((r) => ({ ...r }));
  }

  async getAllDailyReports(): Promise<DailyReportRecord[]> {
    return Array.from(this.reports.values())
      .map((r) => ({ ...r }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async markScopedDailyReportsOutdated(
    date: string,
    region: string,
    projectTag: string,
    reason = 'A daily update for today was cleared after this report was generated.'
  ): Promise<number> {
    const cleanDate = date.trim();
    let count = 0;
    for (const [id, rec] of this.reports.entries()) {
      if (rec.date === cleanDate && doesReportScopeMatchUpdate(rec, region, projectTag)) {
        this.reports.set(id, {
          ...rec,
          isOutdated: true,
          outdatedReason: reason,
        });
        count++;
      }
    }
    return count;
  }

  async addReportHistory(record: ReportHistoryRecord): Promise<ReportHistoryRecord> {
    this.history.set(record.historyId, {
      ...record,
      sourceUpdatesSnapshot: record.sourceUpdatesSnapshot.map((u) => ({ ...u })),
    });
    return record;
  }

  async getAllReportHistory(): Promise<ReportHistoryRecord[]> {
    return Array.from(this.history.values())
      .map((h) => ({
        ...h,
        sourceUpdatesSnapshot: h.sourceUpdatesSnapshot.map((u) => ({ ...u })),
      }))
      .sort((a, b) => b.finalizedAt.localeCompare(a.finalizedAt));
  }

  async getReportHistoryById(historyId: string): Promise<ReportHistoryRecord | null> {
    const found = this.history.get(historyId);
    return found
      ? {
          ...found,
          sourceUpdatesSnapshot: found.sourceUpdatesSnapshot.map((u) => ({ ...u })),
        }
      : null;
  }

  async deleteReportHistory(historyId: string): Promise<void> {
    this.history.delete(historyId);
  }

  async purgeExpiredReportHistory(referenceDate: Date = new Date()): Promise<number> {
    let removed = 0;
    for (const [id, rec] of this.history.entries()) {
      if (isHistoryRecordExpired(rec, referenceDate)) {
        this.history.delete(id);
        removed++;
      }
    }
    return removed;
  }

  async clearPreviousDayReports(
    todayDate: string
  ): Promise<{ deletedHistoryCount: number; deletedReportsCount: number }> {
    const cutoffDate = todayDate.trim();
    let deletedHistoryCount = 0;
    let deletedReportsCount = 0;

    for (const [id, rec] of this.history.entries()) {
      if (rec.date < cutoffDate) {
        this.history.delete(id);
        deletedHistoryCount++;
      }
    }
    for (const [id, rec] of this.reports.entries()) {
      if (rec.date < cutoffDate) {
        this.reports.delete(id);
        deletedReportsCount++;
      }
    }
    return { deletedHistoryCount, deletedReportsCount };
  }

  async clearAllDailyUpdatesForDate(
    todayDate: string
  ): Promise<{ deletedUpdatesCount: number; markedOutdatedReportsCount: number }> {
    if (!todayDate || !/^\d{4}-\d{2}-\d{2}$/.test(todayDate.trim())) {
      throw new DailyUpdatesStorageError(
        'Invalid date provided for clearing today\'s daily updates.'
      );
    }

    const cleanDate = todayDate.trim();
    let deletedUpdatesCount = 0;
    let markedOutdatedReportsCount = 0;

    for (const [id, rec] of this.updates.entries()) {
      if (rec.date === cleanDate) {
        this.updates.delete(id);
        deletedUpdatesCount++;
      }
    }

    for (const [id, rep] of this.reports.entries()) {
      if (rep.date === cleanDate && !rep.finalizedAt) {
        this.reports.set(id, {
          ...rep,
          isOutdated: true,
          outdatedReason: 'All daily updates for today were cleared.',
        });
        markedOutdatedReportsCount++;
      }
    }

    return { deletedUpdatesCount, markedOutdatedReportsCount };
  }
}

export const dailyUpdatesDb: DailyUpdatesStoreAdapter = new IndexedDbDailyUpdatesStore();
