// Builds an .xlsx workbook from a completed test run's `results` object.
// The shape of `results` matches what lib/tester.js produces:
//   { startUrl, pages[], functionality[], externalLinks[], summary{} }
import ExcelJS from 'exceljs';
import { perfNotes, shortUrl } from './evidence.js';
import { dims, withoutPositionFindings } from './sections.js';
import { SLOW_PAGE_MS, SLOW_TTFB_MS, slowPageLabel, VITALS_THRESHOLDS } from './thresholds.js';
import { linkRefused } from './issues.js';

// Brand header bar (near-black) with white text. FF1B1B1B is the ink
// simuldigital.co.uk is built on, and the same value the app's own --bar token
// carries — a client opening this spreadsheet and the dashboard it came from
// should see one brand. It replaced FF3A104A, a deep purple two palettes out of
// date. Not the brand lime: these headers are white text on a solid fill, and
// the lime is a fill for *dark* text only.
const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B1B1B' } };
const HEADER_FONT = { bold: true, color: { argb: 'FFFFFFFF' } };

// Status → cell fill colour, so pass/fail reads at a glance. Pale tints, since
// these sit on a white spreadsheet and must stay readable with black text.
const GREEN = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDFF3E4' } };
const RED = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF9DDE2' } };
const AMBER = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF6E9D2' } };

// Shared with lib/reviewreport.js, so both workbooks carry one header style.
export function styleHeader(row) {
  row.eachCell((cell) => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: 'middle' };
  });
  row.height = 20;
}

// pass/fail/anything-else, used for both automated results and manual verdicts.
const statusFill = (status) => (status === 'pass' ? GREEN : status === 'fail' ? RED : AMBER);

// A difference with its sign: "+4", "-2", "0".
const signed = (d) => `${d > 0 ? '+' : ''}${d}`;

// "page / figma", with a dash for a side that states nothing; blank when neither does.
const pair = (a, b) => (a == null && b == null ? '' : `${a ?? '—'} / ${b ?? '—'}`);

// Long text needs wrapping or the column just clips it.
function wrapCells(row, ...keys) {
  for (const key of keys) row.getCell(key).alignment = { wrapText: true, vertical: 'top' };
}

// Page weight in MB, blank when the crawler captured no performance data.
// Shared with lib/gsheets.js so both reports round it the same way.
export const weightMB = (perf) =>
  perf && perf.totalKB != null ? +(perf.totalKB / 1000).toFixed(2) : '';

// The slow-page diagnosis now lives in lib/evidence.js, so the spreadsheet and
// the dashboard accordion cannot drift into explaining the same page in two
// different ways.

// A failing test's evidence as plain text for the Issues sheet: the steps it
// took and every individual thing it found wrong. The markup snippets and the
// network log are left to the dashboard — they do not read well in a cell —
// but the screenshot travels, embedded like the page-level ones.
function functionalityEvidenceText(ev) {
  if (!ev) return '';
  const parts = [];
  if (ev.fix) parts.push(`Where to look: ${ev.fix}`);
  if (ev.steps && ev.steps.length) {
    parts.push(
      'What the tester did:\n' +
        ev.steps
          .map((s) => {
            const mark = s.ok === true ? '✓' : s.ok === false ? '✗' : '·';
            return `${mark} ${s.action}${s.result ? ` — ${s.result}` : ''}`;
          })
          .join('\n')
    );
  }
  if (ev.findings && ev.findings.length) {
    const shown = ev.findings.slice(0, 20);
    parts.push(
      `What was wrong (${ev.findings.length}):\n` +
        shown
          .map((f) =>
            [f.status, f.label, f.where && `(${f.where})`, f.url, f.detail].filter(Boolean).join(' ')
          )
          .join('\n') +
        (ev.findings.length > shown.length ? `\n…and ${ev.findings.length - shown.length} more` : '')
    );
  }
  return parts.join('\n\n');
}

