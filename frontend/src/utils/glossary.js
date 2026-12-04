/**
 * Plain-language explanations for the metric and column names shown across the app.
 * Pure UI help text: no business data. `explain(label)` returns '' when nothing matches,
 * so callers can render nothing for names that need no explanation.
 */

// Order matters: the first matching rule wins, so specific terms come before general ones.
const RULES = [
  [/arpdau/i, 'Average revenue per daily active user: revenue divided by the number of users active each day.'],
  [/\broas\b/i, 'Return on ad spend: revenue earned for every 1 spent on ads (revenue ÷ ad spend). Above 1.00x means revenue is higher than spend.'],
  [/roi/i, 'Return on investment: profit as a percentage of what was spent ((earnings − cost) ÷ cost). Positive means you are making money.'],
  [/ecpm/i, 'Effective cost per 1,000 impressions: how much you earn for every 1,000 ads shown (revenue ÷ impressions × 1,000).'],
  [/\bctr\b|click[- ]through/i, 'Click-through rate: the share of ads shown that were clicked (clicks ÷ impressions).'],
  [/fill rate/i, 'How often an ad request was filled with an ad (filled requests ÷ total requests). Higher is better.'],
  [/match rate/i, 'The share of ad requests that received an ad from this source.'],
  [/viewab|active view/i, 'The share of ads that were actually visible on screen long enough to count (Google Active View).'],
  [/unfilled/i, 'Ad requests that did not get an ad, so no money was earned from them.'],
  [/ad requests?|total requests|requests/i, 'How many times your app or site asked for an ad.'],
  [/net profit|^profit|profit \(/i, 'Money left over after costs: revenue minus expenses.'],
  [/margin/i, 'Profit as a share of revenue. Higher means you keep more of every unit earned.'],
  [/ads? spend|^spend|expense/i, 'Money spent in this period, such as advertising and other costs.'],
  [/deduction/i, 'The amount taken off revenue before it is counted.'],
  [/\bgst\b/i, 'Goods and Services Tax added on top of ad spend, where it applies.'],
  [/page ?views?/i, 'How many times pages on your sites were opened.'],
  [/\brpm\b/i, 'Revenue per 1,000 page views or impressions.'],
  [/\bcpc\b/i, 'Cost per click: the average price paid or earned for each click.'],
  [/\bcpm\b/i, 'Cost per 1,000 impressions.'],
  [/clicks?/i, 'How many times people clicked on ads.'],
  [/impressions?/i, 'How many times ads were shown to users.'],
  [/revenue|earn/i, 'Money earned from ads in this period.'],
  [/demand channel|programmatic/i, 'Where the ad demand came from, for example open auction or private deals.'],
];

/** Plain-language explanation for a metric/column name, or '' when there is none. */
export function explain(label) {
  const text = String(label ?? '').trim();
  if (!text) return '';
  for (const [re, help] of RULES) {
    if (re.test(text)) return help;
  }
  return '';
}

export default explain;
