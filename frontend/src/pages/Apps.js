import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import PageHeader from '../components/ui/PageHeader';
import TableSearchBar from '../components/ui/TableSearchBar';
import Button from '../components/ui/Button';
import Modal from '../components/ui/Modal';
import { EmptyIcon } from '../components/ui/Icon';
import {
  AppKpiStrip, StatusBadge, SignalBadge, ChangeText,
  fmtInr, fmtUsd, fmtPct, fmtRatio,
} from '../components/apps/AppsShared';
import AppsDateBar, { useAppsRange, appDetailPath } from '../components/apps/AppsDateBar';
import { getAllApps, getRangeInfo, APP_STATUSES, APP_SIGNALS, addUserApp, getPartnerNames, getDeveloperNames, getDesignerNames } from '../mocks/appsData';
import './Apps.css';
import './AppReport.css';
import './AppDetailUx.css';
import './AppsPremium.css';

const PAGE_SIZE = 10;

const COLUMNS = [
  { id: 'name', label: 'App', hint: 'App name, its ID, category and store package name.', left: true },
  { id: 'status', label: 'Status', hint: 'Whether the app is Active, Paused or Inactive.', left: true },
  { id: 'expense', label: 'Ad spend', hint: 'Money spent on ads to get new users, in rupees (₹).', num: true },
  { id: 'revenueInr', label: 'Earnings', hint: 'Ad revenue the app earned, in rupees (₹). The US dollar amount is shown underneath.', num: true },
  { id: 'profit', label: 'Profit', hint: 'Earnings minus ad spend. Red means you lost money.', num: true },
  { id: 'margin', label: 'Margin', hint: 'Profit as a percentage of earnings.', num: true },
  { id: 'roas', label: 'Return (ROAS)', hint: 'Earnings divided by ad spend. 1.00x means break-even; above 1x means you made money.', num: true },
  { id: 'signal', label: 'Suggested action', hint: 'Scale = spend more, Optimize = improve, Watch = keep an eye, Pause = stop spending.', left: true },
  { id: 'profitVsPrev', label: 'Profit change', hint: 'How profit changed compared with the previous period.', num: true },
];

const ROAS_BANDS = {
  all: () => true,
  lt1: (r) => r.roas < 1,
  '1to2': (r) => r.roas >= 1 && r.roas < 2,
  gte2: (r) => r.roas >= 2,
};

