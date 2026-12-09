import React, { useState, useEffect, useCallback } from 'react';
import { Routes, Route, useNavigate, Navigate } from 'react-router-dom';
import SuccessModal from './components/ui/SuccessModal';
import Layout from './components/layout/Layout';
import Login from './pages/Login';
import Onboard from './pages/Onboard';
import Dashboard from './pages/Dashboard';
import Reporting from './pages/Reporting';
import Roi from './pages/Roi';
import RoiSheet from './pages/RoiSheet';
import Presets from './pages/Presets';
import Admin from './pages/Admin';
import TeamUsers from './pages/TeamUsers';
import UserManagerRoute from './components/routing/UserManagerRoute';
import DomainUser from './pages/DomainUser';
import MyAds from './pages/MyAds';
import Help from './pages/Help';
import GoogleSheets from './pages/GoogleSheets';
import AiReport from './pages/AiReport';
import AiForecast from './pages/AiForecast';
import PrivacyPolicy from './pages/PrivacyPolicy';
import TermsOfService from './pages/TermsOfService';
import About from './pages/About';
import AdMobDashboard from './pages/admob/AdMobDashboard';
import AdMobReporting from './pages/admob/AdMobReporting';
import AdMobRoi from './pages/admob/AdMobRoi';
import AdSenseDashboard from './pages/adsense/AdSenseDashboard';
import AdSenseReporting from './pages/adsense/AdSenseReporting';
import AdSenseRoi from './pages/adsense/AdSenseRoi';
import PublisherPresets from './pages/PublisherPresets';
import Apps from './pages/Apps';
import AppDetail from './pages/AppDetail';
import Websites from './pages/Websites';
import { MOCK_ENABLED } from './mocks/mockApi';
import AppBuilding from './pages/AppBuilding';
import ProtectedRoute from './components/routing/ProtectedRoute';
import AdminRoute from './components/routing/AdminRoute';
import PermissionRoute from './components/routing/PermissionRoute';
import HomeRedirect from './components/routing/HomeRedirect';
import PublicOnlyRoute from './components/routing/PublicOnlyRoute';
import { useAuth } from './store/useAuth';
import { ADSENSE_ENABLED } from './utils/productWorkspace';
import { useCrossTabAuthSync } from './hooks/useCrossTabAuthSync';
import {
  CROSS_TAB_ACCOUNT_SWITCH,
  CROSS_TAB_LOGOUT,
  CROSS_TAB_SESSION_REPLACED,
  isIntentionalLogout,
} from './utils/crossTabAuth';
import { SkeletonPage } from './components/ui/Skeleton';
import './App.css';
import './styles/design-refresh.css';
import './styles/pages-premium.css';
import './styles/motion.css';
import './styles/redesign.css';
import './styles/pages/overview.css';
import './styles/pages/reporting.css';
import './styles/pages/roi-apps.css';
import './styles/pages/admin-misc.css';
import './styles/dark-theme.css';
import './styles/ux-friendly.css';
import './styles/dashboard-overview.css';
import './styles/data-presentation.css';
import './styles/filters-nav.css';
import './styles/ux-polish.css';
import './styles/glass-dashboard.css';
import './styles/select-dropdown.css';
import './styles/product-ui.css';
import './styles/premium.css';

/**
 * Public homepage. Logged-out visitors (and Google's OAuth verification crawler) see the About page,
 * which explains the app and links to Privacy / Terms. Signed-in users go straight to their dashboard.
 */
function RootEntry() {
  const { isAuthenticated, loading } = useAuth();
  if (loading) return <SkeletonPage />;
  return isAuthenticated ? <HomeRedirect /> : <About />;
}

