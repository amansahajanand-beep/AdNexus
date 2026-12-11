import React, { useMemo, useState } from 'react';
import {
  buildDateTable,
  groupDateTableRows,
  formatRoiMoney,
  formatRoiNum,
  formatRoiPct,
  formatRoiEcpm,
  roiToneClass,
} from '../../utils/report/roiView';
import { convertRoi, useRoiDisplayCurrency } from '../../utils/report/roiCurrency';
import { downloadCsv, downloadExcel } from '../../utils/tableExport';

const COLS = [
  { id: 'date', label: 'Date' },
  { id: 'adsSpend', label: 'Ad spend', fmt: 'money' },
  { id: 'impressions', label: 'Ad views', fmt: 'num' },
  { id: 'clicks', label: 'Clicks', fmt: 'num' },
  { id: 'ctr', label: 'Click rate', fmt: 'pct' },
  { id: 'ecpm', label: 'Cost per 1,000 views', fmt: 'ecpm' },
  { id: 'earn', label: 'Earnings', fmt: 'money' },
  { id: 'otherExpenses', label: 'Other expenses', fmt: 'money' },
  { id: 'profitSpend', label: 'Profit after ad spend', fmt: 'money', tone: true },
  { id: 'profitExpense', label: 'Profit after expenses', fmt: 'money', tone: true },
  { id: 'roiSpendPercent', label: 'ROI on ad spend', fmt: 'pct', tone: true },
  { id: 'roiExpensePercent', label: 'ROI on expenses', fmt: 'pct', tone: true },
  { id: 'gst', label: 'GST (3%)', fmt: 'money' },
  { id: 'profitAfterGst', label: 'Profit after GST', fmt: 'money', tone: true },
  { id: 'roiAfterGst', label: 'ROI after GST', fmt: 'pct', tone: true },
];

// GST charged on the Ads spend. Profit after GST = earn - spend - GST; ROI after GST = that profit / (spend + GST).
export const GST_RATE = 0.03;
const GST_KEY = 'adnexus.roiGstPercent';
export const readGst = () => {
  try {
    const v = parseFloat(localStorage.getItem(GST_KEY));
    return Number.isFinite(v) && v >= 0 && v <= 100 ? v : GST_RATE * 100;
  } catch { return GST_RATE * 100; }
};
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
function withGst(row, rate = GST_RATE) {
  const spend = Number(row.adsSpend) || 0;
  const earn = Number(row.earn) || 0;
  const gst = r2(spend * rate);
  const cost = spend + gst;
  const profitAfterGst = r2(earn - spend - gst);
  return { ...row, gst, profitAfterGst, roiAfterGst: cost > 0 ? r2((profitAfterGst / cost) * 100) : null };
}

function render(row, col, currency) {
  const v = row[col.id];
  if (col.id === 'date') return v || '—';
  if (v == null) return '—';
  if (col.fmt === 'money') return formatRoiMoney(v, currency);
  if (col.fmt === 'pct') return formatRoiPct(v);
  if (col.fmt === 'ecpm') return formatRoiEcpm(v, currency);
  return formatRoiNum(v);
}

/** Date-wise totals of the selected Ads account (one row per day, newest first). Shown only for a single account. */
const GROUP_LABELS = {
  day: { date: 'Date', title: 'Day by day' },
  week: { date: 'Week (Mon–Sun)', title: 'Week by week' },
  month: { date: 'Month', title: 'Month by month' },
  year: { date: 'Year', title: 'Year by year' },
};

