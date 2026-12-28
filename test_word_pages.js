#!/usr/bin/env node
/*
 * test_word_pages.js — checks the /words/<word>/ pages and the homepage's
 * exact-match answer line.
 *
 *   node test_word_pages.js
 *
 * 1. Generator on made-up history in a temp dir: the 2-day spoiler gate
 *    (US Eastern), pilot/all modes, stale-page removal, noindex rollback,
 *    title/H1 head-term guard, self-canonical, link back to /, no list dumps,
 *    sitemap entries, unchanged pages left alone.
 * 2. Client-side checkers on the same fixture, in a stubbed browser: the word
 *    page's "check another word" form and the homepage answer line.
 * 3. Live repo data (dry run, nothing written): guard, gate, title length,
 *    sitemap vs pages.json. Prints numbers only, never words.
 */
'use strict';
process.env.TZ = 'America/Chicago';   // fixed local clock for the browser stubs
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const WP = require('./build_word_pages.js');

const DIR = __dirname;
let passed = 0;
function ok(cond, msg) { assert(cond, msg); passed++; }

/* ── fixture (not real answers). "Now" is Jan 10 2022 12:00 Chicago, after
 *  the daily job: answers.txt runs through Jan 9 (#8 = safe.txt), so the gate
 *  (Jan 10 Eastern minus 2 days = Jan 8) keeps #0-#7 and drops #8. #8's word
 *  is new; prior.txt (#9) repeats #2. ── */
const NOW = new Date('2022-01-10T18:00:00Z');
const ANSWERS = [
    '# fixture',
    'QXSAF 8 01/09/22',   // ungated: only ever used inside the 2-day window
    'QXSEV 7 01/08/22',   // newest gated entry
    'QXSIX 6 01/07/22',
    'QXFIV 5 01/06/22',
    'QXFOU 4 01/05/22',
    'QXTHR 3 01/04/22',
    'QXTWO 2 01/03/22',
    'QXONE 1 01/02/22',
    'QXZER 0 01/01/22', ''
].join('\n');
const GATED = ['QXSEV', 'QXSIX', 'QXFIV', 'QXFOU', 'QXTHR', 'QXTWO', 'QXONE', 'QXZER'];
const BASE_SITEMAP = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>https://wordlelist.com/</loc>\n  </url>\n</urlset>\n';

function fixtureDir(config) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-words-'));
    fs.mkdirSync(path.join(d, 'data'));
    fs.writeFileSync(path.join(d, 'answers.txt'), ANSWERS);
    fs.writeFileSync(path.join(d, 'solver-words.txt'), '# prior 1 -1\n' + GATED.concat(['QXSAF', 'QXOPN']).join('\n') + '\n');
    fs.writeFileSync(path.join(d, 'data', 'word-pages-pilot.json'), JSON.stringify(config));
    return d;
}
const setConfig = (d, c) => fs.writeFileSync(path.join(d, 'data', 'word-pages-pilot.json'), JSON.stringify(c));
const page = (d, w) => path.join(d, 'words', w.toLowerCase(), 'index.html');
const read = f => fs.readFileSync(f, 'utf-8');
const tokens = html => new Set(html.match(/\bQX[A-Z]{3}\b/g) || []);
const OPT = { now: NOW, opener: 'QXOPN' };

