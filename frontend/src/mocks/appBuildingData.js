// Mock data for the App Building section (frontend only — no backend).
export const AB_NAV = [
  { group: 'Intelligence', items: [
    ['rnd', 'R&D board'], ['pulse', 'Market Pulse'], ['build', 'What to build'],
    ['viewer', 'Ads Viewer'], ['marketing', 'Marketing Intel'], ['search', 'Search'],
  ] },
  { group: 'Creatives', items: [
    ['top-ads', 'Top Ads'], ['compare', 'Ad Compare'], ['texts', 'Ad Texts'],
    ['copy', 'Copy Library'], ['video-groups', 'Video Groups'], ['explorer', 'Creative Explorer'],
  ] },
  { group: 'Advertisers & Apps', items: [
    ['advertisers', 'Advertisers'], ['best-apps', 'Best Apps'], ['websites', 'Websites'],
    ['assets', 'Other assets'], ['app-groups', 'App Groups'], ['charts', 'Store Charts'], ['match', 'Match Videos'], ['lookup', 'App Lookup'],
  ] },
  { group: 'Markets', items: [['countries', 'Countries & Regions']] },
  { group: 'Build', items: [['campaign', 'Campaign Builder']] },
];

export const AB_SECTION_INFO = {
  build: 'Ideas ranked by niche score, competition and how fast new apps are starting.',
  viewer: 'Browse every competitor ad with its video, text, countries and run dates.',
  marketing: 'Who is marketing what, how much, and where.',
  search: 'Search ads, apps and advertisers in one box.',
  'top-ads': 'The ads that ran longest or gained the most views.',
  compare: 'Put two or more ads side by side.',
  texts: 'Headlines and descriptions competitors use in their ads.',
  copy: 'Saved ad copy you can reuse.',
  'video-groups': 'Videos that are variants of the same creative, grouped together.',
  explorer: 'Filter creatives by format, country, topic and date.',
  advertisers: 'Every tracked advertiser with live ads, countries and history.',
  'best-apps': 'The best-performing competitor apps right now.',
  websites: 'Websites competitors send traffic to.',
  assets: 'Other assets: landing pages, playlists and more.',
  'app-groups': 'Apps grouped by publisher or theme.',
  charts: 'Store chart positions over time.',
  match: 'Match ad videos to the apps they promote.',
  lookup: 'Look up any app by name, package or store link.',
  countries: 'Ad activity by country and region.',
  campaign: 'Turn a niche or app idea into a campaign plan.',
};

export const AB_FRESHNESS = 'How fresh is this? 1,622 of 1,622 High competitors were read in the last 24 hours (100%), 1,622 in 7 days · Very High read today: 270 of 273 · collector computers working now: 31 of 37 on.';

export const AB_HIGHLIGHTS = [
  { k: 'Hottest niche', t: 'Reader', s: 'score 93 · 558 apps' },
  { k: 'Biggest new app', t: 'AI Chat : Chatbot & Assistant', s: '131 running ads · first ad 25 Nov 2026' },
  { k: 'Fastest video', t: 'Penguin_cut 03_1x1_IndiaEng…', s: '+48M views in 7 days' },
  { k: 'Left the store', t: 'Zoom Camera: DSLR Focus & B…', s: 'see Changes' },
  { k: 'Back in the store', t: 'AI Bald Camera Photo Editor', s: 'back on 2026-12-08' },
];

const NICHE = [
  ['Reader', 93, 558, 41], ['Tracker', 81, 486, 30], ['Camera', 67, 512, 20], ['Cleaner', 65, 295, 31],
  ['Player', 61, 292, 26], ['Downloader', 58, 212, 28], ['Screen', 57, 336, 22], ['Scanner', 53, 395, 16],
  ['Call', 48, 231, 20], ['Calculator', 46, 253, 10], ['Contacts', 44, 195, 24], ['Chat', 44, 183, 14],
  ['Launcher', 40, 158, 21], ['Recovery', 40, 186, 13],
];
export const AB_NICHES = NICHE.map(([name, score, apps, fresh]) => ({ name, score, apps, fresh, crowded: true }));

export const AB_NEW_APPS = [
  ['Money Manager: Expense Tracker', 'FINANCE', 'Tripsoft Global Ltd.', 'High', '2026-11-28', 16, 3, 16, 4, '#f59e0b'],
  ['Phone Tracker & GPS Location', 'TOOLS', 'INFINITY TECHNOLOGY GLOBAL LIMITED', 'Very High', '2026-12-02', 13, 13, 13, 1, '#3b82f6'],
  ['GPS Tracker, Friends Locator', 'TOOLS', 'HKB Technology Limited', 'High', '2026-11-26', 12, 9, 12, 4, '#94a3b8'],
  ['Money Budget & Expense Tracker', 'FINANCE', 'Tripsoft Global Ltd.', 'High', '2026-12-01', 8, 8, 8, 3, '#22c55e'],
  ['Caller ID & Number Tracker', 'COMMUNICATION', 'ITG Jsc Limited', 'High', '2026-12-02', 6, 6, 6, 1, '#2563eb'],
  ['Finance Tracker', 'FINANCE', 'JEDY APPS TECHNOLOGY LTD', 'High', '2026-12-01', 4, 4, 4, 3, '#8b5cf6'],
  ['Health Tracker', 'HEALTH_AND_FITNESS', 'JEDY APPS TECHNOLOGY LTD', 'High', '2026-12-04', 4, 4, 4, 1, '#475569'],
  ['BP Tracker & Log: Health Buddy', 'TOOLS', 'GLOBAL INTEGRATED MARKETING COMMUNICATION GROUP HOLDINGS LIMITED', 'High', '2026-11-25', 4, 1, 4, 0, '#0f172a'],
  ['GPS Location Tracker Plus', 'MAPS_AND_NAVIGATION', 'HOPEMOBI TECHNOLOGY LIMITED', 'High', '2026-11-26', 4, 0, 4, 2, '#ef4444'],
  ['Habit Tracker RPG - Habidelve', 'PRODUCTIVITY', 'Nguyễn Đức Hoàng Phi', 'High', '2026-11-29', 1, 0, 1, 1, '#f97316'],
].map(([name, cat, adv, tier, first, running, new7, video, countries, color]) => ({ name, cat, adv, tier, first, running, new7, video, countries, color }));
export const AB_NEW_APPS_TOTAL = 31;

