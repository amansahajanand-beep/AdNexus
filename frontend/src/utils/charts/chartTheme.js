/**
 * Soft analytics chart tokens — follow active light/dark theme CSS vars.
 */

import { isDarkTheme } from '../theme';
import './chartMotion';

export const CHART_COLORS = [
  '#3978F6',
  '#5B9A8B',
  '#D4A24C',
  '#C26D5C',
  '#5B9AFF',
  '#7A8794',
];

export const CHART_SERIES = {
  primary: '#3978F6',
  secondary: '#5B9A8B',
  accent: '#D4A24C',
  danger: '#C26D5C',
  muted: '#7A8794',
};

function cssVar(name, fallback) {
  if (typeof document === 'undefined') return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function readThemeTokens() {
  const dark = isDarkTheme();
  return {
    gridStroke: cssVar('--chart-grid', dark ? '#22262E' : '#E9ECF2'),
    axisFill: cssVar('--chart-axis', dark ? '#8A8F9E' : '#737B8C'),
    tipBorder: cssVar('--chart-tip-border', dark ? '#3A3F4C' : '#E9ECF2'),
    tipBg: cssVar('--chart-tip-bg', dark ? '#1A1D24' : '#FFFFFF'),
    tipShadow: dark
      ? '0 8px 24px rgba(0, 0, 0, 0.4)'
      : '0 8px 24px rgba(57, 120, 246, 0.10)',
    tipColor: cssVar('--chart-tip-text', dark ? '#F0F1F4' : '#202938'),
  };
}

export const CHART_GRID = {
  get stroke() {
    return readThemeTokens().gridStroke;
  },
  strokeDasharray: '3 4',
};

export const CHART_AXIS_TICK = {
  fontSize: 11,
  get fill() {
    return readThemeTokens().axisFill;
  },
};

export const CHART_TOOLTIP_STYLE = {
  fontSize: 12,
  borderRadius: 12,
  padding: '10px 12px',
  get border() {
    return `1px solid ${readThemeTokens().tipBorder}`;
  },
  get background() {
    return readThemeTokens().tipBg;
  },
  get boxShadow() {
    return readThemeTokens().tipShadow;
  },
  get color() {
    return readThemeTokens().tipColor;
  },
};

export function softGradientStops(color, idPrefix = 'grad') {
  return {
    id: idPrefix,
    color,
    topOpacity: 0.16,
    bottomOpacity: 0.03,
  };
}
