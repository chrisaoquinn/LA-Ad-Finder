import {
    accountKey, agoText, daysBetween, findAds, fromCard, fromJson, landingPageType,
    matchesTerm, mergeAds, parseAdvertiser, parseJsonText, toDay,
} from './parse.js';

export const LIBRARY = 'https://www.facebook.com/ads/library/';

export function buildUrl({ query, onlyActiveAds, maxAdAgeDays }, base = LIBRARY) {
    const url = new URL(base);
    const set = (k, v) => url.searchParams.set(k, v);
    set('active_status', onlyActiveAds ? 'active' : 'all');
    set('ad_type', 'all');
    set('country', 'US');
    set('media_type', 'all');
    set('q', query);
    set('search_type', 'keyword_unordered');
    if (maxAdAgeDays > 0) {
        // Meta filters by when the ad was SEEN, so this only narrows the list.
        // The real "posted within" check happens in shouldKeep().
        set('start_date[min]', toDay(new Date(Date.now() - maxAdAgeDays * 86400000)));
        set('start_date[max]', '');
    }
    return url.toString();
}

/** Runs inside the page: read each visible ad card. */
function readCards() {
    const cards = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const count = (el) => (el.textContent.match(/Library ID: \d+/g) ?? []).length;
    while (walker.nextNode()) {
        const id = /^\s*Library ID: (\d+)/.exec(walker.currentNode.data)?.[1];
        let el = walker.currentNode.parentElement;
        if (!id || el.closest('[role="dialog"]')) continue;
        while (el.parentElement && el.parentElement !== document.body && count(el.parentElement) === 1
            && !el.parentElement.querySelector('input')) el = el.parentElement;

        const sponsored = [...el.querySelectorAll('strong, span, div')]
            .find((n) => /^Sponsored/.test(n.textContent.trim()));
        const isAfter = (n) => !sponsored
            || (sponsored.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING && !sponsored.contains(n));
        const name = [...el.querySelectorAll('a[href*="facebook.com/"]')]
            .find((a) => a.textContent.trim() && !a.href.includes('/l.php'));
        const body = [...el.querySelectorAll('[role="button"]')]
            .find((n) => isAfter(n) && n.textContent.trim() && !n.querySelector('video, img'));
        const outside = [...el.querySelectorAll('a[href*="/l.php"]')].filter((a) => !body?.contains(a));
        const lines = el.innerText.split('\n');
        cards.push({
            adId: id,
            advertiserName: name?.textContent.trim() ?? null,
            facebookAccount: name?.href.split('?')[0] ?? null,
            adCopy: body?.innerText.trim() ?? null,
            footer: outside.map((a) => a.innerText.trim()).join('\n'),
            landingPage: outside[0]?.href ?? null,
            dateLabel: lines.find((l) => /[A-Z][a-z]{2} \d{1,2}, \d{4}/.test(l)) ?? null,
            isActive: lines.some((l) => l.trim() === 'Active') ? true : lines.some((l) => l.trim() === 'Inactive') ? false : null,
            hasVideo: !!el.querySelector('video, [aria-label="Video player"]'),
            hasImage: [...el.querySelectorAll('img')].some((i) => !name || i.alt !== name.textContent.trim()),
        });
    }
    return cards;
}

export class AdFinder {
    /**
     * @param {object} o.input   cleaned Actor input
     * @param {Function} o.newPage  () => a fresh Playwright page (new proxy IP each time)
     * @param {object} o.log
     */
    constructor({ input, newPage, log, base = LIBRARY, wait = 1 }) {
        Object.assign(this, { input, newPage, log, base, wait });
        this.seen = new Set(); // ad IDs already handled in this run
        this.perAccount = new Map(); // account -> ads saved
        this.advertisers = new Map(); // account -> Instagram info
    }

    async search(term, location, limit) {
        const query = [term, location].filter(Boolean).join(' ');
        for (let attempt = 1; ; attempt++) {
            const page = await this.newPage();
            const before = [new Set(this.seen), new Map(this.perAccount)];
            try {
                return await this.searchOnce(page, term, location, query, limit);
            } catch (err) {
                [this.seen, this.perAccount] = before; // a failed try must not use up any limits
                this.log.warning(`"${query}": try ${attempt} of 4 failed: ${err.message.split('\n')[0]}`);
                if (attempt >= 4) throw err;
            } finally {
                await page.context().close().catch(() => {});
            }
        }
    }

