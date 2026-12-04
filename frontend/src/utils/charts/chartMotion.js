/**
 * One place for chart motion. Recharts animates in JavaScript (not CSS), so the global
 * prefers-reduced-motion rule cannot switch it off — we set every series type's defaults here instead.
 * Imported by chartTheme.js, which every chart file already uses. Per-chart props still override.
 */
import { Line, Bar, Area, Pie, Radar, Scatter, Funnel } from 'recharts';

const DURATION = 700;
const EASING = 'ease-out';

function reducedMotion() {
  try {
    return typeof window !== 'undefined' && window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function apply() {
  const off = reducedMotion();
  [Line, Bar, Area, Pie, Radar, Scatter, Funnel].forEach((C) => {
    if (!C) return;
    C.defaultProps = {
      ...C.defaultProps,
      isAnimationActive: !off,
      animationDuration: DURATION,
      animationEasing: EASING,
    };
  });
}

apply();

// Follow the OS setting if the user changes it while the app is open (applies to charts mounted afterwards).
try {
  if (typeof window !== 'undefined' && window.matchMedia) {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (mq.addEventListener) mq.addEventListener('change', apply);
  }
} catch { /* ignore */ }

export const CHART_MOTION = { duration: DURATION, easing: EASING };
