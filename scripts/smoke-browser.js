#!/usr/bin/env node
/* =========================================================================
   Browser smoke test
   -------------------------------------------------------------------------
       node scripts/smoke-browser.js                # report, exit 1 on any error
       node scripts/smoke-browser.js --shots DIR    # also save screenshots
       node scripts/smoke-browser.js --all-tools    # every activity, both editions
       node scripts/smoke-browser.js --simplified-clicks  # click through every
                                                    # Simplified activity (below)

   Serves the repository over HTTP, opens a set of representative pages in
   headless Chromium at a desktop and a phone viewport, and fails if any page
   produces a console error, an uncaught exception, a failed request or
   horizontal page scrolling.

   The repository is served under the same sub-path GitHub Pages uses,
   `/open-psychology-interactives/`, by serving a temporary directory that
   holds a symbolic link of that name to the repository. That is what makes
   the test meaningful: a relative path one `../` short works from disk and
   from a root-served server, and breaks only under the sub-path (see
   docs/lessons.md, L-005). It also lets 404.html, the one page with
   root-absolute paths, load its assets. Where a symbolic link cannot be
   created the test falls back to serving the root and says so.

   This is a DEVELOPMENT check, not part of the site. The site ships no
   dependencies and this file changes nothing about that: it needs Playwright
   only when it runs, finds it through NODE_PATH or a global install, and
   prints "SKIPPED:" and exits 0 when Playwright is not available so that
   scripts/check-all.py can report the gate as skipped rather than broken.
   Nothing here is loaded by any page.

   The server is Python's http.server, because Python 3 is the one tool the
   repository already requires for its scripts.
   ========================================================================= */

'use strict';

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');

const REPO = path.resolve(__dirname, '..');
const BASE_PATH = 'open-psychology-interactives';
const VIEWPORTS = [['desktop', 1280, 900], ['phone', 360, 780]];
const GOTO_TIMEOUT_MS = 30000;
const SETTLE_MS = 300;

/** The pages that between them exercise every kind of page the site has. */
const REPRESENTATIVE = [
  ['home', 'index.html'],
  ['404-page', '404.html'],
  ['module-research-methods', 'modules/research-methods/index.html'],
  ['module-personality', 'modules/personality-individual-differences/index.html'],
  ['tool-rm-08', 'modules/research-methods/tools/08-sampling-distribution-pvalue-simulator/index.html'],
  ['tool-cog-06', 'modules/cognitive/tools/06-stroop-interference-lab/index.html'],
  ['tool-neuro-01', 'modules/neuropsychology/tools/01-double-dissociation-detective/index.html'],
  ['tool-pid-12', 'modules/personality-individual-differences/tools/12-alpha-trap/index.html'],
  ['tool-soc-08', 'modules/social-critical-psychology/tools/08-minimal-group-positive-distinctiveness/index.html'],
  ['simplified-home', 'simplified/index.html'],
  ['simplified-module-cognitive', 'simplified/modules/cognitive/index.html'],
  ['simplified-rm-08', 'simplified/modules/research-methods/tools/08-sampling-distribution-pvalue-simulator/index.html'],
  ['simplified-soc-08', 'simplified/modules/social-critical-psychology/tools/08-minimal-group-positive-distinctiveness/index.html'],
  ['library', 'library/index.html'],
  ['library-search', 'library/index.html?q=p-value&module=research-methods'],
  ['activity-page', 'library/activity.html?edition=original&module=research-methods&tool=08-sampling-distribution-pvalue-simulator'],
  ['activity-page-simplified', 'library/activity.html?edition=simplified&module=cognitive&tool=06-stroop-interference-lab'],
  ['lesson-builder', 'lessons/build.html'],
  ['lesson-player-curated', 'lessons/index.html?lesson=what-a-p-value-is-not'],
  ['lesson-player-empty', 'lessons/index.html'],
  // Embed mode: the same pages with ?embed=1 must lose their site chrome.
  ['embed-tool-rm-08', 'modules/research-methods/tools/08-sampling-distribution-pvalue-simulator/index.html?embed=1', 'embed'],
  ['embed-simplified-rm-08', 'simplified/modules/research-methods/tools/08-sampling-distribution-pvalue-simulator/index.html?embed=1', 'embed'],
];

/** Selectors that must not be visible on a page loaded in embed mode. */
const CHROME_SELECTORS = [
  '.site-header', '.breadcrumbs', '.site-footer', '[data-activity-utilities]',
  '.edition-chrome', '.activity-nav-wrap',
];

/* ------------------------------------------------------------------ setup */

function loadPlaywright() {
  const candidates = [
    null,
    process.env.NODE_PATH,
    '/opt/node22/lib/node_modules',
    '/usr/local/lib/node_modules',
    '/usr/lib/node_modules',
  ];
  for (const dir of candidates) {
    try {
      return require(dir ? path.join(dir, 'playwright') : 'playwright');
    } catch {
      // try the next location
    }
  }
  return null;
}

