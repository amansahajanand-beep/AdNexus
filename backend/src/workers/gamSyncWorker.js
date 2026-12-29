/**
 * BullMQ worker — processes all gam-sync jobs.
 * Runs in the same Node process (imported from server.js).
 *
 * Job types:
 *   sync-today     → report_grain Totals (unified grain)
 *   sync-extended  → AdX + Ad Server + Active View metrics merge
 *   sync-day       → one historical day
 *   sync-backfill  → calendar month / range until every day has KPI grain
 *   sync-fill-gaps → missing days in range (complete-month semantics)
 */
const { Worker, DelayedError } = require('bullmq');
const { redisSet, TTL, createBullmqConnection, isTransientRedisError } = require('../redisClient');
const logger     = require('../utils/logger');
const {
  streamSyncFromGAM,
  syncDateRangeFromGAM,
  syncCompleteDateRangeFromGAM,
  invalidateCacheForDate,
  logSync,
} = require('../services/gamSyncService');
const {
  isTodayPriorityActive,
  isGamJobAllowedDuringTodayPriority,
  getTodayPriorityDeferMs,
  TodayPriorityYieldError,
} = require('../services/syncPriorityGate');
const { todayInTZ, shiftYMD } = require('../utils/datetime');
const { runWithClient } = require('../utils/clientContext');
const { getClientById, ensureBootstrapFromEnv } = require('../models/clientStore');
const { networkToday } = require('../services/networkTimezone');

/** In-process guards so extended never stampedes the PG pool alongside sync-today. */
let syncTodayRunning = 0;
let syncExtendedRunning = 0;
/** One in-flight sync-today per network in this process (duplicates wait). */
const syncTodayByClient = new Map();

async function deferJob(job, delayMs, reason) {
  const ms = Math.max(15_000, delayMs | 0);
  logger.info(
    `[gam-sync] Deferring "${job.name}" id=${job.id} for ${Math.round(ms / 1000)}s (${reason})`
  );
  if (job.token) {
    await job.moveToDelayed(Date.now() + ms, job.token);
    throw new DelayedError();
  }
  throw new TodayPriorityYieldError(`Defer ${job.name} — no job token`);
}

async function deferForTodayPriority(job) {
  await deferJob(job, await getTodayPriorityDeferMs(), 'today-priority');
}

function getGAMHelpers() {
  const { getHelpers, helpersReady } = require('../services/gamHelpers');
  return helpersReady() ? getHelpers() : null;
}

function buildTargetDates(jobData = {}) {
  const { date, dates, days, startDate, endDate } = jobData;
  if (Array.isArray(dates) && dates.length) return [...dates].sort();
  if (startDate && endDate) {
    const out = [];
    let cursor = startDate;
    while (cursor <= endDate) {
      out.push(cursor);
      cursor = shiftYMD(cursor, 1);
    }
    return out;
  }
  if (date) return [date];
  if (days) {
    const today = todayInTZ();
    const out = [];
    for (let i = 0; i < days; i++) out.push(shiftYMD(today, -i));
    return out.sort();
  }
  return [];
}

async function processJob(job) {
  let client = null;
  try {
    if (job.data?.clientId) client = await getClientById(job.data.clientId);
    if (!client) client = await ensureBootstrapFromEnv();
  } catch (e) {
    logger.warn(`[gam-sync] client load failed: ${e.message}`);
  }
  if (!client) {
    logger.warn(`[gam-sync] Job "${job.name}" skipped — no GAM client`);
    return;
  }
  return runWithClient(client, () => processJobInner(job));
}

async function demoteStaleSyncToday(job) {
  const today = await networkToday();
  const day = job.data?.date ? String(job.data.date).slice(0, 10) : '';
  if (!day || day === today) return false;

  logger.warn(
    `[gam-sync] stale sync-today id=${job.id} date=${day} (today=${today}) — demoting to sync-day`
  );
  const cid = job.data?.clientId;
  if (cid) {
    try {
      const { gamSyncQueue } = require('../queues/gamSync');
      await gamSyncQueue.add('sync-day', {
        date: day,
        includeFull: false,
        clientId: cid,
      }, {
        jobId: `sync-day-${String(cid).slice(0, 8)}-${day}-from-stale-today`,
        priority: 3,
        attempts: 2,
        backoff: { type: 'exponential', delay: 20000 },
      });
    } catch (e) {
      if (!/JobId|already exists|duplicat/i.test(e.message || '')) {
        logger.warn(`[gam-sync] failed to requeue stale day ${day}: ${e.message}`);
      }
    }
  }
  await logSync(job.name, 'skipped', 0, `stale date ${day} (today=${today})`);
  return true;
}

