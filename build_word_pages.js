#!/usr/bin/env node
/*
 * build_word_pages.js
 * -------------------
 * Writes one static page per past answer at /words/<word>/index.html:
 * "Has <WORD> been a Wordle answer?" answered at the top (puzzle #, date,
 * every repeat), then facts computed for that word (letter profile, how its
 * opening feedback splits the past answers, its rank in the Helper's answer
 * model, near neighbours) and a small client-side checker. No answer lists:
 * the full list lives only on /, which every page links back to.
 *
 * Which words: data/word-pages-pilot.json. mode "pilot" builds only its
 * words, "all" builds every past answer. noindex: true is the rollback switch
 * (pages get robots noindex and drop out of the sitemap). Also writes a
 * /words/ hub (noindex, follow: a crawl path, not a second list page) and
 * words/pages.json (which words have a page, for the checkers' links).
 *
 * Spoiler gate: only answers.txt, and only entries whose puzzle date is at
 * least 2 days before today in US Eastern time. Every fact on every page
 * (counts, neighbours, repeat uses) is computed from that gated history, so
 * nothing about today's or yesterday's puzzle can reach these pages. It never
 * reads current.txt, prior.txt or safe.txt.
 *
 * Pages are rewritten only when their content changes; the date of the last
 * change is kept in a <!--lastmod:--> comment for the sitemap. Called by the
 * daily job (update_wordle.js) next to build_repeats.js / build_stats.js;
 * addToSitemap() is used by its updateSitemap(). Logs counts only, never words.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { parseHistory, stats: repeatStats } = require('./repeats/repeats-core.js');

const SITE = 'https://wordlelist.com';
const DAY = 86400000;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const VOWELS = new Set(['A', 'E', 'I', 'O', 'U']);
const MAX_RELATED = 6;

/* Head terms that belong to the homepage. A word page whose title or H1
   contains one would compete with / for its own queries, so the build fails. */
const BANNED = [/past wordle (answers|words)/i, /word list/i, /\bused\b/i, /\bprevious\b/i, /all wordle answers/i];

function guard(page) {
    for (const [what, text] of [['title', page.title], ['H1', page.h1]]) {
        const hit = BANNED.find(re => re.test(text));
        if (hit) throw new Error(`word page ${what} contains a homepage head term (${hit}) for /words/${page.slug}/`);
    }
}

/* ── dates ── */
const n = x => x.toLocaleString('en-US');
const fmt = (d, o) => d.toLocaleDateString('en-US', Object.assign({ timeZone: 'UTC' }, o));
const shortDate = d => fmt(d, { month: 'short', day: 'numeric', year: 'numeric' });
const longDate = d => fmt(d, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const isoDate = d => d.toISOString().slice(0, 10);

/* last puzzle date allowed on the pages: today in US Eastern minus 2 days */
function gateDate(now) {
    const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' })
        .format(now).split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d - 2));
}

/* ── data ── */
function readData(dir, now) {
    const gate = gateDate(now);
    const all = parseHistory(fs.readFileSync(path.join(dir, 'answers.txt'), 'utf-8'));
    const history = all.filter(e => e.date <= gate);
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'word-pages-pilot.json'), 'utf-8'));
    const solverWords = fs.readFileSync(path.join(dir, 'solver-words.txt'), 'utf-8').split('\n')
        .map(w => w.trim().toUpperCase()).filter(w => /^[A-Z]{5}$/.test(w));
    return { gate, history, config, solverWords };
}

