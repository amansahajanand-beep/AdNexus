import React from 'react';
import { filterHint } from '../../utils/filterHelp';

/** Small muted "what is this filter for" line under a filter's label. Renders nothing for unknown names. */
export default function FilterHint({ label, text }) {
  const hint = text || filterHint(label);
  if (!hint) return null;
  return <span className="filter-field-hint">{hint}</span>;
}