    async searchOnce(page, term, location, query, limit) {
        const json = new Map();
        const pending = new Set();
        const addJson = (text) => {
            for (const doc of parseJsonText(text)) {
                for (const ad of findAds(doc)) {
                    const row = fromJson(ad);
                    json.set(row.adId, mergeAds(row, json.get(row.adId)));
                }
            }
        };
        page.on('response', (res) => {
            if (!res.url().includes('/api/graphql')) return;
            const job = res.text().then((t) => { if (t.includes('ad_archive_id')) addJson(t); }).catch(() => {});
            pending.add(job);
            job.finally(() => pending.delete(job));
        });

        await page.goto(buildUrl({ ...this.input, query }, this.base), { waitUntil: 'domcontentloaded', timeout: 60000 });
        const found = await this.waitForResults(page);
        if (!found) {
            this.log.info(`"${query}": no ads found.`);
            return [];
        }
        for (const text of await page.locator('script[type="application/json"]').allTextContents()) {
            if (text.includes('ad_archive_id')) addJson(text);
        }

        const rows = [];
        const checked = new Set();
        const stats = { age: 0, unrelated: 0, account: 0 };
        let quiet = 0;
        while (rows.length < limit && quiet < 3) {
            await Promise.all(pending);
            const batch = new Map(json);
            for (const card of await page.evaluate(readCards)) {
                batch.set(card.adId, mergeAds(json.get(card.adId), fromCard(card)));
            }
            const fresh = [...batch.values()].filter((ad) => !checked.has(ad.adId));
            for (const ad of fresh) {
                if (rows.length >= limit) break;
                checked.add(ad.adId);
                if (this.shouldKeep(ad, term, stats)) rows.push(ad);
            }
            quiet = fresh.length ? 0 : quiet + 1;
            if (rows.length < limit && quiet < 3) await this.loadMore(page);
        }
        this.log.info(`"${query}": checked ${checked.size}, kept ${rows.length} `
            + `(skipped: ${stats.age} wrong age, ${stats.unrelated} unrelated, ${stats.account} over account limit).`);

        if (this.input.getInstagramAccount) await this.addAdvertiserInfo(page, rows);
        return rows.map((ad) => this.toRow(ad, term, location));
    }

    /** true = ads on screen, false = genuinely no results. Throws when blocked. */
    async waitForResults(page) {
        const state = await page.waitForFunction(() => {
            const text = document.body?.innerText ?? '';
            if (/Library ID: \d+/.test(text)) return 'ads';
            if (/No ads match|(^|[\s~])0 results/i.test(text)) return 'none';
            if (/\/login|\/checkpoint/.test(window.location.pathname)) return 'login';
            return false;
        }, null, { timeout: 45000 * this.wait }).then((h) => h.jsonValue(), () => 'timeout');
        if (state === 'login') throw new Error('Facebook asked for a login');
        if (state === 'timeout') throw new Error('The ad list did not load (likely a blocked proxy IP)');
        return state === 'ads';
    }

    async loadMore(page) {
        const height = () => page.evaluate(() => document.body.scrollHeight);
        const before = await height();
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        for (let i = 0; i < 8; i++) {
            await page.waitForTimeout(750 * this.wait);
            if (await height() > before) {
                await page.waitForTimeout(750 * this.wait);
                return;
            }
        }
        // Nudge: some layouts only load after an upward scroll or a button.
        await page.evaluate(() => window.scrollBy(0, -800));
        const more = page.getByRole('button', { name: /^See more( results)?$/i }).last();
        if (await more.isVisible().catch(() => false)) await more.click({ timeout: 3000 }).catch(() => {});
    }

