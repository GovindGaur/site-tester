// Takes the screenshots in the in-app guide (/guide), from a demo install.
//
//   npm run guide:screenshots            fresh demo data, then every screenshot
//   npm run guide:screenshots -- --reuse keep the last demo database (no crawls)
//
// Run it again whenever the UI changes and every picture in the guide follows.
//
// ---------------- Why a demo install, never yours ----------------
//
// The images land in web/public/guide-shots, which is committed to git and served
// to anyone who can reach the app — public/ is not behind the sign-in. A picture
// of the real dashboard would publish client site names, client comments and
// staff email addresses. So this builds its own world in a temp folder:
//
//   - a brand new database (DB_FILE), with made-up accounts on example.com
//   - its own token files, so your real clickup-token.txt and figma-token.txt are
//     never read — a real ClickUp token here could file a real task
//   - no mail server, no Google key, and the webhook set only after every run and
//     comment is done, so nothing leaves the machine but the crawls themselves
//   - its own API and `next dev` on spare ports, building into web/.next-guide so
//     it never touches the .next folder of a dev server you have running
//
// The crawls go to books.toscrape.com and quotes.toscrape.com — sandbox sites
// published precisely for people to practise crawling on — with a small page
// budget, so a fresh run is a few minutes rather than a real audit's worth.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WEB = path.join(ROOT, 'web');
const WORK = path.join(os.tmpdir(), 'site-tester-guide');
const OUT = path.join(WEB, 'public', 'guide-shots');
const API_PORT = process.env.GUIDE_API_PORT || '3301';
const WEB_PORT = process.env.GUIDE_WEB_PORT || '3305';
const BASE = `http://localhost:${WEB_PORT}`;
const REUSE = process.argv.includes('--reuse') && fs.existsSync(path.join(WORK, 'data.db'));

// Wide enough for the sites table and the site-audit table to fit without a
// horizontal scroll — at 1440 both run off the right edge, and the crop cut the
// Send to ClickUp column clean off.
const VIEWPORT = { width: 1920, height: 1000 };

// Page chrome that is not part of the app: the header is sticky, so a full-page
// capture paints it over whatever sits under the scroll position (in the flow it
// takes the same space, so unsticking it moves nothing), and `next dev` draws its
// own badge in the corner.
const SHOOT_CSS = `
  .shell-main > header { position: static !important; }
  nextjs-portal { display: none !important; }
`;

const ADMIN = { username: 'alex', email: 'alex@example.com', password: 'Guide-demo-2026' };
const USER = { username: 'sam', email: 'sam@example.com', password: 'Guide-demo-2026' };

const log = (...a) => console.log('  ·', ...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- The demo install ---------------- */

// Everything that could point the demo at something real is removed from the
// environment the two servers inherit, then the safe values are set.
function demoEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(SMTP_|GOOGLE_|CLICKUP_|FIGMA_|NOTIFY_|APP_URL|DASHBOARD_URL|PROXY_ORIGIN)/.test(k)) delete env[k];
  }
  return {
    ...env,
    DB_FILE: path.join(WORK, 'data.db'),
    CLICKUP_TOKEN_FILE: path.join(WORK, 'clickup-token.txt'),
    FIGMA_TOKEN_FILE: path.join(WORK, 'figma-token.txt'),
    API_PORT,
    WEB_PORT,
    ...extra,
  };
}

// `next dev` rewrites two tracked files for its build folder: next-env.d.ts
// points at it, and tsconfig.json gains it in `include`. Put back exactly what
// was there, so a screenshot run leaves no diff behind but the pictures.
const TOUCHED_BY_NEXT = ['next-env.d.ts', 'tsconfig.json']
  .map((f) => path.join(WEB, f))
  .filter((f) => fs.existsSync(f))
  .map((f) => [f, fs.readFileSync(f)]);

const children = [];
function start(name, command, args, options) {
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = fs.createWriteStream(path.join(WORK, name + '.log'));
  child.stdout.pipe(out);
  child.stderr.pipe(out);
  children.push(child);
  return child;
}
function stopAll() {
  for (const c of children) {
    if (c.exitCode !== null) continue;
    // `next dev` forks a worker; on Windows only a tree kill takes it down too.
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(c.pid), '/t', '/f']);
    else c.kill('SIGTERM');
  }
  for (const [file, before] of TOUCHED_BY_NEXT) fs.writeFileSync(file, before);
}
process.on('exit', stopAll);
process.on('SIGINT', () => process.exit(130));