export const AB_VIDEOS = [
  { title: 'GPS Tracker - Location Sharing', app: 'GPS Tracker - Locatio…', adv: 'ABEEHA IT SERVICES', age: '17d', views: '90.1M', winner: false, tag: 'Installieren', cat: 'Travel & Tourism', cc: ['IN'], gain: '+7.9M 7d', used: 'Used in 4 ads', variants: 7, live: 'Live · 21 Nov 2026 → now', copy: 'Mobile Tracker App. Live Standort anzeigen, sicher & unkompliziert.', color: '#2f6fed' },
  { title: 'ઝડપી અને વિશ્વસનીય GPS ✓ Google', app: 'GPS Tracker Cell Pho…', adv: 'ABEEHA IT SERVICES', age: '78d', views: '90.3M', winner: true, tag: 'ઇન્સ્ટોલ કરો', cat: '', cc: ['IN'], gain: '+2.5M 7d', used: 'Used in 77 ads', variants: 3, live: 'Live · 21 Sept 2026 → now', copy: '', color: '#64748b' },
  { title: 'couples location sharing app', app: 'Family Tracker: Phon…', adv: 'ABEEHA IT SERVICES', age: '24d', views: '127M', winner: false, tag: 'Install', cat: 'Computers & Consumer Electronics', cc: ['CL', 'CO', 'CR', 'CZ'], gain: '+88.1K 7d', used: 'Used in 1280 ads', variants: 7, live: 'Live · 14 Nov 2026 → now', copy: 'How to know if my girlfriend is cheating', color: '#0f172a' },
  { title: 'Budget Tracker', app: 'Budget Tracker - Mon…', adv: 'Tripsoft Global Ltd.', age: '6d', views: '681.5M', winner: false, tag: '', cat: '', cc: [], gain: '+3.8M 7d', used: '', variants: 0, live: 'Ended · 18 Mar 2026 → 23 Mar 2026', copy: '', color: '#92400e' },
  { title: 'gps ট্র্যাকার', app: 'GPS Tracker Cell Pho…', adv: 'ABEEHA IT SERVICES', age: '129d', views: '158.8M', winner: true, tag: 'ইনস্টল করুন', cat: 'Travel & Tourism', cc: ['BG', 'IN', 'NG'], gain: '+1.1M 7d', used: 'Used in 651 ads', variants: 3, live: 'Live · 1 Aug 2026 → now', copy: '', color: '#64748b' },
  { title: 'GPS Tracker Cell Phone Locator', app: 'GPS Tracker Cell Pho…', adv: 'ABEEHA IT SERVICES', age: '129d', views: '93.2M', winner: true, tag: 'INSTALL', cat: '', cc: [], gain: '+3.3M 7d', used: 'Used in 94 ads', variants: 2, live: 'Live · 1 Aug 2026 → now', copy: 'Real-time GPS tracker to locate phones, share live location & stay safe.', color: '#1e293b' },
];

export const AB_PULSE_TABS = ['Overview', 'Apps growing', 'Changes this week', 'Burst board', 'Categories', 'Countries', 'My apps', 'Watchlist'];

export const AB_PULSE_KPIS = [
  { k: 'New creatives · 7d', v: '17.8K', s: '▼ -39.4% vs the 7 days before · 1 today', down: true },
  { k: 'Live creatives', v: '327.9K', s: '▼ -13.4% vs a week ago', down: true },
  { k: 'Active advertisers', v: '1.5K', s: 'of 2.5K tracked have live ads' },
  { k: 'Views gained · 7d', v: '17.1B', s: 'YouTube views on live ad videos' },
  { k: 'Real format mix', v: '38% video', s: '16% image · 46% text · of 300.6K live', mix: [38, 16, 46] },
  { k: 'Google-verified', v: '56%', s: 'live creatives with decoded copy & countries' },
];

// 30 days of launches: [video, image, text] counts, deterministic.
export const AB_LAUNCHES = Array.from({ length: 30 }, (_, i) => {
  const base = [520, 610, 360, 340, 380, 150, 110, 430, 540, 680, 800, 700, 250, 320, 520, 540, 720, 780, 840, 270, 180, 560, 600, 580, 590, 560, 400, 300, 120, 20][i];
  const d = new Date(2026, 10, 9 + i);
  return { date: d, video: Math.round(base * 0.8), image: Math.round(base * 0.12), text: Math.round(base * 0.08), partial: i >= 28 };
});

export const AB_BURST = [
  ['Top Edge Technologies', 'BMX Stunt Cycle Race Game', '1.3K', -48, '#334155'], ['Tripsoft Global Ltd.', 'AI Short Drama & Mini Reels', '998', -27.3, '#dc2626'],
  ['Sinointeractive Digital Marketing Co., Ltd.', 'PayPulDrama: Earn Real Rewards', '935', -27.4, '#111827'], ['S ONE N COMPANY LIMITED', '746 video', '754', -41.2, '#e5e7eb'],
  ['WHATECH MOBILE CO., LIMITED', 'PayPulDrama: Earn Real Rewards', '724', 9.5, '#111827'], ['Iplayable Limited', 'Pinjaman Aman Indonesia', '629', -53.4, '#38bdf8'],
  ['HongKong AdTiger Media Co., Limited', 'Phone Cleaner:File Organizer', '557', -12.4, '#4ade80'], ['湖北硒莱福食品股份有限公司', 'Graphite Lane', '530', -40.8, '#111827'],
].map(([name, sub, n, delta, color]) => ({ name, sub, n, delta, color }));

export const AB_NEW_THIS_WEEK = [
  ['Graphite Lane', '湖北硒莱福食品股份有限公司', '2026-12-02', 20, '#111827'], ['Laughora', '湖北硒莱福食品股份有限公司', '2026-12-02', 19, '#c084fc'],
  ['Sleek - Minimal Focus Launcher', 'Mohammed Azhar', '2026-12-02', 16, '#0f172a'], ['Phone Tracker & GPS Location', 'INFINITY TECHNOLOGY GLOBAL LIMITED', '2026-12-02', 14, '#3b82f6'],
  ['All Recovery Photos & Videos', 'SOLARASOFT LIMITED', '2026-12-04', 13, '#6366f1'], ['StarGlide', 'LIGHTSAIL POWER TECHNOLOGY COMPANY LIMITED', '2026-12-04', 11, '#1e3a8a'],
  ['PDF Reader - PDF Viewer', 'SOLARASOFT LIMITED', '2026-12-02', 10, '#e2e8f0'], ['Messanger SMS', 'Hevin Technoweb LLP', '2026-12-04', 9, '#2563eb'],
].map(([name, adv, first, ads, color]) => ({ name, adv, first, ads, color }));

