/* Additive mock data for the ROI pages (GAM /roi, AdMob /admob/roi, AdSense /adsense/roi). Dev mock mode only. */
const r2 = (n) => Math.round(n * 100) / 100;
const pct = (earn, cost) => (cost > 0 ? r2(((earn - cost) / cost) * 100) : null);

function days(start, end) {
  const out = [];
  const s = new Date(`${start || '2026-11-22'}T00:00:00Z`);
  const e = new Date(`${end || start || '2026-11-28'}T00:00:00Z`);
  for (let t = e.getTime(), n = 0; t >= s.getTime() && n < 14; t -= 86400000, n += 1) out.push(new Date(t).toISOString().slice(0, 10));
  return out.reverse();
}
const wave = (i, k) => 1 + 0.2 * Math.sin(i * 0.9 + k);

export const ROI_ACCOUNTS = [
  { id: 'acc-1', descriptiveName: 'Nova Games MCC', customerId: '1234567890', spend: 5210.4, appSpend: 5210.4, linked: true },
  { id: 'acc-2', descriptiveName: 'Pixel Apps Ads', customerId: '9876543210', spend: 2480.15, appSpend: 2480.15, linked: true },
];
export const ROI_CAMPAIGNS = [
  { campaignId: 'c1', campaignName: 'Puzzle Quest - US Install', accountName: 'Nova Games MCC', adsAccountId: 'acc-1' },
  { campaignId: 'c2', campaignName: 'Word Connect - IN Install', accountName: 'Nova Games MCC', adsAccountId: 'acc-1' },
  { campaignId: 'c3', campaignName: 'Racing Rivals - Global', accountName: 'Pixel Apps Ads', adsAccountId: 'acc-2' },
];
export const ROI_COUNTRIES = [
  { code: 'US', name: 'United States', spend: 3400 }, { code: 'IN', name: 'India', spend: 1800 },
  { code: 'GB', name: 'United Kingdom', spend: 1500 }, { code: 'BR', name: 'Brazil', spend: 990 },
];
const APPS = [
  { key: 'com.novagames.puzzlequest', acc: 'acc-1', spend: 1.0, earnX: 1.55 },
  { key: 'com.novagames.wordconnect', acc: 'acc-1', spend: 0.7, earnX: 0.8 },
  { key: 'com.pixelapps.racingrivals', acc: 'acc-2', spend: 0.9, earnX: 1.2 },
];
const SITES = [{ key: 'finance11.example.com', acc: 'acc-1', earn: 260 }, { key: 'news2.example.com', acc: 'acc-2', earn: 140 }];
const CTRY = [['US', 'United States', 1.0], ['IN', 'India', 0.55], ['GB', 'United Kingdom', 0.45], ['BR', 'Brazil', 0.3]];

function target(c, ci, t, ds) {
  const acct = ROI_ACCOUNTS.find((a) => a.id === t.acc);
  const isSite = !!t.earn;
  const mk = (d, i) => {
    const w = wave(i, ci);
    const adsSpend = isSite ? 0 : r2(210 * c[2] * t.spend * w);
    const earn = r2(isSite ? (t.earn * c[2] * w) / ds.length : adsSpend * t.earnX * (0.9 + 0.1 * wave(i, 2)));
    const impressions = Math.round((adsSpend || earn) * 190);
    const clicks = Math.round(impressions * 0.021);
    return {
      date: d, adsSpend, earn, otherExpenses: 0, profitSpend: r2(earn - adsSpend), profitExpense: earn,
      roiSpendPercent: isSite ? null : pct(earn, adsSpend), roiExpensePercent: null,
      impressions, clicks, conversions: Math.round(clicks * 0.06),
    };
  };
  const rows = ds.map(mk);
  const sum = (k) => r2(rows.reduce((a, r) => a + r[k], 0));
  const adsSpend = sum('adsSpend');
  const earn = sum('earn');
  const impressions = rows.reduce((a, r) => a + r.impressions, 0);
  const clicks = rows.reduce((a, r) => a + r.clicks, 0);
  const base = {
    countryCode: c[0], adsAccountId: t.acc, accountName: acct.descriptiveName, customerId: acct.customerId,
    targetType: isSite ? 'site' : 'app', targetKey: t.key, earnOnly: isSite,
  };
  const withCtr = (r) => ({
    ...base, ...r,
    ctr: r.impressions ? r2((r.clicks / r.impressions) * 100) : null,
    ecpm: r.impressions ? r2((r.adsSpend / r.impressions) * 1000) : null,
  });
  return {
    total: withCtr({
      adsSpend, earn, otherExpenses: 0, profitSpend: r2(earn - adsSpend), profitExpense: earn,
      roiSpendPercent: isSite ? null : pct(earn, adsSpend), roiExpensePercent: null, impressions, clicks, conversions: Math.round(clicks * 0.06),
    }),
    daily: rows.map(withCtr),
  };
}