/* the Helper's default opener: first of the solver page's STARTERS */
function readOpener(dir) {
    const m = fs.readFileSync(path.join(dir, 'solver', 'index.html'), 'utf-8').match(/var STARTERS = \['([A-Z]{5})'/);
    if (!m) throw new Error('could not find STARTERS in solver/index.html');
    return m[1];
}

/* same rules as the solver's feedback(): 2 green, 1 yellow, 0 gray */
function feedback(guess, answer) {
    const res = [0, 0, 0, 0, 0], counts = {};
    for (let i = 0; i < 5; i++) {
        if (guess[i] === answer[i]) res[i] = 2;
        else counts[answer[i]] = (counts[answer[i]] || 0) + 1;
    }
    for (let i = 0; i < 5; i++) {
        if (res[i] !== 2 && counts[guess[i]] > 0) { res[i] = 1; counts[guess[i]]--; }
    }
    return res.join('');
}

const vowelPattern = w => w.split('').map(c => VOWELS.has(c) ? 'V' : 'C').join('');
const sorted = w => w.split('').sort().join('');

/* everything that is the same for every page, from the gated history */
function context(data, opener) {
    const { history, config, solverWords } = data;
    const uses = new Map();   // WORD -> [entry, ...] oldest first
    for (const e of history) { if (!uses.has(e.word)) uses.set(e.word, []); uses.get(e.word).push(e); }
    const A = [...uses.keys()].sort();
    const N = A.length;

    const has = Object.fromEntries(LETTERS.map(c => [c, A.filter(a => a.includes(c)).length]));
    const letterRank = Object.fromEntries(LETTERS.slice().sort((a, b) => has[b] - has[a]).map((c, i) => [c, i + 1]));
    const count = f => { const m = {}; A.forEach(a => { const k = f(a); m[k] = (m[k] || 0) + 1; }); return m; };
    const firsts = count(a => a[0]), lasts = count(a => a[4]), patterns = count(vowelPattern), anagrams = count(sorted);

    // opener split: how many past answers give each feedback pattern
    const openerPat = Object.fromEntries(A.map(a => [a, feedback(opener, a)]));
    const buckets = {};
    A.forEach(a => { buckets[openerPat[a]] = (buckets[openerPat[a]] || 0) + 1; });
    // difficulty = where the word's bucket size falls among all answers
    const sizes = A.map(a => buckets[openerPat[a]]).sort((x, y) => x - y);
    const q1 = sizes[Math.floor(N / 3)], q2 = sizes[Math.floor(2 * N / 3)];

    const solverRank = {};
    solverWords.forEach((w, i) => { if (solverRank[w] === undefined) solverRank[w] = i + 1; });

    const pageSet = new Set(config.mode === 'all' ? A
        : (config.words || []).map(w => String(w).toUpperCase()).filter(w => uses.has(w)));
    const rs = repeatStats(history);
    const latest = history[history.length - 1];

    return {
        uses, A, N, has, letterRank, firsts, lasts, patterns, anagrams, openerPat, buckets, q1, q2,
        solverRank, solverTotal: solverWords.length, opener, pageSet, rs, latest,
        noindex: !!config.noindex
    };
}

/* ── page content ── */
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pct = (k, d) => Math.round(100 * k / d) + '%';
const times = k => k === 1 ? 'once' : k === 2 ? 'twice' : `${k} times`;
const SQUARE = { 2: '🟩', 1: '🟨', 0: '⬛' };
const wordLink = (w, ctx) => ctx.pageSet.has(w)
    ? `<a class="word-inline" href="/words/${w.toLowerCase()}/">${w}</a>`
    : `<span class="word-inline">${w}</span>`;

/* first title that fits ~60 characters */
function makeTitle(W, uses) {
    const nums = uses.map(u => '#' + n(u.num));
    const opts = uses.length === 1
        ? [`Has ${W} Been a Wordle Answer? Yes — ${nums[0]} (${shortDate(uses[0].date)})`,
           `Has ${W} Been a Wordle Answer? Yes — ${nums[0]}`]
        : [`Has ${W} Been a Wordle Answer? Yes — ${uses.length} Times (${nums.join(', ')})`,
           `Has ${W} Been a Wordle Answer? Yes — ${uses.length} Times`];
    return opts.find(t => t.length <= 60) || opts[opts.length - 1];
}

function relatedOf(W, ctx) {
    const out = [];
    for (const a of ctx.A) {
        if (a === W) continue;
        let diff = 0;
        for (let i = 0; i < 5 && diff < 2; i++) if (a[i] !== W[i]) diff++;
        if (diff === 1) out.push(a);
    }
    // words that have their own page first, then alphabetical
    return out.sort((a, b) => (ctx.pageSet.has(b) - ctx.pageSet.has(a)) || a.localeCompare(b)).slice(0, MAX_RELATED);
}

function pageData(W, ctx) {
    const uses = ctx.uses.get(W);
    const last = uses[uses.length - 1], first = uses[0];
    const slug = W.toLowerCase();
    const url = `${SITE}/words/${slug}/`;
    const title = makeTitle(W, uses);
    const h1 = `Has ${W} been a Wordle answer?`;
    const useText = u => `Wordle #${n(u.num)} on ${longDate(u.date)}`;
    const desc = uses.length === 1
        ? `Yes. ${W} was Wordle #${n(first.num)} on ${longDate(first.date)}. See how rare its letters are, how hard it is to solve, and check any other word, spoiler-free.`
        : `Yes, ${times(uses.length)}: ${W} was ${uses.map(u => `Wordle #${n(u.num)} (${shortDate(u.date)})`).join(' and ')}. See how rare its letters are and check any other word, spoiler-free.`;
    const answerText = uses.length === 1
        ? `Yes. ${W} was the Wordle answer once: ${useText(first)}.`
        : `Yes, ${times(uses.length)}: ${uses.map(useText).join(', then ')}.`;
    const rank = ctx.solverRank[W];
    const validText = rank
        ? `Yes. ${W} is on the list of words Wordle accepts as guesses, like every answer.`
        : `${W} was a Wordle answer, so Wordle accepts it as a guess.`;

    /* letters */
    const letters = W.split('');
    const distinct = [...new Set(letters)];
    const doubles = distinct.filter(c => letters.filter(x => x === c).length > 1);
    const vowels = letters.filter(c => VOWELS.has(c)).length;
    const pat = vowelPattern(W);
    const rarest = distinct.slice().sort((a, b) => ctx.has[a] - ctx.has[b])[0];
    const chips = distinct.map(c => {
        const rare = ctx.letterRank[c] > 13 ? ' yellow' : '';
        return `\n                <div class="letter-chip${rare}"><b>${c}</b><span>in ${pct(ctx.has[c], ctx.N)} of answers</span><span>#${ctx.letterRank[c]} of 26</span></div>`;
    }).join('') + '\n            ';
    const anagramCount = ctx.anagrams[sorted(W)] - 1;
    const anagramWords = anagramCount > 0 && anagramCount <= 3
        ? ctx.A.filter(a => a !== W && sorted(a) === sorted(W)) : [];

    const profile = [
        `<p><strong>${W}</strong> has ${vowels === 1 ? 'one vowel' : `${n(vowels)} vowels`} (pattern ${pat.split('').join('-')}, where V is a vowel and C a consonant)` +
            (doubles.length ? ` and a repeated letter: ${doubles.join(' and ')} appears more than once. Repeated letters are a classic Wordle blind spot.` : ' and no repeated letters.') + '</p>',
        `<p>Its rarest letter is <strong>${rarest}</strong>, found in ${pct(ctx.has[rarest], ctx.N)} of past answers (#${ctx.letterRank[rarest]} of 26 letters). ` +
            `${pct(ctx.firsts[W[0]], ctx.N)} of past answers start with ${W[0]}, ${pct(ctx.lasts[W[4]], ctx.N)} end with ${W[4]}, ` +
            `and ${pct(ctx.patterns[pat], ctx.N)} share its ${pat.split('').join('-')} vowel pattern.</p>`,
        anagramCount === 0
            ? `<p>No other Wordle answer uses exactly the same five letters.</p>`
            : anagramWords.length
                ? `<p>Same letters, different order: ${anagramWords.map(a => wordLink(a, ctx)).join(', ')} ${anagramWords.length === 1 ? 'was' : 'were'} also ${anagramWords.length === 1 ? 'an answer' : 'answers'}.</p>`
                : `<p>${n(anagramCount)} other Wordle answers use exactly the same five letters.</p>`
    ].join('\n            ');

    /* difficulty */
    const op = ctx.opener;
    const fb = ctx.openerPat[W];
    const bucket = ctx.buckets[fb];
    const level = bucket <= ctx.q1 ? 'easier than most' : bucket <= ctx.q2 ? 'about average' : 'harder than most';
    const squares = fb.split('').map(d => SQUARE[d]).join('');
    const greens = fb.split('').filter(d => d === '2').length, yellows = fb.split('').filter(d => d === '1').length;
    const difficulty = [
        `<p>Open with <strong>${op}</strong>, the first suggestion of our <a href="/solver/">Wordle Helper</a>, and ${W} answers ` +
            `<span class="squares" aria-label="${greens} green, ${yellows} yellow">${squares}</span>. ` +
            (bucket === 1
                ? `No other past answer gives that exact pattern, so after one guess ${W} is the only past answer left.`
                : `${n(bucket - 1)} other past ${bucket - 1 === 1 ? 'answer gives' : 'answers give'} the same pattern, so ${n(bucket)} past answers would still fit.`) +
            ` That makes ${W} <strong>${level}</strong> to pin down after the Helper's opener.</p>`,
        rank
            ? `<p>Out of ${n(ctx.solverTotal)} words Wordle accepts, the Helper's answer model ranks ${W} <strong>#${n(rank)}</strong> for how likely it looks as an answer (top ${Math.max(1, Math.ceil(100 * rank / ctx.solverTotal))}%).</p>`
            : ''
    ].filter(Boolean).join('\n            ');

    /* repeats */
    const rs = ctx.rs;
    // share of puzzles that were repeats, to the nearest 5% so the sentence
    // (and every page with it) doesn't flip back and forth day to day
    const repeatShare = rs.pct ? `about ${Math.max(5, Math.round(rs.pct / 5) * 5)}%` : 'a growing share';
    const repeatText = uses.length > 1
        ? `<p>${W} is one of the answers Wordle has brought back: first ${shortDate(first.date)} (#${n(first.num)}), again ${uses.slice(1).map(u => `${shortDate(u.date)} (#${n(u.num)})`).join(', ')}. ` +
          `Since February 2026 Wordle has reused a past answer in ${repeatShare} of puzzles. <a href="/repeats/">See every repeated Wordle answer</a>.</p>`
        : `<p>${W} has been the answer once so far. Wordle never reused an answer until February 2026; since then it has repeated a past answer in ${repeatShare} of puzzles, mostly words from 2021, so ${W} ` +
          (first.date.getUTCFullYear() <= 2021 ? `(first played in ${first.date.getUTCFullYear()}) is the kind of word that could come back. ` : `could come back one day. `) +
          `<a href="/repeats/">See every repeated Wordle answer</a>.</p>`;

    const related = relatedOf(W, ctx);
    const relatedHtml = related.length
        ? `<p>Past answers one letter away from ${W}: ${related.map(a => wordLink(a, ctx)).join(', ')}.</p>`
        : `<p>No other past answer is just one letter away from ${W}.</p>`;

    const validNote = `${W} is also on Wordle's list of accepted guesses.`;

    return { W, slug, url, title, h1, desc, answerText, validText, validNote, uses, chips, profile, difficulty, repeatText, relatedHtml, first, last };
}

function jsonLd(p) {
    const faq = {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: [
            [`Has ${p.W} been a Wordle answer?`, p.answerText],
            [`Is ${p.W} a valid Wordle guess?`, p.validText]
        ].map(([name, text]) => ({ '@type': 'Question', name, acceptedAnswer: { '@type': 'Answer', text } }))
    };
    const crumbs = {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Wordlelist', item: `${SITE}/` },
            { '@type': 'ListItem', position: 2, name: 'Word checks', item: `${SITE}/words/` },
            { '@type': 'ListItem', position: 3, name: p.W, item: p.url }
        ]
    };
    const block = o => '    <script type="application/ld+json">\n' +
        JSON.stringify(o, null, 4).split('\n').map(l => '    ' + l).join('\n') + '\n    </script>';
    return block(faq) + '\n' + block(crumbs);
}

/* ── shared page chrome (matches the other subpages) ── */
const ANALYTICS = `<!-- Cloudflare Web Analytics --><script defer src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='{"token": "46707338e53242e685de97acc0026ce1"}'></script><!-- End Cloudflare Web Analytics -->
<!-- GA4 (deferred) -->
<script>
window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}
gtag('js',new Date());gtag('config','G-6ZLZS6VNDN',{allow_google_signals:false,allow_ad_personalization_signals:false});
(function(){var d=0,ev=['scroll','touchstart','keydown','pointerdown'];function go(){if(d)return;d=1;ev.forEach(function(e){removeEventListener(e,go)});var s=document.createElement('script');s.async=true;s.src='https://www.googletagmanager.com/gtag/js?id=G-6ZLZS6VNDN';document.head.appendChild(s);}
ev.forEach(function(e){addEventListener(e,go,{once:true,passive:true})});
function idle(){'requestIdleCallback' in window?requestIdleCallback(go,{timeout:3000}):setTimeout(go,2500);}
document.readyState==='complete'?idle():addEventListener('load',idle);})();
</script>
<!-- End GA4 -->`;

const STYLE = `
        * { margin: 0; padding: 0; box-sizing: border-box; }
        html { overflow-x: clip; max-width: 100%; }
        body {
            overflow-x: hidden; max-width: 100%; position: relative;
            background-color: #121213; color: #d7dadc;
            font-family: 'Segoe UI', system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
            min-height: 100vh; padding: 1.25rem 1.5rem 1.5rem; overscroll-behavior-x: none;
        }
        .container { width: 100%; max-width: 720px; margin: 0 auto; overflow-x: hidden; }
        header { text-align: center; margin-bottom: 1.6rem; padding-bottom: 1.3rem; border-bottom: 1px solid #3a3a3c; }
        .logo { display: inline-block; font-weight: 800; letter-spacing: 0.22em; font-size: clamp(1.6rem, 5vw, 2.1rem); padding-left: 0.22em; text-decoration: none; line-height: 1.2; }
        .c-green  { color: #538d4e; }
        .c-yellow { color: #c9b458; }
        .c-light  { color: #d7dadc; }
        .crumbs { margin-top: 0.6rem; color: #818384; font-size: 0.8rem; letter-spacing: 0.04em; }
        .crumbs a { color: #818384; }
        .crumbs a:hover { color: #d7dadc; }
        h1 { font-size: clamp(1.35rem, 4.2vw, 1.8rem); font-weight: 800; letter-spacing: 0.02em; line-height: 1.3; text-align: center; margin-bottom: 1rem; }
        .answer {
            background: #1a1a1b; border: 1px solid #538d4e; border-radius: 12px;
            padding: 1.1rem 1.5rem 1rem; margin: 0 auto 2rem; text-align: center;
            box-shadow: 0 0 14px rgba(83, 141, 78, 0.25);
        }
        .answer .yes { display: block; color: #538d4e; font-size: 1.6rem; font-weight: 800; letter-spacing: 0.08em; margin-bottom: 0.3rem; }
        .answer p { font-size: 1.02rem; line-height: 1.55; }
        .answer .sub { color: #818384; font-size: 0.85rem; margin-top: 0.4rem; }
        .answer .lead { margin-bottom: 0.5rem; }
        .answer .use { line-height: 1.35; margin: 0.35rem 0; }
        .answer .use b { display: block; color: #d7dadc; font-size: 1.15rem; }
        .answer .use span { color: #a5a7a9; font-size: 0.95rem; }
        .answer .ago { color: #a5a7a9; font-size: 0.9rem; margin-top: 0.3rem; }
        .answer .ago:empty { display: none; }
        section { margin-bottom: 2rem; }
        h2 { color: #d7dadc; font-size: 1.15rem; font-weight: 700; letter-spacing: 0.04em; margin-bottom: 0.7rem; }
        section > p { color: #818384; font-size: 0.9rem; line-height: 1.7; margin-bottom: 0.7rem; }
        section > p strong { color: #d7dadc; }
        section a, .back a { color: #538d4e; }
        section a:hover, .back a:hover { color: #d7dadc; }
        .word-inline { font-weight: 700; letter-spacing: 0.1em; color: #d7dadc; }
        a.word-inline { color: #538d4e; }
        .squares { letter-spacing: 0.05em; white-space: nowrap; }
        .letter-strip { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.4rem; margin: 0.4rem 0 0.9rem; }
        @media (min-width: 560px) { .letter-strip { grid-template-columns: repeat(5, minmax(0, 1fr)); } }
        .letter-chip { background: #1a1a1b; border: 1px solid #3a3a3c; border-radius: 8px; padding: 0.4rem 0.3rem; text-align: center; min-width: 0; }
        .letter-chip b { display: block; color: #538d4e; font-size: 1.05rem; font-weight: 800; }
        .letter-chip.yellow b { color: #c9b458; }
        .letter-chip span { display: block; color: #818384; font-size: 0.72rem; }
        .check { display: flex; gap: 0.5rem; max-width: 340px; }
        .check input {
            flex: 1; min-width: 0; padding: 0.6rem 0.9rem; border: 2px solid #3a3a3c; border-radius: 10px;
            background: #1a1a1b; color: #fff; font-size: 0.95rem; letter-spacing: 0.1em; text-transform: uppercase; outline: none;
        }
        .check input:focus { border-color: #538d4e; }
        .check button {
            padding: 0.6rem 1rem; border: 1px solid #538d4e; border-radius: 10px; background: #538d4e;
            color: #fff; font-weight: 700; font-size: 0.9rem; cursor: pointer;
        }
        .check-result { color: #d7dadc; font-size: 0.92rem; margin-top: 0.7rem; min-height: 1.4em; }
        .back { text-align: center; font-size: 0.95rem; margin: 2.2rem 0 0.5rem; }
        footer {
            text-align: center; margin-top: 2rem; padding-top: 1.2rem; border-top: 1px solid #3a3a3c;
            color: #818384; font-size: 0.78rem; letter-spacing: 0.06em;
        }
        footer a { color: #818384; }
        footer a:hover { color: #d7dadc; }`;

/* Temporary house ad: the homepage's HOUSE-AD block, copied verbatim (none there = none here). */
const HOUSE_AD = ((() => { try { return fs.readFileSync(path.join(__dirname, 'index.html'), 'utf-8'); } catch (_) { return ''; } })()
    .match(/<!-- HOUSE-AD:START[\s\S]*?<!-- HOUSE-AD:END -->\n/) || [''])[0];
const LOGO = '<a class="logo" href="/" aria-label="Wordlelist home"><span class="c-green">W</span><span class="c-yellow">O</span><span class="c-light">R</span><span class="c-green">D</span><span class="c-yellow">L</span><span class="c-light">E</span></a>';
const FOOTER = `<footer><a href="/">all past answers</a> · <a href="/hint/">today's hint</a> · <a href="/solver/">helper</a> · <a href="/best-starting-words/">best starting words</a> · <a href="/stats/">stats</a> · <a href="/repeats/">repeat answers</a> · wordlelist.com</footer>`;

/* Client-side checker: any word against played-dates.json, with the same
   2-day gate (visitor's local date), one result line, never a list. "No" is
   stated "as of" the newest gated puzzle, so it stays true for a word that
   was the answer more recently. */
const CHECKER_JS = `
    (function () {
        var form = document.getElementById('check'), input = document.getElementById('check-word'), out = document.getElementById('check-result');
        var ago = document.getElementById('ago');
        function localDay() { var d = new Date(); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); }
        function parse(s) { var m = s.split('/'); return Date.UTC(2000 + +m[2], +m[0] - 1, +m[1]); }
        function show(s) { return new Date(parse(s)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }); }
        if (ago) {
            var days = Math.round((localDay() - +ago.getAttribute('data-date')) / 864e5);
            if (days > 1) ago.textContent = (days > 730 ? (days / 365.25).toFixed(1) + ' years' : days.toLocaleString('en-US') + ' days') + ' ago';
        }
        var data = null, pages = null;
        function load() {
            if (data) return Promise.resolve();
            return Promise.all([
                fetch('/played-dates.json').then(function (r) { return r.json(); }),
                fetch('/words/pages.json').then(function (r) { return r.json(); }).catch(function () { return []; })
            ]).then(function (res) { data = res[0]; pages = res[1]; });
        }
        form.addEventListener('submit', function (e) {
            e.preventDefault();
            var w = input.value.trim().toUpperCase();
            if (!/^[A-Z]{5}$/.test(w)) { out.textContent = 'Type a five-letter word.'; return; }
            out.textContent = 'Checking…';
            load().then(function () {
                var gate = localDay() - 2 * 864e5, latest = null;
                Object.keys(data).forEach(function (k) {
                    data[k].forEach(function (u) { var t = parse(u[1]); if (t <= gate && (!latest || u[0] > latest[0])) latest = [u[0], u[1]]; });
                });
                var uses = (data[w] || []).filter(function (u) { return parse(u[1]) <= gate; });
                out.innerHTML = '';
                if (uses.length) {
                    var list = uses.slice().reverse().map(function (u) { return '#' + u[0].toLocaleString('en-US') + ' (' + show(u[1]) + ')'; });
                    out.textContent = 'Yes — ' + w + ' was Wordle ' + list.join(' and ') + '. ';
                    if (pages.indexOf(w.toLowerCase()) !== -1) {
                        var a = document.createElement('a'); a.href = '/words/' + w.toLowerCase() + '/'; a.textContent = 'Details →';
                        out.appendChild(a);
                    }
                } else {
                    out.textContent = 'No, ' + w + ' has not been a Wordle answer' + (latest ? ' (as of #' + latest[0].toLocaleString('en-US') + ', ' + show(latest[1]) + ').' : '.');
                }
            }).catch(function () { out.textContent = 'Could not load the answer data. Please try again.'; });
        });
    })();`;

function renderPage(p, ctx) {
    const robots = ctx.noindex ? 'noindex, follow' : 'index, follow';
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${esc(p.title)}</title>

    <!-- Generated by build_word_pages.js. Do not edit by hand. -->
    <!--lastmod:${'{{LASTMOD}}'}-->
    <meta name="description" content="${esc(p.desc)}">
    <link rel="icon" href="/favicon.ico" sizes="any">
    <link rel="icon" type="image/svg+xml" href="/favicon.svg">
    <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
    <meta name="robots" content="${robots}">
    <link rel="canonical" href="${p.url}">

    <meta property="og:title" content="${esc(p.title)}">
    <meta property="og:description" content="${esc(p.desc)}">
    <meta property="og:image" content="${SITE}/og-image.png">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="630">
    <meta property="og:url" content="${p.url}">
    <meta property="og:type" content="article">
    <meta property="og:site_name" content="Wordlelist">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${esc(p.title)}">
    <meta name="twitter:description" content="${esc(p.desc)}">
    <meta name="twitter:image" content="${SITE}/og-image.png">

${jsonLd(p)}

    <style>${STYLE}
    </style>
</head>
<body>
${HOUSE_AD}    <div class="container">
        <header>
            ${LOGO}
            <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Wordlelist</a> › <a href="/words/">Word checks</a> › ${p.W}</nav>
        </header>

        <h1>${esc(p.h1)}</h1>
        <div class="answer">
            <span class="yes">YES</span>
            <p class="lead">${p.W} was the Wordle answer ${p.uses.length === 1 ? 'once' : esc(times(p.uses.length))}</p>
            ${p.uses.map(u => `<p class="use"><b>Wordle #${n(u.num)}</b><span>${longDate(u.date)}</span></p>`).join('\n            ')}
            <p class="ago" id="ago" data-date="${p.last.date.getTime()}"></p>
            <p class="sub">${esc(p.validNote)}</p>
        </div>

        <section>
            <h2>${p.W}'s letters</h2>
            <div class="letter-strip">${p.chips}</div>
            ${p.profile}
        </section>

        <section>
            <h2>How hard is ${p.W}?</h2>
            ${p.difficulty}
        </section>

        <section>
            <h2>${p.uses.length > 1 ? `${p.W} as a repeat` : `Could ${p.W} come back?`}</h2>
            ${p.repeatText}
        </section>

        <section>
            <h2>Similar answers</h2>
            ${p.relatedHtml}
        </section>

        <section>
            <h2>Check another word</h2>
            <form class="check" id="check" autocomplete="off">
                <input id="check-word" name="word" maxlength="5" spellcheck="false" placeholder="5 letters" aria-label="Word to check">
                <button type="submit">Check</button>
            </form>
            <p class="check-result" id="check-result" aria-live="polite"></p>
        </section>

        <p class="back">Browse the <a href="/">full list of past Wordle answers</a>, spoiler-free.</p>

        ${FOOTER}
    </div>
    <script>${CHECKER_JS}
    </script>
${ANALYTICS}
</body>
</html>
`;
}

/* /words/ hub: a crawl path to every page, grouped by first letter. noindex so
   it never competes with / as a list page; follow so its links still count. */
function renderHub(ctx) {
    const groups = {};
    [...ctx.pageSet].sort().forEach(w => { (groups[w[0]] = groups[w[0]] || []).push(w); });
    const body = Object.keys(groups).sort().map(c =>
        `        <section>\n            <h2>${c}</h2>\n            <p>${groups[c].map(w => `<a class="word-inline" href="/words/${w.toLowerCase()}/">${w}</a>`).join(' · ')}</p>\n        </section>`).join('\n');
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Has It Been a Wordle Answer? Word Checks</title>
    <!-- Generated by build_word_pages.js. Do not edit by hand. -->
    <meta name="description" content="Check whether a word has been a Wordle answer: puzzle number, date and letter facts for each word, spoiler-free.">
    <link rel="icon" href="/favicon.ico" sizes="any">
    <link rel="icon" type="image/svg+xml" href="/favicon.svg">
    <meta name="robots" content="noindex, follow">
    <link rel="canonical" href="${SITE}/words/">
    <style>${STYLE}
    </style>
</head>
<body>
${HOUSE_AD}    <div class="container">
        <header>
            ${LOGO}
            <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Wordlelist</a> › Word checks</nav>
        </header>
        <h1>Has it been a Wordle answer?</h1>
        <p class="back" style="margin-top:0">Each page answers yes or no with the puzzle number and date. For everything at once, see the <a href="/">full list of past Wordle answers</a>.</p>
${body}
        ${FOOTER}
    </div>
${ANALYTICS}
</body>
</html>
`;
}

/* ── build ── */
const LASTMOD_RE = /<!--lastmod:([^>]*)-->/;
const withLastmod = (html, d) => html.replace('<!--lastmod:{{LASTMOD}}-->', `<!--lastmod:${d}-->`);

function writeIfChanged(file, html, today) {
    let old = null;
    try { old = fs.readFileSync(file, 'utf-8'); } catch (_) { }
    if (old !== null) {
        const oldDate = (old.match(LASTMOD_RE) || [])[1];
        if (oldDate && withLastmod(html, oldDate) === old) return false;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, withLastmod(html, today));
    return true;
}

/* opts: { dir, now, opener, dryRun } — tests pass a fixture dir and clock */
function build(opts = {}) {
    const dir = opts.dir || __dirname;
    const now = opts.now || new Date();
    const data = readData(dir, now);
    const ctx = context(data, opts.opener || readOpener(dir));
    const today = isoDate(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())));
    const root = path.join(dir, 'words');
    const pages = [];
    let changed = 0;

    for (const W of [...ctx.pageSet].sort()) {
        const p = pageData(W, ctx);
        guard(p);
        const html = renderPage(p, ctx);
        pages.push({ slug: p.slug, title: p.title, html });
        if (!opts.dryRun && writeIfChanged(path.join(root, p.slug, 'index.html'), html, today)) changed++;
    }

    let removed = 0;
    if (!opts.dryRun) {
        // pages for words no longer selected (e.g. pilot list edited)
        const keep = new Set(pages.map(p => p.slug));
        if (fs.existsSync(root)) for (const d of fs.readdirSync(root)) {
            const f = path.join(root, d, 'index.html');
            if (/^[a-z]{5}$/.test(d) && !keep.has(d) && fs.existsSync(f)) {
                fs.rmSync(path.join(root, d), { recursive: true }); removed++;
            }
        }
        writeIfChanged(path.join(root, 'index.html'), renderHub(ctx).replace('<!-- Generated', '<!--lastmod:{{LASTMOD}}-->\n    <!-- Generated'), today);
        const list = JSON.stringify(pages.map(p => p.slug));
        const listFile = path.join(root, 'pages.json');
        if (!fs.existsSync(listFile) || fs.readFileSync(listFile, 'utf-8') !== list) fs.writeFileSync(listFile, list);
    }
    return {
        pages: pages.length, changed, removed, through: ctx.latest ? ctx.latest.num : null,
        gate: isoDate(data.gate), noindex: ctx.noindex, list: pages
    };
}

