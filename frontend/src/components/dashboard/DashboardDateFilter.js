import React from 'react';
import './DashboardDateFilter.css';

/**
 * Dashboard date-range filter: preset dropdown, From/To pickers for a custom range, an Apply Filter
 * button and a label for the range that is currently applied. Presentation only — the parent owns
 * the state and the existing applyPreset / applyFilter logic (network-timezone aware).
 */
export default function DashboardDateFilter({
  presets = [],
  draftPreset,
  onDraftPresetChange,
  startDate,
  endDate,
  onStartDateChange,
  onEndDateChange,
  minDate,
  maxDate,
  onApply,
  appliedLabel,
  appliedRange,
  timezone,
  disabled = false,
  loading = false,
}) {
  const isCustom = draftPreset === 'custom';
  const missing = isCustom && (!startDate || !endDate);
  const reversed = isCustom && startDate && endDate && endDate < startDate;
  const error = reversed ? 'End date cannot be earlier than the start date.' : '';
  const applyDisabled = disabled || loading || missing || reversed;

  return (
    <section className="dash-date-filter" aria-label="Dashboard date range">
      <div className="ddf-controls">
        <label className="ddf-field">
          <span className="ddf-label">Date range</span>
          <select
            className="ddf-input"
            value={draftPreset}
            disabled={disabled}
            onChange={(e) => onDraftPresetChange(e.target.value)}
          >
            {presets.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>

        {isCustom && (
          <>
            <label className="ddf-field">
              <span className="ddf-label">From date</span>
              <input
                type="date"
                className="ddf-input"
                value={startDate || ''}
                min={minDate || undefined}
                max={(endDate && (!maxDate || endDate < maxDate) ? endDate : maxDate) || undefined}
                disabled={disabled}
                onChange={(e) => onStartDateChange(e.target.value)}
              />
            </label>
            <label className="ddf-field">
              <span className="ddf-label">To date</span>
              <input
                type="date"
                className="ddf-input"
                value={endDate || ''}
                min={(startDate && (!minDate || startDate > minDate) ? startDate : minDate) || undefined}
                max={maxDate || undefined}
                disabled={disabled}
                onChange={(e) => onEndDateChange(e.target.value)}
              />
            </label>
          </>
        )}

        <button type="button" className="btn-generate ddf-apply" onClick={onApply} disabled={applyDisabled}>
          ✓ Apply Filter
        </button>
      </div>

      {error && <p className="ddf-error" role="alert">{error}</p>}

      <p className="ddf-applied" aria-live="polite">
        <span className="ddf-applied-label">Showing</span>
        <strong>{appliedLabel}</strong>
        {appliedRange ? <span className="ddf-applied-range">{appliedRange}</span> : null}
        {timezone ? <span className="ddf-applied-tz">{timezone}</span> : null}
      </p>
    </section>
  );
}
