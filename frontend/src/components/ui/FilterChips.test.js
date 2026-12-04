/* Applied-filter chips: count, remove one, clear all; plain-language hints for filter fields. */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import FilterChips from './FilterChips';
import FilterHint from './FilterHint';
import { filterHint } from '../../utils/filterHelp';

global.IS_REACT_ACT_ENVIRONMENT = true;

const CHIPS = [
  { id: 'd', category: 'Date', label: '2026-11-01 → 2026-11-07', removable: true },
  { id: 'c', category: 'Countries', label: 'India', removable: true },
  { id: 's', category: 'Sites', label: 'example.com', removable: true },
];

let container;
let root;
async function mount(el) {
  root = createRoot(container);
  await act(async () => { root.render(el); });
}
const click = (el) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
beforeEach(() => { root = null; container = document.createElement('div'); document.body.appendChild(container); });
afterEach(async () => {
  if (root) await act(async () => { root.unmount(); });
  container.remove();
});

describe('FilterChips', () => {
  it('shows how many filters are applied', async () => {
    await mount(<FilterChips chips={CHIPS} onRemove={() => {}} />);
    expect(container.querySelector('.filter-chips-count').textContent).toBe('3');
    expect(container.querySelectorAll('.filter-chip').length).toBe(3);
  });

  it('removes a single filter', async () => {
    const onRemove = jest.fn();
    await mount(<FilterChips chips={CHIPS} onRemove={onRemove} />);
    await click(container.querySelector('button[aria-label="Remove Countries: India"]'));
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemove.mock.calls[0][0].id).toBe('c');
  });

  it('offers Clear all only when a handler is given, and calls it', async () => {
    await mount(<FilterChips chips={CHIPS} onRemove={() => {}} />);
    expect(container.querySelector('.filter-clear-all')).toBeNull();
    await act(async () => { root.unmount(); });
    root = null;
    container.innerHTML = '';

    const onClearAll = jest.fn();
    await mount(<FilterChips chips={CHIPS} onRemove={() => {}} onClearAll={onClearAll} />);
    const btn = container.querySelector('.filter-clear-all');
    expect(btn.textContent).toMatch(/clear all/i);
    await click(btn);
    expect(onClearAll).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when no filters are applied', async () => {
    await mount(<FilterChips chips={[]} onClearAll={() => {}} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('filter hints', () => {
  it('explains the confusing inventory filters in plain language', () => {
    expect(filterHint('Domain name')).toMatch(/website address/i);
    expect(filterHint('Ad Unit')).toMatch(/ad slot/i);
    expect(filterHint('Mediation groups')).toBeTruthy();
    expect(filterHint('Run report as')).toMatch(/one row per day/i);
  });

  it('shows nothing for filters that need no explanation', async () => {
    expect(filterHint('Preset name')).toBe('');
    await mount(<FilterHint label="Preset name" />);
    expect(container.innerHTML).toBe('');
  });

  it('renders the hint under a known filter', async () => {
    await mount(<FilterHint label="Site (URL)" />);
    expect(container.querySelector('.filter-field-hint').textContent).toMatch(/subdomain/i);
  });
});
