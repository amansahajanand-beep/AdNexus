import React from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { APP_BUILDING_GROUPS } from './AppBuildingTabs';
import './AppBuilding.css';

/** Left sidebar (grouped like Kpeworld's menu) + the active page. Pages still render their own header. */
export default function AppBuildingLayout() {
  return (
    <div className="ab-shell ab-with-side">
      <nav className="ab-side" aria-label="App Building sections">
        {APP_BUILDING_GROUPS.map(([group, items]) => (
          <div key={group} className="ab-side-group">
            <div className="ab-side-label">{group}</div>
            {items.map(([to, label]) => (
              <NavLink key={to} to={`/app-building/${to}`} className={({ isActive }) => `ab-side-link${isActive ? ' active' : ''}`}>
                {label}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>
      <div className="ab-main">
        <Outlet />
      </div>
    </div>
  );
}
