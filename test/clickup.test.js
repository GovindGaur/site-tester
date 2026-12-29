// Filing an SEO check as a ClickUp task.
//
// Three things are worth pinning here, and they are the three that would fail
// silently in front of a client:
//
//   1. What a task *says*. The wording is lifted from lib/seorules.js, which is
//      written for the person who has to fix the thing — a task that loses the
//      fix advice, or that lists 5,000 URLs, is worse than no task.
//   2. What a failure says. Each ClickUp status sends somebody somewhere
//      different — the settings panel, the address bar, or the kettle — and a
//      single "ClickUp said no" would send them nowhere.
//   3. That a bad token is refused *before* the file is written, because writing
//      is what loses the working one.
//
// No network: createTask takes its fetch, so every branch is reachable without a
// workspace to file into.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CLICKUP_TOKEN_MISSING,
  attachFile,
  buildIssueSheet,
  clearClickupToken,
  clickupListProblem,
  clickupToken,
  clickupTokenEditable,
  clickupTokenProblem,
  createTask,
  fetchLists,
  normaliseListId,
  requireClickupToken,
  saveClickupToken,
  sheetFilename,
  taskExists,
  taskForRule,
  tokenFilePath,
} from '../lib/clickup.js';

const withEnv = (vars, fn) => {
  const saved = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    return fn();
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
};