async function processJobInner(job) {
  logger.info(`[gam-sync] Processing job "${job.name}" id=${job.id}`);

  if (job.name === 'sync-today' && await demoteStaleSyncToday(job)) {
    return;
  }

  // Hourly window: only today (and light reconcile) jobs run; backfill yields/defers.
  if (await isTodayPriorityActive() && !isGamJobAllowedDuringTodayPriority(job, await networkToday())) {
    await deferForTodayPriority(job);
  }

  if (job.name === 'archive-cold-data') {
    try {
      const { archiveColdDaysForClient } = require('../services/reportArchiveService');
      const { requireClientId } = require('../utils/clientContext');
      const archived = await archiveColdDaysForClient(requireClientId());
      await logSync(job.name, 'success', archived);
      logger.info(`[gam-sync] Job "${job.name}" done — ${archived} day(s) archived`);
    } catch (err) {
      logger.error(`[gam-sync] Job "${job.name}" failed:`, err.message);
      await logSync(job.name, 'failed', 0, err.message);
      throw err;
    }
    return;
  }

  if (job.name === 'reconcile-day') {
    const day = job.data?.date;
    if (!day) {
      logger.warn('[gam-sync] reconcile-day missing date');
      return;
    }
    try {
      const { reconcileDayJob } = require('../services/gamReconciliationService');
      const res = await reconcileDayJob(day);
      await logSync(job.name, 'success', res.action === 'fix' ? 1 : 0);
      logger.info(`[gam-sync] reconcile-day ${day} → ${res.action} delta=${res.deltaPct}%`);
    } catch (err) {
      await logSync(job.name, 'failed', 0, err.message);
      throw err;
    }
    return;
  }

  if (job.name === 'reconcile-range') {
    const start = job.data?.startDate;
    const end = job.data?.endDate;
    if (!start || !end) {
      logger.warn('[gam-sync] reconcile-range missing dates');
      return;
    }
    try {
      const { fixRange } = require('../services/gamReconciliationService');
      const res = await fixRange(start, end);
      const n = Number(res.fixed?.length) || 0;
      await logSync(job.name, 'success', n);
      logger.info(
        `[gam-sync] reconcile-range ${start}..${end} checked=${res.checked}`
        + ` divergent=${res.divergent} fixes=${n}`
      );
    } catch (err) {
      await logSync(job.name, 'failed', 0, err.message);
      throw err;
    }
    return;
  }

  if (job.name === 'sync-network-kpi') {
    const day = job.data?.date;
    if (!day) {
      logger.warn('[gam-sync] sync-network-kpi missing date');
      return;
    }
    try {
      if (!getGAMHelpers()) {
        logger.warn('[gam-sync] GAM helpers not available — skipping network_kpi');
        await logSync(job.name, 'skipped', 0, 'helpers not ready');
        return;
      }
      const totalUpserted = await streamSyncFromGAM(day, day, job.name, { kpiOnly: true });
      await invalidateCacheForDate(day);
      const { compareDay } = require('../services/gamReconciliationService');
      const { updateNetworkReconciliation, writeReconciliationLog } = require('../services/networkRollupStore');
      const cmp = await compareDay(day);
      if (cmp.gamRev != null && cmp.ok) {
        await updateNetworkReconciliation(day, {
          gamRevenue: cmp.gamRev,
          deltaPct: cmp.deltaPct,
          impressions: cmp.gamImp || cmp.dbImp,
          revenue: cmp.gamRev,
        });
        await writeReconciliationLog(day, cmp.dbRev, cmp.gamRev, cmp.deltaPct, 'ok');
      } else if (cmp.gamRev != null) {
        await writeReconciliationLog(day, cmp.dbRev, cmp.gamRev, cmp.deltaPct, 'divergent');
        logger.warn(
          `[gam-sync] sync-network-kpi ${day} still off after pull: db=${cmp.dbRev} gam=${cmp.gamRev}`
        );
      }
      await logSync(job.name, 'success', totalUpserted);
      logger.info(`[gam-sync] Job "${job.name}" done — ${totalUpserted} rows (${day})`);
    } catch (err) {
      await logSync(job.name, 'failed', 0, err.message);
      throw err;
    }
    return;
  }

  if (job.name === 'promote-present') {
    logger.info(`[gam-sync] Job "${job.name}" skipped — report_grain unified storage`);
    await logSync(job.name, 'success', 0);
    return;
  }

  const targetDates = buildTargetDates(job.data || {});
  if (!targetDates.length) {
    logger.warn(`[gam-sync] Job "${job.name}" has no target dates, skipping`);
    return;
  }

  const startDate = targetDates[0];
  const endDate = targetDates[targetDates.length - 1];
  let totalUpserted = 0;

  try {
    if (!getGAMHelpers()) {
      logger.warn('[gam-sync] GAM helpers not available — skipping GAM call');
      await logSync(job.name, 'skipped', 0, 'helpers not ready');
      return;
    }

    if (job.name === 'sync-today') {
      const day = await networkToday();
      const cid = String(job.data?.clientId || '');
      // Drop legacy/duplicate job ids — only the stable per-day id may run.
      try {
        const { syncTodayJobId } = require('../cron');
        const expected = syncTodayJobId(cid, day);
        if (expected && String(job.id) !== expected) {
          logger.info(
            `[gam-sync] skip duplicate sync-today id=${job.id} (canonical=${expected})`
          );
          await logSync(job.name, 'skipped', 0, `duplicate id ${job.id}`);
          return;
        }
      } catch (_) { /* cron helpers optional */ }
      if (cid && syncTodayByClient.has(cid) && syncTodayByClient.get(cid) !== String(job.id)) {
        await deferJob(job, 120_000, `sync-today already running for client=${cid.slice(0, 8)}`);
      }
      // Prefer finishing one network before starting another when concurrency>1.
      if (syncTodayRunning > 0 && (!cid || !syncTodayByClient.has(cid))) {
        await deferJob(job, 90_000, 'another sync-today in progress');
      }
      const timeoutMs = Math.max(
        5 * 60_000,
        // Large networks often need >20m under multi-tenant DB + GAM load.
        parseInt(process.env.SYNC_TODAY_JOB_TIMEOUT_MS || String(30 * 60_000), 10) || 30 * 60_000
      );
      syncTodayRunning += 1;
      if (cid) syncTodayByClient.set(cid, String(job.id));
      try {
        totalUpserted = await Promise.race([
          streamSyncFromGAM(day, day, job.name),
          new Promise((_, reject) => {
            setTimeout(() => {
              const err = new Error(`sync-today timed out after ${Math.round(timeoutMs / 1000)}s`);
              err.code = 'SYNC_TODAY_TIMEOUT';
              reject(err);
            }, timeoutMs);
          }),
        ]);
      } finally {
        syncTodayRunning = Math.max(0, syncTodayRunning - 1);
        if (cid && syncTodayByClient.get(cid) === String(job.id)) {
          syncTodayByClient.delete(cid);
        }
      }
      await invalidateCacheForDate(day);
    } else if (job.name === 'sync-extended') {
      // AdX + Ad Server + Active View → merge into grain.metrics (no Totals overwrite).
      if (syncTodayRunning > 0) {
        await deferJob(job, 120_000, 'sync-today still running');
      }
      syncExtendedRunning += 1;
      if (syncExtendedRunning > 1) {
        syncExtendedRunning -= 1;
        await deferJob(job, 90_000, 'another sync-extended running');
      }
      const day = targetDates[0];
      const timeoutMs = Math.max(
        10 * 60_000,
        parseInt(process.env.SYNC_EXTENDED_JOB_TIMEOUT_MS || String(45 * 60_000), 10) || 45 * 60_000
      );
      try {
        totalUpserted = await Promise.race([
          streamSyncFromGAM(day, day, job.name, { extendedOnly: true }),
          new Promise((_, reject) => {
            setTimeout(() => {
              const err = new Error(`sync-extended timed out after ${Math.round(timeoutMs / 1000)}s`);
              err.code = 'SYNC_EXTENDED_TIMEOUT';
              reject(err);
            }, timeoutMs);
          }),
        ]);
        await invalidateCacheForDate(day);
      } finally {
        syncExtendedRunning = Math.max(0, syncExtendedRunning - 1);
      }
    } else if (job.name === 'sync-day') {
      const day = targetDates[0];
      totalUpserted = await streamSyncFromGAM(day, day, job.name);
      await invalidateCacheForDate(day);
    } else if (job.name === 'sync-fill-gaps') {
      const start = job.data?.startDate || targetDates[0];
      const end = job.data?.endDate || targetDates[targetDates.length - 1];
      // Full-range completeness: fill gaps, then verify/retry via complete path.
      totalUpserted = await syncCompleteDateRangeFromGAM(start, end, job.name);
    } else if (job.name === 'sync-backfill' && Array.isArray(job.data?.dates) && job.data.dates.length) {
      // Sparse missing-day list: still complete the full enclosing range (1..N of month).
      totalUpserted = await syncCompleteDateRangeFromGAM(startDate, endDate, job.name);
    } else if (job.name === 'sync-full-range' || job.name === 'sync-full-today' || job.name === 'sync-full-backfill' || job.name === 'promote-full-present') {
      logger.info(`[gam-sync] ${job.name} skipped — report_full_* warehouse retired`);
      return;
    } else if (job.name === 'sync-backfill' || job.data?.completeMonth) {
      // Calendar-month backfill: do not stop after newest 7-day windows only.
      totalUpserted = await syncCompleteDateRangeFromGAM(startDate, endDate, job.name);
    } else {
      totalUpserted = await syncDateRangeFromGAM(startDate, endDate, job.name);
    }

    await logSync(job.name, 'success', totalUpserted);
    logger.info(`[gam-sync] Job "${job.name}" done — ${totalUpserted} rows written (${startDate} → ${endDate})`);
  } catch (err) {
    if (err instanceof DelayedError) throw err;
    if (err?.yieldToToday || err instanceof TodayPriorityYieldError) {
      await deferForTodayPriority(job);
    }
    logger.error(`[gam-sync] Job "${job.name}" failed:`, err.message);
    await logSync(job.name, 'failed', totalUpserted, err.message);
    throw err;
  }
}