/* sitemap entries for the built pages (none while noindex is on) */
function sitemapEntries(dir = __dirname) {
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'word-pages-pilot.json'), 'utf-8'));
    if (config.noindex) return [];
    const root = path.join(dir, 'words');
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root).filter(d => /^[a-z]{5}$/.test(d)).sort().map(d => {
        const f = path.join(root, d, 'index.html');
        if (!fs.existsSync(f)) return null;
        const html = fs.readFileSync(f, 'utf-8');
        return { loc: `${SITE}/words/${d}/`, lastmod: (html.match(LASTMOD_RE) || [])[1] };
    }).filter(Boolean);
}

/* add word-page <url> entries to a sitemap string (replacing any old ones) */
function addToSitemap(xml, dir = __dirname) {
    xml = xml.replace(/\n  <url>\n    <loc>https:\/\/wordlelist\.com\/words\/[\s\S]*?<\/url>/g, '');
    const entries = sitemapEntries(dir).map(e =>
        `  <url>\n    <loc>${e.loc}</loc>\n${e.lastmod ? `    <lastmod>${e.lastmod}</lastmod>\n` : ''}    <changefreq>monthly</changefreq>\n    <priority>0.5</priority>\n  </url>\n`).join('');
    return xml.replace('</urlset>', entries + '</urlset>');
}

if (require.main === module) {
    const t = Date.now();
    const r = build();
    const sm = path.join(__dirname, 'sitemap.xml');
    fs.writeFileSync(sm, addToSitemap(fs.readFileSync(sm, 'utf-8')));
    console.log(`Word pages: ${r.pages} built (${r.changed} changed, ${r.removed} removed), history gated at ${r.gate} through #${r.through}` +
        `${r.noindex ? ', noindex ON' : ''}, ${Date.now() - t} ms`);
}

module.exports = { build, addToSitemap, sitemapEntries, guard, gateDate, makeTitle, BANNED };