function allToolPages() {
  const pages = [];
  for (const edition of ['modules', 'simplified/modules']) {
    for (const mod of fs.readdirSync(path.join(REPO, edition))) {
      const toolsDir = path.join(REPO, edition, mod, 'tools');
      if (!fs.existsSync(toolsDir)) continue;
      for (const slug of fs.readdirSync(toolsDir)) {
        const page = path.join(toolsDir, slug, 'index.html');
        if (!fs.existsSync(page)) continue;
        const prefix = edition === 'modules' ? 'full' : 'simp';
        pages.push([`${prefix}-${mod}-${slug}`, path.relative(REPO, page).split(path.sep).join('/')]);
      }
    }
  }
  return pages;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

/** A temporary directory containing `<BASE_PATH> -> REPO`, or null. */
function makeSubPathRoot() {
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opi-smoke-'));
    fs.symlinkSync(REPO, path.join(dir, BASE_PATH), 'dir');
    return dir;
  } catch {
    return null;
  }
}

async function waitForServer(url, attempts = 40) {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('local server did not start');
}

function startServer(port, root) {
  return spawn(process.env.PYTHON || 'python3',
    ['-m', 'http.server', String(port), '--bind', '127.0.0.1'],
    { cwd: root, stdio: 'ignore' });
}

/* --------------------------------------------------------------- one page */