export const AB_LAUNCH_FEED = [
  { title: 'Easy to use', app: 'File Viewer: PDF & Sc…', adv: '★ 湖北硒莱福食品股份有限…', age: '1d', views: '6M', winner: false, tag: '', cat: '', cc: [], gain: '', used: 'Used in 3 ads', variants: 0, live: 'Live · 7 Dec 2026 → now', copy: 'Fixes this issue within seconds. After the update, file opening is instant.', color: '#111827' },
  { title: 'PDF Editor - Tools & Scan', app: 'PDF Editor - Tools & S…', adv: '★ 湖北硒莱福食品股份有限…', age: '1d', views: '10.6M', winner: false, tag: 'INSTALL', cat: '', cc: [], gain: '', used: '', variants: 0, live: 'Live · 7 Dec 2026 → now', copy: '100% permanently free, boosting your device speed by 2.5X and instantly loading any PDF file. Enjoy an entirely ad-free browsing experience.', color: '#14532d' },
  { title: 'Award-winning trading at your fingertips', app: 'XM App - Trade with …', adv: '★ TP Global Marketing Se…', age: '1d', views: '62', winner: false, tag: '', cat: '', cc: [], gain: '', used: '', variants: 0, live: 'Live · 7 Dec 2026 → now', copy: '', color: '#6b7280' },
  { title: 'อาจเกษตรอัจฉริยะ XM', app: 'XM App - Trade with …', adv: '★ TP Global Marketing Se…', age: '1d', views: '4.1K', winner: false, tag: '', cat: '', cc: [], gain: '', used: '', variants: 0, live: 'Live · 7 Dec 2026 → now', copy: '', color: '#5b21b6' },
  { title: 'Trade with fast execution', app: 'XM 360 - Trading App …', adv: '★ TP Global Marketing Se…', age: '1d', views: '2', winner: false, tag: '', cat: '', cc: [], gain: '', used: '', variants: 0, live: 'Live · 7 Dec 2026 → now', copy: '', color: '#1f2937' },
  { title: 'Trade with fast execution, no-requote pricing', app: 'XM App - Trade with …', adv: '★ TP Global Marketing Se…', age: '1d', views: '142', winner: false, tag: '', cat: '', cc: [], gain: '', used: '', variants: 0, live: 'Live · 7 Dec 2026 → now', copy: '', color: '#6b7280' },
];

export const AB_COUNTRIES = [
  ['IN', 'India', 4900], ['DE', 'Germany', 3200], ['US', 'United States', 3100], ['ES', 'Spain', 2600], ['FR', 'France', 2500],
  ['BR', 'Brazil', 2300], ['IT', 'Italy', 2100], ['ID', 'Indonesia', 2000], ['RO', 'Romania', 1600], ['PL', 'Poland', 1500],
  ['MX', 'Mexico', 1500], ['VN', 'Vietnam', 1400],
];
export const AB_TOPICS = [
  ['Computers & Consumer Electronics', 37400, 37.8], ['Internet & Telecom', 11900, 12.1], ['Hobbies, Games & Leisure', 10800, 10.9],
  ['Arts & Entertainment', 9800, 9.9], ['Jobs & Education', 4700, 4.8], ['Mobile App Utilities', 4600, 4.7],
  ['Health', 3600, 3.6], ['Finance', 3100, 3.1], ['Business & Industrial', 2600, 2.6], ['Travel & Tourism', 2300, 2.3],
];

export const AB_STORE_REMOVED = [
  ['Zoom Camera: DSLR Focus & Blur', 'INFINITY TECHNOLOGY GLOBAL LIMITED', '#1f2937'], ['Unknown App (iOS 6744051336)', 'ARTS PLANET, Y.K.'],
  ['Unknown App (iOS 6759957664)', 'ARTS PLANET, Y.K.'], ['Unknown App (iOS 6756806759)', 'ARTS PLANET, Y.K.'], ['Unknown App', 'ARTS PLANET, Y.K.'],
  ['Unknown App (iOS 6743990559)', 'ARTS PLANET, Y.K.'], ['Unknown App (iOS 6756568329)', 'ARTS PLANET, Y.K.'], ['Unknown App (iOS 6758329197)', 'ARTS PLANET, Y.K.'],
].map(([name, adv, color]) => ({ name, sub: `last ad 8 Dec 2026 · ${adv}`, color: color || '#e5e7eb' }));
export const AB_STORE_BACK = [
  ['AI Bald Camera Photo Editor', '2026-11-28', '2026-12-08', '#a8a29e'], ['IPTV Player: M3U Xtream EPG', '2026-11-26', '2026-12-05', '#0f172a'],
  ['MiniPhone Launcher: Home 2026', '2026-11-28', '2026-12-05', '#14b8a6'], ['Time Warp Scan - Face Warp', '2026-11-26', '2026-12-05', '#7c3aed'],
  ['DramaFliks - Short Drama Reels', '2026-12-03', '2026-12-04', '#ef4444'], ['Any PDF Reader:Scan & Launcher', '2026-11-26', '2026-12-04', '#dc2626'],
  ['Phone Cleaner - Clean Launcher', '2026-11-26', '2026-12-04', '#6366f1'], ['Love Farmes AI Photo Editor', '2026-11-26', '2026-12-04', '#f472b6'],
].map(([name, from, to, color]) => ({ name, sub: `removed ${from} → back ${to}`, color }));
export const AB_ADS_STOPPED = [
  ['iOS app 6758007786', 409, '#e5e7eb'], ['CallerID: Spam Call Identifier', 170, '#7c3aed'], ['Photo Recover Finder & Restore', 143, '#3b82f6'],
  ['Wi-Fi Auto Connect WiFi Master', 128, '#facc15'], ['Contacts 2026', 127, '#f97316'], ['AI PDF Reader: All PDF Tools', 103, '#f8fafc'],
  ['Earth Map: Live Satellite View', 102, '#14532d'], ['AI Chat : Chatbot & Assistant', 88, '#f1f5f9'],
].map(([name, n, color]) => ({ name, sub: `${n} ads before · none in the last 3 days`, color }));