export default function Apps() {
  const navigate = useNavigate();
  const [range, setRange] = useAppsRange();
  const rangeInfo = getRangeInfo(range);
  const [listVer, setListVer] = useState(0);
  const all = useMemo(() => getAllApps(range), [range, listVer]);
  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState({ name: '', pkg: '', category: '', partner: '', developer: '', designer: '' });
  const setF = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const partnerOptions = useMemo(() => getPartnerNames(), [listVer, addOpen]);
  const devOptions = useMemo(() => getDeveloperNames(), [listVer, addOpen]);
  const designerOptions = useMemo(() => getDesignerNames(), [listVer, addOpen]);
  const saveApp = (e) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    addUserApp(form);
    setForm({ name: '', pkg: '', category: '', partner: '', developer: '', designer: '' });
    setAddOpen(false);
    setListVer((v) => v + 1);
  };
  const categories = useMemo(() => [...new Set(all.map((a) => a.category))].sort(), [all]);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [signal, setSignal] = useState('all');
  const [profitFilter, setProfitFilter] = useState('all');
  const [roasBand, setRoasBand] = useState('all');
  const [category, setCategory] = useState('all');
  const [sort, setSort] = useState({ key: 'profit', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [density, setDensity] = useState('comfortable');
  const theadRef = useRef(null);
  const tableRef = useRef(null);
  const maxRoas = useMemo(() => Math.max(1, ...all.map((a) => Number(a.roas) || 0)), [all]);

  const filtersActive = search || status !== 'all' || signal !== 'all'
    || profitFilter !== 'all' || roasBand !== 'all' || category !== 'all';

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = all.filter((r) => {
      if (q && !`${r.id} ${r.name} ${r.packageName}`.toLowerCase().includes(q)) return false;
      if (status !== 'all' && r.status !== status) return false;
      if (signal !== 'all' && r.signal !== signal) return false;
      if (category !== 'all' && r.category !== category) return false;
      if (profitFilter === 'profit' && r.profit < 0) return false;
      if (profitFilter === 'loss' && r.profit >= 0) return false;
      return ROAS_BANDS[roasBand](r);
    });
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
      return String(x).localeCompare(String(y), undefined, { numeric: true }) * dir;
    });
  }, [all, search, status, signal, category, profitFilter, roasBand, sort]);

  const totals = useMemo(() => {
    const t = rows.reduce((s, r) => ({
      expense: s.expense + r.expense,
      revenueInr: s.revenueInr + r.revenueInr,
      revenueUsd: s.revenueUsd + r.revenueUsd,
      profit: s.profit + r.profit,
      pExpense: s.pExpense + (r.prev?.expense || 0),
      pRevenueInr: s.pRevenueInr + (r.prev?.revenueInr || 0),
      pProfit: s.pProfit + (r.prev?.profit || 0),
    }), {
      expense: 0, revenueInr: 0, revenueUsd: 0, profit: 0, pExpense: 0, pRevenueInr: 0, pProfit: 0,
    });
    const hasPrev = rows.some((r) => r.prev);
    const pct = (c, p) => (hasPrev ? Math.round((p ? ((c - p) / Math.abs(p)) * 100 : (c ? 100 : 0)) * 10) / 10 : null);
    const roas = t.expense ? t.revenueInr / t.expense : 0;
    const pRoas = t.pExpense ? t.pRevenueInr / t.pExpense : 0;
    return {
      ...t,
      roas,
      margin: t.revenueInr ? (t.profit / t.revenueInr) * 100 : 0,
      dRevenue: pct(t.revenueInr, t.pRevenueInr),
      dExpense: pct(t.expense, t.pExpense),
      dProfit: pct(t.profit, t.pProfit),
      dRoas: pct(roas, pRoas),
    };
  }, [rows]);

  const kpis = [
    { key: 'revenueInr', label: 'Total earnings (₹)', value: totals.revenueInr, format: 'money', currency: 'INR', change: totals.dRevenue },
    { key: 'expense', label: 'Total ad spend (₹)', value: totals.expense, format: 'money', currency: 'INR', change: totals.dExpense },
    { key: 'profit', label: 'Profit (₹)', value: totals.profit, format: 'money', currency: 'INR', change: totals.dProfit },
    { key: 'roas', label: 'Overall return (ROAS)', value: totals.roas, format: 'ratio', change: totals.dRoas },
  ];

  // The Total row sticks right under the (sticky) header, so measure the header's height.
  useLayoutEffect(() => {
    const h = theadRef.current?.offsetHeight;
    if (h && tableRef.current) tableRef.current.style.setProperty('--apps-head-h', `${h}px`);
  });

  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const curPage = Math.min(page, pageCount);
  const pageRows = rows.slice((curPage - 1) * PAGE_SIZE, curPage * PAGE_SIZE);

  const resetPage = () => setPage(1);
  const onSort = (key) => {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));
    resetPage();
  };
  const clearFilters = () => {
    setSearch(''); setStatus('all'); setSignal('all'); setProfitFilter('all');
    setRoasBand('all'); setCategory('all'); setPage(1);
  };
  const openApp = (r) => navigate(appDetailPath(r.slug, range));

  return (
    <div className="apps-page">
      <PageHeader
        title="Apps"
        subtitle={`See what each app earned, what you spent on ads and what you kept as profit. Click an app for the full report. Showing ${rangeInfo.label} (${rangeInfo.spanLabel}) · ${all.length} apps`}
      >
        <Button onClick={() => setAddOpen(true)}>+ Add app</Button>
      </PageHeader>

      <Modal
        open={addOpen}
        title="Add app"
        onClose={() => setAddOpen(false)}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setAddOpen(false)}>Cancel</Button>
            <Button type="submit" form="add-app-form" disabled={!form.name.trim()}>Add app</Button>
          </>
        )}
      >
        <form id="add-app-form" onSubmit={saveApp} style={{ display: 'grid', gap: 12 }}>
          <label className="filter-field"><span>App name *</span>
            <input value={form.name} onChange={setF('name')} placeholder="e.g. Cricket Live Score" autoFocus required />
          </label>
          <label className="filter-field"><span>Package name</span>
            <input value={form.pkg} onChange={setF('pkg')} placeholder="com.company.app" />
          </label>
          <label className="filter-field"><span>Category</span>
            <input value={form.category} onChange={setF('category')} placeholder="Game, Tools, Sports…" list="add-app-cats" />
            <datalist id="add-app-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          </label>
          <label className="filter-field"><span>Partner name</span>
            <input value={form.partner} onChange={setF('partner')} placeholder="Who is the partner for this app?" list="add-app-partners" />
            <datalist id="add-app-partners">{partnerOptions.map((p) => <option key={p} value={p} />)}</datalist>
          </label>
          <label className="filter-field"><span>Developer</span>
            <input value={form.developer} onChange={setF('developer')} placeholder="Who built the app?" list="add-app-devs" />
            <datalist id="add-app-devs">{devOptions.map((p) => <option key={p} value={p} />)}</datalist>
          </label>
          <label className="filter-field"><span>Designer</span>
            <input value={form.designer} onChange={setF('designer')} placeholder="Who designed it?" list="add-app-designers" />
            <datalist id="add-app-designers">{designerOptions.map((p) => <option key={p} value={p} />)}</datalist>
          </label>
        </form>
      </Modal>

      <section className="apps-filters-card" aria-label="Period and filters">
      <div className="apps-filter-row">
        <span className="apps-filter-label">Time period</span>
        <AppsDateBar value={range} onChange={(r) => { setRange(r); setPage(1); }} />
      </div>

      <div className="apps-filter-row">
        <span className="apps-filter-label">Find apps</span>
      <div className="apps-toolbar">
        <TableSearchBar
          value={search}
          onChange={setSearch}
          onPageReset={resetPage}
          placeholder="Search app name, ID or package…"
        />
        <select value={status} onChange={(e) => { setStatus(e.target.value); resetPage(); }} aria-label="Filter by status">
          <option value="all">Any status</option>
          {APP_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select value={signal} onChange={(e) => { setSignal(e.target.value); resetPage(); }} aria-label="Filter by suggested action">
          <option value="all">Any suggested action</option>
          {APP_SIGNALS.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select value={profitFilter} onChange={(e) => { setProfitFilter(e.target.value); resetPage(); }} aria-label="Filter by profit">
          <option value="all">Profit or loss</option>
          <option value="profit">Making profit only</option>
          <option value="loss">Losing money only</option>
        </select>
        <select value={roasBand} onChange={(e) => { setRoasBand(e.target.value); resetPage(); }} aria-label="Filter by ROAS">
          <option value="all">Any return (ROAS)</option>
          <option value="lt1">Below 1x (losing)</option>
          <option value="1to2">1x to 2x</option>
          <option value="gte2">2x or more</option>
        </select>
        <select value={category} onChange={(e) => { setCategory(e.target.value); resetPage(); }} aria-label="Filter by category">
          <option value="all">Any category</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        {filtersActive ? <Button variant="ghost" onClick={clearFilters}>Clear filters</Button> : null}
        <span className="apps-count">{rows.length} of {all.length} apps</span>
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

      <section className="pg-group" aria-label="Summary">
        <h3 className="pg-group-label">Summary</h3>
        <AppKpiStrip kpis={kpis} idPrefix="apps-all" compareLabel={rangeInfo.compareLabel} />
      </section>

      <section className="pg-group" aria-label="All apps">
      <h3 className="pg-group-label">All apps</h3>
      <div className="table-wrap apps-table-wrap">
        <table className={`data-table apps-table apps-table--${density}`} ref={tableRef}>
          <thead ref={theadRef}>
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
            <tr className="apps-total-row">
              <td className="left" data-label="All apps"><strong>Total</strong> <span className="apps-sub apps-sub--inline">{rows.length} {rows.length === 1 ? 'app' : 'apps'}</span></td>
              <td className="left apps-total-blank" />
              <td className="num" data-label="Ad spend">{fmtInr(totals.expense)}</td>
              <td className="num" data-label="Earnings">{fmtInr(totals.revenueInr)}<span className="apps-sub">{fmtUsd(totals.revenueUsd)}</span></td>
              <td className={`num ${totals.profit < 0 ? 'apps-neg' : 'apps-pos'}`} data-label="Profit">{fmtInr(totals.profit)}</td>
              <td className={`num ${totals.margin < 0 ? 'apps-neg' : ''}`} data-label="Margin">{fmtPct(totals.margin)}</td>
              <td className="num" data-label="Return (ROAS)">{fmtRatio(totals.roas)}</td>
              <td className="left apps-total-blank" />
              <td className="num" data-label="Profit change"><ChangeText value={totals.dProfit} /></td>
            </tr>
            {pageRows.length === 0 ? (
              <tr>
                <td colSpan={COLUMNS.length} className="apps-empty">
                  <div className="apps-empty-state">
                    <div className="apps-empty-icon" aria-hidden="true"><EmptyIcon size={36} /></div>
                    <p className="apps-empty-title">No apps match these filters</p>
                    <p className="apps-empty-hint">Try clearing a filter or searching for something else.</p>
                    {filtersActive ? (
                      <button type="button" className="gam-report-empty-action" onClick={clearFilters}>Clear filters</button>
                    ) : null}
                  </div>
                </td>
              </tr>
            ) : pageRows.map((r) => (
              <tr
                key={r.id}
                className="apps-row"
                role="link"
                tabIndex={0}
                onClick={() => openApp(r)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openApp(r); } }}
                aria-label={`Open ${r.name}`}
              >
                <td className="left apps-cell-app">
                  <span className="apps-name">{r.name}</span>
                  <span className="apps-sub">{r.id} · {r.category}</span>
                  <span className="apps-sub apps-pkg">{r.packageName}</span>
                </td>
                <td className="left" data-label="Status"><StatusBadge status={r.status} /></td>
                <td className="num" data-label="Ad spend">{fmtInr(r.expense)}</td>
                <td className="num" data-label="Earnings">{fmtInr(r.revenueInr)}<span className="apps-sub">{fmtUsd(r.revenueUsd)}</span></td>
                <td className={`num ${r.profit < 0 ? 'apps-neg' : 'apps-pos'}`} data-label="Profit">{fmtInr(r.profit)}</td>
                <td className={`num ${r.margin < 0 ? 'apps-neg' : ''}`} data-label="Margin">{fmtPct(r.margin)}</td>
                <td
                  className="num apps-roas-cell"
                  data-label="Return (ROAS)"
                  style={{ '--roas-pct': `${Math.min(100, Math.round(((Number(r.roas) || 0) / maxRoas) * 100))}%` }}
                >
                  {fmtRatio(r.roas)}
                </td>
                <td className="left" data-label="Suggested action"><SignalBadge signal={r.signal} /></td>
                <td className="num" data-label="Profit change"><ChangeText value={r.profitVsPrev} /></td>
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
          <Button variant="ghost" disabled={curPage <= 1} onClick={() => setPage(curPage - 1)}>Prev</Button>
          <span>Page {curPage} / {pageCount}</span>
          <Button variant="ghost" disabled={curPage >= pageCount} onClick={() => setPage(curPage + 1)}>Next</Button>
        </div>
      </div>
      </section>
    </div>
  );
}
