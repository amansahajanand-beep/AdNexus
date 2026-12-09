/**
 * Sites (Website Builder) — local-only mock data (REACT_APP_MOCK=true, never used in
 * production builds). No backend endpoint exists for this feature; every record is a
 * deterministic generator output, same approach as mocks/appsData.js, so the numbers are
 * stable across reloads without needing a server.
 */

import {
  getPartnerNames, hashString, mulberry32, RANGES, DEFAULT_RANGE, normalizeRange, getRangeInfo, USD_TO_INR,
} from './appsData';

export { RANGES, DEFAULT_RANGE, normalizeRange, getRangeInfo };

export const APP_CHOICES_FOR_SITES = () => APP_POOL;
export { getPartnerNames };

const USER_SITES_KEY = 'adnexus.userSites';
const getUserSites = () => { try { return JSON.parse(localStorage.getItem(USER_SITES_KEY) || '[]'); } catch (e) { return []; } };

/** Add a website (with its partner). Stored in the browser until a backend exists. */
export function addUserSite({ domain, partner, adx, appId }) {
  const list = getUserSites();
  const clean = String(domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!clean) return false;
  list.push({ domain: clean, partner: (partner || '').trim() || 'Unassigned', adx: adx || ADX_NETWORKS[0], appId: Number(appId) || null });
  localStorage.setItem(USER_SITES_KEY, JSON.stringify(list));
  CACHE = null;
  return true;
}

export const ADX_NETWORKS = ['Appsaga', 'Mediamonetix'];
export const SITE_SIGNALS = ['Scale', 'Optimize', 'Watch', 'Pause', 'No ad spend'];

const DOMAIN_PREFIXES = ['finance1', 'finance2', 'finance5', 'finance6', 'finance7', 'quiz1', 'quiz2', 'quiz5', 'quiz7', 'quiz9', 'trivia1', 'trivia3', 'news1', 'news4', 'daily2'];
const DOMAIN_BASES = ['quizparadise.com', 'quizzuli.com', 'quiz4success.com', 'triviahub.com', 'dailynewsbyte.com'];
const PARTNERS = ['Hp Kp', 'Rn Vx', 'Mk Sol', 'Dj Prime', 'St Media'];
const APP_POOL = [
  { id: 271, name: 'All Video Downloader & Home' },
  { id: 275, name: 'Xray Body View Camera' },
  { id: 224, name: 'All Video Downloader' },
  { id: 261, name: 'XYX HD All Video Downloader' },
  { id: 266, name: 'Skin Lab FX Skin & Diamond' },
  { id: 302, name: 'Quick Scanner Pro' },
  { id: 318, name: 'Daily Horoscope & Tarot' },
  { id: 340, name: 'Trivia Master Quiz' },
];

// Per-period revenue scaling vs. the 30-day base figure each site is seeded with —
// not full daily history (the Sites table has no drill-down page, so this is enough
// to make the KPI totals move sensibly when the date range changes).
const RANGE_SCALE = {
  today: 1 / 28, yesterday: 1 / 28, '7d': 7 / 28, '30d': 1,
  thisMonth: 1, lastMonth: 1, thisYear: 11, lifetime: 26,
};

const SITE_COUNT = 10;

function signalForSite(hasSpend, roas, profit) {
  if (!hasSpend) return 'No ad spend';
  if (profit < 0) return roas < 0.8 ? 'Pause' : 'Watch';
  if (roas >= 2) return 'Scale';
  if (roas >= 1.3) return 'Optimize';
  return 'Watch';
}

function buildSite(index) {
  const seed = hashString(`site-${index}`);
  const rand = mulberry32(seed);

  const prefix = DOMAIN_PREFIXES[Math.floor(rand() * DOMAIN_PREFIXES.length)];
  const base = DOMAIN_BASES[Math.floor(rand() * DOMAIN_BASES.length)];
  const domain = index < DOMAIN_PREFIXES.length * DOMAIN_BASES.length
    ? `${prefix}.${base}`
    : `${prefix}${index}.${base}`;

  const adx = ADX_NETWORKS[Math.floor(rand() * ADX_NETWORKS.length)];
  const partner = PARTNERS[Math.floor(rand() * PARTNERS.length)];
  const app = APP_POOL[Math.floor(rand() * APP_POOL.length)];

  // Skewed so a handful of sites earn a lot and most earn little — matches a typical
  // publisher-network revenue curve better than a flat random range.
  const base30dUsd = Math.round((5 + rand() ** 3 * 420) * 100) / 100;

  const hasSpend = rand() < 0.14; // most sites in this mock run no paid campaigns
  let adSpend30dInr = 0;
  let roas = null;
  let profit30dInr = 0;
  if (hasSpend) {
    adSpend30dInr = Math.round(400 + rand() * 14000);
    roas = Math.round((0.6 + rand() * 2.9) * 100) / 100;
    const attributedRevenueInr = Math.round(adSpend30dInr * roas);
    profit30dInr = attributedRevenueInr - adSpend30dInr;
  }

  const daysSinceLastRevenue = Math.floor(rand() ** 2 * 45); // weighted toward recent
  const inAppList = rand() < 0.93;

  return {
    id: `site_${index}`,
    domain,
    adx,
    partner,
    appId: app.id,
    appName: app.name,
    base30dUsd,
    hasSpend,
    adSpend30dInr,
    roas,
    profit30dInr,
    signal: signalForSite(hasSpend, roas ?? 0, profit30dInr),
    daysSinceLastRevenue,
    inAppList,
  };
}

let CACHE = null;
function allBaseSites() {
  if (!CACHE) {
    CACHE = Array.from({ length: SITE_COUNT }, (_, i) => buildSite(i));
    getUserSites().forEach((u, k) => {
      const app = APP_POOL.find((a) => a.id === u.appId) || APP_POOL[0];
      CACHE.unshift({
        id: `site_user_${k}`, domain: u.domain, adx: u.adx, partner: u.partner, appId: app.id, appName: app.name,
        base30dUsd: 0, hasSpend: false, adSpend30dInr: 0, roas: null, profit30dInr: 0,
        signal: 'No ad spend', daysSinceLastRevenue: 0, inAppList: true,
      });
    });
  }
  return CACHE;
}

function lastRevenueDateFor(daysAgo) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

export function getAllSites(rangeId = DEFAULT_RANGE) {
  const scale = RANGE_SCALE[normalizeRange(rangeId)] ?? 1;
  return allBaseSites().map((s) => {
    const revenueUsd = Math.round(s.base30dUsd * scale * 100) / 100;
    const revenueInr = Math.round(revenueUsd * USD_TO_INR);
    const adSpendInr = s.hasSpend ? Math.round(s.adSpend30dInr * scale) : 0;
    const profitInr = s.hasSpend ? Math.round(s.profit30dInr * scale) : 0;
    return {
      id: s.id,
      domain: s.domain,
      adx: s.adx,
      partner: s.partner,
      appId: s.appId,
      appName: s.appName,
      revenueUsd,
      revenueInr,
      adSpendInr,
      profitInr,
      roas: s.hasSpend ? s.roas : null,
      signal: s.signal,
      inAppList: s.inAppList,
      lastRevenueDate: lastRevenueDateFor(s.daysSinceLastRevenue),
      daysSinceLastRevenue: s.daysSinceLastRevenue,
      wentQuiet: s.daysSinceLastRevenue > 7 && s.daysSinceLastRevenue <= 30,
    };
  }).sort((a, b) => b.revenueInr - a.revenueInr);
}
