import React, { useState, useEffect, useRef, useCallback } from 'react';
import { NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useDispatch } from 'react-redux';
import { networkAPI, clientsAPI, setToken, admobAPI, adsenseAPI } from '../../utils/api';
import { useAuth } from '../../store/useAuth';
import { authSuccess } from '../../store/actions/authActions';
import { clearReportPages } from '../../store/slices/reportSlice';
import { usePermissions } from '../../hooks/usePermissions';
import { NO_DOMAINS_MSG, NO_DOMAINS_TITLE, hasAssignedInventory, canManageUsers } from '../../utils/permissions';
import BrandLogo from '../ui/BrandLogo';
import ToastStack from '../ui/ToastStack';
import CommandPalette from '../ui/CommandPalette';
import DataFreshness from '../ui/DataFreshness';
import ProductSwitcher from '../ui/ProductSwitcher';
import { ConfirmDialogHost } from '../../hooks/useConfirmDialog';
import { rememberLastRoute } from '../../utils/lastRoute';
import { APP_TIMEZONE } from '../../utils/datetime';
import { buildFreshnessLabel, buildPublisherFreshnessLabel, relativeFreshness } from '../../utils/dataFreshness';
import { applyTheme, isDarkTheme, readStoredTheme } from '../../utils/theme';
import { getUserFacingMessage, logErrorForDebug } from '../../utils/userFacingError';
import { syncPresetsFromServer } from '../../utils/reportPresets';
import { COMBINED_SHEET_ID, COMBINED_SHEET_TITLE, sheetName, useRoiSheets } from '../../utils/report/roiSheets';
import AiAlertsBell from './AiAlertsBell';
import MobileBottomNav from './MobileBottomNav';
import AskDataDrawer from '../ai/AskDataDrawer';
import { loadAiStatus } from '../../utils/ai/presetAnalysis';
import {
  resolveActiveProduct,
  writeStoredProduct,
  getProduct,
  navItemsForProduct,
  ADSENSE_ENABLED,
} from '../../utils/productWorkspace';
import {
  NavIcon,
  Sun,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  X,
  LogOut,
  Settings,
  UserRound,
  Table2,
  ShieldAlert,
} from '../ui/Icon';

// Plain-language description of each sidebar page (shown as tooltip + under the page name in the top bar).
const NAV_HINTS = {
  dashboard: 'Your earnings and traffic at a glance',
  reporting: 'Build detailed reports and export them',
  roi: 'Compare ad spend with earnings to see profit',
  apps: 'Performance of each app, with its own detail page',
  'app-building': 'What competitors are building and launching, in one place',
  websites: 'Ad revenue, spend and profit for every site, by partner and ad exchange',
  'my-ads': 'Your Google Ads accounts and campaigns',
  presets: 'Saved reports and filters you can reopen',
  'ai-forecast': 'Expected earnings for the coming days',
  'ai-report': 'A weekly summary of what changed',
  admin: 'Manage users, permissions and connections',
  team: 'Manage the people on your team',
  'domain-user': 'Your profile and what you can access',
  help: 'How things work and who to ask',
};
// Sidebar sections: related pages sit together, each under a short caption.
const NAV_GROUPS = [
  { id: 'overview', label: 'Overview', pages: ['dashboard', 'admob-dashboard', 'adsense-dashboard'] },
  { id: 'performance', label: 'Performance', pages: ['reporting', 'admob-reporting', 'adsense-reporting', 'apps', 'websites', 'app-building'] },
  { id: 'profit', label: 'Profit & spend', pages: ['roi', 'admob-roi', 'adsense-roi', 'my-ads'] },
  { id: 'insights', label: 'Insights', pages: ['ai-forecast', 'ai-report'] },
  { id: 'saved', label: 'Saved', pages: ['presets', 'admob-presets', 'adsense-presets'] },
  { id: 'manage', label: 'Manage', pages: ['admin', 'team', 'domain-user'] },
  { id: 'support', label: 'Support', pages: ['help'] },
];
const navGroupIndex = (page) => {
  const i = NAV_GROUPS.findIndex((g) => g.pages.includes(page));
  return i === -1 ? NAV_GROUPS.length : i;
};
// Mobile bottom bar: up to 4 shortcuts to the most-used destinations, in this priority
// order, picked from whichever ones `navItems` already contains for the active product
// and the signed-in user's permissions. Every route here already exists in the sidebar —
// this is purely a faster path to it, never a new or different destination.
const BOTTOM_NAV_PRIORITY = [
  'dashboard', 'admob-dashboard', 'adsense-dashboard',
  'reporting', 'admob-reporting', 'adsense-reporting',
  'roi', 'admob-roi', 'adsense-roi',
  'apps', 'my-ads',
];
const BOTTOM_NAV_MAX = 4;
const navHint = (to) => NAV_HINTS[String(to || '').split('/').filter(Boolean).pop()] || '';

