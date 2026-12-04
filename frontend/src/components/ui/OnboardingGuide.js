import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';

const STORAGE_KEY = 'adnexus.guide.v1';

/**
 * First-run guide: Pick dates → Apply → Explore charts.
 * Dismiss persists in localStorage.
 */
export default function OnboardingGuide({
  visible = true,
  onDismiss,
  onPickDates,
  onApply,
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!visible) {
      setOpen(false);
      return;
    }
    try {
      if (localStorage.getItem(STORAGE_KEY) === 'done') {
        setOpen(false);
        return;
      }
    } catch {
      /* ignore */
    }
    setOpen(true);
  }, [visible]);

  const dismiss = () => {
    try {
      localStorage.setItem(STORAGE_KEY, 'done');
    } catch {
      /* ignore */
    }
    setOpen(false);
    onDismiss?.();
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="onboard-guide is-compact"
          role="region"
          aria-label="Getting started"
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8, height: 0, marginBottom: 0 }}
          transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
        >
          <span className="onboard-guide-title">New here?</span>
          <ol className="onboard-guide-steps">
            <li>
              <span className="onboard-step-num">1</span>
              <span><strong>Pick dates</strong> <em>Today, Last 7 days or custom</em></span>
              {onPickDates && (
                <button type="button" className="btn-reset onboard-step-btn" onClick={onPickDates}>Open dates</button>
              )}
            </li>
            <li>
              <span className="onboard-step-num">2</span>
              <span><strong>Apply Filter</strong> <em>loads your numbers (key: A)</em></span>
              {onApply && (
                <button type="button" className="btn-generate onboard-step-btn" onClick={onApply}>Apply</button>
              )}
            </li>
            <li>
              <span className="onboard-step-num">3</span>
              <span><strong>Explore</strong> <em>charts and table (press / to search)</em></span>
            </li>
          </ol>
          <button type="button" className="onboard-guide-dismiss" onClick={dismiss} aria-label="Dismiss guide">Dismiss</button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