async function portFree(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) });
    return false;
  } catch {
    return true;
  }
}

async function until(what, fn, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      if (await fn()) return;
    } catch {
      /* not up yet */
    }
    await wait(1000);
  }
  throw new Error(`Timed out waiting for ${what}. See the logs in ${WORK}`);
}

/* ---------------- Seeding ---------------- */

async function seed(api) {
  const post = async (url, data) => {
    const res = await api.post(url, { data });
    if (!res.ok()) throw new Error(`POST ${url} → ${res.status()} ${await res.text()}`);
    return res.json();
  };
  const get = async (url) => (await api.get(url)).json();

  // A schedule that shows in the table but can never fire while this runs: a
  // weekly slot three days from now.
  const now = new Date();
  const books = await post('/api/sites', {
    url: 'https://books.toscrape.com/',
    name: 'Demo Bookshop',
    mode: 'full',
    // The check switches a mode implies, as the Add site form sends them —
    // checksForMode() in web/components/dashboard/SiteCells.tsx. The API does
    // not derive them itself, and a site added without them crawls with no SEO,
    // accessibility, SSL or external-link checks at all.
    checkExternal: true,
    checkA11y: true,
    checkSeo: true,
    checkSsl: true,
    maxPages: 8,
    schedule: 'weekly',
    scheduleDow: (now.getDay() + 3) % 7,
    scheduleHour: 9,
    notify: 'new',
  });
  const quotes = await post('/api/sites', {
    url: 'https://quotes.toscrape.com/',
    name: 'Demo Quotes',
    mode: 'seo',
    checkExternal: true,
    checkSeo: true,
    maxPages: 5,
    schedule: 'off',
  });
  const landing = await post('/api/sites', {
    url: 'https://example.com/',
    name: 'Demo Landing Page',
    mode: 'page',
    checkExternal: true,
    checkSeo: true,
    checkSsl: true,
    schedule: 'off',
  });
  await api.patch('/api/sites/' + landing.id, { data: { enabled: false } });
  log('sites added');

  await post(`/api/sites/${books.id}/tests`, {
    kind: 'auto',
    title: 'No placeholder text',
    ruleTarget: 'all_pages',
    ruleMode: 'not_contains',
    ruleValue: 'Lorem ipsum',
  });
  await post(`/api/sites/${books.id}/tests`, {
    kind: 'auto',
    title: 'Footer shows the phone number',
    ruleTarget: 'all_pages',
    ruleMode: 'contains',
    ruleValue: '0800 123 4567',
  });
  const manual = await post(`/api/sites/${books.id}/tests`, {
    kind: 'manual',
    title: 'Place a real test order',
    steps: '1. Add any book to the basket\n2. Check out with the test card\n3. Watch for the confirmation email',
    expected: 'Order confirmation page shows, and the email arrives within 5 minutes',
  });
  await post('/api/library', {
    kind: 'auto',
    title: 'No PHP warnings on the page',
    ruleTarget: 'all_pages',
    ruleMode: 'not_contains',
    ruleValue: 'Warning:',
  });
  await post('/api/library', {
    kind: 'manual',
    title: 'Cookie banner wording is approved',
    expected: 'Banner text matches the copy signed off by the client',
  });
  log('test cases added');

  // Two versions of the bookshop, so "What changed" and Trends have something
  // to compare; one of the quotes site for a second row with history.
  const runAndWait = async (ids) => {
    for (const id of ids) await post(`/api/sites/${id}/run`, {});
    await until(
      'the runs to finish',
      async () => {
        const s = await get('/api/runs/state');
        return !s.running && !s.queued.length;
      },
      20 * 60_000
    );
  };
  log('crawling (a few minutes)…');
  await runAndWait([books.id, quotes.id]);
  await runAndWait([books.id]);
  log('runs finished');

  const runs = (await get(`/api/sites/${books.id}/runs`)).runs;
  const latest = runs[0];
  await post(`/api/runs/${latest.id}/checklist`, {
    testCaseId: manual.id,
    status: 'pass',
    note: 'Order #1042 went through; email arrived in 2 minutes.',
  });

  // Filled in so the Settings card and the Send to ClickUp button show their
  // working state. The token is not a real one and nothing here sends a task.
  await post('/api/clickup', {
    clickupToken: 'pk_10000000_DEMODEMODEMODEMODEMODEMODEMODEMO',
    clickupListId: '901200000000',
  });

  const created = await post('/api/reviews', {
    url: 'https://books.toscrape.com/',
    title: 'Homepage sign-off',
    siteId: String(books.id),
  });
  const token = created.review.token;
  const pin = (xPct, yPx, body, label) =>
    post(`/api/review/${token}/comments`, {
      authorName: 'Jordan Client',
      authorEmail: 'jordan@example.com',
      body,
      label,
      xPct,
      yPx,
      device: 'desktop',
      path: '/',
      screenW: 1440,
      screenH: 900,
    });
  const first = await pin(0.2, 90, 'Can the logo be a bit bigger? It gets lost next to the menu.', 'Design');
  await pin(0.62, 420, 'This price should read £51.77 — the sale ended last week.', 'Content');
  await pin(0.45, 760, 'Love these covers. No change needed here.', null);
  await post(`/api/review/${token}/comments`, {
    authorName: 'Priya (Studio)',
    authorEmail: 'priya@example.com',
    body: 'Agreed — we will bump it to 48px in the next build.',
    parentId: first.id ?? first.comment?.id,
  }).catch(() => {});
  log('review and comments added');

  // Last, so no run or comment above can post to it.
  await post('/api/notify/settings', {
    webhookUrl: 'https://hooks.slack.com/services/T00000000/B00000000/DEMODEMODEMODEMO',
  });

  return { booksId: books.id, token };
}