export const AB_BUILD_KPIS = [
  { k: 'Apps advertising now', v: '14.8K', s: 'with an ad seen in the last 7 days' },
  { k: 'New apps · 14 days', v: '801', s: 'first ad on Google in the last 14 days' },
  { k: 'Apps with a winner ad', v: '12K', s: 'an ad still running after 30+ days' },
  { k: 'Niches found', v: '40', s: 'updated 14:31 IST' },
];
export const AB_BUILD_TABS = ['Niches to build', 'Fast new entrants', 'My apps vs competitors'];
// name → [advertisers, apps running 30d+, new ads this week, YouTube views gained]
const BUILD_EXTRA = {
  Reader: [174, 407, 514, '435.2M'], Tracker: [198, 369, 454, '18B'], Camera: [190, 429, 180, '3.6B'], Cleaner: [121, 196, 366, '1.1B'],
  Player: [152, 218, 309, '210M'], Downloader: [92, 121, 401, '640M'], Screen: [164, 273, 171, '95M'], Scanner: [177, 311, 145, '120M'],
  Call: [96, 150, 220, '310M'], Calculator: [104, 160, 98, '40M'], Contacts: [88, 118, 190, '75M'], Chat: [80, 112, 160, '2.2B'],
  Launcher: [70, 101, 130, '58M'], Recovery: [83, 124, 140, '88M'],
};
const ICON_COLORS = ['#38bdf8', '#dc2626', '#2563eb', '#ef4444', '#b91c1c', '#4c1d95', '#16a34a', '#f59e0b', '#7c3aed', '#0ea5e9'];
export const AB_BUILD_NICHES = AB_NICHES.map((n, idx) => {
  const [adv, long, ads, views] = BUILD_EXTRA[n.name] || [100, 100, 100, '10M'];
  return { ...n, adv, long, ads, views, icons: Array.from({ length: 6 }, (_, i) => ICON_COLORS[(idx + i * 3) % ICON_COLORS.length]) };
});
export const AB_MY_APPS = [
  ['Pocket Reader', 'Reader', 41, 12, 'Winning'], ['Quick Tracker', 'Tracker', 30, 6, 'Behind'], ['Snap Cleaner', 'Cleaner', 31, 9, 'On par'],
  ['Scan Master', 'Scanner', 16, 3, 'Behind'],
].map(([name, niche, rivals, ours, status]) => ({ name, niche, rivals, ours, status }));

// Ads Viewer — a small sample of ads (kept short on purpose).
export const AV_QUICK = ['New today', 'New this week', 'Trending 7d', 'Most viewed', 'Winners', 'Longest running', 'Top 1%', 'Google-verified', 'EU impressions'];
export const AV_KPIS = [
  { k: 'Results', v: '≥1.4K', s: 'ads matching your filters' },
  { k: 'Live now', v: '1.4K', s: 'shown on Google in the last 3 days' },
  { k: 'New 7 days', v: '27', s: 'first shown in the last 7 days (IST)' },
  { k: 'Advertisers', v: '123', s: '38% Google-verified' },
  { k: 'Avg. running', v: '294 d', s: 'first → last shown' },
  { k: 'Format mix', v: '42% video', s: '57% image · 1% text', mix: [42, 57, 1] },
];
export const AV_TOPICS = ['Hobbies, Games & Leisure', 'Computers & Consumer Electronics', 'Travel & Tourism', 'Arts & Entertainment'];
export const AV_COUNTRIES = ['FR', 'IT', 'ES', 'DE', 'MA', 'NG', 'PH', 'PY'];
export const AV_ADS = [
  { id: 1, type: 'video', winner: true, days: 106, views: 11.2e6, viewsLabel: '11.2M', app: 'Themie: Wallpapers & Themes …', adv: 'LDREAM LIMITED', tracked: true, verified: true, title: 'Upgrade Your Football Themes', copy: 'Stop using basic default layouts! Rep your team with epic football themes.', chips: ['Install', 'Hobbies, Games & Leisure', 'FR', 'DE', 'IT', 'ES', '+166', '+442.4K 7d', '10K-15K EU', '6 variants'], topic: 'Hobbies, Games & Leisure', cc: ['FR', 'DE', 'IT', 'ES'], active: true, live: 'Live · 25 Aug 2026 → now', color: '#334155', icon: '#f472b6' },
  { id: 2, type: 'text', winner: true, days: 168, views: 0, app: 'Torch', adv: 'AD Secure LLC', tracked: true, organic: true, paid: true, headline: 'Dazzil Cam: Film & CCD Retro', copy: 'Retro Film & CCD camera with Y2K sparkle, FXNR, CPM35 & vintage photo effects', chips: ['INSTALL', '2 variants'], topic: 'Arts & Entertainment', cc: [], active: true, live: 'Live · 24 Jun 2026 → now', color: '#fff', icon: '#e2e8f0', letter: 'T' },
  { id: 3, type: 'video', winner: true, days: 352, views: 847.3e3, viewsLabel: '847.3K', app: 'Weather', adv: 'BTB TECH LIMITED', tracked: true, organic: true, paid: true, title: 'La météo', copy: '', chips: ['La météo', '+787 7d', 'Used in 2 ads'], topic: 'Travel & Tourism', cc: ['FR'], active: true, live: 'Live · 22 Dec 2025 → now', color: '#1e3a8a', icon: '#0ea5e9' },
  { id: 4, type: 'image', winner: true, days: 63, views: 0, app: 'Documentscanner Pdfreader …', adv: 'NineD Technologies LLC', tracked: true, title: '', copy: 'PDF converter to share files quickly and securely.', chips: ['INSTALL', 'Computers & Consumer Electronics', 'AZ', 'AR', 'AT', 'BH', '+24'], topic: 'Computers & Consumer Electronics', cc: ['AZ', 'AR', 'AT', 'BH'], active: true, live: 'Live · 7 Oct 2026 → now', color: '#1d6fe8', icon: '#e2e8f0', letter: 'DP' },
  { id: 5, type: 'image', winner: true, days: 72, views: 0, app: 'PDF Scanner - Document Scanner ★ 4.3 …', adv: 'NineD Technologies LLC', tracked: true, title: 'PDF Scanner - Scan Documents', copy: '', chips: ['INSTALL', 'MA', 'NG', 'PY', 'PH', '+4'], topic: 'Computers & Consumer Electronics', cc: ['MA', 'NG', 'PY', 'PH'], active: true, live: 'Live · 28 Sept 2026 → now', color: '#0f172a', icon: '#065f46' },
  { id: 6, type: 'video', winner: true, days: 222, views: 526, viewsLabel: '526', app: 'Gallery', adv: 'ORIGIN INFOTECH', tracked: true, organic: true, paid: true, title: 'Gallery', copy: '', chips: ['+27 7d', 'Used in 2 ads'], topic: 'Hobbies, Games & Leisure', cc: [], active: false, live: 'Live · 1 May 2026 → now', color: '#f8fafc', icon: '#a78bfa' },
];

