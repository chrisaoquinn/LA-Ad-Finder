import { Actor, log } from 'apify';
import { chromium } from 'playwright';
import { AdFinder } from './scraper.js';

await Actor.init();

const raw = (await Actor.getInput()) ?? {};
const list = (v) => [...new Set((v ?? []).map((s) => String(s).trim()).filter(Boolean))];
const input = {
    searchTerms: list(raw.searchTerms),
    locations: list(raw.locations),
    maxAdAgeDays: raw.maxAdAgeDays ?? 90,
    minAdAgeDays: raw.minAdAgeDays ?? 0,
    maxAdsPerAccount: raw.maxAdsPerAccount ?? 1,
    maxAdsPerSearchTerm: raw.maxAdsPerSearchTerm ?? 50,
    onlyActiveAds: raw.onlyActiveAds ?? true,
    strictMatch: raw.strictMatch ?? true,
    getInstagramAccount: raw.getInstagramAccount ?? true,
};
if (!input.searchTerms.length) await Actor.fail('Add at least one search term.');
if (input.maxAdAgeDays > 0 && input.minAdAgeDays > input.maxAdAgeDays) {
    await Actor.fail('"Posted at least" must be smaller than "Posted within".');
}
if (!input.locations.length) {
    log.warning('No location set: searching the whole US.');
    input.locations.push('');
}

const proxies = await Actor.createProxyConfiguration(raw.proxyConfiguration);

async function launch() {
    const headless = !process.env.DISPLAY;
    for (const options of [{ channel: 'chrome', headless }, { headless }, { headless: true }]) {
        try { return await chromium.launch(options); } catch (err) { log.debug(err.message); }
    }
    return chromium.launch();
}
const browser = await launch();

async function newPage() {
    const proxyUrl = await proxies?.newUrl(`s${Math.random().toString(36).slice(2, 12)}`);
    let proxy;
    if (proxyUrl) {
        const u = new URL(proxyUrl);
        proxy = {
            server: `${u.protocol}//${u.host}`,
            username: decodeURIComponent(u.username),
            password: decodeURIComponent(u.password),
        };
    }
    const context = await browser.newContext({
        proxy, locale: 'en-US', timezoneId: 'America/Los_Angeles', viewport: { width: 1366, height: 900 },
    });
    // Pictures and videos are not needed. Skipping them saves proxy money.
    await context.route('**/*', (route) => (
        ['image', 'media', 'font'].includes(route.request().resourceType()) ? route.abort() : route.continue()
    ));
    return context.newPage();
}

const finder = new AdFinder({ input, newPage, log });
let total = 0;
let failed = 0;
let searches = 0;
for (const term of input.searchTerms) {
    let left = input.maxAdsPerSearchTerm;
    for (const location of input.locations) {
        if (left <= 0) break;
        searches++;
        try {
            const rows = await finder.search(term, location, left);
            if (rows.length) await Actor.pushData(rows);
            left -= rows.length;
            total += rows.length;
            await Actor.setStatusMessage(`${total} ads saved so far`);
        } catch (err) {
            failed++;
            log.error(`Gave up on "${term} ${location}": ${err.message}`);
        }
    }
}
await browser.close();

if (failed === searches) await Actor.fail('Every search failed. Set Proxy to Residential / United States and try again.');
await Actor.exit(`Done: ${total} ads saved${failed ? `, ${failed} of ${searches} searches failed` : ''}.`);
