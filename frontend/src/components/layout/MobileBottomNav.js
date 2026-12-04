import React from 'react';
import { NavLink } from 'react-router-dom';
import { NavIcon, Menu } from '../ui/Icon';

/**
 * Fixed bottom shortcut bar shown on narrow screens only (same breakpoint as the
 * existing mobile drawer). Purely additive: every route here already exists in the
 * sidebar/drawer with the same permission filtering — this just gives the handful of
 * most-used destinations a one-tap path instead of opening the drawer every time.
 * "More" opens the existing drawer unchanged.
 */
export default function MobileBottomNav({ items, onMore, moreActive }) {
  if (!items || !items.length) return null;
  return (
    <nav className="app-bottom-nav" aria-label="Quick navigation">
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          className={({ isActive }) => `app-bottom-nav-item ${isActive ? 'active' : ''}`}
        >
          <span className="app-bottom-nav-icon" aria-hidden>
            <NavIcon page={item.page} size={20} />
          </span>
          <span className="app-bottom-nav-label">{item.label}</span>
        </NavLink>
      ))}
      <button
        type="button"
        className={`app-bottom-nav-item app-bottom-nav-more ${moreActive ? 'active' : ''}`}
        onClick={onMore}
        aria-label="More navigation"
      >
        <span className="app-bottom-nav-icon" aria-hidden><Menu size={20} strokeWidth={1.75} /></span>
        <span className="app-bottom-nav-label">More</span>
      </button>
    </nav>
  );
}