/* ---------------- Screenshots ---------------- */

async function main() {
  for (const p of [API_PORT, WEB_PORT]) {
    if (!(await portFree(p))) throw new Error(`Port ${p} is in use. Set GUIDE_API_PORT / GUIDE_WEB_PORT.`);
  }
  if (!REUSE) fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(WORK, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  log('demo install in', WORK);

  start('api', process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
    cwd: ROOT,
    env: demoEnv(),
  });
  await until('the API', async () => (await fetch(`http://127.0.0.1:${API_PORT}/api/auth/status`)).status < 500, 60_000);

  if (!REUSE) {
    for (const [who, extra] of [
      [ADMIN, ['--superadmin']],
      [USER, []],
    ]) {
      const r = spawnSync(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', 'scripts/reset-password.js', who.username, who.password, '--create', '--email=' + who.email, ...extra],
        { cwd: ROOT, env: demoEnv(), encoding: 'utf8' }
      );
      if (r.status !== 0) throw new Error('Could not create ' + who.username + ':\n' + r.stderr + r.stdout);
    }
  }

  start('web', process.execPath, [path.join(WEB, 'node_modules', 'next', 'dist', 'bin', 'next'), 'dev', '-p', WEB_PORT], {
    cwd: WEB,
    env: demoEnv({ NEXT_DIST_DIR: '.next-guide', API_ORIGIN: `http://127.0.0.1:${API_PORT}` }),
  });
  await until('the web server', async () => (await fetch(`${BASE}/login`)).ok, 180_000);
  log('servers up');

  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ baseURL: BASE, viewport: VIEWPORT, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.goto(BASE + '/login');
    await page.fill('#email', ADMIN.email);
    await page.fill('#password', ADMIN.password);
    await Promise.all([page.waitForURL(/dashboard/, { timeout: 120_000 }), page.click('#submit')]);

    let facts;
    const factsFile = path.join(WORK, 'seed.json');
    if (REUSE && fs.existsSync(factsFile)) facts = JSON.parse(fs.readFileSync(factsFile, 'utf8'));
    else {
      facts = await seed(ctx.request);
      fs.writeFileSync(factsFile, JSON.stringify(facts));
    }

    await shootAll(browser, page, facts);
  } finally {
    await browser.close();
    stopAll();
  }
  if (missed.length) throw new Error(`Could not take: ${missed.join(', ')}. The rest were saved.`);
  log('done →', path.relative(ROOT, OUT));
}

/**
 * Save one picture of `target` (a locator, or several whose boxes are joined),
 * cropped to it with a little margin and capped in height so a long panel
 * stays a readable picture rather than a strip.
 */
const missed = [];

async function shot(page, name, target, options) {
  try {
    await takeShot(page, name, target, options);
  } catch (err) {
    // One screen that has moved should not cost the other twenty. The run
    // still fails at the end, naming every picture it could not take.
    missed.push(name);
    console.error(`  ✗ ${name}: ${String(err.message || err).split('\n')[0]}`);
  }
}

