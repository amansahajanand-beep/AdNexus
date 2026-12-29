/**
 * Sync jobs must follow each Ad Manager network's own calendar day, not APP_TIMEZONE. Offline: no DB, Redis or GAM.
 *   node scripts/test-sync-network-day.js
 */
process.env.APP_TIMEZONE = 'Asia/Singapore';
process.env.REDIS_DISABLED = 'true';
const assert = require('assert');
const path = require('path');

const src = (p) => path.join(__dirname, '../src', p);
const stub = (p, exports) => { const id = require.resolve(src(p)); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const RealDate = Date;
const setNow = (iso) => {
  const now = new RealDate(iso).getTime();
  global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } };
};

const NY = { id: 'aaaaaaaa-0000-4000-8000-000000000001', name: 'NY', timeZone: 'America/New_York' };
const SG = { id: 'bbbbbbbb-0000-4000-8000-000000000002', name: 'SG', timeZone: 'Asia/Singapore' };
let added = [];
const queue = { async add(name, data, opts) { added.push({ name, ...data, jobId: opts.jobId }); }, async getJobs() { return []; }, async getJob() { return null; } };
let missingDays = [];
stub('db.js', { schemaQuery: async () => ({ rows: [] }), query: async (sql) => ({ rows: /generate_series/.test(sql) ? missingDays.map((d) => ({ report_date: d })) : [] }) });
stub('models/clientStore.js', { listActiveClients: async () => [NY, SG] });
stub('queues/gamSync.js', { gamSyncQueue: queue, isSyncQueueEnabled: () => true });
stub('queues/adsSync.js', { adsSyncQueue: queue });
stub('services/syncHealthStore.js', { recordCronEnqueue: async () => {} });

const { runWithClient } = require(src('utils/clientContext.js'));
const { networkToday } = require(src('services/networkTimezone.js'));
const { isGamJobAllowedDuringTodayPriority: allowed } = require(src('services/syncPriorityGate.js'));
const cron = require(src('cron/index.js'));
const jobs = (name, client) => added.filter((j) => j.name === name && j.clientId === client.id);

(async () => {
  // 02:00 on the 29th in Singapore, still 13:00 on the 28th in New York: the window that used to fail.
  setNow('2026-12-28T18:00:00Z');
  assert.strictEqual(await networkToday(NY), '2026-12-28');
  assert.strictEqual(await networkToday(SG), '2026-12-29');
  assert.strictEqual(await runWithClient(NY, () => networkToday()), '2026-12-28', 'defaults to the client in context');

  await cron.enqueueLeanToday({ reason: 'test' });
  assert.deepStrictEqual(jobs('sync-today', NY).map((j) => j.date), ['2026-12-28']);
  assert.deepStrictEqual(jobs('sync-today', SG).map((j) => j.date), ['2026-12-29']);
  assert.strictEqual(jobs('sync-day', NY).length, 0, 'no closed-day pull in the middle of the day');

  added = [];
  await cron.enqueueLeanYesterdayAndFullToday({ reason: 'test' });
  assert.deepStrictEqual(jobs('sync-day', NY).map((j) => j.date), ['2026-12-27']);
  assert.deepStrictEqual(jobs('sync-day', SG).map((j) => j.date), ['2026-12-28']);

  // The priority window keeps the network's real today and yesterday running.
  const day = (name, date) => allowed({ name, data: { date } }, '2026-12-28');
  assert(day('sync-today', '2026-12-28') && day('sync-day', '2026-12-27'));
  assert(!day('sync-today', '2026-12-29') && !day('sync-day', '2026-12-24'));

  // Just after New York midnight the closed day is pulled once more in full.
  added = [];
  setNow('2026-12-29T05:00:00Z');
  await cron.enqueueLeanToday({ reason: 'test' });
  assert.deepStrictEqual(jobs('sync-today', NY).map((j) => j.date), ['2026-12-29']);
  assert.deepStrictEqual(jobs('sync-day', NY).map((j) => j.date), ['2026-12-28']);
  assert.strictEqual(jobs('sync-day', SG).length, 0);

  // The gap drain starts from the most recent days, not from empty days before the network existed.
  added = [];
  missingDays = ['2025-12-29', '2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-12-24'];
  const { drainIncompleteHistory } = require(src('services/gamReconciliationService.js'));
  const res = await runWithClient(NY, () => drainIncompleteHistory());
  assert.strictEqual(res.endDate, '2026-12-28');
  assert.strictEqual(res.days[0], '2026-12-24');

  console.log('sync network day: all checks passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