// Marketing Intel (short samples)
export const MI_CLONE = [
  [100, 'PDF Reader: Ebook, PDF Viewer', 'TANKYO LIMITED', 'Computers & Consumer Electronics', '1.1K', 63, 7, '1M', '#dc2626'],
  [98.5, 'Human to Cat Translator', 'MerryBlue Trading Co., Limited', 'Hobbies, Games & Leisure', '388', 117, 7, '596K', '#f59e0b'],
  [95.1, 'Haircut Prank - Hair Clipper', 'Volio Technologies Group Ltd.', 'Hobbies, Games & Leisure', '121', 49, 7, '230K', '#7c3aed'],
  [92.2, 'Dynamic Notch Notification Bar', 'KHUNT DHARMESH BIPINBHAI', 'Internet & Telecom', '157', 71, 7, '68K', '#111827'],
  [92, 'JoyReels - Enjoy Short Dramas', 'JOYDREAM LIMITED', 'Arts & Entertainment', '89', 53, 7, '63.4K', '#ec4899'],
  [90.1, 'AI Short Drama & Mini Reels', 'Tripsoft Global Ltd.', 'Arts & Entertainment', '153', 82, 7, '33.1K', '#b91c1c'],
  [89.9, 'PayPulDrama: Earn Real Rewards', 'Sinointeractive Digital Marketing Co., Ltd.', '—', '626', 49, 7, '38K', '#111827'],
  [86.6, 'XVX - All Video Downloader', 'Shital Dhananjay Sutariya', 'Computers & Consumer Electronics', '610', 241, 6, '43.1K', '#ef4444'],
].map(([score, app, adv, topic, active, fresh, days, imp, color]) => ({ score, app, adv, topic, active, fresh, days, imp, color }));
export const MI_BEST = {
  7: [
    ['AI Chat App - AI Chatbot', 'MicZon LLP', 518, '–', '2.7M', 598, '#0f766e'], ['Email - Fast and Smart Mail', 'Amobear PTE.LTD', 979, '–', '2.5M', '1.1K', '#ef4444'],
    ['AI Math Tutor: Solve & Learn', 'YAVIBER COMPANY LIMITED', 641, '–', '2.2M', 756, '#2563eb'], ['Step Counter - Pedometer', 'Better Fitness Limited', 298, '–', '1.7M', 341, '#2563eb'],
    ['Weight Loss for Women: Workout', 'EZ Health Limited', 280, '–', '1.7M', 295, '#1f2937'], ['Miracast : Cast Screen on TV', 'INFINITY TECHNOLOGIES GLOBAL LTD', 764, 2, '1.4M', 950, '#0ea5e9'],
    ['TradeBuddy - AI Chart Analyst', 'YAVIBER COMPANY LIMITED', 433, 8, '1.4M', 595, '#111827'], ['Blood Pressure Tracker', 'AKRURA PTE. LTD.', 539, '–', '1.2M', 557, '#475569'],
  ],
  30: [
    ['Email - Fast and Smart Mail', 'Amobear PTE.LTD', 1210, 14, '9.8M', '3.4K', '#ef4444'], ['AI Chat App - AI Chatbot', 'MicZon LLP', 1105, 9, '9.1M', '2.9K', '#0f766e'],
    ['AI Math Tutor: Solve & Learn', 'YAVIBER COMPANY LIMITED', 880, 6, '7.4M', '2.1K', '#2563eb'], ['Miracast : Cast Screen on TV', 'INFINITY TECHNOLOGIES GLOBAL LTD', 842, 11, '6.2M', '2.6K', '#0ea5e9'],
  ],
};
export const MI_COUNTRIES = [
  ['IN', 'India', '4.9K', 410, '–'], ['DE', 'Germany', '3.2K', 360, '24.63M–29.37M'], ['US', 'United States', '3.1K', 402, '–'], ['ES', 'Spain', '2.6K', 296, '20.57M–24.41M'],
  ['FR', 'France', '2.5K', 312, '24.73M–30.01M'], ['BR', 'Brazil', '2.3K', 339, '–'], ['IT', 'Italy', '2.1K', 294, '11.22M–13.76M'], ['ID', 'Indonesia', '2K', 281, '–'],
];
export const MI_TOPICS = [
  ['Computers & Consumer Electronics', '37.4K', 884, 823, 37.8], ['Internet & Telecom', '11.9K', 533, 212, 12.1], ['Hobbies, Games & Leisure', '10.8K', 483, 345, 10.9],
  ['Arts & Entertainment', '9.8K', 439, 344, 9.9], ['Jobs & Education', '4.7K', 283, 135, 4.8], ['Mobile App Utilities', '4.6K', 372, 96, 4.7],
  ['Health', '3.6K', 205, 55, 3.6], ['Finance', '3.1K', 247, 92, 3.1],
];

