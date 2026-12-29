#!/usr/bin/env node
/*
 * test_house_ad.js — the temporary Cocomon Cup house-ad banner (HOUSE-AD block).
 *
 *   node test_house_ad.js
 *
 * 1. Present once, identical, and small on the homepage + 7 subpages; the
 *    /words/ generator copies the same block.
 * 2. Date gate (pure function): Jan 9 00:00 – Jan 23 23:59 US Central.
 * 3. The block's script in a stubbed browser: iOS-only, dismissal (30 days),
 *    ?cupbanner=1 override, GA4 events queued via dataLayer, input-focus hide.
 * Prints counts only, never words.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const DIR = __dirname;
const PAGES = ['index.html', 'best-starting-words/index.html', 'hint/index.html', 'how-to-win/index.html',
    'repeats/index.html', 'solver/index.html', 'stats/index.html', 'wordle-alternatives/index.html'];
const BLOCK_RE = /<!-- HOUSE-AD:START[\s\S]*?<!-- HOUSE-AD:END -->/g;
const CAMPAIGN = 'cocomon-cup-2027';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const LIVE = Date.UTC(2027, 0, 15, 18);   // Jan 15 2027, noon Central
let passed = 0;
function ok(cond, msg) { assert(cond, msg); passed++; }

/* ── 1. presence ── */
const blocks = PAGES.map(f => {
    const m = fs.readFileSync(path.join(DIR, f), 'utf-8').match(BLOCK_RE) || [];
    ok(m.length === 1, `${f}: expected exactly one HOUSE-AD block, found ${m.length}`);
    return m[0];
});
const block = blocks[0];
ok(blocks.every(b => b === block), 'HOUSE-AD block differs between pages');
ok(Buffer.byteLength(block) <= 16384, `block is ${Buffer.byteLength(block)} bytes (limit 16 KB)`);
const icon = (block.match(/src="(data:image\/[a-z]+;base64,[^"]+)"/) || [])[1];
ok(icon && icon.length <= 6144, 'inline app icon missing or over 6 KB');
for (const s of ['aria-label="Win $50"', 'aria-label="Jan 9–23"', 'class="wlha-gc"', '>$50</text>',
    'aria-label="Play free"', 'SIL OFL 1.1',
    'data-t="landing" href="https://elmroots.com/apps/cocomon/view/cup/?src=wordlelist"',
    `'${CAMPAIGN}'`, "'wl-house-dismissed:'", 'DAYS = 30', 'env(safe-area-inset-bottom'])
    ok(block.includes(s), `block is missing ${s}`);
