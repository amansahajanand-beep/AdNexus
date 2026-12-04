import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { explain } from '../../utils/glossary';

/**
 * Small "i" button that opens a plain-language explanation.
 * Pass `term` to look the text up in the shared glossary, or `text` to supply your own.
 * Renders nothing when there is no text, so it is safe to put next to any label.
 * Works with mouse, keyboard (Enter/Space, Esc) and touch.
 */
export default function InfoTip({ term, text, title, className = '' }) {
  const help = text || explain(term);
  const heading = title || (typeof term === 'string' ? term : '');
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const btnRef = useRef(null);
  const popRef = useRef(null);

  const place = useCallback(() => {
    const btn = btnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const pad = 12;
    const width = Math.min(280, window.innerWidth - pad * 2);
    let left = rect.left;
    if (left + width > window.innerWidth - pad) left = window.innerWidth - pad - width;
    if (left < pad) left = pad;
    const spaceBelow = window.innerHeight - rect.bottom - pad;
    const spaceAbove = rect.top - pad;
    const openUp = spaceBelow < 120 && spaceAbove > spaceBelow;
    setPos({
      position: 'fixed',
      left,
      width,
      top: openUp ? undefined : rect.bottom + 8,
      bottom: openUp ? window.innerHeight - rect.top + 8 : undefined,
      maxHeight: Math.max(80, (openUp ? spaceAbove : spaceBelow) - 8),
      zIndex: 260,
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) return undefined;
    place();
    const onDoc = (e) => {
      if (btnRef.current?.contains(e.target) || popRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('touchstart', onDoc, { passive: true });
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('touchstart', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, place]);

  if (!help) return null;
  return (
    <span className={`metric-help ${className}`.trim()}>
      <button
        type="button"
        ref={btnRef}
        className="metric-help-btn"
        aria-label={`What does ${heading || 'this'} mean?`}
        aria-expanded={open}
        title={help}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
      >
        i
      </button>
      {open && pos && createPortal(
        <span className="metric-help-pop" role="tooltip" ref={popRef} style={pos}>
          {heading ? <strong>{heading}</strong> : null}
          <span>{help}</span>
        </span>,
        document.body
      )}
    </span>
  );
}