async function takeShot(page, name, target, { pad = 12, maxH = 820 } = {}) {
  const locs = Array.isArray(target) ? target : [target];
  await page.addStyleTag({ content: SHOOT_CSS });
  await locs[0].scrollIntoViewIfNeeded({ timeout: 10_000 });
  await page.waitForTimeout(400);
  const scrollY = await page.evaluate(() => window.scrollY);
  const boxes = [];
  for (const l of locs) {
    const b = await l.boundingBox();
    if (b) boxes.push(b);
  }
  if (!boxes.length) throw new Error('Nothing to photograph for ' + name);
  const x = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
  const y = Math.max(0, Math.min(...boxes.map((b) => b.y)) + scrollY - pad);
  const right = Math.max(...boxes.map((b) => b.x + b.width)) + pad;
  const bottom = Math.max(...boxes.map((b) => b.y + b.height)) + scrollY + pad;
  const pageW = await page.evaluate(() => document.documentElement.scrollWidth);
  const clip = { x, y, width: Math.min(right, pageW) - x, height: Math.min(bottom - y, maxH) };
  const png = await page.screenshot({ clip, fullPage: true, animations: 'disabled' });
  // WebP rather than PNG: the same picture at a fraction of the size, which
  // matters for twenty-odd retina screenshots on one page.
  await sharp(png).webp({ quality: 82 }).toFile(path.join(OUT, name + '.webp'));
  log('saved', name);
}

async function panel(page, id) {
  await page.goto(`${BASE}/dashboard?panel=${id}`);
  const wrap = page.locator('#accountWrap');
  await wrap.waitFor({ state: 'visible', timeout: 60_000 });
  await page.waitForTimeout(1500);
  return wrap;
}

async function shootAudit(page) {
  await page.goto(BASE + '/dashboard');
  const row = page.locator('#rows tr', { hasText: 'Demo Quotes' }).first();
  await row.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  const expansion = row.locator('xpath=following-sibling::tr[1]');
  try {
    await row.getByRole('button', { name: /^Reports/ }).click();
    await page.waitForTimeout(2000);
    await expansion.getByRole('button', { name: /What changed/ }).first().click();
    await page.waitForTimeout(2500);
    await expansion.getByRole('button', { name: /Site audit/ }).first().click({ timeout: 15_000 });
    await page.waitForTimeout(2500);
  } catch (err) {
    missed.push('seo-overview', 'seo-issues', 'crawled-pages');
    console.error('  ✗ site audit: ' + String(err.message || err).split('\n')[0]);
    return;
  }
  const audit = expansion.locator('[role=tablist]').first().locator('xpath=ancestor::div[contains(@class,"max-w-")][1]');
  await audit.getByRole('tab', { name: /Overview/ }).click();
  await page.waitForTimeout(1500);
  await shot(page, 'seo-overview', audit, { maxH: 700 });
  await audit.getByRole('tab', { name: /Issues/ }).click();
  await page.waitForTimeout(1500);
  await shot(page, 'seo-issues', audit, { maxH: 640 });
  await audit.getByRole('tab', { name: /Crawled Pages/ }).click();
  await page.waitForTimeout(2500);
  await shot(page, 'crawled-pages', audit, { maxH: 600 });
}

