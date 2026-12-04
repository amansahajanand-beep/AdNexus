import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../store/useAuth';
import { SkeletonPage } from '../ui/Skeleton';

/**
 * For pages that should only be visible when logged OUT (e.g. /login).
 * Authenticated users are bounced to where they came from, or the dashboard.
 */
export default function PublicOnlyRoute({ children }) {
  const { isAuthenticated, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return <SkeletonPage />;
  }

  if (isAuthenticated) {
    const dest = location.state?.from?.pathname || '/dashboard';
    return <Navigate to={dest} replace />;
  }

  return children;
}