// A scratch token file, so a test never touches the one beside the app.
const withTokenFile = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clickup-'));
  const file = path.join(dir, 'clickup-token.txt');
  try {
    return withEnv({ CLICKUP_TOKEN: undefined, CLICKUP_TOKEN_FILE: file }, () => fn(file));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const RULE = {
  id: 'missing-title',
  headline: "45 pages don't have a title tag",
  severity: 'critical',
  category: 'Meta tags',
  why: 'The title is the clickable line in search results.',
  impact: 'Search result headline lost',
  fix: 'Add a unique <title> of roughly 50–60 characters.',
  count: 2,
  newCount: 1,
  fixedCount: 0,
  trend: [],
  pages: [
    { url: 'https://example.com/a', state: 'new', detail: 'Title is 63 characters' },
    { url: 'https://example.com/b', state: 'open', detail: 'Title is 69 characters' },
  ],
};

const SITE = { id: 1, name: 'Sofas By Saxon', url: 'https://www.sofasbysaxon.com' };

/* ---------------- Where the token comes from ---------------- */

test('the environment wins over the file, so a deployment can pin the token', () => {
  withTokenFile((file) => {
    fs.writeFileSync(file, 'pk_from_the_file_1234567890\n');
    assert.equal(clickupToken(), 'pk_from_the_file_1234567890');

    withEnv({ CLICKUP_TOKEN: 'pk_from_the_environment_12345' }, () => {
      assert.equal(clickupToken(), 'pk_from_the_environment_12345');
      // And the panel must not offer to replace what it cannot replace.
      assert.equal(clickupTokenEditable(), false);
      assert.throws(() => saveClickupToken('pk_something_else_1234567890'), /environment/);
    });
  });
});

test('no token at all is a sentence that says where to get one', () => {
  withTokenFile(() => {
    assert.equal(clickupToken(), null);
    assert.throws(() => requireClickupToken(), (err) => {
      assert.equal(err.message, CLICKUP_TOKEN_MISSING);
      // The two things somebody needs: where to set it, and where to make it.
      assert.match(err.message, /Administration → Settings/);
      assert.match(err.message, /ClickUp API/);
      return true;
    });
  });
});

test('saving round-trips, and clearing forgets', () => {
  withTokenFile((file) => {
    saveClickupToken('  pk_12345678_ABCDEFGHIJKLMNOP  ');
    assert.equal(clickupToken(), 'pk_12345678_ABCDEFGHIJKLMNOP');
    assert.equal(fs.readFileSync(file, 'utf8'), 'pk_12345678_ABCDEFGHIJKLMNOP\n');

    clearClickupToken();
    assert.equal(clickupToken(), null);
    // Clearing what is already gone is the outcome asked for, not an error.
    assert.doesNotThrow(() => clearClickupToken());
  });
});

/* ---------------- What is refused, and before what ---------------- */

test('a token that is not one is refused, with the reason', () => {
  assert.match(clickupTokenProblem(''), /not a token/);
  assert.match(clickupTokenProblem('pk_abc def'), /space/);
  assert.match(clickupTokenProblem('govind@simuldigital.co.uk'), /email address/);
  // The mistake this integration actually invites: the workspace id is a number
  // in the address bar, right next to where you were told to look.
  assert.match(clickupTokenProblem('20568757'), /starts with pk_/);
  assert.match(clickupTokenProblem('pk_short'), /too short/);
  assert.equal(clickupTokenProblem('pk_12345678_ABCDEFGHIJKLMNOP'), null);
});

test('a bad token is refused before the good one is overwritten', () => {
  withTokenFile((file) => {
    saveClickupToken('pk_12345678_ABCDEFGHIJKLMNOP');
    assert.throws(() => saveClickupToken('govind@simuldigital.co.uk'), /email address/);
    // The point of the whole check: the working token is still there.
    assert.equal(clickupToken(), 'pk_12345678_ABCDEFGHIJKLMNOP');
    assert.equal(fs.readFileSync(file, 'utf8'), 'pk_12345678_ABCDEFGHIJKLMNOP\n');
  });
});

/* ---------------- Which list, from what people actually paste ----------------
 *
 * Every case here came off a real workspace. The first version of this accepted
 * digits only and told people to read the number after /v/li/ in the address
 * bar — which fits the API documentation and fits almost nothing a person
 * looking at ClickUp will have in front of them. */

test('a pasted list address gives up its id, in both spellings ClickUp issues', () => {
  // Bare, as the documentation describes it.
  assert.equal(normaliseListId('901219223507'), '901219223507');
  // The documented address.
  assert.equal(normaliseListId('https://app.clickup.com/20568757/v/li/901219223507'), '901219223507');
  // What the current app produces — one letter different, and the whole reason
  // the first version rejected a valid paste.
  assert.equal(normaliseListId('https://app.clickup.com/20568757/v/l/901219223507'), '901219223507');
  assert.equal(normaliseListId('  https://app.clickup.com/20568757/v/l/188603516?x=1  '), '188603516');

  for (const ok of ['901219223507', 'https://app.clickup.com/20568757/v/l/901219223507']) {
    assert.equal(clickupListProblem(ok), null);
  }
});

test('a folder is refused as a folder, not as a broken list', () => {
  // A real folder address. The id inside it is a genuine ClickUp id, so sending
  // it as a list id gets a 404 that reads as "your list was deleted".
  const folder = 'https://app.clickup.com/20568757/v/o/f/90121445269';
  assert.equal(normaliseListId(folder), null);
  assert.match(clickupListProblem(folder), /folder, not a list/);
  assert.match(clickupListProblem(folder), /a folder holds lists/i);

  const space = 'https://app.clickup.com/20568757/v/o/s/90121445200';
  assert.match(clickupListProblem(space), /space, not a list/);
});

test('a saved-view address says it carries no id, and where one does come from', () => {
  // The address bar shows this while you are looking at the list. There is no
  // number in it to extract, so the only useful answer is the sidebar route.
  const view = 'https://app.clickup.com/20568757/v/l/kkpnn-10568';
  assert.equal(normaliseListId(view), null);
  const problem = clickupListProblem(view);
  assert.match(problem, /saved view/);
  assert.match(problem, /right-click the list/i);
});

test('nothing usable is still refused', () => {
  assert.match(clickupListProblem(''), /empty/);
  assert.match(clickupListProblem('Sofas By Saxon - SEO'), /is a number/);
  assert.match(clickupListProblem('https://example.com/whatever'), /not a list one/);
});

test('what is stored is the id, never the address it came in as', () => {
  // A whole address saved verbatim would be sent to ClickUp as a list id on the
  // next click, and 404 there rather than here.
  assert.equal(normaliseListId('https://app.clickup.com/20568757/v/l/901222143509'), '901222143509');
});

/* ---------------- What a task says ---------------- */

test('a task carries the site, the advice and the pages', () => {
  const task = taskForRule({ rule: RULE, site: SITE, run: { version: '0.4' } });

  // The site leads: a list shared by several clients cannot identify
  // "45 pages don't have a title tag" on its own.
  assert.equal(task.name, "Sofas By Saxon — 45 pages don't have a title tag");

  const md = task.markdown_content;
  assert.match(md, /The title is the clickable line/);
  assert.match(md, /\*\*Impact:\*\* Search result headline lost/);
  assert.match(md, /## How to fix/);
  assert.match(md, /Add a unique <title>/);
  // With no sheet there is nowhere else for the pages to be, so they are listed.
  assert.match(md, /https:\/\/example\.com\/a/);
  assert.match(md, /https:\/\/example\.com\/b/);
  // Each page carries its own finding. The shared headline cannot say "63
  // characters" and "69 characters" at once, and that number is the work.
  assert.match(md, /example\.com\/a\) — Title is 63 characters/);
  assert.match(md, /example\.com\/b\) — Title is 69 characters/);
  // A page that has just started failing is a regression, not a backlog item.
  assert.match(md, /example\.com\/a\).*\*\*\(new\)\*\*/);
  assert.ok(!/example\.com\/b\).*\(new\)/.test(md), 'an existing page is not flagged new');
  assert.match(md, /version 0\.4/);
  assert.match(md, /1 of them are new since the previous version/);
  // Said once. It sat in the footer as well, which printed the same sentence
  // twice on a short ticket.
  assert.equal((md.match(/new since the previous version/g) || []).length, 1);

  // Critical does not map to Urgent — see the note in lib/clickup.js.
  assert.equal(task.priority, 2);
  assert.deepEqual(task.tags, ['site-tester', 'seo', 'meta tags']);
});

