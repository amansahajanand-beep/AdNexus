/* InfoTip + glossary: plain-language help next to metric names. */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import InfoTip from './InfoTip';
import { explain } from '../../utils/glossary';

global.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
async function mount(el) {
  root = createRoot(container);
  await act(async () => { root.render(el); });
}
beforeEach(() => { root = null; container = document.createElement('div'); document.body.appendChild(container); });
afterEach(async () => {
  if (root) await act(async () => { root.unmount(); });
  container.remove();
  document.body.querySelectorAll('[role="tooltip"]').forEach((n) => n.remove());
});

describe('glossary', () => {
  it('explains common metrics in plain language', () => {
    expect(explain('eCPM')).toMatch(/1,000 impressions/i);
    expect(explain('Blended ROAS')).toMatch(/return on ad spend/i);
    expect(explain('Total revenue (INR)')).toMatch(/earned/i);
  });

  it('returns an empty string for names that need no explanation', () => {
    expect(explain('Package name')).toBe('');
    expect(explain('')).toBe('');
    expect(explain(undefined)).toBe('');
  });
});

describe('InfoTip', () => {
  it('renders nothing when there is nothing to explain', async () => {
    await mount(<InfoTip term="Package name" />);
    expect(container.innerHTML).toBe('');
  });

  it('opens a plain-language explanation on click and closes on Escape', async () => {
    await mount(<InfoTip term="CTR" />);
    const btn = container.querySelector('button');
    expect(btn.getAttribute('aria-label')).toMatch(/what does ctr mean/i);
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(document.querySelector('[role="tooltip"]').textContent).toMatch(/share of ads shown that were clicked/i);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('accepts custom text', async () => {
    await mount(<InfoTip title="Signal" text="A quick recommendation." />);
    const btn = container.querySelector('button');
    await act(async () => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(document.querySelector('[role="tooltip"]').textContent).toContain('A quick recommendation.');
  });
});
