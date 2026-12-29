const path = require('path');
require('dotenv').config({
  path: path.join(__dirname, '../.env'), // backend/.env when this file is backend/src/server.js
})
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const logger = require('./utils/logger');

const authRoutes = require('./routes/auth');
const authAdsRoutes = require('./routes/authAds');
const authFirebaseRoutes = require('./routes/authFirebase');
const authAdmobRoutes = require('./routes/authAdmob');
const authAdsenseRoutes = require('./routes/authAdsense');
const sessionRoutes = require('./routes/session');
const usersRoutes = require('./routes/users');
const domainsRoutes = require('./routes/domains');
const reportsRoutes = require('./routes/reports');
const ordersRoutes = require('./routes/orders');
const inventoryRoutes = require('./routes/inventory');
const networkRoutes = require('./routes/network');
const adsRoutes = require('./routes/ads');
const adInsightsRoutes = require('./routes/adInsights');
const marketIntelRoutes = require('./routes/marketIntel');
const admobRoutes = require('./routes/admob');
const adsenseRoutes = require('./routes/adsense');
const roiRoutes = require('./routes/roi');
const presetsRoutes = require('./routes/presets');
const sheetsRoutes = require('./routes/sheets');
const aiRoutes = require('./routes/ai');
const { initDB } = require('./models/userStore');
const onboardRoutes = require('./routes/onboard');
const clientsRoutes = require('./routes/clients');

const app = express();
const PORT = process.env.PORT || 3001;

// ── Memory monitoring ───────────────────────────────────────────────


// Trust the first proxy hop so express-rate-limit can read X-Forwarded-For safely
app.set('trust proxy', 1);

// Security middleware
app.use(helmet());
app.use(compression());
app.use(express.json());

// CORS — compare without trailing slash (some proxies send Origin with `/`)
const normalizeOrigin = (o) => String(o || '').replace(/\/$/, '');
const allowedOrigins = [
  process.env.FRONTEND_URL || 'http://localhost:3000',
  'http://localhost:3000',
  'http://localhost:3099',
  'https://dashboard.mediamonetix.com',
  'https://www.dashboard.mediamonetix.com',
  ...(process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
].map(normalizeOrigin);

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests without Origin header (server-to-server, curl, etc.)
    if (!origin || allowedOrigins.includes(normalizeOrigin(origin))) {
      return callback(null, true);
    }
    // Deny without throwing — avoids noisy "Unhandled error" 500s
    logger.warn(`CORS blocked origin: ${origin}`);
    return callback(null, false);
  },
  credentials: true,
}));

// Rate limiting
// const limiter = rateLimit({
//   windowMs: 15 * 60 * 1000,
//   max: 100,
//   message: { error: 'Too many requests, please try again later.' }
// });
// app.use('/api/', limiter);

// ── Request timing logger ─────────────────────────────────────────────────────
// Logs every request with method, path, status, and duration.
// >5s requests are logged as WARN so they stand out in the console.
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    const slow = ms > 5000;
    logger[slow ? 'warn' : 'info'](
      `${req.method} ${req.path} → ${res.statusCode} in ${ms}ms${slow ? ' ⚠ SLOW (GAM?)' : ''}`
    );
  });
  next();
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

/**
 * Wait until Postgres accepts connections. During a Postgres restart/recovery (57P03 "shutting down" /
 * "starting up") exiting just makes PM2 respawn us every ~3s and every attempt fails the same way.
 */
async function waitForPostgres({ maxWaitMs = 5 * 60 * 1000 } = {}) {
  const { pool } = require('./db');
  const started = Date.now();
  let delay = 2000;
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query('SELECT 1');
      if (attempt > 1) logger.info(`[DB] PostgreSQL is back after ${attempt} attempts`);
      return;
    } catch (e) {
      if (Date.now() - started > maxWaitMs) throw e;
      logger.warn(`[DB] PostgreSQL not ready (${e.code || ''} ${e.message}) — retrying in ${delay}ms`);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 15000);
    }
  }
}