async function shootAll(browser, page, { token }) {
  // --- Automated QA
  await page.goto(BASE + '/dashboard');
  const rows = page.locator('#rows');
  await rows.locator('tr', { hasText: 'Demo Bookshop' }).first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  await shot(page, 'sidebar', page.locator('.shell-nav').first(), { pad: 0, maxH: 900 });
  await shot(page, 'add-site', page.locator('#addForm'));
  await shot(page, 'sites-table', page.locator('.panel', { has: rows }).first());

  const bookRow = rows.locator('tr', { hasText: 'Demo Bookshop' }).first();
  const expansion = bookRow.locator('xpath=following-sibling::tr[1]');
  const openRowView = async (label) => {
    await bookRow.getByRole('button', { name: new RegExp('^' + label) }).click();
    await page.waitForTimeout(2000);
  };

  // --- Reports
  await openRowView('Reports');
  await shot(page, 'reports', [bookRow, expansion]);
  await expansion.getByRole('button', { name: /What changed/ }).first().click();
  await page.waitForTimeout(2500);
  await shot(page, 'what-changed', expansion, { maxH: 760 });

  const ev = expansion.locator('details.evd').first();
  if (await ev.count()) {
    await ev.locator('summary').click();
    await page.waitForTimeout(3000);
    await shot(page, 'evidence', ev, { maxH: 760 });
  }

  // --- Site audit. From the SEO-mode site: its crawl is the one with search
  // findings, and the tab only exists on a version that has some.
  await shootAudit(page);
  await page.goto(BASE + '/dashboard');
  await bookRow.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  await openRowView('Reports');
  await expansion.getByRole('button', { name: /What changed/ }).first().click();
  await page.waitForTimeout(2000);

  // --- Test results and checklist
  await expansion.getByRole('button', { name: /Test results/ }).first().click();
  await page.waitForTimeout(2000);
  await shot(page, 'test-results', expansion, { maxH: 700 });
  await expansion.getByRole('button', { name: /Checklist/ }).first().click();
  await page.waitForTimeout(2000);
  await shot(page, 'checklist', expansion, { maxH: 500 });

  // --- Trends and Tests
  await openRowView('Trends');
  await page.waitForTimeout(1500);
  await shot(page, 'trends', expansion, { maxH: 700 });
  await openRowView('Tests');
  await shot(page, 'site-tests', expansion, { maxH: 700 });

  // --- Panels
  await shot(page, 'library', await panel(page, 'libPanel'), { maxH: 700 });
  await shot(page, 'all-tests', await panel(page, 'allTestsPanel'), { maxH: 700 });
  await shot(page, 'reviews', await panel(page, 'reviewPanel'), { maxH: 760 });
  await shot(page, 'alerts', await panel(page, 'notifyPanel'), { maxH: 700 });
  await shot(page, 'sheets', await panel(page, 'gsPanel'), { maxH: 760 });
  await shot(page, 'users', await panel(page, 'usersPanel'), { maxH: 600 });
  await shot(page, 'menu-access', await panel(page, 'menuPanel'), { maxH: 700 });
  await panel(page, 'settingsPanel');
  await shot(page, 'settings-clickup', page.locator('.panel', { hasText: 'ClickUp' }).last(), { maxH: 700 });
  await shot(page, 'settings-mail', page.locator('#accountWrap .panel').first(), { maxH: 700 });

  // --- Manual QA: the form and the token line, before anything is compared.
  await page.goto(BASE + '/compare');
  await page.locator('#go').waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  await shot(page, 'manual-qa', [page.locator('main header').first(), page.locator('#go')], { pad: 0, maxH: 400 });

  // --- Activity. It only exists while something is running, so start a run of
  // the small site and photograph it once the live log has a few lines. Left
  // running: the servers are stopped at the end and the demo database is thrown
  // away on the next fresh run.
  await page.goto(BASE + '/dashboard');
  const quotesId = await page.evaluate(async () => {
    const r = await (await fetch('/api/sites')).json();
    return r.sites.find((x) => x.name === 'Demo Quotes')?.id;
  });
  if (quotesId) {
    // page.request rather than a fetch in the page: it shares the sign-in and
    // sends a JSON body, which the API's POST routes expect.
    await page.request.post(`/api/sites/${quotesId}/run`, { data: {} });
    await page.locator('#activityPanel').waitFor({ timeout: 60_000 }).catch(() => {});
    await page.waitForTimeout(12_000);
    await shot(page, 'activity', page.locator('#activityPanel'));
  }

  // --- The client's side of a review: signed out, as they would see it.
  const guest = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
  const g = await guest.newPage();
  await g.goto(`${BASE}/review?t=${token}`);
  await g.waitForTimeout(12_000);
  await g.addStyleTag({ content: SHOOT_CSS });
  const guestPng = await g.screenshot({ animations: 'disabled' });
  await sharp(guestPng).webp({ quality: 82 }).toFile(path.join(OUT, 'review-guest.webp'));
  log('saved review-guest');

  // --- Sign-in page
  await g.goto(BASE + '/login');
  await g.locator('#form').waitFor();
  await g.waitForTimeout(800);
  await shot(g, 'login', g.locator('#form'), { pad: 24 });
  await guest.close();
}

main().catch((err) => {
  console.error('\n' + (err.stack || err));
  stopAll();
  process.exit(1);
});