const FOCUS_KEY = 'adnexus.focusMode';
const ADMOB_ACCOUNT_KEY = 'adnexus.admobViewAccountId';

function readStoredAdmobAccountId() {
  try {
    return localStorage.getItem(ADMOB_ACCOUNT_KEY) || null;
  } catch {
    return null;
  }
}

function writeStoredAdmobAccountId(id) {
  try {
    if (id) localStorage.setItem(ADMOB_ACCOUNT_KEY, id);
    else localStorage.removeItem(ADMOB_ACCOUNT_KEY);
  } catch {
    /* ignore */
  }
}

function admobAccountLabel(a) {
  if (!a) return 'AdMob';
  const name = a.descriptiveName || a.accountId || 'AdMob account';
  if (a.accountId && a.descriptiveName && a.descriptiveName !== a.accountId) {
    return `${a.descriptiveName} · ${a.accountId}`;
  }
  return name;
}

function statusLabel(isMock, authError) {
  if (isMock) return 'Mock';
  if (authError) return 'Offline';
  return 'Live';
}

function readFocusMode() {
  try {
    const stored = localStorage.getItem(FOCUS_KEY);
    return stored === '1';
  } catch {
    return false;
  }
}

function pickDefaultNetworkId(networks = [], preferredId = null) {
  const list = Array.isArray(networks) ? networks : [];
  if (!list.length) return null;
  if (preferredId && list.some((n) => n.id === preferredId)) return preferredId;
  const media = list.find((n) => /mediamonetix/i.test(String(n.name || n.slug || '')));
  return (media || list[0])?.id || null;
}

function networkOptionLabel(n) {
  if (!n) return '';
  const name = n.name || n.displayName || 'Network';
  return n.networkCode ? `${name} · ${n.networkCode}` : name;
}

