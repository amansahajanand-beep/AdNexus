import React, { useEffect, useRef, useState } from 'react';

/**
 * CountUp — animates the number inside an already-formatted display string (e.g. "US$10,703.97", "₹98,90,437", "0.7%").
 * The target is always the real value passed in; the final frame renders the original string unchanged.
 * No artificial delay: it only eases from the previous value (0 on first mount) to the value that arrived.
 * Respects prefers-reduced-motion (renders the final text immediately).
 */
const NUM_RE = /\d[\d,]*(?:\.\d+)?/;

function prefersReducedMotion() {
  try {
    return typeof window !== 'undefined' && window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function parse(text) {
  const m = NUM_RE.exec(text);
  if (!m) return null;
  const raw = m[0];
  const value = Number(raw.replace(/,/g, ''));
  if (!Number.isFinite(value)) return null;
  const decimals = raw.includes('.') ? raw.split('.')[1].length : 0;
  const grouped = raw.includes(',');
  const indian = /\d{1,2}(?:,\d{2})+,\d{3}/.test(raw);
  return { start: m.index, end: m.index + raw.length, value, decimals, grouped, indian };
}

function formatNum(n, { decimals, grouped, indian }) {
  const opts = { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouped };
  return n.toLocaleString(indian ? 'en-IN' : 'en-US', opts);
}

export default function CountUp({ children, duration = 700 }) {
  const text = typeof children === 'string' || typeof children === 'number' ? String(children) : null;
  const parsed = text ? parse(text) : null;
  const [shown, setShown] = useState(() => (parsed && parsed.value !== 0 && !prefersReducedMotion()
    ? `${text.slice(0, parsed.start)}${formatNum(0, parsed)}${text.slice(parsed.end)}`
    : text));
  const prevValue = useRef(0);
  const frame = useRef(0);

  useEffect(() => {
    if (!text || !parsed || parsed.value === 0 || prefersReducedMotion()) {
      setShown(text);
      if (parsed) prevValue.current = parsed.value;
      return undefined;
    }
    const from = prevValue.current;
    const to = parsed.value;
    if (from === to) { setShown(text); return undefined; }
    const t0 = performance.now();
    const tick = (now) => {
      const p = Math.min(1, Math.max(0, (now - t0) / duration));
      const eased = 1 - (1 - p) ** 3;
      if (p >= 1) {
        prevValue.current = to;
        setShown(text);
        return;
      }
      const cur = from + (to - from) * eased;
      setShown(`${text.slice(0, parsed.start)}${formatNum(cur, parsed)}${text.slice(parsed.end)}`);
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, [text]);

  if (text === null) return <>{children}</>;
  return <>{shown ?? text}</>;
}
