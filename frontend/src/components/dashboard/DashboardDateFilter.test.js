import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import DashboardDateFilter from './DashboardDateFilter';
import { DASHBOARD_DATE_PRESETS } from '../../utils/gamReportCatalog';

global.IS_REACT_ACT_ENVIRONMENT = true;
let root; let container;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

const mount = async (props) => {
  root = createRoot(container);
  await act(async () => {
    root.render(
      <DashboardDateFilter
        presets={DASHBOARD_DATE_PRESETS}
        draftPreset="last7"
        onDraftPresetChange={() => {}}
        onStartDateChange={() => {}}
        onEndDateChange={() => {}}
        onApply={() => {}}
        appliedLabel="Last 7 Days"
        appliedRange="2026-12-03 → 2026-12-09"
        {...props}
      />
    );
  });
};

test('lists all 11 requested ranges and shows the applied range', async () => {
  await mount();
  const labels = [...container.querySelectorAll('option')].map((o) => o.textContent);
  expect(labels).toEqual([
    'Today', 'Yesterday', 'This Week', 'Last 7 Days', 'Last 15 Days', 'This Month',
    'Last 30 Days', 'Last Month', 'This Year', 'Last Year', 'Custom Date Range',
  ]);
  expect(container.textContent).toContain('Last 7 Days');
  expect(container.textContent).toContain('2026-12-03 → 2026-12-09');
  expect(container.querySelector('input[type="date"]')).toBeNull();
});

test('custom range shows From/To and blocks Apply when end is before start', async () => {
  const onApply = jest.fn();
  await mount({ draftPreset: 'custom', startDate: '2026-12-10', endDate: '2026-12-01', onApply });
  expect(container.querySelectorAll('input[type="date"]')).toHaveLength(2);
  expect(container.textContent).toContain('End date cannot be earlier');
  const btn = [...container.querySelectorAll('button')].find((b) => b.textContent.includes('Apply Filter'));
  expect(btn.disabled).toBe(true);
});

test('Apply is enabled for a valid custom range and fires onApply', async () => {
  const onApply = jest.fn();
  await mount({ draftPreset: 'custom', startDate: '2026-12-01', endDate: '2026-12-10', onApply });
  const btn = [...container.querySelectorAll('button')].find((b) => b.textContent.includes('Apply Filter'));
  expect(btn.disabled).toBe(false);
  await act(async () => { btn.click(); });
  expect(onApply).toHaveBeenCalledTimes(1);
});
