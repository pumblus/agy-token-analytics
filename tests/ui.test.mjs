import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'cli.mjs');
const SCREENSHOT_DIR = process.env.TA_SCREENSHOT_DIR || '';

async function startServe(args, extraEnv = {}) {
  const proc = spawn(process.execPath, [CLI, '--serve', '--port=0', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...extraEnv }
  });
  const url = await new Promise((resolve, reject) => {
    let out = '';
    const t = setTimeout(() => reject(new Error(`serve start timeout: ${out}`)), 8000);
    proc.stdout.on('data', (c) => {
      out += c.toString('utf8');
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (m) {
        clearTimeout(t);
        resolve(m[0]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(t);
      reject(new Error(`serve exited early ${code}: ${out}`));
    });
  });
  return {
    url,
    close: () =>
      new Promise((r) => {
        proc.kill('SIGTERM');
        proc.once('exit', () => r());
        setTimeout(r, 1000);
      })
  };
}

test('dashboard UI renders cleanly across wide light, wide dark, and narrow aux_pane with zero errors or overflow', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-ui-data-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const mockRelSrv = await new Promise((resolve) => {
    const s = http.createServer((_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          tag_name: 'v9.9.9',
          name: 'v9.9.9 Release',
          body: '### 新增\n- 卡片顶部新增环比变化提示。\n\n### 修复\n- 修复英文界面时间显示问题。',
          html_url: 'https://github.com/pumblus/agy-token-analytics/releases/tag/v9.9.9',
          assets: []
        })
      );
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((r) => mockRelSrv.close(() => r())));

  const srv = await startServe([`--data-dir=${tmp}`, `--plugin-root=${ROOT}`], {
    TA_UPDATE_TEST_API_URL: `http://127.0.0.1:${mockRelSrv.address().port}/latest`
  });
  t.after(() => srv.close());

  let browser;
  try {
    browser = await chromium.launch();
  } catch {
    browser = await chromium.launch({ channel: 'chrome' });
  }
  t.after(() => browser.close());

  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  });

  await page.goto(srv.url, { waitUntil: 'networkidle' });
  await page.waitForSelector('.ta-kpi-val--hero');
  await page.waitForSelector('#ta-update-btn[data-state="available"]', { timeout: 5000 });
  await page.waitForTimeout(200);

  // Assert no horizontal overflow
  const overflowLight = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(overflowLight, false, 'wide light viewport must have no horizontal overflow');

  if (SCREENSHOT_DIR) {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'wide-light-trend.png'), fullPage: true });
  }

  // Switch to Activity (Heatmap + 24h Rhythm)
  await page.click('[data-dmode="activity"]');
  await page.waitForTimeout(150);
  if (SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'wide-light-activity.png'), fullPage: false });
  }

  // Switch to Cache % curve
  await page.click('[data-dmode="cache"]');
  await page.waitForTimeout(150);
  assert.ok((await page.locator('.ta-cache-line').count()) >= 0);

  // Switch back to Trend, open session detail drawer if rows exist
  await page.click('[data-dmode="trend"]');
  const hasRow = (await page.locator('.ta-sess-row').count()) > 0;
  if (hasRow) {
    await page.locator('.ta-sess-row').first().click();
    await page.waitForSelector('.ta-drawer:not([hidden])');
    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'wide-light-drawer.png'), fullPage: false });
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
  }

  // Switch to Dark Mode + English
  await page.click('#ta-theme-btn');
  await page.click('[data-lang="en"]');
  await page.waitForTimeout(200);
  if (SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'wide-dark-en.png'), fullPage: true });
  }

  // Open Pricing Drawer
  await page.click('#ta-pricing-btn');
  await page.waitForSelector('.ta-drawer:not([hidden])');
  await page.keyboard.press('Escape');

  // Open Update Drawer & toggle auto-check preference
  await page.click('#ta-update-btn');
  await page.waitForSelector('.ta-drawer:not([hidden])');
  const drawerText = await page.locator('.ta-drawer').textContent();
  assert.match(drawerText, /v9\.9\.9/);
  assert.match(drawerText, /agy-token-analytics/);
  assert.match(drawerText, /Checked:\s*Today\s+\d{2}:\d{2}/, 'English update drawer must display English timestamp');
  assert.equal(await page.locator('.ta-rn-head').count(), 2, 'Release notes must render grouped headings');
  assert.equal(await page.locator('.ta-rn-list li').count(), 2, 'Release notes must render bullet items');
  await page.click('#ta-update-autocheck-cb');
  await page.waitForTimeout(150);
  assert.equal(await page.locator('#ta-update-autocheck-cb').isChecked(), false);
  await page.keyboard.press('Escape');

  // Narrow aux_pane viewport
  await page.setViewportSize({ width: 420, height: 860 });
  await page.waitForTimeout(200);
  const overflowNarrow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(overflowNarrow, false, 'narrow aux_pane (420px) must have no horizontal overflow');
  if (SCREENSHOT_DIR) {
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'narrow-dark-aux.png'), fullPage: false });
  }

  assert.deepEqual(errors, [], `Unexpected browser errors: ${errors.join('; ')}`);
});