// Top Ads (short sample ranking)
export const TA_TABS = [
  ['Trending', 'Live in the last 7 days, ranked by YouTube views gained in 7 days.', 'gain'],
  ['Winning', 'Ads still running after 30+ days, ranked by how long they have run.', 'days'],
  ['Longest running', 'Ranked by days between first and last shown.', 'days'],
  ['Best new this week', 'First shown in the last 7 days, ranked by YouTube views.', 'views'],
  ['Most viewed', 'Ranked by total YouTube views.', 'views'],
  ['EU reach', 'Ranked by the EU impression range Google lists.', 'eu'],
];
export const TA_COUNTRIES = ['Germany', 'India', 'France', 'Spain', 'Italy', 'United States', 'Poland', 'Romania', 'Netherlands', 'Portugal', 'Brazil', 'Belgium', 'Greece', 'Indonesia', 'Mexico', 'Bulgaria', 'Czechia', 'Hungary', 'Austria'];
const TA = (id, type, o) => ({ id: 100 + id, type, winner: false, tracked: true, views: 0, gain: 0, eu: 0, chips: [], cc: [], country: [], live: 'Live · now', color: '#111827', icon: '#94a3b8', ...o });
export const TA_ADS = [
  TA(1, 'video', { days: 13, views: 3.1e9, viewsLabel: '3.1B', gain: 25.8e6, eu: 0, app: 'Chatbot Task - Chat & Ask AI …', adv: 'MAXIMUM DEVELOP LIMITED', chips: ['Install', 'Computers & Consumer Electronics', 'BR', 'ID', '+25.8M 7d', 'Used in 3 ads'], country: ['Brazil', 'Indonesia'], live: 'Live · 26 Nov 2026 → now', color: '#3f3a36', icon: '#7c3aed', topic: 'Computers & Consumer Electronics' }),
  TA(2, 'video', { days: 8, views: 27.8e6, viewsLabel: '27.8M', gain: 23.5e6, eu: 30e6, app: 'CacheTrim: File Cleaner …', adv: '深圳无限米科技有限公司', title: 'CacheTrim: File Cleaner', verified: true, copy: 'फोन स्कैन करें और गैर-जरूरी फाइलें हटाएं।', chips: ['इंस्टॉल करें', 'Internet & Telecom', 'DE', 'IN', '+23.5M 7d', '7 variants'], country: ['Germany', 'India'], live: 'Live · 1 Dec 2026 → now', color: '#d9f99d', icon: '#7dd3fc', topic: 'Internet & Telecom' }),
  TA(3, 'video', { days: 11, views: 87e6, viewsLabel: '87M', gain: 21.9e6, eu: 0, app: 'SoundFlush', adv: 'Sinointeractive Digital Marketing Co., Ltd.', organic: true, paid: true, chips: ['Install', 'MM', '+21.9M 7d', 'Used in 5 ads', '3 variants'], country: [], live: 'Live · 28 Nov 2026 → now', color: '#7c2d12', icon: '#2563eb' }),
  TA(4, 'video', { winner: true, days: 622, views: 167.4e6, viewsLabel: '167.4M', gain: 19.1e6, eu: 8e6, app: 'App Lock and Fingerprint Lock …', adv: 'HKB Technology Limited', title: 'Bloqueo de', chips: ['Bloqueo de Aplicaciones', '+19.1M 7d', 'Used in 2 ads', '2 variants'], country: ['Spain'], live: 'Live · 27 Mar 2025 → now', color: '#1e293b', icon: '#1d4ed8' }),
  TA(5, 'video', { winner: true, days: 112, views: 137.1e6, viewsLabel: '137.1M', gain: 14e6, eu: 12e6, app: 'App Lock - Social Apps', adv: 'HKB Technology Limited', chips: ['+14M 7d', 'Used in 4 ads'], country: ['France'], live: 'Live · 18 Aug 2026 → now', color: '#0f172a', icon: '#1d4ed8' }),
  TA(6, 'video', { days: 28, views: 29.2e6, viewsLabel: '29.2M', gain: 11e6, eu: 6e6, app: 'App Lock - Fingerprint', adv: 'HKB Technology Limited', chips: ['+11M 7d', 'Used in 2 ads'], country: ['Italy'], live: 'Live · 11 Nov 2026 → now', color: '#0b1c5a', icon: '#1d4ed8' }),
  TA(7, 'video', { winner: true, days: 118, views: 117.5e3, viewsLabel: '117.5K', gain: 9e6, eu: 2e6, app: 'App Lock', adv: 'Sinointeractive Digital Marketing Co., Ltd.', chips: ['+9M 7d'], country: ['United States'], live: 'Live · 12 Aug 2026 → now', color: '#312e81', icon: '#7c3aed' }),
  TA(8, 'video', { winner: true, days: 32, views: 55.7e6, viewsLabel: '55.7M', gain: 7e6, eu: 4e6, app: 'App Lock - Hide Photos', adv: 'HKB Technology Limited', chips: ['+7M 7d'], country: ['Poland'], live: 'Live · 7 Nov 2026 → now', color: '#0f172a', icon: '#1d4ed8' }),
];

// Ad Texts / Copy Library / Creative Explorer (short samples)
export const AT_ADVERTISERS = ['Tripsoft Global Ltd.', 'HKB Technology Limited', 'ABEEHA IT SERVICES', 'Top Edge Technologies'];
export const AT_APPS = ['AI Chat : Chatbot & Assistant', 'App Lock and Fingerprint Lock', 'GPS Tracker, Friends Locator', 'PDF Reader: Ebook, PDF Viewer'];
export const AT_TEXTS = [
  ['Headline', 'Upgrade Your Football Themes', 412], ['Headline', 'Track every family member live', 268], ['Description', 'Stop using basic default layouts! Rep your team with epic football themes.', 301],
  ['Description', 'Real-time GPS tracker to locate phones, share live location & stay safe.', 190], ['Headline', 'Lock all your social apps', 144],
].map(([kind, text, ads]) => ({ kind, text, ads }));
export const CL_ROWS = [
  ['Install now', 'Button: INSTALL', '2.5K', 571, true], ['Descargar ahora', 'Button: Instalar', '686', 234, true], ['Instale agora', 'Button: Instalar', '361', 178, true],
  ['Installer', 'Button: Install', '217', 120, true], ['Collapsed ad on mobile', '', '4.6K', 104, true], ['Instal sekarang', 'Button: INSTALL', '146', 94, true],
  ['Hemen yükle', 'Button: INSTALL', '153', 79, true], ['PDF Reader', 'Button: PDF Reader', '2.4K', 67, true],
].map(([headline, button, ads, advertisers, verified]) => ({ headline, button, ads, advertisers, verified, seen: '2026-12-08', adsN: parseFloat(ads) * (ads.includes('K') ? 1000 : 1) }));
export const CE_GROUPS = {
  Advertiser: [['Top Edge Technologies', 111.1, 13.2], ['INFINITY TECHNOLOGIES GLOBAL LTD', 43.4, 8.7], ['HongKong WOSO Technology Co., Limited', 40.5, 33.3], ['Amobear PTE.LTD', 35.7, 10], ['Somo Media LLC', 34.7, 3.1], ['Tripsoft Global Ltd.', 34.5, 12.6], ['ABEEHA IT SERVICES', 34, 9.3], ['SANKET YOGESHBHAI SHEKHDA', 29, 0.3]],
  App: [['AI Chat : Chatbot & Assistant', 9.8, 4.1], ['Email - Fast and Smart Mail', 7.4, 3.2], ['GPS Tracker, Friends Locator', 5.2, 2.2], ['PDF Reader: Ebook, PDF Viewer', 4.9, 1.9]],
  Video: [['Penguin_cut 03_1x1_IndiaEng…', 1.2, 0.8], ['GPS Tracker - Location Sharing', 0.9, 0.5], ['CacheTrim: File Cleaner', 0.6, 0.4]],
  Topic: [['Computers & Consumer Electronics', 37.4, 30.1], ['Internet & Telecom', 11.9, 9.2], ['Hobbies, Games & Leisure', 10.8, 8.7], ['Arts & Entertainment', 9.8, 7.4]],
};

