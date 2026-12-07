// Same grouping as Kpeworld's section menu. Rendered as a sidebar by AppBuildingLayout.
export const APP_BUILDING_GROUPS = [
  ['Intelligence', [['pulse', 'Market Pulse'], ['build', 'What to build'], ['viewer', 'Ads Viewer'], ['intel', 'Marketing Intel'], ['search', 'Search']]],
  ['Creatives', [['top-ads', 'Top Ads'], ['compare', 'Ad Compare'], ['explorer', 'Creative Explorer'], ['video-groups', 'Video Groups']]],
  ['Advertisers & apps', [['advertisers', 'Advertisers'], ['best-apps', 'Best Apps'], ['websites', 'Websites'], ['other-assets', 'Other assets'], ['app-groups', 'App Groups'], ['match-videos', 'Match Videos'], ['lookup', 'App Lookup']]],
];

/** Kept so pages that render it keep working; navigation now lives in the sidebar. */
export default function AppBuildingTabs() {
  return null;
}