function AppRoutes() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [showExpiredPopup, setShowExpiredPopup] = useState(false);
  const [supersededPopup, setSupersededPopup] = useState(null);

  useCrossTabAuthSync();

  useEffect(() => {
    const handler = () => {
      logout();
      setShowExpiredPopup(true);
    };
    window.addEventListener('session_expired', handler);
    return () => window.removeEventListener('session_expired', handler);
  }, [logout]);

  useEffect(() => {
    const handler = () => {
      if (isIntentionalLogout()) return;
      logout();
      setSupersededPopup(CROSS_TAB_SESSION_REPLACED);
    };
    window.addEventListener('session_replaced', handler);
    return () => window.removeEventListener('session_replaced', handler);
  }, [logout]);

  useEffect(() => {
    const handler = (e) => {
      const reason = e.detail?.reason;
      setSupersededPopup(reason || CROSS_TAB_ACCOUNT_SWITCH);
    };
    window.addEventListener('session_superseded', handler);
    return () => window.removeEventListener('session_superseded', handler);
  }, []);

  const handleClosePopup = useCallback(() => {
    setShowExpiredPopup(false);
    navigate('/login');
  }, [navigate]);

  const handleCloseSuperseded = useCallback(() => {
    setSupersededPopup(null);
    navigate('/login', { replace: true, state: { resetKey: Date.now() } });
  }, [navigate]);

  return (
    <>
      <SuccessModal
        open={showExpiredPopup}
        icon="🔒"
        iconBg="#FBECEB"
        title="Session Ended"
        onClose={handleClosePopup}
        btnLabel="Go to Login"
        btnColor="#C4504A"
      >
        Your session has expired after 7 days. Please sign in again.
      </SuccessModal>
      <SuccessModal
        open={!!supersededPopup}
        icon="👤"
        iconBg="#FBF3E3"
        title={supersededPopup === CROSS_TAB_LOGOUT ? 'Signed Out' : 'Session Replaced'}
        onClose={handleCloseSuperseded}
        btnLabel="Go to Login"
        btnColor="#D4A24C"
      >
        {supersededPopup === CROSS_TAB_LOGOUT
          ? 'This account was signed out on another browser tab.'
          : supersededPopup === CROSS_TAB_SESSION_REPLACED
            ? 'This account signed in elsewhere (another device, browser, or tab). Please sign in again.'
            : 'Another account signed in on this browser in a different tab. You have been signed out of this tab.'}
      </SuccessModal>
      <Routes>
      {/* Public */}
      <Route path="/login" element={<PublicOnlyRoute><Login /></PublicOnlyRoute>} />
      <Route path="/onboard" element={<PublicOnlyRoute><Onboard /></PublicOnlyRoute>} />
      <Route path="/" element={<RootEntry />} />
      <Route path="/about" element={<About />} />
      <Route path="/privacy" element={<PrivacyPolicy />} />
      <Route path="/terms" element={<TermsOfService />} />

      {/* Authenticated app shell */}
      <Route element={<ProtectedRoute><Layout /></ProtectedRoute>}>
        <Route path="/dashboard" element={<PermissionRoute page="dashboard"><Dashboard /></PermissionRoute>} />
        <Route path="/reporting" element={<PermissionRoute page="reporting"><Reporting /></PermissionRoute>} />
        <Route path="/roi" element={<PermissionRoute page="roi"><Roi /></PermissionRoute>} />
        <Route path="/roi/sheet/:sheetId" element={<PermissionRoute page="roi"><RoiSheet /></PermissionRoute>} />
        <Route path="/presets" element={<PermissionRoute page="presets"><Presets /></PermissionRoute>} />
        {/* Apps module: local mock mode only (REACT_APP_MOCK=true, never in production builds) */}
        {MOCK_ENABLED && (
          <>
            <Route path="/apps" element={<PermissionRoute page="apps"><Apps /></PermissionRoute>} />
            <Route path="/apps/:appId" element={<PermissionRoute page="apps"><AppDetail /></PermissionRoute>} />
          </>
        )}
        {MOCK_ENABLED && (
          <Route path="/app-building/*" element={<AdminRoute><AppBuilding /></AdminRoute>} />
        )}
        {/* Sites module: local mock mode only (REACT_APP_MOCK=true, never in production builds) */}
        {MOCK_ENABLED && (
          <Route path="/websites" element={<PermissionRoute page="websites"><Websites /></PermissionRoute>} />
        )}
        <Route path="/admin" element={<AdminRoute><Admin /></AdminRoute>} />
        <Route path="/team" element={<UserManagerRoute><TeamUsers /></UserManagerRoute>} />
        <Route path="/my-ads" element={<PermissionRoute page="my-ads"><MyAds /></PermissionRoute>} />
        <Route path="/domain-user" element={<PermissionRoute page="domain-user"><DomainUser /></PermissionRoute>} />
        <Route path="/help" element={<Help />} />
        <Route path="/google-sheets" element={<GoogleSheets />} />
        <Route path="/ai-report" element={<AdminRoute><AiReport /></AdminRoute>} />
        <Route path="/ai-forecast" element={<AdminRoute><AiForecast /></AdminRoute>} />

        <Route path="/admob" element={<PermissionRoute page="admob-dashboard"><Navigate to="/admob/dashboard" replace /></PermissionRoute>} />
        <Route path="/admob/dashboard" element={<PermissionRoute page="admob-dashboard"><AdMobDashboard /></PermissionRoute>} />
        <Route path="/admob/apps" element={<PermissionRoute page="admob-reporting"><Navigate to="/admob/reporting" replace /></PermissionRoute>} />
        <Route path="/admob/ad-units" element={<PermissionRoute page="admob-reporting"><Navigate to="/admob/reporting" replace /></PermissionRoute>} />
        <Route path="/admob/reporting" element={<PermissionRoute page="admob-reporting"><AdMobReporting /></PermissionRoute>} />
        <Route path="/admob/presets" element={<PublisherPresets product="admob" />} />
        <Route path="/admob/roi" element={<AdminRoute><AdMobRoi /></AdminRoute>} />

        {ADSENSE_ENABLED && (
          <>
            <Route path="/adsense" element={<PermissionRoute page="adsense-dashboard"><Navigate to="/adsense/dashboard" replace /></PermissionRoute>} />
            <Route path="/adsense/dashboard" element={<PermissionRoute page="adsense-dashboard"><AdSenseDashboard /></PermissionRoute>} />
            <Route path="/adsense/sites" element={<Navigate to="/adsense/dashboard" replace />} />
            <Route path="/adsense/ad-units" element={<Navigate to="/adsense/dashboard" replace />} />
            <Route path="/adsense/reporting" element={<PermissionRoute page="adsense-reporting"><AdSenseReporting /></PermissionRoute>} />
            <Route path="/adsense/roi" element={<AdminRoute><AdSenseRoi /></AdminRoute>} />
            <Route path="/adsense/presets" element={<PublisherPresets product="adsense" />} />
          </>
        )}
      </Route>

      {/* Fallback */}
      <Route path="*" element={<HomeRedirect />} />
    </Routes>
    </>
  );
}

export default function App() {
  return <AppRoutes />;
}