function scheduleDrainAfterJob(job) {
  if (!job || job.name === 'archive-cold-data') return;
  setImmediate(() => {
    drainAfterJob(job).catch((e) => logger.warn(`[gam-sync] drain after ${job.name}:`, e.message));
  });
}

async function drainAfterJob(job) {
  // Don't enqueue more historical work while today-priority window is open.
  if (await isTodayPriorityActive()) {
    logger.info(`[gam-sync] skip drain after ${job.name} — today-priority active`);
    return;
  }
  // Only drip history after hot-path jobs. Draining after every backfill/month job
  // re-floods the queue and starves sync-today.
  if (job.name !== 'sync-today' && job.name !== 'sync-day') return;
  let client = null;
  try {
    if (job.data?.clientId) client = await getClientById(job.data.clientId);
    if (!client) client = await ensureBootstrapFromEnv();
  } catch (_) { /* ignore */ }
  if (!client) return;
  const { drainIncompleteHistory } = require('../services/gamReconciliationService');
  await runWithClient(client, () => drainIncompleteHistory());
}

function startWorker() {
  if (process.env.REDIS_DISABLED === 'true' || process.env.SYNC_DISABLED === 'true' || !process.env.REDIS_URL) {
    logger.info('BullMQ worker disabled; skipping Redis-backed worker startup');
    return null;
  }

  // Default 2 — leave PG pool headroom for Dashboard/Reporting during sync.
  const syncConcurrency = Math.min(5, Math.max(1, parseInt(process.env.GAM_SYNC_CONCURRENCY || '2', 10) || 2));
  const { bullmqPrefix } = require('../queues/gamSync');
  const prefix = bullmqPrefix();
  const workerOpts = {
    connection: createBullmqConnection('BullMQ gam-sync worker'),
    concurrency: syncConcurrency,
    // Align lock with sync-today timeout so dead workers release zombies faster.
    lockDuration: Math.max(
      10 * 60 * 1000,
      parseInt(process.env.SYNC_TODAY_JOB_TIMEOUT_MS || String(30 * 60_000), 10) || 30 * 60_000
    ) + 60_000,
    stalledInterval: 2 * 60 * 1000,
    maxStalledCount: 1,
  };
  if (prefix) workerOpts.prefix = prefix;
  const worker = new Worker('gam-sync', processJob, workerOpts);

  worker.on('completed', (job) => {
    const ms = job.finishedOn - job.processedOn;
    logger.info(`[gam-sync] Job "${job.name}" completed in ${ms}ms`);
    scheduleDrainAfterJob(job);
  });

  worker.on('failed', (job, err) => {
    if (job.attemptsMade < job.opts.attempts) {
      logger.warn(`[gam-sync] Job "${job.name}" attempt ${job.attemptsMade} failed, will retry: ${err.message}`);
    } else {
      logger.error(`[gam-sync] Job "${job.name}" permanently failed after ${job.attemptsMade} attempts: ${err.message}`);
      scheduleDrainAfterJob(job);
    }
  });

  worker.on('error', (err) => {
    if (isTransientRedisError(err) || /max requests limit exceeded/i.test(err.message || '')) {
      logger.warn(`[gam-sync] Worker Redis issue: ${err.message}`);
      return;
    }
    logger.error('[gam-sync] Worker error:', err.message);
  });

  logger.info(
    `BullMQ gam-sync worker started (concurrency=${syncConcurrency}, stalledInterval=2m`
    + `${prefix ? `, prefix=${prefix}` : ''})`
  );
  return worker;
}

