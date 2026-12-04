#!/usr/bin/env node
/* =========================================================================
   Regression test: SVG displays that are shown and hidden really are
   -------------------------------------------------------------------------
       node scripts/test-svg-visibility.js

   SVG elements have no `hidden` property, so `svg.hidden = false` (or the
   Simplified helper wb.show(), which did exactly that) only set a plain
   JavaScript property and the `hidden` attribute never changed. And in the
   full edition, `:where(.interactive__stage) svg { display: block }`
   outranked the browser's own [hidden] rule, so the attribute alone did not
   hide an SVG either. Found as:

     - Simplified 03 inattentional blindness: blank stage after "Show me the
       display" (the SVG starts hidden and never lost the attribute).
     - Full 03 inattentional blindness: an empty bordered box where the
       display should have been hidden, on load and while counting.
     - Full 09 working memory load lab: the grid and pattern SVGs never hid,
       leaving empty space.

   Checks, in headless Chromium, that each of these SVGs is hidden (computed
   display "none") where the activity hides it and visible (computed display
   not "none", non-zero size) where it shows it.

   Development-only, like the other Playwright checks: prints "SKIPPED:" and
   exits 0 without Playwright, and adds nothing to the site.
   ========================================================================= */

'use strict';

const path = require('path');
const { pathToFileURL } = require('url');

const REPO = path.resolve(__dirname, '..');
const url = (rel) => pathToFileURL(path.join(REPO, rel)).href;

function loadPlaywright() {
  for (const dir of [null, process.env.NODE_PATH, '/opt/node22/lib/node_modules', '/usr/local/lib/node_modules', '/usr/lib/node_modules']) {
    try { return require(dir ? path.join(dir, 'playwright') : 'playwright'); } catch { /* next */ }
  }
  return null;
}

function isShown(selector) {
  const el = document.querySelector(selector);
  const r = el.getBoundingClientRect();
  return getComputedStyle(el).display !== 'none' && r.width > 0 && r.height > 0;
}

/** Record a failure unless `selector` is shown (want true) or hidden (want false). */
async function expect(page, failures, label, selector, want) {
  const shown = await page.evaluate(isShown, selector);
  if (shown !== want) failures.push(`${label}: ${selector} should be ${want ? 'visible' : 'hidden'}`);
}

async function simplifiedInattentionalBlindness(page, f) {
  const L = 'simplified 03 inattentional blindness';
  await page.goto(url('simplified/modules/cognitive/tools/03-inattentional-blindness/index.html'));
  await expect(page, f, L + ', on load', '#display', false);
  await page.click('#start');
  await expect(page, f, L + ', after "Show me the display"', '#display', true);
  await page.fill('#count', '5');
  await page.click('#submit');
  await expect(page, f, L + ', after the count', '#display', false);
}

async function fullInattentionalBlindness(page, f) {
  const L = 'full 03 inattentional blindness';
  await page.goto(url('modules/cognitive/tools/03-inattentional-blindness/index.html'));
  await expect(page, f, L + ', on load', '[data-display]', false);
  await page.click('[data-action="skip-opening"]');
  await page.click('[data-action="start"]');
  await expect(page, f, L + ', while viewing', '[data-display]', true);
  await page.click('[data-action="finished"]');
  await expect(page, f, L + ', while counting', '[data-display]', false);
}

async function fullWorkingMemory(page, f) {
  const L = 'full 09 working memory load lab';
  await page.goto(url('modules/cognitive/tools/09-working-memory-load-lab/index.html'));
  await expect(page, f, L + ', on load', '[data-grid]', false);
  await expect(page, f, L + ', on load', '[data-pattern]', false);
  await page.click('[data-action="skip-opening"]');
  await page.selectOption('#material-select', 'grid');
  await page.selectOption('#secondary-select', 'symmetry');
  await page.click('[data-action="start-practice"]');
  await expect(page, f, L + ', while the grid is studied', '[data-grid]', true);
  await expect(page, f, L + ', while the grid is studied', '[data-pattern]', false);
  // The pattern judgements follow a fixed 2.5 s study period.
  const pattern = await page.waitForFunction(isShown, '[data-pattern]', { timeout: 8000 }).catch(() => null);
  if (!pattern) f.push(L + ', during the secondary task: [data-pattern] should be visible');
  await expect(page, f, L + ', during the secondary task', '[data-grid]', false);
}

async function main() {
  const playwright = loadPlaywright();
  if (!playwright) {
    console.log('SKIPPED: Playwright not available');
    return 0;
  }
  const browser = await playwright.chromium.launch();
  const failures = [];
  try {
    for (const run of [simplifiedInattentionalBlindness, fullInattentionalBlindness, fullWorkingMemory]) {
      const page = await browser.newPage();
      page.on('pageerror', (e) => failures.push(`${run.name}: exception: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error') failures.push(`${run.name}: console: ${m.text()}`); });
      await run(page, failures);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  for (const f of failures) console.log('FAIL ' + f);
  console.log(failures.length ? `${failures.length} failure(s)` : 'ok: 3 activities, every SVG display hidden and shown as intended');
  return failures.length ? 1 : 0;
}

main().then((code) => process.exit(code), (err) => { console.error(err); process.exit(1); });