ok(!/<script[^>]*\ssrc=/i.test(block) && !/https?:\/\/(?!elmroots\.com\/apps\/cocomon\/view\/cup\/\?src=wordlelist"|www\.w3\.org\/2000\/svg)/.test(block), 'block loads or links something unexpected');
ok(!/apps\.apple\.com|data-t="app"/.test(block), 'banner should link the Cup landing page, not the App Store');

const WP = require('./build_word_pages.js');
const built = WP.build({ dryRun: true });
ok(built.list.length > 0 && built.list.every(p => (p.html.match(BLOCK_RE) || []).join() === block), '/words/ pages do not carry the homepage block');

/* ── 2. date gate ── */
const script = block.match(/<script>([\s\S]*?)<\/script>/)[1];
const gateSrc = script.match(/function wlCupLive\([\s\S]*?\n/)[0];
const wlCupLive = vm.runInNewContext(`(${gateSrc.trim()})`);
const C = (iso) => Date.parse(iso + '-06:00');   // US Central in January = UTC-6
ok(!wlCupLive(C('2027-01-08T23:59:59.999')), 'gate: live before Jan 9');
ok(wlCupLive(C('2027-01-09T00:00:00')), 'gate: not live at Jan 9 00:00 Central');
ok(wlCupLive(C('2027-01-15T12:00:00')), 'gate: not live mid-cup');
ok(wlCupLive(C('2027-01-23T23:59:59')), 'gate: not live at Jan 23 23:59 Central');
ok(!wlCupLive(C('2027-01-24T00:00:00')), 'gate: still live on Jan 24');
ok(!wlCupLive(Date.UTC(2026, 11, 28)) && !wlCupLive(Date.UTC(2028, 0, 15)), 'gate: live outside 2027 window');

/* ── 3. stubbed browser ── */
function run({ ua = IPHONE, now = LIVE, search = '', stored = null, touch = 0, gtag = false } = {}) {
    const classes = new Set(), store = stored === null ? {} : { [`wl-house-dismissed:${CAMPAIGN}`]: String(stored) };
    const docHandlers = {}, links = ['landing', 'landing'].map(t => ({ t, handlers: {} }));
    const el = {
        removed: false, remove() { this.removed = true; },
        querySelectorAll: () => links.map(l => ({ getAttribute: () => l.t, addEventListener: (e, f) => { l.handlers[e] = f; } })),
        querySelector: () => (el.button = el.button || {}),
    };
    const sb = {
        navigator: { userAgent: ua, maxTouchPoints: touch }, location: { search },
        localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
        document: {
            readyState: 'complete', getElementById: () => el,
            documentElement: { classList: { add: c => classes.add(c), remove: c => classes.delete(c) } },
            addEventListener: (e, f) => { docHandlers[e] = f; },
        },
    };
    sb.window = sb;
    const calls = [];
    if (gtag) sb.gtag = function () { calls.push([...arguments]); };
    const ctx = vm.createContext(sb);
    vm.runInContext(`Date.now = () => ${now};`, ctx);
    vm.runInContext(script, ctx);
    const events = () => (gtag ? calls : (sb.dataLayer || []).map(a => [...a])).map(a => (assert(a[0] === 'event'), [a[1], a[2]]));
    return { el, classes, store, events, links, docHandlers };
}

let r = run();
ok(!r.el.removed && r.classes.has('wlha-on'), 'iPhone in window: banner not shown');
ok(JSON.stringify(r.events()) === JSON.stringify([['house_ad_view', { campaign: CAMPAIGN, transport_type: 'beacon' }]]), 'view event not queued once via dataLayer');
r.links[1].handlers.click();
r.links[0].handlers.click();
ok(r.events()[1][0] === 'house_ad_click' && r.events()[1][1].target === 'landing' && r.events()[2][1].target === 'landing', 'click events wrong');
ok(!/data-t="rules"|cup-rules/.test(block), 'Rules link should be gone');
ok(!/Cocomon"|🥥/.test(block), 'Cocomon line should be gone');
r.docHandlers.focusin({ target: { tagName: 'INPUT' } });
ok(r.classes.has('wlha-kb'), 'not hidden while an input is focused');
r.docHandlers.focusout({});
ok(!r.classes.has('wlha-kb'), 'not restored after input blur');
r.docHandlers.focusin({ target: { tagName: 'A' } });
ok(!r.classes.has('wlha-kb'), 'hidden on a non-input focus');
r.el.button.onclick();
ok(r.el.removed && !r.classes.has('wlha-on') && +r.store[`wl-house-dismissed:${CAMPAIGN}`] === LIVE, 'dismiss did not hide + remember');
ok(r.events().pop()[0] === 'house_ad_dismiss', 'dismiss event missing');

r = run({ gtag: true });
ok(r.events().length === 1 && r.events()[0][0] === 'house_ad_view', 'view event not sent through gtag when loaded');
ok(!run({ ua: 'Mozilla/5.0 (iPad; CPU OS 18_2 like Mac OS X)' }).el.removed, 'iPad: not shown');
ok(!run({ ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', touch: 5 }).el.removed, 'iPadOS desktop UA: not shown');
ok(run({ ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }).el.removed, 'Mac: shown');
ok(run({ ua: DESKTOP }).el.removed, 'desktop: shown');
ok(run({ ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile' }).el.removed, 'Android: shown');
ok(run({ now: Date.UTC(2027, 0, 1) }).el.removed && run({ now: Date.UTC(2027, 0, 25) }).el.removed, 'shown outside the cup window');
ok(run({ stored: LIVE - 29 * 864e5 }).el.removed, 'shown again within 30 days of dismissal');
ok(!run({ stored: LIVE - 31 * 864e5 }).el.removed, 'not shown 31 days after dismissal');
r = run({ ua: DESKTOP, now: Date.UTC(2026, 11, 28), search: '?cupbanner=1', stored: Date.UTC(2026, 11, 28) });
ok(!r.el.removed && r.events().length === 0, '?cupbanner=1 should force-show without analytics');
ok(run({ search: '?cupbanner=10', ua: DESKTOP }).el.removed, '?cupbanner=10 should not force');

console.log(`\nAll ${passed} checks passed.`);