/* ── 1. generator ── */
function generator() {
    // gate boundary: just before / after midnight Eastern
    ok(WP.gateDate(new Date('2022-01-10T04:59:00Z')).toISOString().startsWith('2022-01-07'), 'gate: 23:59 ET Jan 9 → Jan 7');
    ok(WP.gateDate(new Date('2022-01-10T05:00:00Z')).toISOString().startsWith('2022-01-08'), 'gate: 00:00 ET Jan 10 → Jan 8');

    const d = fixtureDir({ mode: 'all', noindex: false, words: [] });
    const r = WP.build(Object.assign({ dir: d }, OPT));
    ok(r.pages === GATED.length && r.changed === GATED.length, 'all mode: one page per gated answer');
    ok(r.through === 7 && r.gate === '2022-01-08', 'history gated at Jan 8, through #7');
    ok(!fs.existsSync(page(d, 'QXSAF')), 'no page for a word used only inside the 2-day window');
    for (const f of [path.join(d, 'words', 'index.html'), path.join(d, 'words', 'pages.json')])
        ok(!read(f).includes('QXSAF') && !read(f).includes('qxsaf'), `${path.basename(f)}: gated-out word absent`);

    for (const W of GATED) {
        const html = read(page(d, W));
        const url = `https://wordlelist.com/words/${W.toLowerCase()}/`;
        const title = html.match(/<title>([^<]*)<\/title>/)[1];
        const h1 = html.match(/<h1>([^<]*)<\/h1>/)[1];
        ok(title.startsWith(`Has ${W} Been a Wordle Answer? Yes`) && h1 === `Has ${W} been a Wordle answer?`, `${W}: title/H1`);
        ok(!WP.BANNED.some(re => re.test(title) || re.test(h1)), `${W}: no homepage head terms`);
        ok((html.match(/<link rel="canonical" href="([^"]*)">/) || [])[1] === url, `${W}: self-canonical`);
        ok(html.includes(`<meta property="og:url" content="${url}">`), `${W}: og:url`);
        ok(html.includes('<meta name="robots" content="index, follow">'), `${W}: indexable`);
        ok(html.includes('<a href="/">full list of past Wordle answers</a>'), `${W}: links back to / with the head-term anchor`);
        ok(html.includes("gtag('config','G-6ZLZS6VNDN'"), `${W}: GA4`);
        const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]));
        ok(ld.some(o => o['@type'] === 'FAQPage') && ld.some(o => o['@type'] === 'BreadcrumbList'), `${W}: JSON-LD parses (FAQ + breadcrumb)`);
        ok(!tokens(html).has("QXSAF") && !/(Wordle #8\b|\(#8\)|#8 \()/.test(html), `${W}: nothing from inside the gate`);
        ok(tokens(html).size <= 2 + 6 + 3, `${W}: no list dump (${tokens(html).size} words on page)`);
    }

    // the repeat in prior.txt (#9) is not in answers.txt yet; #8 is gated out
    const two = read(page(d, 'QXTWO'));
    ok(/Yes — #2 \(Jan 3, 2022\)/.test(two), 'single-use title carries number and date');

    // sitemap: base entries kept, one entry per page, idempotent
    let sm = WP.addToSitemap(BASE_SITEMAP, d);
    ok(sm.includes('<loc>https://wordlelist.com/</loc>'), 'sitemap keeps existing entries');
    ok((sm.match(/\/words\/qx[a-z]{3}\//g) || []).length === GATED.length && !sm.includes('qxsaf'), 'sitemap lists exactly the pages');
    ok(WP.addToSitemap(sm, d) === sm, 'sitemap update is idempotent');
    ok(/<lastmod>2022-01-10<\/lastmod>/.test(sm), 'sitemap lastmod = page change date');

    // unchanged pages are left alone (lastmod kept)
    const r2 = WP.build({ dir: d, now: new Date('2022-01-10T20:00:00Z'), opener: 'QXOPN' });
    ok(r2.changed === 0, 'second build on the same data changes nothing');

    // next day: #8 passes the gate and gets a page; repeat uses append to the same page
    const r3 = WP.build({ dir: d, now: new Date('2022-01-11T18:00:00Z'), opener: 'QXOPN' });
    ok(r3.pages === GATED.length + 1 && fs.existsSync(page(d, 'QXSAF')), 'a day later the word clears the gate');

    // pilot mode + stale removal
    setConfig(d, { mode: 'pilot', noindex: false, words: ['qxtwo', 'qxsev', 'qxsaf', 'qxnot'] });
    const r4 = WP.build(Object.assign({ dir: d }, OPT));
    ok(r4.pages === 2 && r4.removed === GATED.length + 1 - 2, 'pilot: only listed gated words; others removed');
    ok(!fs.existsSync(page(d, 'QXSAF')) && !fs.existsSync(page(d, 'QXNOT')), 'pilot: listed but gated-out / never-played words get no page');
    ok(JSON.parse(read(path.join(d, 'words', 'pages.json'))).join() === 'qxsev,qxtwo', 'pages.json lists the pages');

    // rollback switch
    setConfig(d, { mode: 'pilot', noindex: true, words: ['qxtwo', 'qxsev'] });
    WP.build(Object.assign({ dir: d }, OPT));
    ok(read(page(d, 'QXTWO')).includes('<meta name="robots" content="noindex, follow">'), 'noindex flag → robots noindex');
    ok(!WP.addToSitemap(sm, d).includes('/words/'), 'noindex flag → no sitemap entries');
    ok(read(path.join(d, 'words', 'index.html')).includes('noindex, follow'), 'hub is noindex, follow');

    // guard
    for (const bad of ['Past Wordle Answers', 'Wordle Word List', 'Used Wordle Words', 'Previous Wordle Words', 'All Wordle Answers'])
        assert.throws(() => WP.guard({ slug: 'x', title: `Has X Been a Wordle Answer? ${bad}`, h1: 'x' })), passed++;
    WP.guard({ slug: 'mused', title: 'Has MUSED Been a Wordle Answer? Yes', h1: 'Has MUSED been a Wordle answer?' }); passed++;   // \bused\b, not a substring
    ok(WP.makeTitle('QXTWO', [{ num: 1234, date: new Date(Date.UTC(2024, 8, 30)) }]).length <= 60, 'title fits 60 chars');
    fs.rmSync(d, { recursive: true });
}

/* ── 2. client-side checkers in a stubbed browser ── */
function playedDates() {
    const map = {};
    for (const l of ANSWERS.split('\n')) {
        const p = l.trim().split(/\s+/);
        if (!/^QX[A-Z]{3}$/.test(p[0])) continue;
        const [mm, dd, yy] = p[2].split('/');
        (map[p[0]] = map[p[0]] || []).unshift([+p[1], `${+mm}/${+dd}/${yy}`]);
    }
    return JSON.stringify(map);
}

function stubRun(html, files, preset, nowMs) {
    html = html.replace(/<!-- HOUSE-AD:START[\s\S]*?<!-- HOUSE-AD:END -->/, '');   // banner has its own test
    const scripts = [...html.matchAll(/<script>\s*([\s\S]*?)<\/script>/g)].map(m => m[1]);
    const els = {}, handlers = {};
    const el = id => ({
        id, innerHTML: '', textContent: '', className: '', value: (preset[id] || ''), style: {}, hidden: false,
        classList: { add() {}, remove() {}, toggle() {} }, isConnected: true,
        addEventListener(t, f) { handlers[id + ':' + t] = f; }, removeAttribute() {}, setAttribute() {}, getAttribute() { return null; },
        appendChild(c) { this.textContent += c.textContent || ''; this.innerHTML += `<a href="${c.href}">`; }
    });
    const RealDate = Date;
    class FakeDate extends RealDate {
        constructor(...a) { if (a.length) super(...a); else super(nowMs); }
        static now() { return nowMs; }
    }
    const fetch = url => {
        const key = url.replace(/^\//, '').split('?')[0];
        if (!(key in files)) return Promise.reject(new Error('404 ' + key));
        const body = files[key];
        return Promise.resolve({ ok: true, text: () => Promise.resolve(body), json: () => Promise.resolve(JSON.parse(body)) });
    };
    const sb = {
        Date: FakeDate, fetch, Promise, console, setTimeout, clearTimeout,
        sessionStorage: { getItem: () => null, setItem() {} }, location: { reload() {}, search: '' },
        matchMedia: () => ({ matches: true }), addEventListener() {},
        document: {
            getElementById: id => (els[id] = els[id] || el(id)),
            querySelector: () => el('q'), createElement: () => el('new'),
            body: { appendChild() {} }, addEventListener() {}
        }
    };
    sb.window = sb;
    const ctx = vm.createContext(sb);
    vm.runInContext(scripts[0], ctx);
    return { els, handlers, settle: () => new Promise(r => setTimeout(r, 30)) };
}

async function checkers() {
    const d = fixtureDir({ mode: 'all', noindex: false, words: [] });
    WP.build(Object.assign({ dir: d }, OPT));
    const files = {
        'played-dates.json': playedDates(),
        'words/pages.json': read(path.join(d, 'words', 'pages.json')),
        // homepage inputs, as the live site has them on Jan 10 after the job
        'words.txt': GATED.slice().sort().join('\n') + '\n',
        'safe.txt': 'QXSAF', 'prior.txt': 'QXTWO', 'current.txt': 'QXTEN',
        'meta.json': JSON.stringify({ wordle_date: '2022-01-11' })
    };
    const now = NOW.getTime();

    // word page form
    const wp = read(page(d, 'QXONE'));
    async function ask(word) {
        const s = stubRun(wp, files, { 'check-word': word }, now);
        s.handlers['check:submit']({ preventDefault() {} });
        await s.settle();
        return s.els['check-result'];
    }
    let r = await ask('qxtwo');
    ok(/^Yes — QXTWO was Wordle #2 \(Jan 3, 2022\)/.test(r.textContent) && r.innerHTML.includes('/words/qxtwo/'), 'word-page checker: yes + details link');
    r = await ask('QXSAF');
    ok(r.textContent === 'No, QXSAF has not been a Wordle answer (as of #7, Jan 8, 2022).', 'word-page checker: gated-out word reads as "no, as of" the gate');
    r = await ask('QXZZZ');
    ok(r.textContent.startsWith('No, QXZZZ has not been'), 'word-page checker: never played');
    r = await ask('QX');
    ok(r.textContent === 'Type a five-letter word.', 'word-page checker: needs five letters');

    // homepage answer line
    const home = read(path.join(DIR, 'index.html'));
    async function line(word) {
        const s = stubRun(home, files, { search: word }, now);
        await s.settle(); await s.settle();
        return s.els.lookup;
    }
    let l = await line('qxthr');
    ok(!l.hidden && /<strong>Yes<\/strong> — QXTHR was Wordle #3 on Jan 4, 2022\. <a href="\/words\/qxthr\/">/.test(l.innerHTML), 'homepage: yes line + link');
    l = await line('QXSAF');
    ok(l.hidden, 'homepage: recent answer already in the list → no line (never "no")');
    l = await line('QXTEN');
    ok(!l.hidden && l.innerHTML === 'No — QXTEN is not (yet) a Wordle answer, as of #7.', 'homepage: today\'s unseen word reads like any non-answer');
    l = await line('QXTWO');
    ok(!l.hidden && l.innerHTML.includes('#2 on') && !l.innerHTML.includes('#9'), 'homepage: repeat in progress shows only the old use');
    l = await line('QXT');
    ok(l.hidden, 'homepage: partial query → no line');
    fs.rmSync(d, { recursive: true });
}

/* ── 3. live data, dry run (numbers only) ── */
function live() {
    const r = WP.build({ dryRun: true });
    const gate = WP.gateDate(new Date());
    const hist = require('./repeats/repeats-core.js').parseHistory(read(path.join(DIR, 'answers.txt')));
    const maxGated = Math.max(...hist.filter(e => e.date <= gate).map(e => e.num));
    const gatedWords = new Set(hist.filter(e => e.date <= gate).map(e => e.word));
    // today's / recent words that are not (yet) past answers must appear nowhere
    const recent = ['current.txt', 'prior.txt', 'safe.txt'].map(f => read(path.join(DIR, f)).trim().toUpperCase())
        .concat(hist.filter(e => e.date > gate).map(e => e.word))
        .filter(w => /^[A-Z]{5}$/.test(w) && !gatedWords.has(w));
    const opener = (read(path.join(DIR, 'solver', 'index.html')).match(/var STARTERS = \['([A-Z]{5})'/) || [])[1];
    let long = 0;
    for (const p of r.list) {
        assert(!WP.BANNED.some(re => re.test(p.title)), 'live: banned head term in a title');
        const text = p.html.replace(/<style>[\s\S]*?<\/style>|<script>[\s\S]*?<\/script>/g, '');   // CSS colours, checker JS
        const nums = [...text.matchAll(/#([\d,]+)(?![\d,]| of 26|<\/strong> for how likely)/g)].map(m => +m[1].replace(/,/g, ''));
        assert(nums.length > 0, 'live: no puzzle number found on a page');
        assert(nums.every(x => x <= maxGated), 'live: a page mentions a puzzle inside the 2-day gate');
        const toks = new Set(p.html.match(/\b[A-Z]{5}\b/g) || []);
        assert(!recent.some(w => w !== opener && toks.has(w)), 'live: a page mentions a recent answer');
        if (p.title.length > 60) long++;
        passed += 3;
    }
    const pages = JSON.parse(read(path.join(DIR, 'words', 'pages.json')));
    const sm = read(path.join(DIR, 'sitemap.xml'));
    ok((sm.match(/\/words\/[a-z]{5}\//g) || []).length === pages.length && pages.length === r.pages, 'live: sitemap matches pages.json and the build');
    for (const w of recent) assert(!pages.includes(w.toLowerCase()), 'live: recent answer in pages.json');
    console.log(`  live: ${r.pages} pages, gated at ${r.gate} through #${r.through}, titles over 60 chars: ${long}`);
}

(async () => {
    generator();
    await checkers();
    live();
    console.log(`\nAll ${passed} checks passed.`);
})().catch(e => { console.error(e.message); process.exit(1); });
