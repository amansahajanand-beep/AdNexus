/**
 * Websites with any real domain ending must be recognised; app IDs, IP addresses and ad-unit labels must not.
 * Also checks that the frontend copy of these checks matches the backend. No database or network needed.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  isLikelyWebDomain, domainFromAdUnit, normalizeHost, isGamReportSiteHost, enrichReportRow,
} = require('../src/utils/adUnit');
const { buildCatalogFilterOptions, collectHostsFromRawReport } = require('../src/utils/inventoryCatalog');
const { hostTokens } = require('../src/ai/mapping/match');

const WEBSITES = [
  'playqora.tech', 'game2.playqora.tech', 'playblaze.in', 'quizniva.com', 'example.online', 'mindblazer.sbs',
  'flirtflow.chat', 'solutionhub.ink', 'telekom.mk', 'claude.ai', 'honeymoon.my.id', 'example.co.uk', 'in.playqora.tech',
  'PLAYQORA.TECH',
];
const NOT_WEBSITES = [
  '', '—', 'tech', '.tech', 'playqora.', 'playqora..tech', '192.168.29.244', '0.1', 'com.photoeditor.gallery.album',
  'com.messages.sms.text.messenger.chat', 'com.xraybodyvision.fullscan.camera', 'com.money', 'example.notarealending',
];
WEBSITES.forEach((h) => assert.strictEqual(isLikelyWebDomain(h), true, `${h} is a website`));
NOT_WEBSITES.forEach((h) => assert.strictEqual(isLikelyWebDomain(h), false, `"${h}" is not a website`));

// Ad units: the domain comes from the part before the first "_".
assert.strictEqual(domainFromAdUnit('playqora.tech_d1 (23414356002)'), 'playqora.tech');
assert.strictEqual(domainFromAdUnit('gamebolte.com_game2_inter (1)'), 'gamebolte.com');
assert.strictEqual(domainFromAdUnit('play01.gameszilo.com_d1'), 'play01.gameszilo.com');
assert.strictEqual(domainFromAdUnit('xax.videodownloader.free_inter'), '');
assert.strictEqual(domainFromAdUnit('com.messages.sms.text.messenger.chat_banner'), '');

assert.strictEqual(normalizeHost('https://game2.playqora.tech/page'), 'game2.playqora.tech');
assert.strictEqual(isGamReportSiteHost('game2.playqora.tech'), true);
assert.strictEqual(isGamReportSiteHost('inter.playqora.tech'), false, 'ad-unit slot, not a site');

// Report row: domain and site are both filled in, also when only the site name gives the domain.
const row = enrichReportRow({ site: 'playqora.tech_d1 (1)', gamSite: 'game2.playqora.tech' });
assert.strictEqual(row.domainName, 'playqora.tech');
assert.strictEqual(row.siteName, 'game2.playqora.tech');
assert.strictEqual(
  enrichReportRow({ site: 'play.newsite.tech_d1 (1)', gamSite: 'play.newsite.tech' }).domainName, 'newsite.tech'
);

// Filter lists: also works on rows saved before this check knew ".tech" (domainName "—").
const hosts = collectHostsFromRawReport([{ 'Dimension.SITE_NAME': 'game2.playqora.tech' }]);
const options = buildCatalogFilterOptions([{ site: 'playqora.tech_d1 (1)', domainName: '—' }], hosts);
assert.deepStrictEqual(options.domainRoots, ['playqora.tech']);
assert.deepStrictEqual(options.siteHosts, ['game2.playqora.tech']);

// Campaign matching: the ending says nothing about which site it is.
assert.deepStrictEqual(hostTokens('playqora.tech'), ['playqora']);
assert.deepStrictEqual(hostTokens('quiz2.example.co.uk'), ['quiz2', 'quiz', 'example']);

// Frontend copy.
const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8').replace(/\r\n/g, '\n');
const block = (src) => src.slice(src.indexOf('const WEB_TLD_RE'), src.indexOf('/**', src.indexOf('function domainFromAdUnit')));
const list = (src) => src.slice(src.indexOf('const WEB_TLDS'), src.indexOf('function isWebTld'));
const backend = read('../src/utils/adUnit.js');
const frontend = read('../../frontend/src/utils/filters/filters.js');
assert.ok(block(backend).includes('function isLikelyWebDomainInAdUnit'));
assert.strictEqual(block(frontend), block(backend), 'frontend and backend domain checks differ');
assert.strictEqual(
  list(read('../../frontend/src/utils/filters/webTlds.js')), list(read('../src/utils/webTlds.js')),
  'frontend and backend domain ending lists differ'
);

console.log('test-web-domains: all checks passed');
