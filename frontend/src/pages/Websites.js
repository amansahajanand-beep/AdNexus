import React, { useMemo, useState } from 'react';
import PageHeader from '../components/ui/PageHeader';
import Button from '../components/ui/Button';
import Modal from '../components/ui/Modal';
import TableSearchBar from '../components/ui/TableSearchBar';
import AppsDateBar, { useAppsRange } from '../components/apps/AppsDateBar';
import {
  getAllSites, getRangeInfo, ADX_NETWORKS, addUserSite, getPartnerNames, APP_CHOICES_FOR_SITES,
} from '../mocks/sitesData';
import {
  SiteSignalBadge, AdxBadge, fmtInr, fmtUsd, fmtRatio, fmtSignedInr,
} from '../components/websites/WebsitesShared';
import './Apps.css';
import './Websites.css';

const PAGE_SIZE = 10;

const COLUMNS = [
  { id: 'domain', label: 'Site', hint: 'The site’s domain.', left: true },
  { id: 'adx', label: 'AdX', hint: 'The ad exchange serving this site.', left: true },
  { id: 'partner', label: 'Partner · App', hint: 'The partner account and the app this site is linked to.', left: true },
  { id: 'revenueUsd', label: 'Revenue $', hint: 'Ad revenue in US dollars.', num: true },
  { id: 'revenueInr', label: 'Revenue ₹', hint: 'Ad revenue in rupees.', num: true },
  { id: 'adSpendInr', label: 'Ad spend ₹', hint: 'Money spent on Google Ads campaigns pointed at this site.', num: true },
  { id: 'profitInr', label: 'Profit ₹', hint: 'Profit from ad spend on this site (revenue attributed to that spend, minus the spend).', num: true },
  { id: 'roas', label: 'ROAS', hint: 'Return on ad spend. Shown only when this site has ad spend.', num: true },
  { id: 'signal', label: 'Signal', hint: 'Whether this site has an active paid campaign.', left: true },
  { id: 'lastRevenueDate', label: 'Last revenue', hint: 'The most recent date this site earned anything.', left: true },
];