test('every affected page is listed — no silent truncation', () => {
  // The first version stopped at 50 and said "…and 90 more". A task headed
  // "Affected pages (140)" that lists 50 is incomplete instructions to whoever
  // has to act on it.
  const pages = Array.from({ length: 140 }, (_, i) => ({
    url: `https://example.com/p${i}`,
    state: 'open',
    detail: `Title is ${60 + (i % 9)} characters`,
  }));
  const task = taskForRule({ rule: { ...RULE, count: 140, pages }, site: SITE, run: null });

  assert.match(task.markdown_content, /## Affected pages \(140\)/);
  // Counted as list items, not as occurrences of the URL: each page renders as
  // a markdown link, so the address appears twice on every line.
  assert.equal((task.markdown_content.match(/^- \[/gm) || []).length, 140);
  assert.ok(task.markdown_content.includes('/p139)'), 'the last page is present');
  assert.ok(!task.markdown_content.includes('more —'), 'nothing was held back');
});

test('the inline fallback has a ceiling, so a huge rule cannot produce a huge body', () => {
  // Only reachable when no sheet could be built — the sheet path lists nothing
  // inline at all, so the ceiling never applies to it.
  const pages = Array.from({ length: 1200 }, (_, i) => ({
    url: `https://example.com/p${i}`,
    state: 'open',
  }));
  const task = taskForRule({ rule: { ...RULE, count: 1200, pages }, site: SITE, run: null });

  assert.equal((task.markdown_content.match(/^- \[/gm) || []).length, 1000);
  assert.match(task.markdown_content, /…and 200 more/);
  // The count in the heading stays true even where the list is cut.
  assert.match(task.markdown_content, /## Affected pages \(1200\)/);
});

test('a very long finding is trimmed in the body but kept whole in the sheet', async () => {
  // Real shape: duplicate-title, duplicate-description, duplicate-h1 and the
  // nofollow rule all name the other pages involved and run to ~380 characters.
  const long =
    '4 link(s) to this site carry rel="nofollow": ' +
    Array.from({ length: 4 }, (_, i) => `https://example.com/currency-switch?id_currency=${i}`).join(', ');
  assert.ok(long.length > 200, 'the fixture is actually long');

  const rule = { ...RULE, count: 1, pages: [{ url: 'https://example.com/a', state: 'open', detail: long }] };

  const task = taskForRule({ rule, site: SITE, run: null });
  const line = task.markdown_content.split('\n').find((l) => l.startsWith('- ['));
  assert.ok(line.length < 400, 'the body line is readable');
  assert.match(line, /… \(full detail in the sheet\)/);
  // The beginning survives — that is the part that says what is wrong.
  assert.match(line, /carry rel="nofollow"/);

  // And the sheet has every character of it.
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await buildIssueSheet({ rule, site: SITE }));
  assert.equal(wb.worksheets[0].getRow(2).getCell(2).value, long);
});

test('no markdown table, because ClickUp does not render one', () => {
  // Tables are absent from ClickUp's supported markdown, so a pipe table lands
  // as a wall of literal pipes. The two-column view is the attached sheet's job.
  const task = taskForRule({ rule: RULE, site: SITE, run: null });
  assert.ok(!/^\|/m.test(task.markdown_content), 'no pipe-table rows');
  assert.ok(!/\|\s*-{3,}/.test(task.markdown_content), 'no table separator row');
});

test('with a sheet, the pages are in it and NOT repeated in the description', () => {
  const task = taskForRule({ rule: RULE, site: SITE, run: null, sheetName: 'saxon.xlsx' });
  const md = task.markdown_content;

  // The heading and the count stay — the ticket still says how much work it is.
  assert.match(md, /## Affected pages \(2\)/);
  assert.match(md, /listed in \*\*saxon\.xlsx\*\* — attached to this task/);
  // The point of this change: no duplicated list. The body was the worse copy.
  assert.ok(!md.includes('https://example.com/a'), 'no inline page list');
  assert.ok(!/^- \[/m.test(md), 'no list items at all');
  // The one fact worth repeating outside the sheet, because it decides urgency.
  assert.match(md, /1 of them are new since the previous version/);

  // The advice above it survives — that is what the body is now for.
  assert.match(md, /## How to fix/);
  assert.match(md, /\*\*Impact:\*\*/);
});

test('with no sheet, the pages are listed inline rather than lost', () => {
  // The fallback when the spreadsheet cannot be built. Without it the ticket
  // would name a count and identify nothing.
  const task = taskForRule({ rule: RULE, site: SITE, run: null });
  const md = task.markdown_content;

  assert.match(md, /## Affected pages \(2\)/);
  assert.match(md, /- \[https:\/\/example\.com\/a\]/);
  assert.ok(!md.includes('attached to this task'));
});

test('a rule the catalogue never classified still files something usable', () => {
  // `why`, `impact` and `fix` are all empty for an unclassified rule. The task
  // must still name the check and list the pages rather than being a blank body.
  const bare = { ...RULE, why: '', impact: '', fix: '', severity: 'notice' };
  const task = taskForRule({ rule: bare, site: SITE, run: null });

  assert.match(task.markdown_content, /## Affected pages/);
  assert.match(task.markdown_content, /Filed from Site Tester — Sofas By Saxon/);
  assert.ok(!task.markdown_content.includes('## How to fix'));
  assert.equal(task.priority, 4);
});

// Two checks in the catalogue are not counted in pages. A ticket headed
// "Affected pages" that lists dead addresses on other people's servers sends
// whoever picks it up looking through the site for URLs that were never on it.
test('a check counted in links files a task that says links', () => {
  const rule = {
    ...RULE,
    id: 'broken-external-link',
    headline: '3 external links are broken',
    unit: { one: 'broken link', many: 'broken links', column: 'Link', perPage: false },
    count: 3,
    pages: [
      { url: 'https://other.test/gone', state: 'open', detail: 'Returned status 404' },
    ],
  };
  const task = taskForRule({ rule, site: SITE, run: null });

  assert.match(task.markdown_content, /## Affected broken links \(3\)/);
  assert.ok(!task.markdown_content.includes('Affected pages'));
});

// Every other check, and any caller that knows nothing about units, keeps the
// wording it had.
test('a check with no unit still files "Affected pages"', () => {
  const task = taskForRule({ rule: RULE, site: SITE, run: null });
  assert.match(task.markdown_content, /## Affected pages \(2\)/);
});

test('with no site, the headline stands alone rather than growing a dash', () => {
  const task = taskForRule({ rule: RULE, site: null, run: null });
  assert.equal(task.name, "45 pages don't have a title tag");
  assert.match(task.markdown_content, /Filed from Site Tester\./);
});

/* ---------------- The attached sheet ---------------- */

test('the filename says the site and the check, and is safe to save', () => {
  const name = sheetFilename({ rule: RULE, site: SITE });
  assert.equal(name, 'sofas-by-saxon-missing-title-affected-pages.xlsx');
  // Nothing a filesystem or a Content-Disposition header would argue about.
  assert.ok(/^[a-z0-9-]+\.xlsx$/.test(name));

  assert.equal(sheetFilename({ rule: RULE, site: null }), 'site-missing-title-affected-pages.xlsx');
});

test('the sheet holds every page, with its own issue, as real columns', async () => {
  const ExcelJS = (await import('exceljs')).default;
  const pages = Array.from({ length: 140 }, (_, i) => ({
    url: `https://example.com/p${i}`,
    state: i === 7 ? 'new' : 'open',
    detail: `Title is ${60 + (i % 9)} characters`,
  }));

  const buf = await buildIssueSheet({
    rule: { ...RULE, count: 140, pages },
    site: SITE,
    run: { version: '0.4' },
  });

  // Read it back as a spreadsheet, not as bytes — the point is that Excel can
  // open it, which a length check would not prove.
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];

  assert.deepEqual(
    [ws.getRow(1).getCell(1).value, ws.getRow(1).getCell(2).value, ws.getRow(1).getCell(3).value],
    ['URL', 'Issue', 'New']
  );
  // 140 pages plus the header. The sheet is the copy with no ceiling on it.
  assert.equal(ws.rowCount, 141);

  // A hyperlink, so the column can be clicked rather than copied.
  const first = ws.getRow(2);
  assert.equal(first.getCell(1).value.hyperlink, 'https://example.com/p0');
  assert.equal(first.getCell(2).value, 'Title is 60 characters');
  assert.ok(!first.getCell(3).value, 'an existing page is not marked new');
  assert.equal(ws.getRow(9).getCell(3).value, 'Yes', 'the new one is');

  // The header must stay visible on a sheet this long, and be filterable.
  assert.equal(ws.views[0].state, 'frozen');
  assert.ok(ws.autoFilter);

  // The second tab, so a forwarded sheet still explains itself.
  const about = wb.getWorksheet('About');
  assert.ok(about, 'an About tab exists');
  const values = about.getSheetValues().flatMap((r) => (r ? [...r].filter(Boolean) : []));
  assert.ok(values.includes('Sofas By Saxon'));
  assert.ok(values.some((v) => String(v).includes('Add a unique <title>')));
});

test('a page with no recorded detail falls back to the check, never to blank', async () => {
  const ExcelJS = (await import('exceljs')).default;
  const buf = await buildIssueSheet({
    rule: { ...RULE, count: 1, pages: [{ url: 'https://example.com/x', state: 'open' }] },
    site: SITE,
  });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  // An empty Issue cell reads as "nothing wrong with this one", which is the
  // opposite of why the row is in the sheet.
  assert.equal(wb.worksheets[0].getRow(2).getCell(2).value, RULE.headline);
});

test('an attachment goes up as multipart, with the boundary left to fetch', async () => {
  let seenUrl = '';
  let seenInit = null;
  const url = await attachFile({
    taskId: '869f5j491',
    filename: 'pages.xlsx',
    buffer: Buffer.from('not really a spreadsheet'),
    token: 'pk_test',
    fetchImpl: async (u, init) => {
      seenUrl = u;
      seenInit = init;
      return { ok: true, status: 200, json: async () => ({ url: 'https://files.clickup.com/x.xlsx' }) };
    },
  });

  assert.equal(seenUrl, 'https://api.clickup.com/api/v2/task/869f5j491/attachment');
  assert.ok(seenInit.body instanceof FormData);
  assert.equal(seenInit.body.get('attachment').constructor.name, 'File');
  // Setting Content-Type by hand omits the boundary, and ClickUp cannot parse
  // the body. It must be left to fetch.
  assert.equal(seenInit.headers['Content-Type'], undefined);
  assert.equal(url, 'https://files.clickup.com/x.xlsx');
});

/* ---------------- Is it still there? ----------------
 *
 * The guard on the undo. Without it, one stray click on the × forgot a task that
 * was alive, and the next Send filed a second copy of a ticket that already
 * existed — which is exactly what the mapping table is for. */

test('a live task is reported alive, and a deleted one as gone', async () => {
  const alive = await taskExists({
    taskId: '869f5j491',
    token: 'pk_test',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ id: 'x' }) }),
  });
  assert.equal(alive, true);

  // A 404 is the answer, not a failure — deleted is the case the undo exists
  // for, and it must come back as a clean false.
  const gone = await taskExists({
    taskId: '869f5j516',
    token: 'pk_test',
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }),
  });
  assert.equal(gone, false);
});

test('"could not tell" is null, and is not the same answer as "gone"', async () => {
  // The distinction the undo turns on: false blocks nothing, null must not be
  // mistaken for it, or an unreachable ClickUp would start silently permitting
  // the thing this guard exists to stop.
  for (const impl of [
    async () => ({ ok: false, status: 401, json: async () => ({}) }),
    async () => ({ ok: false, status: 500, json: async () => ({}) }),
    async () => {
      throw new Error('ENOTFOUND');
    },
  ]) {
    assert.equal(await taskExists({ taskId: '1', token: 'pk_test', fetchImpl: impl }), null);
  }
});

test('a refused attachment says the task was still created', async () => {
  await assert.rejects(
    attachFile({
      taskId: '1',
      filename: 'x.xlsx',
      buffer: Buffer.from('x'),
      token: 'pk_test',
      fetchImpl: failFetch(413, { err: 'Too large' }),
    }),
    // The distinction that matters: the ticket exists, so nobody should file it
    // again.
    /task was created, but the spreadsheet/
  );
});

/* ---------------- Calling ClickUp ---------------- */

const okFetch = (body) => async () => ({
  ok: true,
  status: 200,
  json: async () => body,
});

const failFetch = (status, body = {}) => async () => ({
  ok: false,
  status,
  json: async () => body,
});

test('a created task comes back as its id and its link', async () => {
  const got = await createTask({
    listId: '901200987654',
    task: { name: 'x' },
    token: 'pk_test',
    fetchImpl: okFetch({ id: '86abcd', url: 'https://app.clickup.com/t/86abcd' }),
  });
  assert.deepEqual(got, { id: '86abcd', url: 'https://app.clickup.com/t/86abcd' });
});

test('the list id and the token reach ClickUp the way it wants them', async () => {
  let seenUrl = '';
  let seenInit = null;
  await createTask({
    listId: '901200987654',
    task: { name: 'x', priority: 2 },
    token: 'pk_test',
    fetchImpl: async (url, init) => {
      seenUrl = url;
      seenInit = init;
      return { ok: true, status: 200, json: async () => ({ id: '1', url: 'u' }) };
    },
  });

  assert.equal(seenUrl, 'https://api.clickup.com/api/v2/list/901200987654/task');
  assert.equal(seenInit.method, 'POST');
  // Bare, not "Bearer" — that is the OAuth form, and a personal token sent that
  // way comes back 401 with nothing to say why.
  assert.equal(seenInit.headers.Authorization, 'pk_test');
  assert.deepEqual(JSON.parse(seenInit.body), { name: 'x', priority: 2 });
});

test('each refusal names the thing that is actually wrong', async () => {
  const send = (status, body) =>
    createTask({
      listId: '1',
      task: {},
      token: 'pk_test',
      fetchImpl: failFetch(status, body),
    });

  await assert.rejects(send(401), /rejected the token/);
  await assert.rejects(send(403), /cannot write to this list/);
  await assert.rejects(send(404), /no list with that id/);
  await assert.rejects(send(429), /rate limiting/);
  // Anything unforeseen still says the status, so a bug report has a number in
  // it rather than "it didn't work".
  await assert.rejects(send(500, { err: 'Internal' }), /HTTP 500.*Internal/);
});

test('a network failure says the task may still have been created', async () => {
  await assert.rejects(
    createTask({
      listId: '1',
      task: {},
      token: 'pk_test',
      fetchImpl: async () => {
        throw new Error('getaddrinfo ENOTFOUND');
      },
    }),
    // The honest answer: we do not know. Telling somebody it failed invites a
    // second click and a duplicate ticket.
    /may or may not have been created/
  );
});

test('a 200 with no id is a failure, not a task', async () => {
  await assert.rejects(
    createTask({ listId: '1', task: {}, token: 'pk_test', fetchImpl: okFetch({}) }),
    /did not say where it went/
  );
});

/* ---------------- Reading the workspace ---------------- */

// A workspace shaped like a real one: lists loose in a space, lists inside
// folders, and a folder whose first list is called "List" — which ClickUp does
// by default, and which is why the group label matters.
const TREE = {
  '/team': { teams: [{ id: '20568757', name: 'Simul Digital' }] },
  '/team/20568757/space': { spaces: [{ id: 's1', name: 'Growth' }, { id: 's2', name: 'Locked' }] },
  '/space/s1/list': { lists: [{ id: '901222143509', name: 'Ticketing Test List' }] },
  '/space/s1/folder': {
    folders: [
      { id: 'f1', name: 'Simul - MORF', lists: [{ id: '188457649', name: 'List' }] },
      { id: 'f2', name: 'Simul - Training', lists: [{ id: '182510058', name: 'Training' }] },
    ],
  },
};

const treeFetch = async (url) => {
  const p = url.replace('https://api.clickup.com/api/v2', '');
  // The restricted space, which must not take the readable ones down with it.
  if (p.startsWith('/space/s2')) return { ok: false, status: 403, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => TREE[p] };
};

test('the workspace comes back as lists grouped the way the sidebar groups them', async () => {
  const lists = await fetchLists({ token: 'pk_test', fetchImpl: treeFetch });

  assert.deepEqual(lists, [
    { id: '901222143509', name: 'Ticketing Test List', group: 'Growth' },
    { id: '188457649', name: 'List', group: 'Growth › Simul - MORF' },
    { id: '182510058', name: 'Training', group: 'Growth › Simul - Training' },
  ]);
  // The point of carrying the folder: a workspace holds a dozen lists called
  // "List", and the name alone identifies none of them.
  assert.match(lists[1].group, /MORF/);
});

test('a space the token cannot read is skipped, not fatal', async () => {
  // Space s2 answers 403 above. The Growth lists still arrive.
  const lists = await fetchLists({ token: 'pk_test', fetchImpl: treeFetch });
  assert.equal(lists.length, 3);
});

test('a bad token fails the whole read, because nothing can be listed without one', async () => {
  await assert.rejects(
    fetchLists({
      token: 'pk_test',
      fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
    }),
    /rejected the token/
  );
});

test('no list id refuses before the network, and says where to find one', async () => {
  await assert.rejects(
    createTask({ listId: null, task: {}, token: 'pk_test', fetchImpl: okFetch({ id: '1' }) }),
    /\/v\/li\//
  );
});