export default function RoiDateTable({
  dailyRows, loading, currency = 'USD', exportName = 'roi_by_date', groupBy = 'day', titleSuffix = 'for the selected Ads account',
  accountRows = null,
}) {
  // accountRows [{ id, name, rows }]: one table row per Ads account (its total for the dates), instead of one per day.
  const byAccount = Array.isArray(accountRows);
  const labels = byAccount
    ? { date: 'Ads account', title: 'Ads account wise' }
    : (GROUP_LABELS[groupBy] || GROUP_LABELS.day);
  useRoiDisplayCurrency();
  const [dir, setDir] = useState('desc');
  // Per-row site/app earnings breakdown: collapsed by default so rows stay one line tall.
  const [openRows, setOpenRows] = useState(() => new Set());
  const toggleRow = (key) => setOpenRows((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  // GST on the Ads spend: 3% unless changed here (remembered in this browser).
  const [gstText, setGstText] = useState(() => String(readGst()));
  const gstPct = (() => { const v = parseFloat(gstText); return Number.isFinite(v) && v >= 0 && v <= 100 ? v : readGst(); })();
  const onGst = (e) => {
    setGstText(e.target.value);
    const v = parseFloat(e.target.value);
    if (Number.isFinite(v) && v >= 0 && v <= 100) { try { localStorage.setItem(GST_KEY, String(v)); } catch { /* ignore */ } }
  };
  // No other expenses recorded: hide the three expense-based columns so the table fits and reads simply.
  const noExpenses = !(dailyRows || []).some((r) => Number(r.otherExpenses) > 0)
    && !(accountRows || []).some((a) => (a.rows || []).some((r) => Number(r.otherExpenses) > 0));
  const cols = COLS
    .filter((c) => !(noExpenses && ['otherExpenses', 'profitExpense', 'roiExpensePercent'].includes(c.id)))
    .map((c) => (c.id === 'gst' ? { ...c, label: `GST (${gstPct}%)` } : c));
  const { rows, total } = useMemo(() => {
    if (byAccount) {
      const per = accountRows.map((a) => ({ ...buildDateTable(a.rows).total, date: a.name, id: a.id })).filter((r) => r.date);
      // Total = the account rows added up (not re-deduplicated, so an app linked to two accounts counts for both).
      const sum = (k) => per.reduce((s, r) => s + (Number(r[k]) || 0), 0);
      const t = { date: 'Total', adsSpend: sum('adsSpend'), earn: sum('earn'), otherExpenses: sum('otherExpenses'), impressions: sum('impressions'), clicks: sum('clicks'), conversions: sum('conversions') };
      const profitSpend = t.earn - t.adsSpend;
      const profitExpense = t.earn - t.adsSpend - t.otherExpenses;
      const all = {
        ...t,
        ctr: t.impressions > 0 ? (t.clicks / t.impressions) * 100 : null,
        ecpm: t.impressions > 0 ? (t.adsSpend / t.impressions) * 1000 : null,
        profitSpend,
        profitExpense,
        roiSpendPercent: t.adsSpend > 0 ? (profitSpend / t.adsSpend) * 100 : null,
        roiExpensePercent: t.adsSpend + t.otherExpenses > 0 ? (profitExpense / (t.adsSpend + t.otherExpenses)) * 100 : null,
      };
      return { rows: per.map((r) => withGst(r, gstPct / 100)), total: withGst(all, gstPct / 100) };
    }
    const t = buildDateTable(dailyRows);
    const grouped = groupBy === 'day' ? t.rows : groupDateTableRows(t.rows, groupBy);
    // The total row is worked out from the total spend / earn, not by adding the period percentages.
    return { rows: grouped.map((r) => withGst(r, gstPct / 100)), total: withGst(t.total, gstPct / 100) };
  }, [dailyRows, groupBy, gstPct, accountRows, byAccount]);
  const sorted = useMemo(() => (byAccount || dir === 'desc' ? rows : [...rows].reverse()), [rows, dir, byAccount]);
  const [density, setDensity] = useState('comfortable');

  // Visual data encoding: percent-type ROI columns are bounded, comparable ratios —
  // same relative-fill recipe used by DynamicReportTable and RoiCountryTreeTable —
  // scaled to the rows currently on screen (the total row is excluded, same as
  // elsewhere, since it isn't a peer to compare against).
  const pctMax = useMemo(() => {
    const maxes = {};
    cols.forEach((c) => {
      if (c.fmt !== 'pct') return;
      let max = 0;
      sorted.forEach((r) => {
        const n = Number(r[c.id]);
        if (Number.isFinite(n) && n > max) max = n;
      });
      if (max > 0) maxes[c.id] = max;
    });
    return maxes;
  }, [cols, sorted]);

  const exportCsv = () => downloadCsv(
    exportName,
    [...cols.map((c) => (c.id === 'date' ? labels.date : c.label)), 'Earn by site / app'],
    [...sorted, total].map((r) => [
      ...cols.map((c) => render(r, c, currency)),
      (r.parts || []).map((p) => `${p.name}: ${formatRoiMoney(p.earn, currency)}`).join(' | '),
    ]),
  );

  // Excel gets real numbers (money / counts / percents) so the sheet can be summed and sorted.
  const excelValue = (r, c) => {
    if (c.id === 'date') return r.date || '';
    const v = r[c.id];
    if (v == null || !Number.isFinite(Number(v))) return '';
    return c.fmt === 'money' || c.fmt === 'ecpm' ? Math.round(convertRoi(v, currency) * 100) / 100 : Number(v);
  };
  const exportExcel = () => downloadExcel(
    exportName,
    [...cols.map((c) => (c.id === 'date' ? labels.date : c.label)), 'Earn by site / app'],
    [...sorted, total].map((r) => [
      ...cols.map((c) => excelValue(r, c)),
      (r.parts || []).map((p) => `${p.name}: ${formatRoiMoney(p.earn, currency)}`).join(' | '),
    ]),
    'ROI by date',
  );

  if (!loading && !rows.length) return null;

  return (
    <div className="filter-card roi-date-table" style={{ marginTop: 16 }}>
      <div className="filter-card-head">
        <span className="filter-card-title">{labels.title} — spend, earnings and ROI {titleSuffix}</span>
        <div className="filter-actions">
          <label className="roi-gst-input" title="GST charged on Ads spend">
            GST %
            <input type="number" min="0" max="100" step="0.1" value={gstText} onChange={onGst} />
          </label>
          {rows.length > 0 && (
            <>
              <button type="button" className="btn-reset table-tool-btn" onClick={exportCsv}>CSV</button>
              <button type="button" className="btn-reset table-tool-btn" onClick={exportExcel}>Excel</button>
            </>
          )}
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
      <div className="table-wrap">
        <table className={`data-table responsive-table report-table reporting-table report-table--${density}`}>
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c.id}>
                  {c.id === 'date' ? (
                    <button type="button" className="th-sort-btn" onClick={() => setDir((d) => (d === 'desc' ? 'asc' : 'desc'))}>
                      <span>{labels.date}</span>
                      <span className="th-sort-icon" aria-hidden>{dir === 'desc' ? '▼' : '▲'}</span>
                    </button>
                  ) : c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading && !rows.length ? (
              Array.from({ length: 6 }).map((_, i) => (
                <tr key={i}>{cols.map((c) => <td key={c.id}><div className="skeleton" style={{ height: 16 }} /></td>)}</tr>
              ))
            ) : sorted.map((r) => {
              const rowKey = String(r.id || r.date);
              const isOpen = openRows.has(rowKey);
              const hasParts = r.parts?.length > 0;
              return (
              <React.Fragment key={rowKey}>
              <tr className={isOpen ? 'roi-row-open' : undefined}>
                {cols.map((c) => {
                  const barMax = c.fmt === 'pct' ? pctMax[c.id] : null;
                  const n = Number(r[c.id]);
                  return (
                  <td
                    key={c.id}
                    data-label={c.label}
                    className={[
                      c.tone ? roiToneClass(r[c.id]) : '',
                      c.id === 'earn' ? 'roi-earn-cell' : '',
                      barMax ? 'rpt-bar-cell' : '',
                    ].filter(Boolean).join(' ') || undefined}
                    style={barMax && Number.isFinite(n) ? { '--rpt-bar-pct': `${Math.min(100, Math.max(0, (n / barMax) * 100))}%` } : undefined}
                  >
                    {c.id === 'earn' ? (
                      <div className="roi-earn-line">
                        <span className="roi-earn-main">{render(r, c, currency)}</span>
                        {hasParts && (
                          <button
                            type="button"
                            className={`roi-earn-toggle${isOpen ? ' is-open' : ''}`}
                            aria-expanded={isOpen}
                            aria-label={`${isOpen ? 'Hide' : 'Show'} earnings by site / app for ${r.date}`}
                            onClick={() => toggleRow(rowKey)}
                          >
                            {r.parts.length} {r.parts.length === 1 ? 'source' : 'sources'}
                            <span className="roi-earn-caret" aria-hidden>▾</span>
                          </button>
                        )}
                      </div>
                    ) : render(r, c, currency)}
                  </td>
                  );
                })}
              </tr>
              {hasParts && isOpen && (
                <tr className="roi-parts-row">
                  <td colSpan={cols.length}>
                    <div className="roi-earn-parts">
                      {r.parts.map((p) => (
                        <span key={`${p.type}|${p.name}`} className={`roi-earn-part roi-earn-part-${p.type}`} title={`${p.type === 'site' ? 'Site' : 'App'}: ${p.name}`}>
                          <span className="roi-earn-part-name">{p.name}</span>
                          <span className="roi-earn-part-amt">{formatRoiMoney(p.earn, currency)}</span>
                        </span>
                      ))}
                    </div>
                  </td>
                </tr>
              )}
              </React.Fragment>
              );
            })}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr className="report-total-row">
                {cols.map((c) => (
                  <td key={c.id} className={c.tone ? roiToneClass(total[c.id]) || undefined : undefined}>
                    {render(total, c, currency)}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