export default function Websites() {
  const [range, setRange] = useAppsRange();
  const rangeInfo = getRangeInfo(range);
  const [ver, setVer] = useState(0);
  const all = useMemo(() => getAllSites(range), [range, ver]);
  const [addOpen, setAddOpen] = useState(false);
  const emptyForm = { domain: '', partner: '', adx: ADX_NETWORKS[0], appId: '' };
  const [form, setForm] = useState(emptyForm);
  const setF = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const partnerOptions = useMemo(() => getPartnerNames(), [ver, addOpen]);
  const saveSite = (e) => {
    e.preventDefault();
    if (!addUserSite(form)) return;
    setForm(emptyForm);
    setAddOpen(false);
    setSearch('');
    setPage(1);
    setVer((v) => v + 1);
  };

  const [search, setSearch] = useState('');
  const [adx, setAdx] = useState('all');
  const [listFilter, setListFilter] = useState('all'); // 'all' | 'notInAppList'
  const [sort, setSort] = useState({ key: 'revenueInr', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [density, setDensity] = useState('comfortable');
  const resetPage = () => setPage(1);
  const maxRoas = useMemo(() => Math.max(1, ...all.map((s) => Number(s.roas) || 0)), [all]);

  const notInAppListCount = useMemo(() => all.filter((s) => !s.inAppList).length, [all]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = all.filter((s) => {
      if (q && !`${s.domain} ${s.partner} ${s.appName}`.toLowerCase().includes(q)) return false;
      if (adx !== 'all' && s.adx !== adx) return false;
      if (listFilter === 'notInAppList' && s.inAppList) return false;
      return true;
    });
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
      return String(x).localeCompare(String(y), undefined, { numeric: true }) * dir;
    });
  }, [all, search, adx, listFilter, sort]);

  const totals = useMemo(() => all.reduce((t, s) => ({
    revenueUsd: t.revenueUsd + s.revenueUsd,
    revenueInr: t.revenueInr + s.revenueInr,
    adSpendInr: t.adSpendInr + s.adSpendInr,
    profitInr: t.profitInr + s.profitInr,
  }), { revenueUsd: 0, revenueInr: 0, adSpendInr: 0, profitInr: 0 }), [all]);
  const totalRoas = totals.adSpendInr ? (totals.adSpendInr + totals.profitInr) / totals.adSpendInr : null;

  const quietSites = useMemo(() => all.filter((s) => s.wentQuiet)
    .sort((a, b) => b.revenueInr - a.revenueInr), [all]);

  const filtersActive = search || adx !== 'all' || listFilter !== 'all';
  const clearFilters = () => { setSearch(''); setAdx('all'); setListFilter('all'); setPage(1); };

  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const curPage = Math.min(page, pageCount);
  const pageRows = rows.slice((curPage - 1) * PAGE_SIZE, curPage * PAGE_SIZE);

  const onSort = (key) => {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));
    resetPage();
  };

  return (
    <div className="apps-page websites-page">
      <PageHeader
        title="Sites"
        subtitle={`Ad revenue, Google Ads spend and profit for every site, by partner and ad exchange. Showing ${rangeInfo.label} (${rangeInfo.spanLabel}) · ${all.length} sites.`}
      >
        <Button onClick={() => setAddOpen(true)}>+ Add site</Button>
      </PageHeader>

      <Modal
        open={addOpen}
        title="Add site"
        onClose={() => setAddOpen(false)}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setAddOpen(false)}>Cancel</Button>
            <Button type="submit" form="add-site-form" disabled={!form.domain.trim()}>Add site</Button>
          </>
        )}
      >
        <form id="add-site-form" onSubmit={saveSite} style={{ display: 'grid', gap: 12 }}>
          <label className="filter-field"><span>Domain *</span>
            <input value={form.domain} onChange={setF('domain')} placeholder="example.com" autoFocus required />
          </label>
          <label className="filter-field"><span>Partner name</span>
            <input value={form.partner} onChange={setF('partner')} placeholder="Who is the partner for this site?" list="add-site-partners" />
            <datalist id="add-site-partners">{partnerOptions.map((p) => <option key={p} value={p} />)}</datalist>
          </label>
          <label className="filter-field"><span>AdX</span>
            <select value={form.adx} onChange={setF('adx')}>{ADX_NETWORKS.map((a) => <option key={a} value={a}>{a}</option>)}</select>
          </label>
          <label className="filter-field"><span>Linked app</span>
            <select value={form.appId} onChange={setF('appId')}>
              <option value="">— none —</option>
              {APP_CHOICES_FOR_SITES().map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
        </form>
      </Modal>

      <AppsDateBar value={range} onChange={(r) => { setRange(r); resetPage(); }} />

      <section className="pg-group" aria-label="Summary">
      <h3 className="pg-group-label">Summary</h3>
      <div className="gam-overview-card product-kpi-overview apps-kpi-strip" style={{ marginTop: 14 }}>
        <div className="gam-overview-metrics">
          <div className="gam-overview-metric kpi-tile">
            <span className="gam-overview-metric-value">{all.length}</span>
            <span className="gam-overview-metric-label">Sites</span>
            <span className="gam-overview-metric-hint">{notInAppListCount} not in App List</span>
          </div>
          <div className="gam-overview-metric kpi-tile">
            <span className="gam-overview-metric-value">{fmtInr(totals.revenueInr)}</span>
            <span className="gam-overview-metric-label">Web revenue</span>
            <span className="gam-overview-metric-hint">{fmtUsd(totals.revenueUsd)}</span>
          </div>
          <div className="gam-overview-metric kpi-tile">
            <span className="gam-overview-metric-value">{fmtInr(totals.adSpendInr)}</span>
            <span className="gam-overview-metric-label">Ad spend on sites</span>
            <span className="gam-overview-metric-hint">Google Ads campaigns → site</span>
          </div>
          <div className="gam-overview-metric kpi-tile">
            <span className={`gam-overview-metric-value ${totals.profitInr < 0 ? 'is-negative' : ''}`}>{fmtSignedInr(totals.profitInr)}</span>
            <span className="gam-overview-metric-label">Profit</span>
            <span className="gam-overview-metric-hint">ROAS {fmtRatio(totalRoas)}</span>
          </div>
        </div>
      </div>

      </section>

      {quietSites.length > 0 && (
        <section className="chart-card sites-needs-attention" aria-label="Needs attention">
          <span className="sites-needs-attention-icon" aria-hidden>OK</span>
          <div className="sites-needs-attention-body">
            <div className="sites-needs-attention-head">
              <p className="sites-needs-attention-title">{quietSites.length} sites went quiet (earned in the last 30 days, nothing in the last 7)</p>
              <span className="sites-needs-attention-range">{rangeInfo.label}</span>
            </div>
            <p className="sites-needs-attention-list">
              {quietSites.slice(0, 6).map((s, i) => (
                <React.Fragment key={s.id}>
                  {i > 0 ? ' · ' : ''}<b>{s.domain}</b> <span>last {s.lastRevenueDate}</span>
                </React.Fragment>
              ))}
            </p>
          </div>
        </section>
      )}

      <section className="pg-group" aria-label="All sites">
      <h3 className="pg-group-label">All sites</h3>
      <section className="apps-filters-card" aria-label="Filters">
        <div className="apps-filter-row">
          <span className="apps-filter-label">Find sites</span>
          <div className="apps-toolbar">
            <TableSearchBar
              value={search}
              onChange={setSearch}
              onPageReset={resetPage}
              placeholder="Site, app, partner…"
            />
          </div>
        </div>
        <div className="apps-filter-row">
          <span className="apps-filter-label">Filter by</span>
          <div className="sites-filter-pills">
            <button type="button" className={`sites-pill${adx === 'all' ? ' is-active' : ''}`} onClick={() => { setAdx('all'); resetPage(); }}>All AdX</button>
            {ADX_NETWORKS.map((n) => (
              <button key={n} type="button" className={`sites-pill${adx === n ? ' is-active' : ''}`} onClick={() => { setAdx(n); resetPage(); }}>{n}</button>
            ))}
            <button type="button" className={`sites-pill${listFilter === 'all' ? ' is-active' : ''}`} onClick={() => { setListFilter('all'); resetPage(); }}>All sites</button>
            <button type="button" className={`sites-pill${listFilter === 'notInAppList' ? ' is-active' : ''}`} onClick={() => { setListFilter('notInAppList'); resetPage(); }}>
              Not in App List <span className="sites-pill-count">{notInAppListCount}</span>
            </button>
            {filtersActive ? <button type="button" className="sites-pill" onClick={clearFilters}>Clear filters</button> : null}
            <span className="apps-count">{rows.length} sites</span>
            <div className="table-density-toggle" role="group" aria-label="Table density">
              <button
                type="button"
                className={`table-density-btn${density === 'compact' ? ' active' : ''}`}
                onClick={() => setDensity('compact')}
              >
                Compact
              </button>
              <button
                type="button"
                className={`table-density-btn${density === 'comfortable' ? ' active' : ''}`}
                onClick={() => setDensity('comfortable')}
              >
                Comfortable
              </button>
            </div>
          </div>
        </div>
      </section>

      <div className="table-wrap apps-table-wrap">
        <table className={`data-table apps-table apps-table--${density}`}>
          <thead>
            <tr>
              {COLUMNS.map((c) => (
                <th
                  key={c.id}
                  className={`is-sortable${c.num ? ' num' : ''}${c.left ? ' left' : ''}`}
                  onClick={() => onSort(c.id)}
                  title={c.hint}
                  aria-sort={sort.key === c.id ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                >
                  {c.label}
                  {sort.key === c.id ? <span className="sort-ind">{sort.dir === 'asc' ? '▲' : '▼'}</span> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pageRows.length === 0 ? (
              <tr><td colSpan={COLUMNS.length} className="apps-empty">No sites match these filters. Try clearing a filter or searching for something else.</td></tr>
            ) : pageRows.map((s) => (
              <tr key={s.id} className="apps-row">
                <td className="left sites-cell-site" data-label="Site">
                  <span className="apps-name">{s.domain}</span>
                  {!s.inAppList ? <span className="apps-sub">Not in App List</span> : null}
                </td>
                <td className="left" data-label="AdX"><AdxBadge adx={s.adx} /></td>
                <td className="left sites-cell-partner" data-label="Partner · App">
                  <span className="apps-name">{s.partner}</span>
                  <span className="apps-sub">{s.appId} · {s.appName}</span>
                </td>
                <td className="num" data-label="Revenue $">{fmtUsd(s.revenueUsd)}</td>
                <td className="num" data-label="Revenue ₹">{fmtInr(s.revenueInr)}</td>
                <td className="num" data-label="Ad spend ₹">{fmtInr(s.adSpendInr)}</td>
                <td className={`num ${s.profitInr < 0 ? 'apps-neg' : s.profitInr > 0 ? 'apps-pos' : ''}`} data-label="Profit ₹">{fmtSignedInr(s.profitInr)}</td>
                <td
                  className="num apps-roas-cell"
                  data-label="ROAS"
                  style={{ '--roas-pct': `${Math.min(100, Math.round(((Number(s.roas) || 0) / maxRoas) * 100))}%` }}
                >
                  {fmtRatio(s.roas)}
                </td>
                <td className="left" data-label="Signal"><SiteSignalBadge signal={s.signal} /></td>
                <td className="left" data-label="Last revenue">{s.lastRevenueDate}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="apps-pager">
        <span>
          {rows.length ? `${(curPage - 1) * PAGE_SIZE + 1}–${Math.min(curPage * PAGE_SIZE, rows.length)} of ${rows.length}` : '0 results'}
        </span>
        <div className="apps-pager-btns">
          <button type="button" className="ui-btn ui-btn-ghost" disabled={curPage <= 1} onClick={() => setPage(curPage - 1)}>Prev</button>
          <span>Page {curPage} / {pageCount}</span>
          <button type="button" className="ui-btn ui-btn-ghost" disabled={curPage >= pageCount} onClick={() => setPage(curPage + 1)}>Next</button>
        </div>
      </div>
      </section>
    </div>
  );
}