export default function Layout() {
  const { user, isAdmin, logout } = useAuth();
  const { canPage, hasAnyPage, visibility } = usePermissions();
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const [networkInfo, setNetworkInfo] = useState(null);
  const [isMock, setIsMock] = useState(false);
  const [accountNetworks, setAccountNetworks] = useState([]);
  const [viewClientId, setViewClientId] = useState(null);
  const [switchingNetwork, setSwitchingNetwork] = useState(false);
  const [verDismissed, setVerDismissed] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [focusMode, setFocusMode] = useState(readFocusMode);
  // ROI sheets (one per Ads account, added by an admin) list under ROI in the sidebar.
  const roiSheets = useRoiSheets(user?.id);
  const [roiOpen, setRoiOpen] = useState(() => {
    try { return localStorage.getItem('adnexus.roiSheetsOpen') !== '0'; } catch { return true; }
  });
  const toggleRoiOpen = useCallback(() => {
    setRoiOpen((open) => {
      try { localStorage.setItem('adnexus.roiSheetsOpen', open ? '0' : '1'); } catch { /* ignore */ }
      return !open;
    });
  }, []);
  const [darkMode, setDarkMode] = useState(() => readStoredTheme() === 'dark');
  const [publisherFreshness, setPublisherFreshness] = useState(null);
  const [publisherAccountLabel, setPublisherAccountLabel] = useState(null);
  const [admobAccounts, setAdmobAccounts] = useState([]);
  const [viewAdmobAccountId, setViewAdmobAccountId] = useState(() => (
    isAdmin ? readStoredAdmobAccountId() : null
  ));
  const userRef = useRef(null);

  // Bring saved presets in from the server (and upload any that exist only in this browser).
  useEffect(() => {
    if (user?.id) syncPresetsFromServer(user.id);
  }, [user?.id]);

  // AI-only nav items (Weekly report) show only when AI is on for the account.
  const [aiEnabled, setAiEnabled] = useState(false);
  useEffect(() => {
    if (!user?.id) return undefined;
    let alive = true;
    loadAiStatus().then((s) => { if (alive) setAiEnabled(Boolean(s?.enabled)); });
    return () => { alive = false; };
  }, [user?.id]);

  const toggleFocusMode = useCallback(() => {
    setFocusMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(FOCUS_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const toggleDarkMode = useCallback(() => {
    const next = applyTheme(isDarkTheme() ? 'light' : 'dark');
    setDarkMode(next === 'dark');
  }, []);

  const refreshNetworkInfo = useCallback(async (clientId) => {
    try {
      const info = await networkAPI.getInfo(clientId || undefined);
      setNetworkInfo(info);
      setIsMock(!!info.isMock);
    } catch (err) {
      const data = err?.response?.data;
      setIsMock(!!data?.isMock);
      if (data?.error) {
        setNetworkInfo({
          displayName: 'Connection issue',
          isMock: false,
          authError: data.error,
          authCode: data.code,
        });
      }
    }
  }, []);

  // Load networks once per user. Domain users must stay on accessible-networks
  // (never fall back to /me which lists every account network).
  useEffect(() => {
    let cancelled = false;
    const applyList = (list, activeId) => {
      if (cancelled) return;
      const networks = (list || []).filter((n) => !n.isPending && n.networkCode && n.id);
      setAccountNetworks(networks);
      setViewClientId((prev) => {
        if (prev && networks.some((n) => n.id === prev)) return prev;
        const preferred = user?.clientId || activeId;
        if (preferred && networks.some((n) => n.id === preferred)) return preferred;
        return pickDefaultNetworkId(networks, preferred);
      });
    };

    (async () => {
      try {
        const d = await clientsAPI.accessibleNetworks();
        applyList(d?.networks, d?.activeClientId || user?.clientId);
        return;
      } catch (_) {
        /* fall through */
      }
      if (isAdmin) {
        try {
          const d = await clientsAPI.networks();
          applyList(d?.networks, d?.activeClientId || user?.clientId);
          return;
        } catch (_) { /* try me */ }
        try {
          const d = await clientsAPI.me();
          applyList(d?.networks, d?.activeClientId || d?.id);
          return;
        } catch (_) { /* empty */ }
      } else {
        // Domain user: only their linked client — never the full account list.
        try {
          const d = await clientsAPI.me();
          const self = d?.id || user?.clientId;
          const fromMe = (d?.networks || []).filter((n) => n.id === self);
          applyList(fromMe.length ? fromMe : (self ? [{
            id: self,
            name: d?.name || d?.displayName,
            networkCode: d?.networkCode,
          }] : []), self);
          return;
        } catch (_) { /* empty */ }
      }
      if (!cancelled) setAccountNetworks([]);
    })();

    return () => { cancelled = true; };
  }, [user?.id, isAdmin]);

  // Domain users: never switch session network — combined view uses headers only.
  useEffect(() => {
    if (!isAdmin) return undefined;
    const id = viewClientId || user?.clientId;
    if (!id) return undefined;
    refreshNetworkInfo(id);
    return undefined;
  }, [isAdmin, viewClientId, user?.clientId, refreshNetworkInfo]);

  // Domain / single-tenant: currency chip from linked primary client only.
  useEffect(() => {
    if (isAdmin) return undefined;
    const id = user?.clientId;
    if (!id) return undefined;
    refreshNetworkInfo(id);
    return undefined;
  }, [isAdmin, user?.clientId, refreshNetworkInfo]);

  const switchNetwork = useCallback(async (clientId) => {
    const nextId = String(clientId || '').trim();
    if (!nextId || nextId === String(viewClientId || '')) return;
    if (!accountNetworks.some((n) => n.id === nextId)) return;
    setSwitchingNetwork(true);
    // Update view immediately so Dashboard/Reporting follow the select even if
    // session persist fails (domain users may only have header override).
    setViewClientId(nextId);
    try {
      const data = await clientsAPI.setActiveNetwork(nextId);
      if (data?.activeClientId) setViewClientId(data.activeClientId);
      if (data?.token && data?.user) {
        setToken(data.token);
        dispatch(clearReportPages());
        dispatch(authSuccess(data.user));
      }
      await refreshNetworkInfo(data?.activeClientId || nextId);
    } catch (err) {
      logErrorForDebug(err, 'Switch network');
      // Keep local viewClientId — X-Gam-Client-Id still scopes API calls.
      try {
        await refreshNetworkInfo(nextId);
      } catch (_) { /* ignore */ }
    } finally {
      setSwitchingNetwork(false);
    }
  }, [accountNetworks, viewClientId, dispatch, refreshNetworkInfo]);

  useEffect(() => {
    const onClick = (e) => {
      if (userRef.current && !userRef.current.contains(e.target)) setUserOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  useEffect(() => { setMenuOpen(false); }, [location.pathname]);

  useEffect(() => {
    rememberLastRoute(location.pathname);
  }, [location.pathname]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('keydown', onKey);
    document.body.classList.add('sidebar-open');
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('sidebar-open');
    };
  }, [menuOpen]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
      if (e.key === '[') {
        e.preventDefault();
        toggleFocusMode();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [toggleFocusMode]);

  const handleLogout = () => {
    logout();
    setUserOpen(false);
    navigate('/login', { replace: true, state: { resetKey: Date.now() } });
  };
  const go = (to) => { navigate(to); setUserOpen(false); };
  const profileRoute = isAdmin ? '/admin' : (canPage('domain-user') ? '/domain-user' : null);
  const goProfile = () => {
    if (profileRoute) go(profileRoute);
  };

  const allowedProducts = React.useMemo(() => {
    const ids = [];
    const pages = visibility?.pages || {};
    if (isAdmin || pages.dashboard || pages.reporting || pages.roi || pages.myAds || pages.domainUser) {
      ids.push('gam');
    }
    if (isAdmin || pages.admob) ids.push('admob');
    if (ADSENSE_ENABLED && (isAdmin || pages.adsense !== false)) ids.push('adsense');
    return ids.length ? ids : ['gam'];
  }, [visibility, isAdmin]);

  const resolvedProduct = resolveActiveProduct(location.pathname);
  const activeProduct = allowedProducts.includes(resolvedProduct) ? resolvedProduct : 'gam';
  const productMeta = getProduct(activeProduct);

  const handleProductChange = useCallback((nextId) => {
    writeStoredProduct(nextId);
    const home = getProduct(nextId).home;
    navigate(home);
    setMenuOpen(false);
  }, [navigate]);

  useEffect(() => {
    writeStoredProduct(activeProduct);
    document.documentElement.setAttribute('data-product', activeProduct);
    return () => {
      document.documentElement.removeAttribute('data-product');
    };
  }, [activeProduct]);

  useEffect(() => {
    if (activeProduct !== 'admob' && activeProduct !== 'adsense') {
      setPublisherFreshness(null);
      setPublisherAccountLabel(null);
      return undefined;
    }
    let cancelled = false;
    const api = activeProduct === 'admob' ? admobAPI : adsenseAPI;
    const freshParams = activeProduct === 'admob' && isAdmin && viewAdmobAccountId
      ? { accountId: viewAdmobAccountId }
      : undefined;
    (async () => {
      try {
        const fresh = await api.freshness(freshParams).catch(() => null);
        if (cancelled) return;
        setPublisherFreshness(fresh);
        if (activeProduct === 'admob' && isAdmin && admobAccounts.length) {
          const selected = admobAccounts.find((a) => a.id === viewAdmobAccountId) || admobAccounts[0];
          setPublisherAccountLabel(admobAccountLabel(selected) || fresh?.accountLabel || 'AdMob');
        } else {
          setPublisherAccountLabel(
            fresh?.accountLabel
            || (fresh?.accountCount
              ? `${fresh.accountCount} account${fresh.accountCount === 1 ? '' : 's'}`
              : (activeProduct === 'admob' ? 'No AdMob account' : 'No AdSense account'))
          );
        }
      } catch {
        if (!cancelled) {
          setPublisherFreshness(null);
          setPublisherAccountLabel(null);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [activeProduct, isAdmin, viewAdmobAccountId, admobAccounts]);

  // Admin: load AdMob accounts for switcher (scoped to current GAM client).
  useEffect(() => {
    if (!isAdmin || activeProduct !== 'admob') {
      if (activeProduct !== 'admob') setAdmobAccounts([]);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await admobAPI.listAccounts();
        if (cancelled) return;
        const list = (res?.accounts || []).filter((a) => a.hasRefreshToken && a.isActive !== false);
        setAdmobAccounts(list);
        setViewAdmobAccountId((prev) => {
          const stored = prev || readStoredAdmobAccountId();
          if (stored && list.some((a) => a.id === stored)) {
            writeStoredAdmobAccountId(stored);
            return stored;
          }
          const next = list[0]?.id || null;
          writeStoredAdmobAccountId(next);
          return next;
        });
      } catch (err) {
        logErrorForDebug(err, 'admob accounts');
        if (!cancelled) setAdmobAccounts([]);
      }
    })();
    return () => { cancelled = true; };
  }, [isAdmin, activeProduct, viewClientId]);

  const switchAdmobAccount = useCallback((accountId) => {
    if (!accountId) return;
    setViewAdmobAccountId(accountId);
    writeStoredAdmobAccountId(accountId);
    const selected = admobAccounts.find((a) => a.id === accountId);
    if (selected) setPublisherAccountLabel(admobAccountLabel(selected));
  }, [admobAccounts]);

  const initial = (user?.username || 'U').charAt(0).toUpperCase();
  const navItems = navItemsForProduct(activeProduct).filter((i) => {
    if (i.requiresAi && !aiEnabled) return false;
    if (i.adminOnly) return isAdmin;
    if (i.managerOnly) return canManageUsers(user);
    if (i.always) return true;
    if (i.page) return canPage(i.page);
    return true;
  }).sort((a, b) => navGroupIndex(a.page) - navGroupIndex(b.page));

  // Same navItems the sidebar already renders — just a curated top-4 subset for the
  // mobile bottom bar, in priority order, deduped by route.
  const bottomNavItems = (() => {
    const seen = new Set();
    const picked = [];
    for (const page of BOTTOM_NAV_PRIORITY) {
      const item = navItems.find((i) => i.page === page);
      if (item && !seen.has(item.to)) {
        seen.add(item.to);
        picked.push(item);
      }
      if (picked.length >= BOTTOM_NAV_MAX) break;
    }
    return picked;
  })();
  const bottomNavActive = bottomNavItems.some(
    (i) => location.pathname === i.to || location.pathname.startsWith(`${i.to}/`)
  );

  // Breadcrumb label: the sidebar item whose route best (longest) matches the current path.
  const currentNavLabel = (() => {
    const path = location.pathname;
    let best = null;
    navItems.forEach((i) => {
      if (path === i.to || path.startsWith(`${i.to}/`)) {
        if (!best || i.to.length > best.to.length) best = i;
      }
    });
    return best ? best.label : '';
  })();
  const currentNavHint = (() => {
    const path = location.pathname;
    let best = null;
    navItems.forEach((i) => {
      if ((path === i.to || path.startsWith(`${i.to}/`)) && (!best || i.to.length > best.to.length)) best = i;
    });
    return best ? navHint(best.to) : '';
  })();

  const noInventoryAssigned = !!user && user.role !== 'admin' && !hasAssignedInventory(user)
    && activeProduct === 'gam';
  const noAccess = !!user && !isAdmin && (!hasAnyPage || noInventoryAssigned);
  const authError = activeProduct === 'gam' && !isMock && networkInfo?.authError;
  const liveText = statusLabel(isMock, authError);
  const liveClass = `live-dot header-live${isMock ? ' is-mock' : ''}${authError ? ' is-auth-error' : ''}`;
  const currencyCode = networkInfo?.currencyCode || 'USD';
  const tzShort = APP_TIMEZONE === 'Asia/Singapore' ? 'SGT' : APP_TIMEZONE;
  const publisherSyncAt = publisherFreshness?.lastSyncAt || null;
  const freshnessTitle = activeProduct === 'gam'
    ? (buildFreshnessLabel(networkInfo, { tzLabel: tzShort }) || liveText)
    : (buildPublisherFreshnessLabel(publisherSyncAt, {
      productLabel: productMeta.label,
      tzLabel: tzShort,
    }) || liveText);

  const gv = networkInfo?.gamVersion;
  const verStatus = gv?.status;
  const showVerWarn = isAdmin && !verDismissed
    && (verStatus === 'approaching' || verStatus === 'deprecated' || verStatus === 'sunset');
  const verMessage = (() => {
    if (!gv) return '';
    if (verStatus === 'sunset')
      return `Ad network API ${gv.version} is no longer supported (sunset ${gv.sunsetDate}). Live data may stop working — update GAM_API_VERSION in .env to the latest version.`;
    if (verStatus === 'deprecated')
      return `Ad network API ${gv.version} is deprecated and will stop working in ${gv.sunsetDate}. Update GAM_API_VERSION in .env soon.`;
    return `Heads up: Ad network API ${gv.version} will be deprecated in ${gv.deprecationDate} and stop working in ${gv.sunsetDate}. Plan to update GAM_API_VERSION in .env.`;
  })();

  const canSwitchNetwork = isAdmin && accountNetworks.length > 1;
  // Domain users never see network chrome — they get a combined multi-network view.
  const showNetworkChrome = isAdmin && (networkInfo || accountNetworks.length > 0);
  const canSwitchAdmobAccount = isAdmin && admobAccounts.length > 1;
  const activeAdmobAccount = admobAccounts.find((a) => a.id === viewAdmobAccountId) || admobAccounts[0] || null;
  const activeNetwork = accountNetworks.find((n) => n.id === viewClientId)
    || accountNetworks.find((n) => n.id === user?.clientId)
    || null;
  const networkLabelText = activeNetwork
    ? networkOptionLabel(activeNetwork)
    : (networkInfo
      ? `${networkInfo.displayName || 'Network'}${networkInfo.networkCode ? ` · ${networkInfo.networkCode}` : ''}`
      : '');

  return (
    <div className={`app app-shell${focusMode ? ' is-focus-mode' : ''}`}>
      {isMock && (
        <div className="status-banner status-banner--mock" role="status">
          <strong>Mock mode</strong>
          <span>Showing sample data. Add live ad network credentials and restart the backend to load real metrics.</span>
        </div>
      )}

      {authError && (
        <div className="status-banner status-banner--auth" role="alert">
          <strong>Connection issue</strong>
          <span className="status-banner-text">{networkInfo.authError}</span>
          {isAdmin && (
            <button
              type="button"
              className="status-banner-action"
              onClick={() => go('/admin?oauth=1')}
            >
              Open Client settings
            </button>
          )}
        </div>
      )}

      {showVerWarn && (
        <div className={`status-banner status-banner--version${verStatus === 'sunset' ? ' is-critical' : ''}`} role="status">
          <span className="status-banner-text">{verMessage}</span>
          <button type="button" className="status-banner-close" onClick={() => setVerDismissed(true)} aria-label="Dismiss">✕</button>
        </div>
      )}

      {menuOpen && (
        <button
          type="button"
          className="sidebar-backdrop"
          aria-label="Close menu"
          onClick={() => setMenuOpen(false)}
        />
      )}

      <div className="app-shell-body">
        <aside className={`app-sidebar app-sidebar--${activeProduct} ${menuOpen ? 'open' : ''}${focusMode ? ' is-collapsed' : ''}`}>
          <div className="sidebar-top">
            <BrandLogo showTitle={!focusMode} markSize={focusMode ? 26 : 28} />
            {allowedProducts.length > 1 && (
              <ProductSwitcher
                productId={activeProduct}
                onChange={handleProductChange}
                compact={focusMode}
                allowedProductIds={allowedProducts}
              />
            )}
            {!focusMode && activeProduct === 'gam' && showNetworkChrome && (
              canSwitchNetwork ? (
                <label className="network-switch-wrap" title="Switch network for Dashboard & Reporting">
                  <span className="sr-only">Active network</span>
                  <select
                    className="network-label network-switch"
                    value={viewClientId || activeNetwork?.id || ''}
                    disabled={switchingNetwork}
                    onChange={(e) => switchNetwork(e.target.value)}
                    aria-label="Switch network"
                  >
                    {accountNetworks.map((n) => (
                      <option key={n.id} value={n.id}>{networkOptionLabel(n)}</option>
                    ))}
                  </select>
                </label>
              ) : (
                <span className="network-label" title={networkInfo?.networkCode ? `Network ${networkInfo.networkCode}` : undefined}>
                  {networkLabelText || (networkInfo?.displayName
                    ? `${networkInfo.displayName}${networkInfo.networkCode ? ` · ${networkInfo.networkCode}` : ''}`
                    : '')}
                </span>
              )
            )}
            {!focusMode && activeProduct === 'admob' && (
              canSwitchAdmobAccount ? (
                <label className="network-switch-wrap" title="Switch AdMob account (admin)">
                  <span className="sr-only">Active AdMob account</span>
                  <select
                    className="network-label network-switch"
                    value={viewAdmobAccountId || activeAdmobAccount?.id || ''}
                    onChange={(e) => switchAdmobAccount(e.target.value)}
                    aria-label="Switch AdMob account"
                  >
                    {admobAccounts.map((a) => (
                      <option key={a.id} value={a.id}>{admobAccountLabel(a)}</option>
                    ))}
                  </select>
                </label>
              ) : (
                <span className="network-label" title="AdMob account">
                  {admobAccountLabel(activeAdmobAccount) || publisherAccountLabel || 'AdMob'}
                </span>
              )
            )}
            {!focusMode && activeProduct === 'adsense' && (
              <span className="network-label" title="AdSense account">
                {publisherAccountLabel || 'AdSense'}
              </span>
            )}
            {!focusMode && (
              <span className="context-chip context-chip--sidebar" title={`${productMeta.fullLabel} · ${currencyCode} · ${APP_TIMEZONE}`}>
                {currencyCode} · {tzShort}
              </span>
            )}
          </div>

          <nav className="sidebar-nav">
            {navItems.map((item, idx) => {
              const groupIdx = navGroupIndex(item.page);
              const caption = (idx === 0 || navGroupIndex(navItems[idx - 1].page) !== groupIdx) && NAV_GROUPS[groupIdx]
                ? <div className="nav-section-label" role="presentation">{NAV_GROUPS[groupIdx].label}</div>
                : null;
              const hasSheets = item.to === '/roi' && activeProduct === 'gam' && roiSheets.length > 0;
              const link = (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={hasSheets}
                  title={navHint(item.to) ? `${item.label} — ${navHint(item.to)}` : item.label}
                  className={({ isActive }) => `nav-btn ${isActive ? 'active' : ''}`}
                  onClick={() => setMenuOpen(false)}
                >
                  <span className="nav-btn-icon" aria-hidden>
                    <NavIcon page={item.page} size={focusMode ? 20 : 18} />
                  </span>
                  <span className="nav-btn-label">{item.label}</span>
                </NavLink>
              );
              if (!hasSheets) return <React.Fragment key={item.to}>{caption}{link}</React.Fragment>;
              const open = roiOpen || location.pathname.startsWith('/roi/sheet/');
              return (
                <React.Fragment key={item.to}>
                {caption}
                <div className="nav-group">
                  <div className="nav-group-row">
                    {link}
                    {!focusMode ? (
                      <button
                        type="button"
                        className={`nav-group-toggle${open ? ' is-open' : ''}`}
                        onClick={toggleRoiOpen}
                        aria-expanded={open}
                        aria-label={open ? 'Hide ROI sheets' : 'Show ROI sheets'}
                        title={open ? 'Hide ROI sheets' : 'Show ROI sheets'}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <polyline points="6 9 12 15 18 9" />
                        </svg>
                      </button>
                    ) : null}
                  </div>
                  {open && !focusMode ? (
                    <div className="nav-sub">
                      {roiSheets.length > 1 ? (
                        <NavLink
                          to={`/roi/sheet/${COMBINED_SHEET_ID}`}
                          title={COMBINED_SHEET_TITLE}
                          className={({ isActive }) => `nav-btn nav-sub-btn ${isActive ? 'active' : ''}`}
                          onClick={() => setMenuOpen(false)}
                        >
                          <span className="nav-btn-label">{COMBINED_SHEET_TITLE}</span>
                        </NavLink>
                      ) : null}
                      {roiSheets.map((sheet) => (
                        <NavLink
                          key={sheet.id}
                          to={`/roi/sheet/${sheet.id}`}
                          title={sheetName(sheet)}
                          className={({ isActive }) => `nav-btn nav-sub-btn ${isActive ? 'active' : ''}`}
                          onClick={() => setMenuOpen(false)}
                        >
                          <span className="nav-btn-label">{sheetName(sheet)}</span>
                        </NavLink>
                      ))}
                    </div>
                  ) : null}
                </div>
                </React.Fragment>
              );
            })}
          </nav>

          <div className="sidebar-foot">
            <AiAlertsBell isAdmin={isAdmin} collapsed={focusMode} />
            <button
              type="button"
              className="sidebar-focus-toggle"
              onClick={toggleDarkMode}
              title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              aria-pressed={darkMode}
            >
              <span className="sidebar-toggle-icon" aria-hidden>
                {darkMode ? <Sun size={16} strokeWidth={1.75} /> : <Moon size={16} strokeWidth={1.75} />}
              </span>
              <span className="sidebar-focus-label">{darkMode ? 'Light' : 'Dark'}</span>
            </button>
            <button
              type="button"
              className="sidebar-focus-toggle"
              onClick={toggleFocusMode}
              title={focusMode ? 'Expand sidebar ([)' : 'Focus mode — more chart width ([)'}
              aria-pressed={focusMode}
            >
              <span className="sidebar-toggle-icon" aria-hidden>
                {focusMode
                  ? <PanelLeftOpen size={16} strokeWidth={1.75} />
                  : <PanelLeftClose size={16} strokeWidth={1.75} />}
              </span>
              <span className="sidebar-focus-label">{focusMode ? 'Expand' : 'Focus'}</span>
            </button>
            <div className={liveClass} title={freshnessTitle}>
              <span className="dot-pulse" />
              <span className="live-dot-label">{liveText}</span>
              {!focusMode && !authError && activeProduct === 'gam' && networkInfo
                && (networkInfo.gamLastSyncedAt || networkInfo.adsLastSyncedAt) && (
                <DataFreshness networkInfo={networkInfo} tzLabel={tzShort} compact className="live-dot-fresh" />
              )}
              {!focusMode && !authError && (activeProduct === 'admob' || activeProduct === 'adsense')
                && publisherSyncAt && (
                <span
                  className="data-freshness data-freshness--compact live-dot-fresh"
                  title={new Date(publisherSyncAt).toLocaleString()}
                >
                  Synced {relativeFreshness(publisherSyncAt) || '—'}
                </span>
              )}
            </div>
            <div className="user-menu" ref={userRef}>
              <button type="button" className="user-btn" onClick={() => setUserOpen(o => !o)} title={user?.username}>
                <span className="user-avatar">{initial}</span>
                <span className="user-name">{user?.username}</span>
                <span className="user-caret">▾</span>
              </button>
              {userOpen && (
                <div className="user-dropdown user-dropdown-sidebar">
                  <button
                    type="button"
                    className="user-dd-head user-dd-head-btn"
                    onClick={goProfile}
                    disabled={!profileRoute}
                    title={profileRoute ? 'Open profile' : undefined}
                  >
                    <span className="user-avatar lg">{initial}</span>
                    <div>
                      <div className="user-dd-name">{user?.username}</div>
                      <div className="user-dd-role">{isAdmin ? 'Administrator' : 'Domain User'}</div>
                    </div>
                  </button>
                  {isAdmin && (
                    <button type="button" className="user-dd-item" onClick={() => go('/admin')}>
                      <Settings size={15} strokeWidth={1.75} aria-hidden />
                      Admin Settings
                    </button>
                  )}
                  {canManageUsers(user) && (
                    <button type="button" className="user-dd-item" onClick={() => go('/team')}>
                      <Settings size={15} strokeWidth={1.75} aria-hidden />
                      Manage Team
                    </button>
                  )}
                  {canPage('domain-user') && (
                    <button type="button" className="user-dd-item" onClick={() => go('/domain-user')}>
                      <UserRound size={15} strokeWidth={1.75} aria-hidden />
                      My Profile
                    </button>
                  )}
                  <button type="button" className="user-dd-item" onClick={() => go('/google-sheets')}>
                    <Table2 size={15} strokeWidth={1.75} aria-hidden />
                    Google Sheets
                  </button>
                  <button type="button" className="user-dd-item" onClick={handleLogout}>
                    <LogOut size={15} strokeWidth={1.75} aria-hidden />
                    Logout
                  </button>
                </div>
              )}
            </div>
          </div>
        </aside>

        <div className="app-content">
          <header className="app-mobile-bar">
            <button
              type="button"
              className="nav-toggle"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(o => !o)}
            >
              {menuOpen ? <X size={18} strokeWidth={1.75} /> : <Menu size={18} strokeWidth={1.75} />}
            </button>
            <BrandLogo />
            <button
              type="button"
              className="theme-toggle-mobile"
              onClick={toggleDarkMode}
              title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              aria-pressed={darkMode}
            >
              {darkMode ? <Sun size={16} strokeWidth={1.75} /> : <Moon size={16} strokeWidth={1.75} />}
            </button>
            <span className="context-chip" title={`Currency ${currencyCode} · ${APP_TIMEZONE}`}>
              {currencyCode} · {tzShort}
            </span>
            <div className={liveClass}>
              <span className="dot-pulse" />
              {liveText}
            </div>
          </header>

          <header className="app-topbar">
            <nav className="app-topbar-crumbs" aria-label="Breadcrumb">
              <span className="app-topbar-product">{productMeta.fullLabel}</span>
              {currentNavLabel ? (
                <>
                  <span className="app-topbar-sep" aria-hidden>/</span>
                  <span className="app-topbar-page" aria-current="page">{currentNavLabel}</span>
                  {currentNavHint ? <span className="app-topbar-hint">{currentNavHint}</span> : null}
                </>
              ) : null}
            </nav>
            <div className="app-topbar-meta">
              <button
                type="button"
                className="topbar-search-trigger"
                onClick={() => window.dispatchEvent(new Event('adnexus:open-command-palette'))}
                title="Search pages, date ranges and saved views"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <circle cx="11" cy="11" r="7" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <span className="topbar-search-trigger-label">Search pages, reports…</span>
                <span className="topbar-search-trigger-kbd">⌘K</span>
              </button>
              <span className="context-chip" title={`All amounts are shown in ${currencyCode}. Dates use the ${APP_TIMEZONE} time zone.`}>
                Currency {currencyCode} · Time zone {tzShort}
              </span>
              <span className={liveClass} title={freshnessTitle}>
                <span className="dot-pulse" />
                <span className="live-dot-label">{liveText}</span>
              </span>
            </div>
          </header>

          <main className="app-main">
            <AnimatePresence mode="wait">
              <motion.div
                key={location.pathname}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
                style={{ minHeight: '100%' }}
              >
                {noAccess && location.pathname !== '/help' ? (
                  <div className="no-access-wrap">
                    <div className="no-access-card">
                      <div className="no-access-icon" aria-hidden>
                        <ShieldAlert size={28} strokeWidth={1.75} />
                      </div>
                      <h2 className="no-access-title">{noInventoryAssigned ? NO_DOMAINS_TITLE : 'Access Restricted'}</h2>
                      <p className="no-access-msg">
                        {noInventoryAssigned
                          ? NO_DOMAINS_MSG
                          : "You don't have permission to access this resource. Please contact your administrator."}
                      </p>
                      <p className="no-access-msg" style={{ marginTop: 12 }}>
                        See <NavLink to="/help">Help</NavLink> for what to ask your admin and how filters work.
                      </p>
                    </div>
                  </div>
                ) : (
                  <Outlet
                    key={darkMode ? 'dark' : 'light'}
                    context={{
                      networkInfo,
                      isMock,
                      viewClientId: isAdmin ? (viewClientId || user?.clientId || null) : null,
                      accountNetworks,
                      switchNetwork: isAdmin ? switchNetwork : undefined,
                      switchingNetwork: isAdmin ? switchingNetwork : false,
                      mergeNetworkIds: isAdmin
                        ? null
                        : accountNetworks.map((n) => n.id).filter(Boolean),
                      activeProduct,
                      viewAdmobAccountId: isAdmin ? (viewAdmobAccountId || null) : null,
                      admobAccounts,
                      switchAdmobAccount,
                      canSwitchAdmobAccount,
                    }}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </main>
          <ToastStack />
          <ConfirmDialogHost />
          <CommandPalette />
          {user ? <AskDataDrawer userId={user.id} /> : null}
          <MobileBottomNav
            items={bottomNavItems}
            onMore={() => setMenuOpen(true)}
            moreActive={!bottomNavActive}
          />
        </div>
      </div>
    </div>
  );
}
