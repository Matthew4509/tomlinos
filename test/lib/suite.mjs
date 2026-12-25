// The frame the browser suites share: steps that count passes and failures, the checks, Chrome, and the closing line.
// tools/run-browser-tests.sh reads that line (the last one with "passed, "), the "  FAIL <step>" lines and the
// "       <reason>" line under each, so their shape must stay exactly as it is here.
// (This file is not a suite itself: the runner only picks up test/browser-*.mjs.)
import { chromium } from 'playwright-core';

/** Chrome on this computer: CHROME_PATH, or where Windows installs it. */
export const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

export const ok = (v, what) => {
  if (!v) throw new Error(what);
};
export const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} (wanted ${JSON.stringify(b)})`);

/**
 * One suite's counts. shots: a folder for a picture of the page at each failed step (none when null). listFailures: the
 * closing line also lists the failed steps' names.
 */
export function suite({ shots = null, listFailures = true } = {}) {
  let passed = 0;
  const failures = [];
  let page = null;
  const shot = async name => shots && page && page.screenshot({ path: `${shots}/${name}.png` });

  async function step(name, fn) {
    try {
      await fn();
      passed++;
      console.log('  ok   ' + name);
    } catch (error) {
      failures.push(name);
      await shot('fail-' + failures.length).catch(() => {});
      console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0].slice(0, 600));
    }
  }

  /** Headless Chrome with one page (the one failed steps take a picture of). Context options as Playwright's. */
  async function launch({ viewport = { width: 1280, height: 800 }, ...options } = {}) {
    const browser = await chromium.launch({ executablePath: CHROME, headless: true });
    const context = await browser.newContext({ viewport, ...options });
    page = await context.newPage();
    return { browser, context, page };
  }

  /** Closes the browser, prints the closing line and ends the process: 1 when a step failed. */
  async function finish(browser) {
    await browser.close();
    console.log(`\n${passed} passed, ${failures.length} failed${listFailures && failures.length ? ':\n  ' + failures.join('\n  ') : ''}`);
    process.exit(failures.length ? 1 : 0);
  }

  return { step, shot, launch, finish, failures };
}