export function mockRoiSummary(params = {}) {
  const ds = days(params.start, params.end);
  const countryTargetBreakdown = [];
  const countryTargetDailyBreakdown = [];
  CTRY.forEach((c, ci) => [...APPS, ...SITES].forEach((t) => {
    if (t.earn && ci > 1) return;
    const { total, daily } = target(c, ci, t, ds);
    countryTargetBreakdown.push(total);
    countryTargetDailyBreakdown.push(...daily);
  }));
  const countryBreakdown = CTRY.map((c) => {
    const rows = countryTargetBreakdown.filter((r) => r.countryCode === c[0]);
    const s = (k) => r2(rows.reduce((a, r) => a + r[k], 0));
    const adsSpend = s('adsSpend');
    const earn = s('earn');
    const impressions = s('impressions');
    const clicks = s('clicks');
    return {
      countryCode: c[0], countryName: c[1], adsSpend, earn, otherExpenses: 0, profitSpend: r2(earn - adsSpend), profitExpense: earn,
      roiSpendPercent: pct(earn, adsSpend), roiExpensePercent: null, impressions, clicks, conversions: Math.round(clicks * 0.06),
      ctr: impressions ? r2((clicks / impressions) * 100) : null, ecpm: impressions ? r2((adsSpend / impressions) * 1000) : null,
    };
  }).filter((c) => c.adsSpend || c.earn);
  const adsSpend = r2(countryBreakdown.reduce((a, c) => a + c.adsSpend, 0));
  const earn = r2(countryBreakdown.reduce((a, c) => a + c.earn, 0));
  const impressions = countryBreakdown.reduce((a, c) => a + c.impressions, 0);
  const clicks = countryBreakdown.reduce((a, c) => a + c.clicks, 0);
  const summary = {
    adsSpend, adsSpendCurrency: 'USD', otherExpenses: 0, totalCost: adsSpend, earn, profitSpend: r2(earn - adsSpend), profitExpense: earn,
    profit: r2(earn - adsSpend), roiSpendPercent: pct(earn, adsSpend), roiPercent: pct(earn, adsSpend), impressions, clicks,
    conversions: Math.round(clicks * 0.06), ctr: r2((clicks / impressions) * 100), ecpm: r2((adsSpend / impressions) * 1000),
    mappedSpend: adsSpend, unmappedSpend: 0, accountsWithSpend: 2,
  };
  if (params.breakdownOnly) return { countryBreakdown, countryTargetBreakdown, countryTargetDailyBreakdown, spendCurrency: 'USD' };
  return { summary, accounts: ROI_ACCOUNTS, rows: [], spendCurrency: 'USD', expenses: [], generalExpenses: [] };
}

/** AdMob / AdSense publisher ROI: per app (or site) with day rows. */
export function mockPublisherRoi(params = {}, kind = 'admob') {
  const ds = days(params.startDate, params.endDate);
  const items = kind === 'admob'
    ? [['Puzzle Quest Saga', 'com.novagames.puzzlequest', 'Android', 1.0, 1.5], ['Word Connect Pro', 'com.novagames.wordconnect', 'iOS', 0.7, 0.8], ['Racing Rivals 3D', 'com.pixelapps.racing', 'Android', 0.9, 1.2]]
    : [['finance11.example.com', '', '', 1.0, 1.4], ['news2.example.com', '', '', 0.6, 0.7], ['recipes.example.org', '', '', 0.4, 1.1]];
  const list = items.map(([name, storeId, platform, sp, ex], k) => {
    const dayRows = ds.map((d, i) => {
      const adsSpend = r2(230 * sp * wave(i, k));
      const earnings = r2(adsSpend * ex * (0.92 + 0.08 * wave(i, 3)));
      const adsImpressions = Math.round(adsSpend * 210);
      const adsClicks = Math.round(adsImpressions * 0.02);
      return { date: d, adsSpend, earnings, profit: r2(earnings - adsSpend), roiPercent: pct(earnings, adsSpend), adsImpressions, adsClicks, conversions: Math.round(adsClicks * 0.06) };
    });
    const s = (key) => r2(dayRows.reduce((a, r) => a + r[key], 0));
    const adsSpend = s('adsSpend');
    const earnings = s('earnings');
    return {
      name, storeId, platform, linked: true, adsSpend, earnings, profit: r2(earnings - adsSpend), roiPercent: pct(earnings, adsSpend),
      adsImpressions: s('adsImpressions'), adsClicks: s('adsClicks'), conversions: s('conversions'), days: dayRows,
    };
  });
  const t = (k) => r2(list.reduce((a, r) => a + r[k], 0));
  const adsSpend = t('adsSpend');
  const linkedEarnings = t('earnings');
  return {
    currency: 'USD',
    earningsCurrency: 'USD',
    summary: {
      adsSpend, linkedEarnings, totalEarnings: linkedEarnings, profit: r2(linkedEarnings - adsSpend), roiPercent: pct(linkedEarnings, adsSpend),
      adsImpressions: t('adsImpressions'), adsClicks: t('adsClicks'), conversions: t('conversions'),
      appCount: list.length, linkedAppCount: list.length, siteCount: list.length, linkedSiteCount: list.length,
    },
    apps: kind === 'admob' ? list : undefined,
    sites: kind === 'adsense' ? list : undefined,
    adsAccounts: { usingAllAccounts: true },
  };
}

export function mockPublisherAdsAccounts() {
  return { currency: 'USD', usingAllAccounts: true, publisherClientId: null, accounts: ROI_ACCOUNTS };
}