// Flatten a run's results into a list of individual issues for the Issues sheet.
// Page-level issues carry the page screenshot, and so does a failing
// functionality test that captured one; broken-link issues are text only.
export function collectIssues(pages, funcs, external, design = []) {
  const out = [];
  for (const d of design || []) out.push({ type: d.type, url: d.url, desc: d.detail, screenshot: null });
  for (const p of pages) {
    const shot = p.screenshot || null;
    if (!p.ok || p.error) {
      out.push({
        type: 'Page failed to load',
        url: p.url || '',
        desc: p.error ? p.error : `HTTP status ${p.status ?? '?'}`,
        screenshot: shot,
      });
    }
    if (p.brokenImages?.length) {
      out.push({
        type: 'Broken images',
        url: p.url || '',
        desc:
          `${p.brokenImages.length} broken image(s):\n` +
          p.brokenImages.slice(0, 12).join('\n') +
          (p.brokenImages.length > 12 ? `\n…and ${p.brokenImages.length - 12} more` : ''),
        screenshot: shot,
      });
    }
    if (p.jsErrors?.length) {
      out.push({
        type: 'JavaScript errors',
        url: p.url || '',
        desc:
          `${p.jsErrors.length} error(s):\n` +
          p.jsErrors.slice(0, 8).join('\n') +
          (p.jsErrors.length > 8 ? `\n…and ${p.jsErrors.length - 8} more` : ''),
        screenshot: shot,
      });
    }
    if ((p.loadMs ?? 0) > SLOW_PAGE_MS) {
      out.push({
        type: 'Slow load',
        url: p.url || '',
        desc: perfNotes(p) || `Load time ${p.loadMs}ms`,
        screenshot: shot,
        slow: true,
      });
    }
  }
  for (const f of funcs || []) {
    if (f.status === 'fail') {
      out.push({
        type: `Functionality: ${f.name}`,
        url: (f.evidence && f.evidence.url) || '',
        desc: [f.detail || '', functionalityEvidenceText(f.evidence)].filter(Boolean).join('\n\n'),
        screenshot: (f.evidence && f.evidence.shot) || null,
      });
    }
  }
  for (const l of external || []) {
    // A bot refusal is not a broken link; atomicIssues drops these too, so the sheet agrees with the dashboard's count.
    if (!l.ok && !linkRefused(l.status)) {
      const from = l.foundOn || [];
      out.push({
        type: 'Broken external link',
        url: l.url || '',
        desc:
          `Returned status ${l.status ?? 'ERR'}` +
          (from.length
            ? `\nLinked from:\n${from.slice(0, 5).join('\n')}${from.length > 5 ? `\n…and ${from.length - 5} more` : ''}`
            : ''),
        screenshot: null,
      });
    }
  }
  return out;
}

// Shared with the Google Sheets report, so the two never describe the same
// measurement differently.
export const vitalsCell = (vitals, metric) => {
  if (!vitals || vitals[metric] == null) return '';
  const rating = vitals[`${metric}Rating`];
  const value = metric === 'cls' ? vitals.cls : `${vitals[metric]}ms`;
  return rating ? `${value} (${rating})` : String(value);
};

// A Web Vitals rating as a cell fill.
export const RATING_FILL = { good: GREEN, 'needs-improvement': AMBER, poor: RED };