async function startServer() {
  try {
    await waitForPostgres();
  } catch (e) {
    logger.error('[DB] PostgreSQL still unavailable after waiting — continuing, init will likely fail:', e.message);
  }

  try {
    const { initSchema } = require('./db');
    await initSchema();
  } catch (e) {
    logger.warn('PostgreSQL schema init failed (non-fatal, continuing):', e.message);
  }

  try {
    await initDB();
  } catch (e) {
    logger.error(
      'User/session schema init failed — login will not work until tables users + user_sessions exist:',
      e.message
    );
    if (process.env.USE_PG_USERS === 'true') {
      throw e;
    }
  }

  // Routes
  app.use('/auth', authRoutes);              // GAM Google OAuth helper
  app.use('/auth/ads', authAdsRoutes);       // Google Ads OAuth
  app.use('/auth/firebase', authFirebaseRoutes); // Firebase Remote Config OAuth
  app.use('/auth/admob', authAdmobRoutes);   // AdMob OAuth
  app.use('/auth/adsense', authAdsenseRoutes); // AdSense OAuth
  app.use('/api/onboard', onboardRoutes);    // Public client self-onboard
  app.use('/api/clients', clientsRoutes);    // Client admin credential settings
  app.use('/api/ad-insights', adInsightsRoutes); // Ads apps / assets / keywords
  app.use('/api/market-intel', marketIntelRoutes); // Competitor ads (Transparency Center via SerpApi)
  app.use('/api/ads', adsRoutes);            // Google Ads accounts / mapping / expenses
  app.use('/api/admob', admobRoutes);        // AdMob accounts / overview
  app.use('/api/adsense', adsenseRoutes);    // AdSense accounts / overview
  app.use('/api/roi', roiRoutes);            // ROI summary
  app.use('/api/presets', presetsRoutes);    // Saved report presets (per user)
  app.use('/api/sheets', sheetsRoutes);      // Google Sheets export (per-user connected sheet)
  app.use('/api/ai', aiRoutes);              // AI status, settings, feedback, usage
  app.use('/api/auth', sessionRoutes);       // Dashboard user login/session
  app.use('/api/users', usersRoutes);        // Admin user management
  app.use('/api/domains', domainsRoutes);    // Domain / channel catalogue
  // Backfills wait while a report is running (see utils/activityGate).
  app.use('/api/reports', require('./utils/activityGate').reportActivity, reportsRoutes);
  app.use('/api/orders', ordersRoutes);
  app.use('/api/inventory', inventoryRoutes);
  app.use('/api/network', networkRoutes);

  // Global error handler
  app.use((err, req, res, next) => {
    logger.error('Unhandled error:', err);
    res.status(err.status || 500).json({
      error: err.message || 'Internal server error',
      ...(process.env.NODE_ENV === 'development' && { stack: err.stack })
    });
  });

  app.listen(PORT, async () => {
    logger.info(`AdNexus backend running on port ${PORT}`);

    // Explicit bootstrap after listen so a swallowed schema-init error cannot leave
    // production with zero gam_clients. Logs which env keys are present (not values).
    try {
      const { ensureBootstrapFromEnv, listActiveClients, listAllClientsPublic } = require('./models/clientStore');
      const boot = await ensureBootstrapFromEnv();
      const all = await listAllClientsPublic();
      const active = await listActiveClients();
      logger.info(
        `[tenancy] Startup clients: total=${all.length} active=${active.length}`
        + (boot ? ` bootstrapId=${boot.id}` : ' bootstrap=null')
      );
      if (!active.length) {
        logger.warn(
          '[tenancy] No active GAM clients after bootstrap. '
          + 'Need non-empty GAM_NETWORK_CODE + GOOGLE_CLIENT_ID/SECRET/REFRESH_TOKEN in the PM2 process env, '
          + 'then SYNC_GAM_CREDS_FROM_ENV=true and restart once (or Admin → Client settings).'
        );
      }
    } catch (e) {
      logger.warn('[tenancy] Startup bootstrap failed (non-fatal):', e.message);
    }

    // Heavy DDL + rollup rebuilds take table locks. Delay and serialize so the first
    // dashboard/login requests are not fighting ALTER/backfill (pool death spiral).
    const startupDdlDelayMs = Math.max(
      0,
      parseInt(process.env.STARTUP_DDL_DELAY_MS || '8000', 10) || 8000
    );
    setTimeout(async () => {
      try {
        const { finishTenantBackfill, ensureGrainMetricsColumn } = require('./db');
        await ensureGrainMetricsColumn();
        await finishTenantBackfill();
      } catch (e) {
        logger.warn('Tenant client_id backfill failed (non-fatal):', e.message);
      }

      // Rollup rebuild after DDL only — never in parallel with ALTER.
      // Still useful when SYNC_DISABLED (local dashboards need rollups), but deferred.
      try {
        const { listActiveClients } = require('./models/clientStore');
        const { runWithClient } = require('./utils/clientContext');
        const { backfillAllRollups } = require('./services/gamSyncService');
        const clients = await listActiveClients();
        for (const client of clients) {
          await runWithClient(client, async () => {
            const n = await backfillAllRollups('startup-rollup');
            if (n > 0) logger.info(`Startup rollup backfill client=${client.id.slice(0, 8)} wrote ≈${n} kpi row(s)`);
            // Fill-rate rollups for recent days (Reporting Total fill rate on long ranges).
            // Fill-rate (Postgres) and Ad Exchange requests (GAM) backfills are independent:
            // run them side by side so one does not wait hours for the other.
            // Local/dev: STARTUP_HEAVY_BACKFILL_DISABLED=true skips these (they hammer GAM + Postgres on every
            // restart and slow every page while they run). Hourly cron / manual backfill still cover recent days.
            if (process.env.STARTUP_HEAVY_BACKFILL_DISABLED === 'true') {
              logger.info('[startup] Heavy rollup backfills skipped (STARTUP_HEAVY_BACKFILL_DISABLED=true)');
              return;
            }
            await Promise.all([
              require('./services/reportGrainStore').backfillFillRollups(),
              require('./services/requestRollupStore').backfillRequestRollups(),
              require('./services/reportGrainStore').backfillRoiEarnRollups(),
            ]);
            // Country-grain summaries (Site / App ID / Device x Country). After the three above, not beside
            // them: it reads raw grain per day, so it must not add to the startup disk stampede.
            await require('./services/reportGrainStore').backfillCountryGrainRollups();
          });
        }
      } catch (e) {
        logger.warn('Startup rollup backfill failed (non-fatal):', e.message);
      }
    }, startupDdlDelayMs);
    if (startupDdlDelayMs > 0) {
      logger.info(`Startup DDL/rollup deferred ${startupDdlDelayMs}ms (avoid lock stampede)`);
    }

    // ── Redis connection (lazy, non-blocking)
    if (process.env.SYNC_DISABLED !== 'true') {
      try {
        const { redis } = require('./redisClient');
        await redis.connect().catch(() => {}); // already connected if lazyConnect resolved
      } catch (e) {
        logger.warn('Redis connect failed (non-fatal):', e.message);
      }
    }

    // ── BullMQ workers (hourly DB sync + on-demand report jobs) ────────────────
    if (process.env.SYNC_DISABLED !== 'true' && process.env.RUN_IN_PROCESS_WORKERS !== 'false') {
      try {
        const { startWorker, startReportWorker } = require('./workers/gamSyncWorker');
        const { startAdsWorker } = require('./workers/adsSyncWorker');
        const { startAdMobWorker, startAdSenseWorker } = require('./workers/publisherSyncWorker');
        startWorker();
        startReportWorker();
        startAdsWorker();
        startAdMobWorker();
        startAdSenseWorker();
      } catch (e) {
        logger.error('BullMQ worker failed to start — hourly sync jobs will NOT run:', e.message);
      }
    } else if (process.env.RUN_IN_PROCESS_WORKERS === 'false') {
      logger.info('In-process BullMQ workers skipped (RUN_IN_PROCESS_WORKERS=false)');
    }

    // ── Background GAM reconciliation (compare DB vs live, auto-fix) ─────────
    if (process.env.SYNC_DISABLED !== 'true') {
      setImmediate(async () => {
        try {
          const { listActiveClients } = require('./models/clientStore');
          const { runWithClient } = require('./utils/clientContext');
          const { runBootReconciliation } = require('./services/gamReconciliationService');
          const clients = await listActiveClients();
          for (const client of clients) {
            await runWithClient(client, () => runBootReconciliation());
          }
        } catch (e) {
          logger.warn('Reconciliation boot failed (non-fatal):', e.message);
        }
      });
    }

    // ── Cron jobs ─────────────────────────────────────────────────────────────
    if (process.env.SYNC_DISABLED !== 'true') {
      try {
        const { startCron } = require('./cron');
        startCron();
      } catch (e) {
        logger.warn('Cron start failed (non-fatal):', e.message);
      }
    }

    // Nightly AI pre-warm for pinned presets (off unless AI_PREWARM_ENABLED=true).
    try {
      require('./ai/presetAnalysis/prewarm').startPrewarmCron();
    } catch (e) {
      logger.warn('AI pre-warm schedule failed (non-fatal):', e.message);
    }

    // Competitor ads collection (off unless MARKET_INTEL_SYNC=true).
    try {
      require('./services/marketIntelCron').startMarketIntelCron();
    } catch (e) {
      logger.warn('Market Intel cron failed to start (non-fatal):', e.message);
    }

    // Weekly executive report (off unless AI_REPORT_ENABLED=true).
    try {
      require('./ai/report/cron').startReportCron();
    } catch (e) {
      logger.warn('AI weekly report schedule failed (non-fatal):', e.message);
    }

    // Nightly alert scan (off unless AI_ALERTS_ENABLED=true).
    try {
      require('./ai/alerts/cron').startAlertsCron();
    } catch (e) {
      logger.warn('AI alert schedule failed (non-fatal):', e.message);
    }

    // Re-fetch present + past when country/device dimensions are missing.
    if (process.env.SYNC_DISABLED !== 'true') {
      setImmediate(async () => {
        try {
          const { listActiveClients } = require('./models/clientStore');
          const { runWithClient } = require('./utils/clientContext');
          const clients = await listActiveClients();
          if (!clients.length) {
            logger.info('Startup sync skipped — no active GAM clients');
            return;
          }
          for (const client of clients) {
            await runWithClient(client, async () => {
          const {
            presentHasCountryAndDevice,
            listDatesMissingRichDims,
            syncDateRangeFromGAM,
          } = require('./services/gamSyncService');
          const { historicalRangeForPresets } = require('./utils/datetime');
          const { networkToday } = require('./services/networkTimezone');
          const { gamSyncQueue } = require('./queues/gamSync');
          const today = await networkToday(client);
          const hist = historicalRangeForPresets();
          const redisOk = process.env.REDIS_DISABLED !== 'true' && process.env.REDIS_URL;

          const presentRich = await presentHasCountryAndDevice();
          if (!presentRich) {
            logger.info(`Present sync: today (${today}) missing from report_present — enqueue lean sync-today`);
            if (redisOk) {
              const jobId = `sync-today-${client.id.slice(0, 8)}-${today}`.slice(0, 120);
              await gamSyncQueue.add('sync-today', {
                date: today,
                includeFull: false,
                clientId: client.id,
              }, {
                jobId,
                priority: 1,
                attempts: 3,
                backoff: { type: 'exponential', delay: 10000 },
              });
              logger.info('Present sync: enqueued lean sync-today → report_present');
            } else {
              await syncDateRangeFromGAM(today, today, 'sync-today');
              logger.info('Present sync: inline lean sync-today complete → report_present');
            }
          } else {
            logger.info(`Present sync: report_present already has today's (${today}) country + device rows`);
          }

          // Past window in report_daily only (yesterday / 7d / 30d). Lean — never block today.
          const missing = await listDatesMissingRichDims(hist.startDate, hist.endDate);
          if (missing.length) {
            logger.info(
              `Historical sync: ${missing.length} day(s) missing in report_daily `
              + `(${missing[0]} → ${missing[missing.length - 1]}).`
            );
            if (redisOk) {
              await gamSyncQueue.add('sync-backfill', {
                startDate: missing[0],
                endDate: missing[missing.length - 1],
                dates: missing,
                includeFull: false,
                clientId: client.id,
              }, {
                jobId: `sync-backfill-lean-${client.id.slice(0, 8)}-${today}`,
                priority: 10,
                attempts: 2,
                backoff: { type: 'fixed', delay: 60000 },
              });
              logger.info('Historical sync: enqueued lean sync-backfill → report_daily');
            } else {
              await syncDateRangeFromGAM(missing[0], missing[missing.length - 1], 'sync-backfill-inline');
              logger.info('Historical sync: inline lean backfill complete → report_daily');
            }
          } else {
            logger.info(
              `Historical sync: report_daily complete for ${hist.startDate} → ${hist.endDate}`
            );
          }
            });
          }
        } catch (e) {
          logger.warn('Country/device present+historical sync failed (non-fatal):', e.message);
        }
      });
    }

    // Pre-warm durable caches (filter-catalog from Postgres survives restart without Redis).
    setImmediate(async () => {
      try {
        const { cache } = require('./gam/client');
        const { kvGet } = require('./utils/kvCache');
        const { CATALOG_CACHE_KEY, catalogCacheKey } = require('./utils/inventoryCatalog');
        const { listActiveClients } = require('./models/clientStore');
        const { runWithClient } = require('./utils/clientContext');
        const { redisDel } = require('./redisClient');
        // Drop legacy shared key so networks cannot bleed across tenants.
        try { await redisDel(CATALOG_CACHE_KEY); } catch (_) { /* ignore */ }
        try { cache.del(CATALOG_CACHE_KEY); } catch (_) { /* ignore */ }

        const clients = await listActiveClients();
        let warmed = 0;
        for (const client of clients) {
          await runWithClient(client, async () => {
            const hit = await kvGet(CATALOG_CACHE_KEY);
            if (hit?.payload?.rows?.length) {
              cache.set(catalogCacheKey(), hit.payload, parseInt(process.env.CACHE_TTL, 10) || 3600);
              warmed += 1;
              logger.info(
                `Cache warm-up: filter catalog client=${String(client.id).slice(0, 8)}`
                + ` (${hit.payload.rows.length} rows)`
              );
            }
          });
        }
        if (!warmed) {
          logger.info('Cache warm-up: no persisted filter catalog yet (first GAM fetch will save it)');
        }
      } catch (e) {
        logger.warn('Cache warm-up (catalog) failed (non-fatal):', e.message);
      }
    });

    // Pre-warm the most common cache entries in the background so the first
    // real user request is served from cache instead of waiting for GAM.
    setImmediate(async () => {
        try {
          const { cache } = require('./gam/client');
          // Check if cache already has today's data (e.g. after a hot reload).
          const todayKey = cache.keys().find(k => k.startsWith('report_dashboard_full_') || k.startsWith('report_detailed_full_'));
          if (todayKey) {
            logger.info('Cache warm-up skipped — data already present');
            return;
          }
          logger.info('Cache warm-up: fetching today\'s programmatic overview…');
          const { todayInTZ } = require('./utils/datetime');
          const today = todayInTZ();
          // Hit the overview endpoint internally via a lightweight HTTP call
          // so the in-flight dedup map is shared and the response is cached.
          const axios = require('axios');
          const warmUrl = `http://localhost:${PORT}/api/reports/dashboard/overview?startDate=${today}&endDate=${today}`;
          const { getAllUsers, getUserById } = require('./models/userStore');
          const { generateTokens } = require('./middleware/auth');
          const users = await getAllUsers();
          const admin = users.find(u => u.role === 'admin');
          if (!admin) return;
          const fullAdmin = await getUserById(admin.id);
          if (!fullAdmin?.activeSessionId) {
            logger.info('Cache warm-up skipped — no active admin session');
            return;
          }
          const { accessToken: token } = generateTokens(fullAdmin, fullAdmin.activeSessionId);
          await axios.get(warmUrl, {
            headers: { Authorization: `Bearer ${token}` },
            timeout: 180000,
          }).catch(e => logger.warn('Cache warm-up overview error:', e.message));
          logger.info('Cache warm-up: done');
        } catch (e) {
          logger.warn('Cache warm-up failed (non-fatal):', e.message);
        }
      });
  });
}

startServer().catch((err) => {
  logger.error('Server failed to start:', err);
  process.exit(1);
});

module.exports = app;