function startReportWorker() {
  if (process.env.REDIS_DISABLED === 'true' || process.env.SYNC_DISABLED === 'true' || !process.env.REDIS_URL) {
    logger.info('BullMQ report worker disabled; skipping gam-report worker startup');
    return null;
  }

  const { bullmqPrefix } = require('../queues/gamSync');
  const prefix = bullmqPrefix();
  const reportOpts = {
    connection: createBullmqConnection('BullMQ gam-report worker'),
    concurrency: 1,
    lockDuration: 15 * 60 * 1000,
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 1,
  };
  if (prefix) reportOpts.prefix = prefix;
  const reportWorker = new Worker('gam-report', async (job) => {
    let client = null;
    try {
      if (job.data?.clientId) client = await getClientById(job.data.clientId);
    if (!client) client = await ensureBootstrapFromEnv();
    } catch (e) {
      logger.warn(`[gam-report] client load failed: ${e.message}`);
    }
    if (!client) {
      logger.warn('[gam-report] skipped — no GAM client');
      return;
    }
    return runWithClient(client, () => processReportJob(job));
  }, reportOpts);

  reportWorker.on('completed', (job) => logger.info(`[gam-report] Job ${job.id} completed`));
  reportWorker.on('failed', (job, err) => logger.error(`[gam-report] Job ${job.id} failed: ${err.message}`));
  reportWorker.on('error', (err) => {
    if (isTransientRedisError(err) || /max requests limit exceeded/i.test(err.message || '')) {
      logger.warn(`[gam-report] Worker Redis issue: ${err.message}`);
      return;
    }
    logger.error('[gam-report] Worker error:', err.message);
  });

  logger.info('BullMQ gam-report worker started (concurrency=1, user jobs priority=1)');
  return reportWorker;
}