export async function buildWorkbook(results, storedVisual = null, manual = null) {
  // A run stored before the position check was retired still carries it.
  const visual = withoutPositionFindings(storedVisual);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Site Tester';
  wb.created = new Date();

  const s = results.summary || {};
  const pages = results.pages || [];
  const funcs = results.functionality || [];
  const external = results.externalLinks || [];

  // ---- Visual Comparison sheet (Figma vs page pixel-diff) ----
  if (visual) {
    const vs = wb.addWorksheet('Visual Comparison');
    vs.columns = [
      { header: 'Metric', key: 'metric', width: 22 },
      { header: 'Value', key: 'value', width: 60 },
    ];
    styleHeader(vs.getRow(1));
    if (visual.error) {
      vs.addRow({ metric: 'Status', value: `Visual diff not run: ${visual.error}` }).getCell('value').fill = RED;
    } else {
      // Which number gets the verdict, and the colour.
      //
      // Not the whole-page one on a long page. pixelmatch compares (x,y) to
      // (x,y), and a built page drifts vertically against the frame as it goes —
      // legitimately, because it carries more content in places and less in
      // others. Measured: this page against a copy of ITSELF shifted 400px reads
      // 46.3% on identical pixels. So a whole-page 40% was reported as
      // "Significant differences" in red about a page verified as correct, and
      // that went to a client.
      //
      // Above the fold nothing has drifted yet, so that figure is still
      // comparing like with like. It is the one judged.
      const long = visual.longPage && visual.mismatchTop != null;
      const judged = long ? visual.mismatchTop : visual.mismatch;
      const pct = (visual.mismatch * 100).toFixed(2) + '%';
      const verdict = judged <= 0.05 ? 'Close match' : judged <= 0.15 ? 'Some differences' : 'Significant differences';
      const verdictFill = judged <= 0.05 ? GREEN : judged <= 0.15 ? AMBER : RED;
      vs.addRow({ metric: 'Figma frame', value: visual.figmaUrl || '' });
      vs.addRow({ metric: 'Page URL', value: visual.pageUrl || '' });
      vs.addRow({ metric: 'Compared width', value: (visual.width || '') + ' px' });

      if (long) {
        const topPct = (visual.mismatchTop * 100).toFixed(2) + '%';
        const mmTop = vs.addRow({
          metric: `Pixel mismatch (first ${visual.topHeight}px)`,
          value: topPct,
        });
        mmTop.getCell('value').fill = verdictFill;
        mmTop.getCell('value').font = { bold: true };
        // Uncoloured on purpose: it is context, not a grade.
        vs.addRow({ metric: 'Pixel mismatch (whole page)', value: pct });
      } else {
        const mm = vs.addRow({ metric: 'Pixel mismatch', value: pct });
        mm.getCell('value').fill = verdictFill;
        mm.getCell('value').font = { bold: true };
      }

      vs.addRow({ metric: 'Verdict', value: verdict });
      wrapCells(
        vs.addRow({
          metric: 'Note',
          value: long
            ? 'Live pages differ from designs (real text/images/fonts), so some mismatch is expected. ' +
              'The verdict uses the top of the page. Further down, a built page sits higher or lower than the ' +
              'design because it carries more content in some places and less in others, and this comparison ' +
              'checks each point against the same point — so the whole-page figure above mostly measures that ' +
              'drift rather than a design difference, and a large number there is not by itself a fault. ' +
              'Use the diff image to spot real layout differences.'
            : 'Live pages differ from designs (real text/images/fonts), so some mismatch is expected. Use the diff image to spot layout/structure differences.',
        }),
        'value'
      );

      // Embed the three images stacked below the metrics.
      let row = vs.rowCount + 2;
      const embed = (label, png) => {
        if (!png) return;
        vs.getCell(`A${row}`).value = label;
        vs.getCell(`A${row}`).font = { bold: true };
        row++;
        const imgId = wb.addImage({ base64: png.toString('base64'), extension: 'png' });
        const dispW = 520;
        const dispH = Math.round((dispW * (visual.height || 900)) / (visual.width || 1200));
        vs.addImage(imgId, { tl: { col: 0, row: row - 1 }, ext: { width: dispW, height: dispH }, editAs: 'oneCell' });
        row += Math.ceil(dispH / 18) + 2; // advance past the image
      };
      embed('Figma design', visual.figmaPng);
      embed('Your page', visual.pagePng);
      embed('Difference (red = changed)', visual.diffPng);
    }
  }

  // ---- Sections sheet (per-section spec + visual diff) ----
  if (visual && !visual.error && visual.sections && visual.sections.rows.length) {
    const ss = wb.addWorksheet('Sections');
    ss.columns = [
      { header: '#', key: 'n', width: 4 },
      { header: 'Page section', key: 'pageLabel', width: 28 },
      { header: 'Figma layer', key: 'figmaName', width: 20 },
      { header: 'Height P/F (Δ%)', key: 'height', width: 18 },
      { header: 'Gap↑ P/F (Δ)', key: 'gap', width: 16 },
      // Across the frame rather than down it: where the matched text starts. A
      // container that shipped narrower than it was drawn shows up here and
      // nowhere else. Every column in this sheet either passes or is a finding —
      // the two that were measured but never judged, Stretch and Width, are gone.
      { header: 'Left P/F (Δ)', key: 'left', width: 16 },
      { header: 'Font — Page', key: 'fontPage', width: 22 },
      { header: 'Font — Figma', key: 'fontFigma', width: 22 },
      { header: 'Size P/F', key: 'size', width: 11 },
      { header: 'Issue description', key: 'desc', width: 58 },
      { header: 'Section screenshot', key: 'shot', width: 70 },
    ];
    styleHeader(ss.getRow(1));
    // Why the two geometry columns are empty, where they are. A column of — with
    // no explanation reads as "no difference found" — the opposite of the truth,
    // which is that nothing was measured.
    if (visual.sections.stackedReason) {
      const note = ss.addRow({ pageLabel: visual.sections.stackedReason });
      note.getCell('pageLabel').fill = AMBER;
      wrapCells(note, 'pageLabel');
      ss.mergeCells(note.number, 2, note.number, ss.columns.length);
      note.height = 30;
    }
    // The screenshot is the last column — counted from the header list above,
    // so inserting a column moves it without anyone having to remember to.
    const shotCol = ss.columns.findIndex((c) => c.key === 'shot');
    for (const r of visual.sections.rows) {
      const row = ss.addRow({
        n: r.index + 1,
        pageLabel: r.pageLabel || '',
        figmaName: r.figmaName || '',
        height: `${r.heightPage} / ${r.heightFigma} (${signed(r.heightPct)}%)`,
        gap: `${r.gapPage} / ${r.gapFigma} (${signed(r.gapDiff)})`,
        left: r.leftPage != null ? `${r.leftPage} / ${r.leftFigma} (${signed(r.leftPage - r.leftFigma)})` : '',
        fontPage: r.fontPage || '',
        fontFigma: r.fontFigma || '',
        size: pair(r.sizePage, r.sizeFigma),
        desc: r.description || (r.flags.length ? r.flags.join(', ') : 'OK'),
      });
      wrapCells(row, 'desc');
      const set = new Set(r.flags);
      if (set.has('height')) row.getCell('height').fill = RED;
      if (set.has('gap')) row.getCell('gap').fill = RED;
      // Weight, line height and colour all say something about the type, so they
      // colour the same cell the family does.
      if (set.has('font') || set.has('weight') || set.has('colour'))
        row.getCell('fontPage').fill = RED;
      if (set.has('font-size')) row.getCell('size').fill = RED;
      row.getCell('desc').fill = r.flags.length ? RED : GREEN;
      // Every section carries a crop — red boxes where something is wrong, a grey
      // outline where nothing is being claimed. A row with no image at all means
      // the crop itself failed, not that the section was fine.
      if (r.annotatedPng) {
        const imgId = wb.addImage({ base64: r.annotatedPng.toString('base64'), extension: 'png' });
        const dispW = r.annotatedW || 480;
        const dispH = r.annotatedH || 300;
        ss.addImage(imgId, { tl: { col: shotCol, row: row.number - 1 }, ext: { width: dispW, height: dispH }, editAs: 'oneCell' });
        row.height = Math.min(dispH, 520) * 0.75 + 4;
      }
    }
    ss.views = [{ state: 'frozen', ySplit: 1 }];
  }

  // ---- Text elements sheet (every compared text, not just each section's) ----
  //
  // The Sections sheet above is the overview and stays one row per section: its
  // descriptions summarise, so "14 of 14 texts" is one line rather than fourteen.
  // This is where the fourteen live, for the reader who wants to know *which*
  // text is wrong rather than how many.
  //
  // Only texts that matched a Figma layer appear. One that matched nothing was
  // never compared, and listing it with empty columns would read as a pass.
  if (visual && !visual.error && visual.sections && visual.sections.rows.some((r) => (r.texts || []).length)) {
    const ts = wb.addWorksheet('Text elements');
    ts.columns = [
      { header: 'Section', key: 'section', width: 24 },
      { header: 'Text on the page', key: 'text', width: 40 },
      { header: 'Matched Figma text', key: 'figmaText', width: 40 },
      { header: 'Font — Page', key: 'fontPage', width: 22 },
      { header: 'Font — Figma', key: 'fontFigma', width: 22 },
      { header: 'Size P/F', key: 'size', width: 11 },
      { header: 'Weight P/F', key: 'weight', width: 12 },
      { header: 'Line height P/F', key: 'line', width: 15 },
      { header: 'Colour P/F', key: 'colour', width: 20 },
      { header: 'Left P/F (Δ)', key: 'left', width: 16 },
      { header: 'Box P/F', key: 'box', width: 20 },
      { header: 'Issue', key: 'issue', width: 46 },
    ];
    styleHeader(ts.getRow(1));
    for (const r of visual.sections.rows) {
      for (const t of r.texts || []) {
        const row = ts.addRow({
          section: r.pageLabel || `section ${r.index + 1}`,
          text: t.text || '',
          figmaText: t.figmaText || '',
          fontPage: t.fontPage || '',
          fontFigma: t.fontFigma || '',
          size: pair(t.sizePage, t.sizeFigma),
          weight: pair(t.weightPage, t.weightFigma),
          line: pair(t.linePage, t.lineFigma),
          colour: pair(t.colourPage, t.colourFigma),
          left:
            t.leftPage != null && t.leftFigma != null
              ? `${t.leftPage} / ${t.leftFigma} (${signed(t.leftPage - t.leftFigma)})`
              : '',
          box: t.boxPage && t.boxFigma ? `${dims(t.boxPage)} / ${dims(t.boxFigma)}` : '',
          issue: t.flags.length ? t.flags.join(', ') : 'OK',
        });
        wrapCells(row, 'text', 'figmaText', 'issue');
        // The same colours the Sections sheet uses, cell by cell, so the column
        // that is wrong is the one that is red.
        const set = new Set(t.flags);
        if (set.has('font')) { row.getCell('fontPage').fill = RED; row.getCell('fontFigma').fill = RED; }
        if (set.has('font-size')) row.getCell('size').fill = RED;
        if (set.has('weight')) row.getCell('weight').fill = RED;
        if (set.has('colour')) row.getCell('colour').fill = RED;
        if (set.has('box')) row.getCell('box').fill = RED;
        row.getCell('issue').fill = t.flags.length ? RED : GREEN;
      }
    }
    ts.views = [{ state: 'frozen', ySplit: 1 }];
  }

  // ---- Summary sheet ----
  const sum = wb.addWorksheet('Summary');
  sum.columns = [
    { header: 'Metric', key: 'metric', width: 26 },
    { header: 'Value', key: 'value', width: 48 },
  ];
  styleHeader(sum.getRow(1));
  const rows = [
    ['Site tested', results.startUrl || ''],
    ['Report generated', new Date().toLocaleString()],
    ['Overall result', s.overall || ''],
    ['Pages checked', s.pagesChecked ?? 0],
    ['Failed pages', s.failedPages ?? 0],
    [`Slow pages (${slowPageLabel()})`, s.slowPages ?? 0],
    ['Average load (ms)', s.avgLoadMs ?? 0],
    ['Broken images', s.brokenImages ?? 0],
    ['JS errors', s.jsErrors ?? 0],
    ['External broken links', s.externalBroken ?? 0],
    ['Functionality passed', s.funcPass ?? 0],
    ['Functionality failed', s.funcFail ?? 0],
    ['Functionality skipped', s.funcSkip ?? 0],
  ];
  // Only the categories that actually ran, so a blank row never reads as a
  // clean bill of health for a check that was switched off.
  if (s.a11yIssues != null) {
    rows.push(['Accessibility issues', `${s.a11yIssues} serious/critical across ${s.a11yPagesAudited ?? 0} page(s)`]);
  }
  if (s.seoIssues != null) rows.push(['SEO findings', s.seoIssues]);
  if (s.lcpMs != null) rows.push(['Worst LCP (ms)', s.lcpMs]);
  if (s.cls != null) rows.push(['Worst CLS', s.cls]);
  if (s.mobilePagesChecked != null) {
    rows.push(['Mobile pages checked', s.mobilePagesChecked]);
    rows.push(['Mobile pages scrolling sideways', s.mobileOverflow ?? 0]);
  }
  if (results.tls) rows.push(['Certificate', results.tls.detail]);
  // The layout's content width. One row, not one per section, because a
  // container repeats down a page — and it is the number a designer reads off
  // Figma's dev mode and expects the build to hold.
  const content = visual && visual.sections && visual.sections.content;
  if (content) {
    rows.push([
      'Content width',
      `page ${content.pageWidth}px vs Figma ${content.figmaWidth}px ` +
        `(${signed(content.widthDiff)}px)`,
    ]);
    // "Content starts at" used to follow: where the container begins, red past
    // 12px. It was retired with the per-text left edge — see compareOneText.
  }
  rows.forEach((r) => sum.addRow({ metric: r[0], value: r[1] }));
  // Colour the rows whose value is a verdict rather than a count.
  sum.eachRow((row) => {
    const label = String(row.getCell('metric').value || '');
    if (content && label === 'Content width') {
      row.getCell('value').fill = Math.abs(content.widthDiff) > 12 ? RED : GREEN;
    }
    if (label === 'Certificate' && results.tls) row.getCell('value').fill = results.tls.ok ? GREEN : RED;
    if (label === 'Worst LCP (ms)' && s.lcpMs != null) row.getCell('value').fill = s.lcpMs > VITALS_THRESHOLDS.lcp.poor ? RED : s.lcpMs > VITALS_THRESHOLDS.lcp.good ? AMBER : GREEN;
    if (label === 'Worst CLS' && s.cls != null) row.getCell('value').fill = s.cls > VITALS_THRESHOLDS.cls.poor ? RED : s.cls > VITALS_THRESHOLDS.cls.good ? AMBER : GREEN;
  });
  const overallCell = sum.getCell('B4');
  overallCell.fill = (s.overall || '').startsWith('PASS') ? GREEN : RED;
  overallCell.font = { bold: true };

  // ---- Issues sheet (every problem found, with a screenshot where captured) ----
  const issues = collectIssues(pages, funcs, external, (visual && visual.issues) || []);
  if (issues.length) {
    const is = wb.addWorksheet('Issues');
    is.columns = [
      { header: '#', key: 'n', width: 5 },
      { header: 'Type', key: 'type', width: 22 },
      { header: 'Page / URL', key: 'url', width: 50 },
      { header: 'Description', key: 'desc', width: 60 },
      { header: 'Screenshot', key: 'shot', width: 52 },
    ];
    styleHeader(is.getRow(1));
    issues.forEach((iss, i) => {
      const row = is.addRow({ n: i + 1, type: iss.type, url: iss.url, desc: iss.desc });
      row.getCell('type').fill = iss.slow ? AMBER : RED;
      wrapCells(row, 'desc', 'url');
      // Embed the page screenshot (viewport JPEG, ~1366×900) scaled to fit.
      if (iss.screenshot) {
        const b64 = iss.screenshot.split(',')[1];
        if (b64) {
          const imgId = wb.addImage({ base64: b64, extension: 'jpeg' });
          const dispW = 360;
          const dispH = Math.round((dispW * 900) / 1366); // ≈ 237
          is.addImage(imgId, {
            tl: { col: 4, row: row.number - 1 },
            ext: { width: dispW, height: dispH },
            editAs: 'oneCell',
          });
          row.height = dispH * 0.75 + 6; // points ≈ pixels * 0.75
        }
      }
    });
    is.views = [{ state: 'frozen', ySplit: 1 }];
  }

  // ---- Accessibility sheet ----
  // One row per (rule, element), matching how the issue diff counts them, so
  // "3 fixed" in the dashboard means three rows gone from here.
  const a11yRows = pages.flatMap((p) => (p.a11y || []).map((v) => ({ page: p.url || '', ...v })));
  const a11yAudited = pages.filter((p) => p.a11y != null);
  if (a11yAudited.length) {
    const as = wb.addWorksheet('Accessibility');
    as.columns = [
      { header: 'Impact', key: 'impact', width: 10 },
      { header: 'Rule', key: 'rule', width: 26 },
      { header: 'Page', key: 'page', width: 46 },
      { header: 'Element', key: 'target', width: 44 },
      { header: 'What is wrong', key: 'help', width: 46 },
      { header: 'How to fix', key: 'summary', width: 60 },
      { header: 'Reference', key: 'ref', width: 44 },
    ];
    styleHeader(as.getRow(1));
    for (const v of a11yRows) {
      const row = as.addRow({
        impact: (v.impact || '').toUpperCase(),
        rule: v.id,
        page: v.page,
        target: v.target,
        help: v.help,
        summary: v.summary,
        ref: v.helpUrl || '',
      });
      row.getCell('impact').fill = v.impact === 'critical' ? RED : AMBER;
      wrapCells(row, 'target', 'help', 'summary', 'page');
    }
    if (!a11yRows.length) {
      as.addRow({ impact: 'NONE', rule: '—', page: '', help: 'No serious or critical WCAG A/AA violations found' })
        .getCell('impact').fill = GREEN;
    }
    // The impact levels that were counted but deliberately not raised.
    const totals = a11yAudited.reduce(
      (acc, p) => {
        const c = p.a11yCounts || {};
        for (const k of ['critical', 'serious', 'moderate', 'minor']) acc[k] += c[k] || 0;
        return acc;
      },
      { critical: 0, serious: 0, moderate: 0, minor: 0 }
    );
    as.addRow({});
    as.addRow({
      impact: 'TOTALS',
      rule: `${a11yAudited.length} page(s) audited`,
      help: `critical ${totals.critical}, serious ${totals.serious}, moderate ${totals.moderate}, minor ${totals.minor}`,
      summary: 'Moderate and minor findings are counted but not listed individually.',
    }).font = { italic: true };
    as.views = [{ state: 'frozen', ySplit: 1 }];
  }

  // ---- SEO sheet ----
  const seoAudited = pages.filter((p) => p.seo != null);
  if (seoAudited.length) {
    const ss2 = wb.addWorksheet('SEO');
    ss2.columns = [
      { header: 'Page', key: 'page', width: 50 },
      { header: 'Title', key: 'title', width: 40 },
      { header: 'Meta description', key: 'desc', width: 50 },
      { header: 'H1 count', key: 'h1', width: 10 },
      { header: 'Findings', key: 'findings', width: 70 },
    ];
    styleHeader(ss2.getRow(1));
    for (const p of seoAudited) {
      const meta = p.seoMeta || {};
      const row = ss2.addRow({
        page: p.url || '',
        title: meta.title || '',
        desc: meta.description == null ? '(none)' : meta.description,
        h1: meta.h1Count ?? '',
        findings: (p.seo || []).map((f) => `• ${f.detail}`).join('\n') || 'No issues found',
      });
      row.getCell('findings').fill = (p.seo || []).length ? RED : GREEN;
      if (meta.h1Count === 0 || meta.h1Count > 1) row.getCell('h1').fill = RED;
      wrapCells(row, 'page', 'title', 'desc', 'findings');
    }
    ss2.views = [{ state: 'frozen', ySplit: 1 }];
  }

  // ---- Mobile sheet ----
  if ((results.mobile || []).length) {
    const ms2 = wb.addWorksheet('Mobile');
    ms2.columns = [
      { header: 'Page', key: 'page', width: 50 },
      { header: 'Load (ms)', key: 'loadMs', width: 11 },
      { header: 'Sideways scroll', key: 'overflow', width: 16 },
      { header: 'Widest element', key: 'widest', width: 34 },
      { header: 'Viewport tag', key: 'viewport', width: 13 },
      { header: 'LCP', key: 'lcp', width: 18 },
      { header: 'CLS', key: 'cls', width: 16 },
      { header: 'Small tap targets', key: 'taps', width: 56 },
    ];
    styleHeader(ms2.getRow(1));
    for (const m of results.mobile) {
      const taps = m.tapTargetsTooSmall || [];
      const row = ms2.addRow({
        page: m.url || '',
        loadMs: m.loadMs ?? '',
        overflow: m.error ? 'ERR' : m.overflowPx > 0 ? `${m.overflowPx}px` : 'none',
        widest: m.widest ? `${m.widest.selector} (${m.widest.width}px)` : '',
        viewport: m.hasViewportMeta === false ? 'MISSING' : 'yes',
        lcp: vitalsCell(m.vitals, 'lcp'),
        cls: vitalsCell(m.vitals, 'cls'),
        taps: taps.map((t) => `${t.label} (${t.w}×${t.h})`).join('\n') || 'all at least 24×24',
      });
      row.getCell('overflow').fill = m.overflowPx > 0 || m.error ? RED : GREEN;
      if (m.hasViewportMeta === false) row.getCell('viewport').fill = RED;
      if (taps.length) row.getCell('taps').fill = AMBER;
      const lcpRating = m.vitals && m.vitals.lcpRating;
      if (lcpRating) row.getCell('lcp').fill = RATING_FILL[lcpRating];
      wrapCells(row, 'page', 'widest', 'taps');
    }
    ms2.views = [{ state: 'frozen', ySplit: 1 }];
  }

  // ---- Pages sheet ----
  const ps = wb.addWorksheet('Pages');
  ps.columns = [
    { header: 'Status', key: 'status', width: 9 },
    { header: 'OK', key: 'ok', width: 6 },
    { header: 'Load (ms)', key: 'loadMs', width: 11 },
    { header: 'TTFB (ms)', key: 'ttfb', width: 11 },
    { header: 'DOM ready (ms)', key: 'domReady', width: 14 },
    { header: 'LCP', key: 'lcp', width: 18 },
    { header: 'CLS', key: 'cls', width: 16 },
    { header: 'Requests', key: 'requests', width: 10 },
    { header: 'Weight (MB)', key: 'weight', width: 12 },
    { header: 'URL', key: 'url', width: 60 },
    { header: 'Title', key: 'title', width: 34 },
    { header: 'Broken images', key: 'brokenImages', width: 14 },
    { header: 'JS errors', key: 'jsErrors', width: 11 },
    { header: 'A11y', key: 'a11y', width: 8 },
    { header: 'SEO', key: 'seo', width: 8 },
    { header: 'Error', key: 'error', width: 40 },
    { header: 'Performance notes', key: 'perfNotes', width: 70 },
  ];
  styleHeader(ps.getRow(1));
  for (const p of pages) {
    const perf = p.perf || {};
    const t = perf.timing || {};
    const row = ps.addRow({
      status: p.error ? 'ERR' : (p.status ?? '?'),
      ok: p.ok ? 'Yes' : 'No',
      loadMs: p.loadMs ?? 0,
      ttfb: t.ttfb ?? '',
      domReady: t.domContentLoaded ?? '',
      lcp: vitalsCell(p.vitals, 'lcp'),
      cls: vitalsCell(p.vitals, 'cls'),
      requests: perf.requestCount ?? '',
      weight: weightMB(perf),
      url: p.url || '',
      title: p.title || '',
      brokenImages: p.brokenImages?.length ?? 0,
      jsErrors: p.jsErrors?.length ?? 0,
      // Blank, not zero, when the category did not run for this page.
      a11y: p.a11y ? p.a11y.length : '',
      seo: p.seo ? p.seo.length : '',
      error: p.error || '',
      perfNotes: perfNotes(p),
    });
    row.getCell('status').fill = p.ok ? GREEN : RED;
    if ((p.loadMs ?? 0) > SLOW_PAGE_MS) row.getCell('loadMs').fill = AMBER;
    if ((t.ttfb ?? 0) > SLOW_TTFB_MS) row.getCell('ttfb').fill = AMBER;
    if (p.vitals && p.vitals.lcpRating) row.getCell('lcp').fill = RATING_FILL[p.vitals.lcpRating];
    if (p.vitals && p.vitals.clsRating) row.getCell('cls').fill = RATING_FILL[p.vitals.clsRating];
    if (p.a11y && p.a11y.length) row.getCell('a11y').fill = RED;
    if (p.seo && p.seo.length) row.getCell('seo').fill = RED;
    wrapCells(row, 'perfNotes');
  }
  ps.autoFilter = 'A1:Q1';
  ps.views = [{ state: 'frozen', ySplit: 1 }];

  // ---- Slow Pages sheet (only if any page is over the threshold) ----
  const slowPages = pages.filter((p) => (p.loadMs ?? 0) > SLOW_PAGE_MS);
  if (slowPages.length) {
    const sp = wb.addWorksheet('Slow Pages');
    sp.columns = [
      { header: 'URL', key: 'url', width: 55 },
      { header: 'Load (ms)', key: 'loadMs', width: 11 },
      { header: 'TTFB (ms)', key: 'ttfb', width: 11 },
      { header: 'Requests', key: 'requests', width: 10 },
      { header: 'Weight (MB)', key: 'weight', width: 12 },
      { header: 'Diagnosis', key: 'diagnosis', width: 60 },
      { header: 'Slowest resources', key: 'slowest', width: 55 },
      { header: 'Largest resources', key: 'largest', width: 55 },
    ];
    styleHeader(sp.getRow(1));
    const fmtRes = (list, key) =>
      (list || [])
        .filter((r) => (key === 'ms' ? r.ms > 0 : r.kb > 0))
        .slice(0, 5)
        .map((r) => `${shortUrl(r.url)} — ${r.ms}ms, ${r.kb}KB${r.type ? ' (' + r.type + ')' : ''}`)
        .join('\n');
    for (const p of slowPages) {
      const perf = p.perf || {};
      const t = perf.timing || {};
      const row = sp.addRow({
        url: p.url || '',
        loadMs: p.loadMs ?? 0,
        ttfb: t.ttfb ?? '',
        requests: perf.requestCount ?? '',
        weight: weightMB(perf),
        diagnosis: perfNotes(p),
        slowest: fmtRes(perf.slowest, 'ms'),
        largest: fmtRes(perf.largest, 'kb'),
      });
      row.getCell('loadMs').fill = AMBER;
      if ((t.ttfb ?? 0) > SLOW_TTFB_MS) row.getCell('ttfb').fill = AMBER;
      wrapCells(row, 'diagnosis', 'slowest', 'largest');
    }
    sp.views = [{ state: 'frozen', ySplit: 1 }];
  }

  // ---- Functionality sheet ----
  // Built-in tests and your own automated test cases share this sheet; the
  // Source column says which is which.
  const fs = wb.addWorksheet('Functionality');
  fs.columns = [
    { header: 'Test', key: 'name', width: 30 },
    { header: 'Source', key: 'source', width: 14 },
    { header: 'Status', key: 'status', width: 10 },
    { header: 'Detail', key: 'detail', width: 80 },
  ];
  styleHeader(fs.getRow(1));
  for (const f of funcs) {
    const row = fs.addRow({
      name: f.name || '',
      source: f.custom ? 'Your test case' : 'Built-in',
      status: (f.status || '').toUpperCase(),
      detail: f.detail || '',
    });
    row.getCell('status').fill = statusFill(f.status);
    wrapCells(row, 'detail');
  }
  fs.views = [{ state: 'frozen', ySplit: 1 }];

  // ---- Manual test cases sheet (only when a checklist was filled in) ----
  if (manual && manual.length) {
    const ms = wb.addWorksheet('Manual Test Cases');
    ms.columns = [
      { header: '#', key: 'n', width: 5 },
      { header: 'Test case', key: 'title', width: 34 },
      { header: 'Steps', key: 'steps', width: 46 },
      { header: 'Expected result', key: 'expected', width: 40 },
      { header: 'Result', key: 'status', width: 11 },
      { header: 'Note', key: 'note', width: 44 },
      { header: 'Checked by', key: 'by', width: 16 },
    ];
    styleHeader(ms.getRow(1));
    manual.forEach((m, i) => {
      const row = ms.addRow({
        n: i + 1,
        title: m.title || '',
        steps: m.steps || '',
        expected: m.expected || '',
        status: (m.status || 'not checked').toUpperCase(),
        note: m.note || '',
        by: m.marked_by || '',
      });
      row.getCell('status').fill = statusFill(m.status);
      wrapCells(row, 'steps', 'expected', 'note');
    });
    ms.views = [{ state: 'frozen', ySplit: 1 }];
  }

  // ---- External links sheet (only if any were checked) ----
  if (external.length) {
    const es = wb.addWorksheet('External Links');
    es.columns = [
      { header: 'OK', key: 'ok', width: 6 },
      { header: 'Status', key: 'status', width: 9 },
      { header: 'URL', key: 'url', width: 80 },
    ];
    styleHeader(es.getRow(1));
    for (const l of external) {
      const row = es.addRow({
        ok: l.ok ? 'Yes' : 'No',
        status: l.status ?? 'ERR',
        url: l.url || '',
      });
      row.getCell('ok').fill = l.ok ? GREEN : RED;
    }
    es.autoFilter = 'A1:C1';
    es.views = [{ state: 'frozen', ySplit: 1 }];
  }

  return wb;
}

// Turn the start URL into a safe filename slug for the .xlsx download.
export function reportFilename(startUrl) {
  let host = 'site';
  try {
    host = new URL(startUrl).hostname.replace(/^www\./, '');
  } catch {
    /* keep default */
  }
  const stamp = new Date().toISOString().slice(0, 10);
  return `site-tester-${host}-${stamp}.xlsx`.replace(/[^a-z0-9._-]/gi, '-');
}
