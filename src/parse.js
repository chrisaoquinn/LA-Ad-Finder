// Pure helpers: turn Meta's data into clean rows. No browser code here.

/** Collect every ad object found anywhere inside a JSON value. */
export function findAds(value, out = []) {
    if (Array.isArray(value)) {
        for (const v of value) findAds(v, out);
    } else if (value && typeof value === 'object') {
        const id = value.ad_archive_id ?? value.adArchiveID;
        if (id && value.snapshot) out.push(value);
        else for (const v of Object.values(value)) findAds(v, out);
    }
    return out;
}

/** Meta sometimes sends several JSON documents in one response, one per line. */
export function parseJsonText(text) {
    const clean = text.replace(/^for\s*\(;;\);/, '').trim();
    try {
        return [JSON.parse(clean)];
    } catch {
        const docs = [];
        for (const line of clean.split('\n')) {
            try { docs.push(JSON.parse(line)); } catch { /* not JSON */ }
        }
        return docs;
    }
}

function textOf(value) {
    if (value == null) return null;
    let text = value;
    if (typeof value === 'object') text = value.text ?? value.markup?.__html ?? null;
    if (typeof text !== 'string') return null;
    if (typeof value === 'object' && value.text == null) {
        text = text.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
            .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
            .replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');
    }
    return text.trim() || null;
}

// Catalog ads contain placeholders such as {{product.name}} instead of real text.
const usable = (text) => (text && !/^\s*\{\{[^}]*\}\}\s*$/.test(text) ? text : null);

/** l.facebook.com links wrap the real address in the "u" parameter. */
export function cleanUrl(url) {
    if (!url || typeof url !== 'string') return null;
    try {
        const u = new URL(url);
        if (/^lm?\.(facebook|instagram)\.com$/.test(u.hostname) && u.searchParams.get('u')) {
            return cleanUrl(u.searchParams.get('u'));
        }
        u.searchParams.delete('fbclid');
        return u.toString();
    } catch {
        return null;
    }
}

export function landingPageType(url) {
    if (!url) return 'None shown';
    const { hostname, pathname } = new URL(url);
    const host = hostname.replace(/^www\./, '');
    if (host === 'fb.me') return 'Facebook lead form';
    if (host === 'm.me' || host === 'messenger.com' || pathname.startsWith('/messenger_doc')) return 'Messenger chat';
    if (host === 'wa.me' || host.endsWith('whatsapp.com')) return 'WhatsApp chat';
    if (host === 'instagram.com') return 'Instagram';
    if (host === 'facebook.com' || host === 'fb.com' || host.endsWith('.facebook.com')) return 'Facebook';
    return 'Website';
}

function formatOf(snapshot) {
    const cards = snapshot.cards ?? [];
    const media = [snapshot, ...cards];
    const hasVideo = (snapshot.videos?.length > 0)
        || media.some((m) => m.video_hd_url || m.video_sd_url || m.video_preview_image_url);
    const hasImage = (snapshot.images?.length > 0)
        || media.some((m) => m.original_image_url || m.resized_image_url);
    switch (String(snapshot.display_format ?? '').toUpperCase()) {
        case 'VIDEO': return 'Video';
        case 'IMAGE': return 'Image';
        case 'MULTI_IMAGES': return 'Multiple images';
        case 'CAROUSEL': return 'Carousel';
        case 'DPA': return 'Product catalog';
        case 'TEXT': return 'Text';
        case 'EVENT': return 'Event';
        default:
            if (hasVideo) return 'Video';
            if (hasImage) return 'Image';
            return snapshot.display_format ? String(snapshot.display_format) : null;
    }
}

// Meta's dates are based on Pacific time, which is also Los Angeles time.
const pacific = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});
export const toDay = (date) => pacific.format(date);

export function daysBetween(startDay, today) {
    return Math.max(0, Math.round((Date.parse(today) - Date.parse(startDay)) / 86400000));
}

export function agoText(days) {
    if (days == null) return null;
    if (days === 0) return 'today';
    if (days === 1) return '1 day ago';
    if (days < 60) return `${days} days ago`;
    if (days < 730) return `${Math.floor(days / 30.44)} months ago`;
    return `${Math.floor(days / 365.25)} years ago`;
}

/** "Started running on May 1, 2026" or "May 1, 2026 - Jun 3, 2026" -> "2026-05-01" */
export function dayFromLabel(label) {
    const m = /([A-Z][a-z]{2})[a-z]* (\d{1,2}), (\d{4})/.exec(label ?? '');
    if (!m) return null;
    const month = 'JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(m[1]) / 3 + 1;
    return month >= 1 ? `${m[3]}-${String(month).padStart(2, '0')}-${m[2].padStart(2, '0')}` : null;
}