async function processReportJob(job) {
    const data = job.data || {};
    const { startDate, endDate } = data;
    if (!startDate || !endDate) {
      logger.warn('[gam-report] Job missing dates, skipping');
      return;
    }

    // Custom Reporting query → report_adhoc (async, no HTTP wait)
    if (job.name === 'adhoc-report') {
      logger.info(`[gam-report] Processing adhoc-report ${startDate} → ${endDate} id=${job.id}`);
      try {
        const helpers = getGAMHelpers();
        const token = helpers?.getToken ? await helpers.getToken() : null;
        if (!token || !helpers?.runDetailedReport) {
          throw new Error('GAM helpers unavailable for adhoc-report');
        }
        const gamFilters = {
          startDate,
          endDate,
          country: data.country,
          reportDimensions: data.reportDimensions,
          reportMetrics: data.reportMetrics,
        };
        const result = await helpers.runDetailedReport(gamFilters, token, {
          fastMode: true,
          compatOnly: true,
          skipAdUnitPql: true,
        });
        const { persistAdhocRows, buildAdhocQueryHash } = require('../services/gamSyncService');
        const queryHash = data.queryHash || buildAdhocQueryHash(gamFilters);
        const cacheKey = data.cacheKey;
        if (Array.isArray(result?.rows) && result.rows.length) {
          await persistAdhocRows(result.rows, {
            queryHash,
            startDate,
            endDate,
            dimKeys: Array.isArray(data.reportDimensions) ? data.reportDimensions : [],
            metricKeys: Array.isArray(data.reportMetrics) ? data.reportMetrics : [],
            syncType: 'adhoc-report',
          });
          if (cacheKey) {
            try {
              await redisSet(cacheKey, {
                rows: result.rows,
                // Keep the full warning: GAM may have dropped columns it cannot
                // serve with these dimensions, and the UI explains that.
                reportWarning: result.reportWarning || null,
                reportWarningSkipped: result.reportWarningSkipped || [],
                reportWarningUsed: result.reportWarningUsed || [],
                reportWarningUsedIds: result.reportWarningUsedIds || [],
                reportWarningUsedMetricIds: result.reportWarningUsedMetricIds || [],
                reportWarningSubstitutions: result.reportWarningSubstitutions || [],
              }, TTL.REPORT);
            } catch (_) { /* ignore */ }
          }
        } else if (cacheKey) {
          // GAM has nothing for this dim/metric combo. Remember that briefly so the
          // Reporting page answers "no data" instead of polling "building" forever.
          try {
            await redisSet(`${cacheKey}:empty`, {
              empty: true,
              completedAt: Date.now(),
            }, TTL.REPORT_EMPTY);
          } catch (_) { /* ignore */ }
        }
        logger.info(`[gam-report] adhoc-report done (${result?.rows?.length || 0} rows)`);
      } catch (e) {
        logger.error('[gam-report] adhoc-report failed:', e.message);
        throw e;
      }
      return;
    }

    // Programmatic channel report — fill Redis so /programmatic can serve without blocking.
    if (job.name === 'programmatic-report') {
      logger.info(`[gam-report] Processing programmatic-report ${startDate} → ${endDate} id=${job.id}`);
      try {
        const helpers = getGAMHelpers();
        const token = helpers?.getToken ? await helpers.getToken() : null;
        if (!token || !helpers?.runProgrammaticReport) {
          throw new Error('GAM helpers unavailable for programmatic-report');
        }
        const { rows } = await helpers.runProgrammaticReport({
          startDate,
          endDate,
          country: data.country,
        }, token);
        const payload = {
          rows: rows || [],
          startDate,
          endDate,
          isMock: false,
          // Flag a finished-but-empty run so the API stops replying "building".
          empty: !(rows || []).length,
          status: (rows || []).length ? undefined : 'empty',
        };
        const cacheKey = data.cacheKey
          || `report_programmatic_resp_v1_${startDate}_${endDate}_all`;
        await redisSet(
          cacheKey,
          payload,
          payload.empty ? TTL.REPORT_EMPTY : TTL.REPORT
        );
        logger.info(`[gam-report] programmatic-report done (${payload.rows.length} rows)`);
      } catch (e) {
        logger.error('[gam-report] programmatic-report failed:', e.message);
        throw e;
      }
      return;
    }

    logger.info(`[gam-report] Processing user-report ${startDate} → ${endDate} id=${job.id}`);
    try {
      const count = await syncDateRangeFromGAM(startDate, endDate, job.name || 'user-report');
      // Do not reload+cache full grain into Redis after sync (OOM + quota).
      logger.info(`[gam-report] user-report job completed (${count} rows written)`);
    } catch (e) {
      logger.error('[gam-report] user-report failed:', e.message);
      throw e;
    }
}

module.exports = { startWorker, startReportWorker, processJob };