// Advertisers
export const ADV_KPIS = [
  { k: 'Matched', v: '3.2K', s: '' }, { k: 'With ads', v: '3.2K', s: '' }, { k: 'New (30d)', v: '112', s: 'first ad in the last 30 days' },
  { k: 'Total ads', v: '2.4M', s: '' }, { k: 'Avg score', v: '42', s: 'out of 100' },
];
export const ADV_ROWS = [
  { name: 'Creation (International) Media …', tracked: false, primary: 'Wood Turning 3D - Carving Game · GAM…', apps: '36 apps · 16 like ours · 8 games · 10 other · 2 not checked · 1 iOS · 1 web', installs: '+331 installs yesterday · 1 Android app', read: 'low', all: '3.9K', active: 17, appsN: 39, country: [], score: 36, ads90: '17', trend: -96, days: 1568, color: '#f59e0b', cat: 'GAME_CASUAL' },
  { name: 'RuiYi (Hong Kong) Network Tech…', tracked: false, primary: 'Xsaloop', apps: '261 apps · 13 like ours · 28 games · 6 other · 214 not checked · 12 iOS · 49 web', installs: 'installs yesterday: not read yet', read: 'hold', all: '14.2K', active: '3.9K', appsN: 326, country: ['US'], score: 22, ads90: '5K', trend: 2004, days: 1574, color: '#e2e8f0', cat: 'TOOLS', letter: 'RU' },
  { name: 'Amobear PTE.LTD', tracked: true, primary: 'Future Self™: AI Face Aging · ART_AND_…', apps: '549 apps · 411 like ours · 62 games · 26 other · 50 not checked · 33 iOS', installs: '+9,26,468 installs yesterday · 230 Android apps', read: 'high', all: '51.1K', active: '13.4K', appsN: '1K', country: ['DE', 'FR', 'IN'], score: 28, ads90: '15K', trend: 567, days: 1578, color: '#78716c', cat: 'ART_AND_DESIGN' },
  { name: 'Iplayable Limited', tracked: true, primary: 'Reversi - Classic Reversi Game · GAME_…', apps: '1,327 apps · 86 like ours · 108 games · 9 other · 1,124 not checked · 27 iOS · 44 web', installs: '+89,202 installs yesterday · 50 Android apps', read: 'high', all: '34.3K', active: '15.3K', appsN: '1.9K', country: ['KR', 'ID', 'VN'], score: 12, ads90: '18.3K', trend: 41, days: 1560, color: '#16a34a', cat: 'GAME_BOARD' },
  { name: 'ROUNDS AI LTD', tracked: true, vh: true, primary: 'Image Converter to JPG PDF PNG · TOOLS', apps: '1,372 apps · 1,276 like ours · 25 games · 65 other · 6 not checked · 59 iOS', installs: '', read: 'high', all: '3.1K', active: '2.7K', appsN: '1.5K', country: ['DE', 'ES', 'FR'], score: 61, ads90: '2.8K', trend: 2992, days: 1870, color: '#0ea5e9', cat: 'TOOLS' },
  { name: 'Pyramid Advanced LTD.', tracked: true, vh: true, primary: 'Photo & Video: All Recovery · TOOLS', apps: '332 apps · 225 like ours · 75 games · 5 other · 27 not checked · 23 iOS', installs: '+2,67,555 installs yesterday · 28 Android apps', read: 'medium', all: '17K', active: '10K', appsN: 493, country: ['DE'], score: 40, ads90: '9K', trend: 12, days: 1200, color: '#2563eb', cat: 'TOOLS' },
];
// Best Apps
export const BA_KPIS = [
  { k: 'Apps', v: '26.1K', s: 'matching these filters' }, { k: 'With store link', v: '26.1K', s: '' },
  { k: 'Active apps', v: '12.9K', s: 'an ad shown in the last 7 days' }, { k: 'Average rating', v: '★ 4.1', s: '' },
];
export const BA_APPS = [
  { name: 'Lalamove Driver - Drive & Earn', store: 'Google Play', cat: 'MAPS_AND_NAVIGATION', rating: 4.6, installs: '10M+', adv: 'Easy Mobile Logistics Hong Kong Limited', score: 98, ads: 220, views: '396.9M', countries: 23, advs: 2, d7: 8, d30: 17, active: 94, from: '2023-03-29', color: '#f97316' },
  { name: 'Radarbot: Radar Detector, GPS', store: 'Google Play', cat: 'MAPS_AND_NAVIGATION', rating: 4.5, installs: '50M+', adv: 'Iteration Mobile S.L', score: 98, ads: 206, views: '154.7M', countries: 120, advs: 1, d7: 6, d30: 28, active: 98, from: '2026-10-29', color: '#1d4ed8' },
  { name: 'Dynamic Notch Notification Bar', store: 'Google Play', cat: 'PRODUCTIVITY', rating: 4.4, installs: '5M+', adv: 'KHUNT DHARMESH BIPINBHAI', score: 98, ads: 157, views: '133.1M', countries: 60, advs: 2, d7: 71, d30: 79, active: 100, from: '2026-06-27', color: '#0f172a' },
  { name: 'Neku: OC character creator', store: 'Google Play', cat: 'ENTERTAINMENT', rating: 4.6, installs: '10M+', adv: 'STICKET TECHNOLOGY CO., LIMITED', score: 98, ads: 129, views: '422.3M', countries: 36, advs: 1, d7: 22, d30: 51, active: 87, from: '2025-03-24', color: '#7c2d12' },
  { name: 'MiniDrama: Stream Drama Shorts', store: 'Google Play', cat: 'ENTERTAINMENT', rating: 4.5, installs: '10M+', adv: 'Click Tech Limited', score: 97, ads: 180, views: '1.1B', countries: 70, advs: 1, d7: 14, d30: 40, active: 96, from: '2026-01-15', color: '#ef4444' },
  { name: 'Simply Draw: Learn to Draw', store: 'Google Play', cat: 'EDUCATION', rating: 4.7, installs: '10M+', adv: 'JOYTUNES LTD', score: 97, ads: 199, views: '4.4B', countries: 93, advs: 2, d7: 10, d30: 33, active: 91, from: '2025-09-01', color: '#7c3aed' },
];
// Websites
export const WS_ROWS = [
  ['giadungtientien.click', 'S ONE N COMPANY LIMITED', 143, 217, '+25', 217, 0, '108.5M', '2026-10-04', '2026-12-08', '#7c2d12'],
  ['clicktobuy.click', 'S ONE N COMPANY LIMITED', 136, 147, '–', 147, 0, '170.6M', '2026-05-06', '2026-12-08', '#374151'],
  ['xnkbachduong.click', 'S ONE N COMPANY LIMITED', 73, 74, '+49', 74, 0, '134.1M', '2026-11-01', '2026-12-08', '#6b7280'],
  ['filmora.wondershare.com', 'VBROADCAST LIMITED', 69, 98, '–', 98, 0, '420.1M', '2025-08-06', '2026-12-08', '#9a3412'],
  ['xnkvietpromax.click', 'S ONE N COMPANY LIMITED', 65, 75, '+40', 75, 0, '11.4M', '2026-11-28', '2026-12-08', '#a78bfa'],
  ['keywin97.click', 'S ONE N COMPANY LIMITED', 49, 57, '–', 57, 0, '28.7M', '2026-08-24', '2026-12-08', '#1f2937'],
].map(([site, adv, running, ads, new7, video, image, yt, first, last, color]) => ({ site, adv, running, ads, new7, video, image, yt, first, last, color, newN: parseInt(new7, 10) || 0, ytN: parseFloat(yt) }));
// Other assets
export const OA_ROWS = [
  ['HongKong WOSO Technology Co., Limited', 'AR12713316501415788545', '32.8K', '16.3K', 'high'], ['VBROADCAST LIMITED', 'AR03716128987240464385', '25.2K', '15.1K', 'high'],
  ['Tripsoft Global Ltd.', 'AR09229487864125849601', '9.2K', '3.7K', 'high'], ['ROPPEN TRANSPORTATION SERVICES PRIVATE LIMITED', 'AR00777170002884165633', '9.1K', '8.3K', 'high'],
  ['iHerb, LLC', 'AR11920289341835837441', '8.9K', '8.9K', 'low'], ['CHAMOMILE PTE. LTD', 'AR09776994111583158273', '8.2K', '6.5K', 'low'],
].map(([name, id, ads, running, read]) => ({ name, id, ads, running, read }));