    shouldKeep(ad, term, stats) {
        if (this.seen.has(ad.adId)) return false;
        const { maxAdAgeDays, minAdAgeDays, maxAdsPerAccount, strictMatch } = this.input;
        const days = ad.startDate ? daysBetween(ad.startDate, toDay(new Date())) : null;
        if (maxAdAgeDays > 0 || minAdAgeDays > 0) {
            if (days == null || (maxAdAgeDays > 0 && days > maxAdAgeDays) || days < minAdAgeDays) {
                stats.age++;
                return false;
            }
        }
        if (strictMatch && !matchesTerm(ad, term)) {
            stats.unrelated++;
            return false;
        }
        const key = accountKey(ad);
        const used = this.perAccount.get(key) ?? 0;
        if (maxAdsPerAccount > 0 && used >= maxAdsPerAccount) {
            stats.account++;
            return false;
        }
        this.perAccount.set(key, used + 1);
        this.seen.add(ad.adId);
        return true;
    }

    async addAdvertiserInfo(page, rows) {
        for (const ad of rows) {
            const key = accountKey(ad);
            if (this.advertisers.has(key)) continue;
            let info = {};
            try {
                info = await this.readAdvertiser(page, ad.adId);
            } catch (err) {
                this.log.warning(`Could not get the Instagram account for ${ad.advertiserName}: ${err.message.split('\n')[0]}`);
            }
            this.advertisers.set(key, info);
            await this.closeDialogs(page);
        }
    }

    async readAdvertiser(page, adId) {
        const timeout = 10000 * this.wait;
        const label = page.getByText(`Library ID: ${adId}`, { exact: true }).first();
        // Nearest box around this ad that also contains its details button.
        const button = label.locator('xpath=ancestor::*[.//*[@role="button" and (contains(., "See ad details") or contains(., "See summary details"))]][1]')
            .getByRole('button', { name: /See (ad|summary) details/ }).first();
        await button.scrollIntoViewIfNeeded({ timeout });
        await button.click({ timeout });

        const dialog = page.getByRole('dialog').filter({ hasText: /About the advertiser|See ad details/ }).last();
        await dialog.waitFor({ timeout });
        const about = page.getByRole('dialog').getByText('About the advertiser', { exact: true }).last();
        // Grouped ads open a list first; open the first ad in that list.
        if (!(await about.isVisible())) {
            const inner = dialog.getByRole('button', { name: 'See ad details' }).first();
            if (await inner.isVisible()) await inner.click({ timeout });
        }
        await about.click({ timeout });
        const panel = page.getByRole('dialog').filter({ hasText: 'About the advertiser' }).last();
        await panel.getByText(/^ID: \d+$/).last().waitFor({ timeout });
        return parseAdvertiser(await panel.innerText());
    }

    async closeDialogs(page) {
        for (let i = 0; i < 3; i++) {
            const close = page.getByRole('dialog').getByText('Close', { exact: true }).last();
            if (!(await close.isVisible().catch(() => false))) return;
            await close.click({ timeout: 3000 }).catch(() => page.keyboard.press('Escape'));
            await page.waitForTimeout(400 * this.wait);
        }
    }

    toRow(ad, term, location) {
        const info = this.advertisers.get(accountKey(ad)) ?? {};
        const days = ad.startDate ? daysBetween(ad.startDate, toDay(new Date())) : null;
        const handle = info.instagramAccount ?? null;
        return {
            advertiserName: ad.advertiserName,
            facebookAccount: ad.facebookAccount,
            instagramAccount: handle,
            instagramUrl: handle ? `https://www.instagram.com/${handle.slice(1)}/` : null,
            postedAgo: agoText(days),
            adCopy: ad.adCopy,
            adFormat: ad.adFormat,
            landingPage: ad.landingPage,
            landingPageType: landingPageType(ad.landingPage),
            searchTerm: term,
            location: location || null,
            adLibraryUrl: `${LIBRARY}?id=${ad.adId}`,
            headline: ad.headline,
            buttonText: ad.buttonText,
            startDate: ad.startDate,
            daysAgo: days,
            isActive: ad.isActive,
            businessCategory: info.businessCategory ?? null,
            facebookFollowers: info.facebookFollowers ?? null,
            instagramFollowers: info.instagramFollowers ?? null,
            platforms: ad.platforms,
            adId: ad.adId,
            pageId: ad.pageId ?? info.pageId ?? null,
        };
    }
}