/** Ad from Meta's own JSON -> common shape. */
export function fromJson(ad) {
    const s = ad.snapshot ?? {};
    const cards = s.cards ?? [];
    const card = (key) => cards.map((c) => c[key]).find(Boolean);
    const cardText = () => cards.map((c) => usable(textOf(c.body))).find(Boolean);
    const start = ad.start_date ?? ad.startDate;
    return {
        adId: String(ad.ad_archive_id ?? ad.adArchiveID),
        pageId: ad.page_id ? String(ad.page_id) : null,
        advertiserName: s.page_name ?? ad.page_name ?? null,
        facebookAccount: s.page_profile_uri || (ad.page_id ? `https://www.facebook.com/${ad.page_id}` : null),
        adCopy: usable(textOf(s.body)) ?? cardText() ?? null,
        headline: usable(textOf(s.title)) ?? usable(textOf(card('title'))) ?? null,
        description: usable(textOf(s.link_description)) ?? null,
        buttonText: s.cta_text ?? card('cta_text') ?? null,
        adFormat: formatOf(s),
        landingPage: cleanUrl(s.link_url) ?? cleanUrl(card('link_url')),
        startDate: start ? toDay(new Date(start * 1000)) : null,
        isActive: ad.is_active ?? null,
        platforms: (ad.publisher_platform ?? ad.publisherPlatform)?.map((p) => p.toLowerCase()) ?? null,
    };
}

/** Ad read from the visible page -> common shape. */
export function fromCard(card) {
    return {
        adId: card.adId,
        pageId: null,
        advertiserName: card.advertiserName,
        facebookAccount: card.facebookAccount,
        adCopy: card.adCopy || null,
        headline: null,
        description: card.footer || null,
        buttonText: null,
        adFormat: card.hasVideo ? 'Video' : card.hasImage ? 'Image' : null,
        landingPage: cleanUrl(card.landingPage),
        startDate: dayFromLabel(card.dateLabel),
        isActive: card.isActive,
        platforms: null,
    };
}

/** Use the JSON value first and fill gaps from the visible page. */
export function mergeAds(a, b) {
    if (!a || !b) return a ?? b;
    return Object.fromEntries(Object.keys(a).map((k) => [k, a[k] ?? b[k] ?? null]));
}

/** Same business -> same key, whichever way the ad was read. */
export function accountKey(ad) {
    if (ad.facebookAccount) {
        try {
            const path = new URL(ad.facebookAccount).pathname.replace(/\/+$/, '').split('/').pop();
            if (path && path !== 'profile.php') return path.toLowerCase();
        } catch { /* fall through */ }
    }
    return ad.pageId ?? String(ad.advertiserName).toLowerCase();
}

// "detailing", "detailer" -> "detail"; "therapy", "therapist" -> "therap"
const stem = (word) => {
    const short = word.replace(/(ings?|ists?|ers?|ies|es|s|y)$/, '');
    return short.length >= 4 ? short : word;
};
const normalize = (text) => text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

/** True when every word of the search term shows up in the ad. */
export function matchesTerm(ad, term) {
    const text = ` ${normalize([ad.advertiserName, ad.adCopy, ad.headline, ad.description, ad.landingPage, ad.facebookAccount]
        .filter(Boolean).join(' '))}`;
    // Substring match so hashtags and web addresses (#cardetailing) count too.
    return normalize(term).split(/[^\p{L}\p{N}]+/u).filter(Boolean).every((w) => (
        w.length <= 3
            ? new RegExp(`(^|[^\\p{L}\\p{N}])${w}s?($|[^\\p{L}\\p{N}])`, 'u').test(text)
            : text.includes(stem(w))
    ));
}

/** Parse the "About the advertiser" panel text. */
export function parseAdvertiser(text) {
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const from = lines.findIndex((l) => l === 'About the advertiser');
    let end = lines.findIndex((l, i) => i > from && (l === 'More info' || l === 'About ads and data use'));
    if (end < 0) end = lines.length;
    const part = lines.slice(from + 1, end);
    const igAt = part.findIndex((l) => /^@[\w.]+$/.test(l));
    const count = (l) => /^([\d.,]+[KMB]?) (?:followers?|likes?)/i.exec(l ?? '')?.[1] ?? null;
    const fb = (igAt < 0 ? part : part.slice(0, igAt)).find((l) => count(l));
    const ig = igAt < 0 ? null : part.slice(igAt + 1).find((l) => count(l));
    return {
        pageId: part.map((l) => /^ID: (\d+)$/.exec(l)?.[1]).find(Boolean) ?? null,
        instagramAccount: igAt < 0 ? null : part[igAt],
        facebookFollowers: count(fb),
        instagramFollowers: count(ig),
        businessCategory: fb?.split('•')[1]?.trim() || null,
    };
}