function collectProblems(page) {
  const problems = [];
  page.on('console', m => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
  page.on('pageerror', e => problems.push('exception: ' + e.message));
  page.on('requestfailed', r => problems.push('request failed: ' + r.url()));
  page.on('response', r => { if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
  return problems;
}

async function inspect(page, url) {
  const response = await page.goto(url, { waitUntil: 'networkidle', timeout: GOTO_TIMEOUT_MS });
  await page.waitForTimeout(SETTLE_MS);
  const h1 = (await page.locator('h1').first().textContent().catch(() => '')) || '';
  const hscroll = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  const visibleChrome = await page.evaluate((selectors) => selectors.filter((sel) =>
    Array.from(document.querySelectorAll(sel)).some((el) => el.getClientRects().length > 0)),
  CHROME_SELECTORS);
  const mainVisible = await page.evaluate(() => {
    const main = document.querySelector('main');
    return Boolean(main && main.getClientRects().length > 0);
  });
  return { status: response ? response.status() : 0, h1: h1.trim(), hscroll, visibleChrome, mainVisible };
}

async function checkPage(browser, url, name, vp, shotsDir, mode) {
  const [label, width, height] = vp;
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  const problems = collectProblems(page);
  const found = await inspect(page, url);
  if (found.status !== 200) problems.push(`status ${found.status}`);
  if (!found.h1) problems.push('no <h1>');
  if (found.hscroll) problems.push('horizontal page scroll');
  if (!found.mainVisible) problems.push('<main> not visible');
  if (mode === 'embed' && found.visibleChrome.length) {
    problems.push('chrome visible in embed mode: ' + found.visibleChrome.join(', '));
  }
  if (shotsDir) await page.screenshot({ path: path.join(shotsDir, `${name}-${label}.png`) });
  await context.close();

  console.log(`${(problems.length ? 'FAIL' : 'ok').padEnd(4)} ${name}/${label}  "${found.h1.slice(0, 50)}"`);
  for (const p of problems) console.log('       ' + p.slice(0, 220));
  return problems.length === 0;
}

/* ------------------------------------------- Simplified click-through */
/* --simplified-clicks: on every Simplified activity, click each primary
   action button (main button.btn-primary) once, in page order, whenever it is
   visible and enabled, until none is left. Skips the spoiler (#demonstrator:
   "See the whole design first") and never follows a link. After each click,
   at least one element other than the button itself must change and be
   visible (more than 1px each way and not display:none, so screen-reader-only
   text does not count). Report only: it fixes nothing. */

const CLICK_WINDOW_MS = 800;
const MAX_CLICKS = 25;
const SPOILER = '#demonstrator';

/** In the page: the next unclicked, visible, enabled primary button's index, or -1. */
function nextPrimary(spoiler) {
  window.__smokeClicked = window.__smokeClicked || new Set();
  const all = Array.from(document.querySelectorAll('main button.btn-primary'));
  // aria-disabled="true" is how the activities hold a button until a
  // prediction is made; Playwright, like a learner, cannot use it either.
  return all.findIndex((b, i) => !window.__smokeClicked.has(i) && !b.disabled
    && b.getAttribute('aria-disabled') !== 'true'
    && !b.matches(spoiler) && b.getClientRects().length > 0);
}

/** In the page: start recording every DOM change. */
function watchChanges() {
  window.__smokeMutations = [];
  window.__smokeObserver = new MutationObserver((list) => window.__smokeMutations.push(...list));
  window.__smokeObserver.observe(document.body,
    { subtree: true, childList: true, attributes: true, characterData: true });
}

/** In the page: stop recording; did any changed element end up visible? */
function changedAndVisible(index) {
  window.__smokeObserver.disconnect();
  const button = document.querySelectorAll('main button.btn-primary')[index];
  const visible = (el) => {
    if (!el || !el.isConnected || (button && button.contains(el))) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && getComputedStyle(el).display !== 'none'
      && getComputedStyle(el).visibility !== 'hidden';
  };
  return window.__smokeMutations.some((m) => {
    const nodes = [m.target, ...m.addedNodes];
    return nodes.some((n) => visible(n.nodeType === 1 ? n : n.parentElement));
  });
}

async function clickThrough(browser, base, name, rel) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectProblems(page);
  page.on('dialog', (d) => d.dismiss());
  const result = { name, clicked: [], noChange: [], errors, left: null };
  await page.goto(base + rel, { waitUntil: 'networkidle', timeout: GOTO_TIMEOUT_MS });
  await page.waitForTimeout(SETTLE_MS);
  const start = page.url();
  for (let n = 0; n < MAX_CLICKS; n++) {
    const index = await page.evaluate(nextPrimary, SPOILER);
    if (index < 0) break;
    const button = page.locator('main button.btn-primary').nth(index);
    const label = ((await button.textContent()) || '').trim().replace(/\s+/g, ' ');
    await page.evaluate((i) => window.__smokeClicked.add(i), index);
    await page.evaluate(watchChanges);
    await button.click({ timeout: 3000 }).catch((e) => errors.push(`click "${label}": ${e.message.split('\n')[0]}`));
    await page.waitForTimeout(CLICK_WINDOW_MS);
    if (page.url() !== start) { result.left = label; break; }
    result.clicked.push(label);
    if (!(await page.evaluate(changedAndVisible, index))) result.noChange.push(label);
  }
  await context.close();
  return result;
}

async function runClicks(playwright, base, pages) {
  const browser = await playwright.chromium.launch();
  const results = [];
  try {
    for (const [name, rel] of pages) results.push(await clickThrough(browser, base, name, rel));
  } finally {
    await browser.close();
  }
  console.log('activity | buttons clicked | console errors | clicks with no visible change');
  console.log('--- | --- | --- | ---');
  for (const r of results) {
    const extra = r.left ? `; left the page after "${r.left}"` : '';
    console.log(`${r.name.replace(/^simp-/, '')} | ${r.clicked.length} | ${r.errors.length ? r.errors.join('; ').slice(0, 300) : 0} | `
      + `${r.noChange.length ? r.noChange.map((l) => `"${l}"`).join(', ') : 'none'}${extra}`);
  }
  const bad = results.filter((r) => r.errors.length || r.noChange.length || r.left);
  const clicks = results.reduce((t, r) => t + r.clicked.length, 0);
  console.log(`\n${results.length} activities, ${clicks} clicks, ${bad.length} with problems.`);
  return bad.length;
}

/* ------------------------------------------------------------------- main */

function parseArgs(argv) {
  const shots = argv.indexOf('--shots');
  const clicks = argv.includes('--simplified-clicks');
  return {
    shotsDir: shots >= 0 ? argv[shots + 1] : null,
    clicks,
    pages: clicks ? allToolPages().filter(([name]) => name.startsWith('simp-'))
      : argv.includes('--all-tools') ? allToolPages() : REPRESENTATIVE,
  };
}

async function runAll(playwright, base, pages, shotsDir) {
  const browser = await playwright.chromium.launch();
  let failures = 0;
  try {
    for (const [name, rel, mode] of pages) {
      for (const vp of VIEWPORTS) {
        if (!(await checkPage(browser, base + rel, name, vp, shotsDir, mode))) failures++;
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`\n${pages.length * VIEWPORTS.length} page loads, ${failures} with problems.`);
  return failures;
}

async function main() {
  const { shotsDir, clicks, pages } = parseArgs(process.argv.slice(2));
  const playwright = loadPlaywright();
  if (!playwright) {
    console.log('SKIPPED: Playwright is not available (install it globally or set NODE_PATH).');
    return 0;
  }
  if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true });

  const subPathRoot = makeSubPathRoot();
  const root = subPathRoot || REPO;
  const port = await freePort();
  const base = `http://127.0.0.1:${port}/` + (subPathRoot ? BASE_PATH + '/' : '');
  console.log(subPathRoot
    ? `serving under /${BASE_PATH}/ (as GitHub Pages does)`
    : 'could not create a symbolic link; serving at the root instead');

  const server = startServer(port, root);
  let failures;
  try {
    await waitForServer(base + 'index.html');
    failures = await (clicks ? runClicks : runAll)(playwright, base, pages, shotsDir);
  } finally {
    server.kill();
    if (subPathRoot) fs.rmSync(subPathRoot, { recursive: true, force: true });
  }
  return failures ? 1 : 0;
}

main().then(code => process.exit(code), err => { console.error(err); process.exit(1); });
