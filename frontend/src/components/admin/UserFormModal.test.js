/* Admin user form: section order (AdMob, AdSense, then the date range last) and what is saved. */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';

jest.mock('../../store/useAuth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'admin' }, isAdmin: true }),
}));

jest.mock('../../utils/api', () => ({
  admobAPI: { scopeCatalog: jest.fn() },
  adsenseAPI: { scopeCatalog: jest.fn() },
  reportsAPI: { getMergedFilterCatalog: jest.fn() },
  usersAPI: { getMergedInventoryPicker: jest.fn() },
}));

import { admobAPI, adsenseAPI, reportsAPI, usersAPI } from '../../utils/api';
import UserFormModal from './UserFormModal';

global.IS_REACT_ACT_ENVIRONMENT = true;

const USER = {
  id: 'u1',
  username: 'child_one',
  email: 'c@x.com',
  role: 'child',
  clientId: 'n1',
  permissions: {
    allowedClientIds: ['n1'],
    adsenseScope: { accountIds: ['a1'], sites: [], filters: ['site'], metrics: ['revenue'], reports: ['dashboard'] },
  },
};
const NETWORKS = [{ id: 'n1', name: 'Net', networkCode: '123' }];

let container;
let root;
const tick = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  jest.clearAllMocks();
  admobAPI.scopeCatalog.mockResolvedValue({ accounts: [], apps: [], adUnits: [] });
  adsenseAPI.scopeCatalog.mockResolvedValue({ accounts: [{ id: 'a1', publisherId: 'pub-1', name: 'Main' }], sites: [] });
  reportsAPI.getMergedFilterCatalog.mockResolvedValue(null);
  usersAPI.getMergedInventoryPicker.mockResolvedValue({ siteHosts: [], appIds: [], domains: [] });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function mount(onSave = jest.fn()) {
  root = createRoot(container);
  await act(async () => {
    root.render(<UserFormModal open onClose={() => {}} onSave={onSave} user={USER} networks={NETWORKS} />);
  });
  await tick();
  return onSave;
}

const text = () => document.body.textContent;

test('the form shows no data scope sections', async () => {
  await mount();
  const labels = [...document.body.querySelectorAll('.ui-field-label')].map((e) => e.textContent);
  ['assigned app IDs', 'assigned domain names', 'assigned sites', 'assigned ad units', 'assigned Google Ads accounts',
    'AdMob — publisher accounts', 'AdSense — publisher accounts', 'Allowed date range']
    .forEach((s) => expect(labels.some((l) => l.includes(s))).toBe(false));
});

test('the old "AdMob access" heading and its note are gone', async () => {
  await mount();
  expect(text()).not.toContain('AdMob access');
  expect(text()).not.toContain('No publishers selected means this user has no AdMob access.');
});

test('saving sends the AdSense scope with its metrics and reports', async () => {
  const onSave = await mount();
  const save = [...document.body.querySelectorAll('button')].find((b) => b.textContent === 'Save');
  await act(async () => { save.click(); });
  expect(onSave).toHaveBeenCalledTimes(1);
  const payload = onSave.mock.calls[0][0];
  expect(payload.adsenseScope).toMatchObject({ accountIds: ['a1'], filters: ['site'], metrics: ['revenue'], reports: ['dashboard'] });
  expect(payload.admobScope).toMatchObject({ accountIds: [] });
  expect(payload.admobScope.metrics).toEqual(['revenue', 'impressions', 'ctr', 'ecpm']);
});