// Store Charts
export const SC_KPIS = [
  { k: 'Apps in the chart', v: '100', s: '2026-12-09' }, { k: 'New in the chart', v: '13', s: 'vs 2026-12-08' },
  { k: 'Advertising on Google', v: '8', s: 'of these apps, in our ad data' }, { k: 'Biggest climber · 7 d', v: '+41', s: 'Drawnames | Secret Santa' },
  { k: 'Released in 30 days', v: '0', s: '' },
];
export const SC_ROWS = [
  ['frenzy - friends only', 'Fire Apps Ltd', 'Utilities', 2, 8, 1, 18, '~33.8K', 0, '2025-12-12', '#ec4899', false],
  ['TikTok Pro - Events', 'TikTok Ltd.', 'Entertainment', -1, -1, 1, 27, '~19K', 0, '2026-06-03', '#111827', false],
  ['Muse from Meta', 'Meta Platforms, Inc.', 'Productivity', -1, 0, 2, 27, '~13.6K', 0, '2026-09-08', '#e0f2fe', false],
  ['ChatGPT', 'OpenAI OpCo, LLC', 'Productivity', 1, 0, 1, 28, '~10.7K', 3, '2023-05-18', '#f1f5f9', true],
  ['Trump Accounts: Official App', 'U.S. Department of the Treasury', 'Finance', 1, -3, 2, 13, '~8.9K', 0, '2026-05-27', '#e7e5e4', false],
  ['Vinted: Pre-loved marketplace', 'Vinted Limited', 'Shopping', -2, -1, 3, 28, '~7.6K', 5, '2013-04-11', '#0e7490', true],
  ['Claude by Anthropic', 'Anthropic PBC', 'Productivity', 1, 0, 2, 28, '~6.7K', 0, '2024-05-01', '#d97757', false],
  ['PineDrama - Short Dramas', 'TikTok Ltd.', 'Entertainment', -1, 2, 5, 27, '~6K', 2, '2025-12-23', '#f43f5e', true],
].map(([name, dev, cat, d1, d7, best, days, inst, ads, released, color, advertising]) => ({ name, dev, cat, d1, d7, best, days, inst, ads, released, color, advertising, isNew: days <= 14 }));
// Countries & Regions
export const CR_KPIS = [
  { k: 'Matched countries', v: '230', s: '' }, { k: 'With ads', v: '230', s: '' }, { k: 'Total ads (these countries)', v: '4.2M', s: '' }, { k: 'Top opportunity', v: 'IN India', s: 'index 325.4K' },
];
export const CR_ROWS = [
  ['IN', 'India', 'Asia', '1.43B', '78.3K', '1.6K', 478, '7.37%', 60, 325.4], ['US', 'United States', 'North America', '335M', '64.7K', '1.6K', 488, '2.62%', 63, 310.4],
  ['DE', 'Germany', 'Europe', '84M', '78.8K', '1.7K', 457, '2.64%', 67, 274.7], ['BR', 'Brazil', 'Latin America', '216M', '53.5K', '1.4K', 396, '3.2%', 68, 259.7],
  ['FR', 'France', 'Europe', '68M', '74.8K', '1.7K', 433, '2.67%', 68, 259.5], ['ID', 'Indonesia', 'Asia', '278M', '49.5K', '1.4K', 361, '3.41%', 69, 240.7],
  ['IT', 'Italy', 'Europe', '59M', '68.2K', '1.6K', 400, '2.87%', 69, 239.4], ['ES', 'Spain', 'Europe', '48M', '69K', '1.6K', 402, '3.1%', 68, 237.3],
].map(([cc, name, region, pop, ads, advs, launching, share, score, opp]) => ({ cc, name, region, pop, ads, advs, launching, share, score, opp }));
