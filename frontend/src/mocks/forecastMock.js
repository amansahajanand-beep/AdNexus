/* Local mock mode only: a sample month-end forecast so the Forecast page can be previewed without a backend. */
const LABELS = { gam: 'Google Ad Manager', admob: 'AdMob', adsense: 'AdSense' };
const SCALE = { gam: 1, admob: 0.45, adsense: 0.3 };

export function mockForecast(product = 'gam') {
  const k = SCALE[product] || 1;
  const today = new Date();
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const elapsed = Math.max(3, Math.min(today.getUTCDate() - 1, daysInMonth - 5));
  const iso = (d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
  const actual = Array.from({ length: elapsed }, (_, i) => ({ date: iso(i + 1), value: Math.round((640 + i * 38 + ((i * 53) % 7) * 41) * k * 100) / 100 }));
  const mtd = actual.reduce((s, p) => s + p.value, 0);
  const daily = Math.round(actual.slice(-7).reduce((s, p) => s + p.value, 0) / 7 * 100) / 100;
  const remainingDays = daysInMonth - elapsed;
  const projected = Array.from({ length: remainingDays }, (_, i) => {
    const spread = daily * 0.18 * ((i + 1) / remainingDays + 0.3);
    return { date: iso(elapsed + i + 1), mid: daily, low: Math.max(0, daily - spread), high: daily + spread };
  });
  const remainingMid = daily * remainingDays;
  const half = Math.sqrt(remainingDays) * daily * 0.55;
  const lastTotal = Math.round(mtd * 2.6);
  const monthName = (mm) => new Date(Date.UTC(y, mm, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
  const figures = {
    ok: true, product, label: LABELS[product] || LABELS.gam, currency: 'USD', status: 'ahead',
    month: { name: monthName(m), start: iso(1), elapsedDays: elapsed, daysInMonth },
    lastMonth: { name: monthName((m + 11) % 12), total: lastTotal },
    mtd, remainingMid, remainingDays, dailyLevel: daily,
    paceVsLastMonthPct: 12.4, weekOverWeekPct: 6.8, target: null,
    projectedEnd: { low: mtd + remainingMid - half, mid: mtd + remainingMid, high: mtd + remainingMid + half },
    actual, projected, source: 'sample data',
    timezone: null,
    rules: {
      headline: `Projected ${monthName(m)} earnings are on pace to finish ahead of ${monthName((m + 11) % 12)}.`,
      explanation: `The projection is driven by what was earned in the first ${elapsed} days and a recent daily rate for the remaining ${remainingDays} days.`,
      points: [
        { text: 'Recent week-over-week pace is up against the prior week.', factIds: [] },
        { text: 'Watch whether the daily rate holds through the remaining days.', factIds: [] },
      ],
    },
  };
  return { ...figures.rules, figures, facts: {}, meta: { source: 'rules' } };
}
