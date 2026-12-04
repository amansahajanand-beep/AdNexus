/**
 * One-line, plain-language "what is this filter for" text, keyed by the filter's on-screen name.
 * Pure help text: it never changes which filters exist or what they send to the API.
 */
const HINTS = {
  // GAM dashboard / reporting inventory filters
  'domain name': 'Your main website address (example.com).',
  'site (url)': 'A specific site or subdomain.',
  'ad unit': 'A single ad slot on a page or app.',
  'app id': 'A mobile app, by its ID.',
  // AdMob / AdSense filters
  apps: 'Show only these apps.',
  sites: 'Show only these websites.',
  formats: 'Ad types, such as banner or rewarded.',
  countries: 'Where your users are located.',
  country: 'Where your users are located.',
  platforms: 'Device or operating system of the traffic.',
  'ad units': 'Single ad slots in your apps or sites.',
  'ad sources': 'The ad networks that served the ads.',
  'ad source instances': 'Individual setups of an ad source.',
  'mediation groups': 'Groups that set which ad sources compete.',
  // ROI filters
  period: 'The dates to analyse.',
  'ads accounts': 'Google Ads accounts whose spend is counted.',
  campaigns: 'Count spend from only these campaigns.',
  'app ids': 'Apps whose spend and earnings are included.',
  subdomains: 'Sites whose earnings are added to the ROI.',
  'admob apps': 'Show only these AdMob apps.',
  // Report settings
  'date range': 'The dates to include in the report.',
  'run report as': 'Breakdown by date gives one row per day; Totals only gives a single summary.',
  currency: 'All amounts in the report are shown in this currency.',
  'ad unit view': 'Flat lists each ad unit once; Hierarchical groups them under their parents.',
};

export function filterHint(label) {
  return HINTS[String(label || '').trim().toLowerCase()] || '';
}

export default filterHint;
