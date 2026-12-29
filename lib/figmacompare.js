// The Figma comparison: a design frame against the built page.
//
// This lived inside server.js, reachable only through the Compare endpoints,
// while every function it calls was already here in lib/. It moved because a
// *run* performs it now — a Design Match run attaches the result so the run's
// Excel carries the Visual Comparison and Sections sheets — and a run has no
// HTTP route to go through.
//
// Nothing about the comparison changed in the move. lib/runner.js is what calls
// it now.
import {
  extractPageSections,
  fetchFigmaFileNodes,
  parseFigmaSections,
  compareSections,
  annotateSections,
  MAX_VIEWPORT_WIDTH,
} from './sections.js';
import sharp from 'sharp';
import { diffImages, fetchFigmaImage, parseFigmaTarget } from './visualdiff.js';
import { requireFigmaToken } from './figma.js';

/**
 * The viewport width a comparison should be run at, read off the Figma frame.
 *
 * The Compare screen gets this from POST /api/figmaframe before it asks for a
 * comparison, because the browser needs the number to size its own panes. A run
 * has no such round trip, so the answer lives in a function that both use —
 * otherwise the route and the runner would each have their own idea of how wide
 * the page should be opened, and a silent disagreement there is a comparison
 * measured correctly against the wrong thing.
 *
 * Clamped the same way the route clamps it. `tooWide` is reported rather than
 * thrown on: compareAgainstFigma refuses those frames with a message that
 * explains itself, and callers that only want the width should not have to
 * catch.
 */
// A link copied from a single layer (a background rectangle, say) holds no text to compare, and used to report "no differences".
export function assertComparableNode(doc) {
  const name = doc.name ? `“${doc.name}”` : 'that layer';
  if (!(doc.children || []).length) {
    throw new Error(
      `The Figma link points at the layer ${name} (${String(doc.type || 'layer').toLowerCase()}), not a frame. ` +
        'In Figma, select the page’s top-level frame and copy its link.'
    );
  }
  const hasText = (n) => n.visible !== false && (n.type === 'TEXT' || (n.children || []).some(hasText));
  if (!hasText(doc)) {
    throw new Error(`The Figma frame ${name} has no text in it, so there is nothing to compare the page against.`);
  }
}

export async function resolveFrameWidth({ figmaUrl, token }) {
  const { fileKey, nodeId } = parseFigmaTarget(figmaUrl || '');
  const doc = await fetchFigmaFileNodes({ fileKey, nodeId, token });
  const { frameWidth, frameHeight } = parseFigmaSections(doc);
  if (!frameWidth) {
    throw new Error('That Figma node has no width — open a frame and copy its link');
  }
  return {
    name: doc.name || '',
    frameWidth,
    frameHeight,
    captureWidth: Math.max(320, Math.min(frameWidth, MAX_VIEWPORT_WIDTH)),
    tooWide: frameWidth > MAX_VIEWPORT_WIDTH,
    maxWidth: MAX_VIEWPORT_WIDTH,
  };
}

export async function compareAgainstFigma({ pageUrl, figmaUrl, w }) {
  const { fileKey, nodeId } = parseFigmaTarget(figmaUrl || '');
  const token = requireFigmaToken();
  // Fetch everything we need concurrently: Figma rendered image, Figma node
  // tree (for the spec), and the page (screenshot + DOM sections in one load).
  const figmaDocP = fetchFigmaFileNodes({ fileKey, nodeId, token });
  const [figmaPng, figmaDoc, pageData] = await Promise.all([
    fetchFigmaImage({ fileKey, nodeId, token }),
    figmaDocP,
    // Best-effort: a design that cannot be compared is refused below, in words, and a lookup that fails only costs the hover check.
    extractPageSections(pageUrl, w, { probe: (secs, hoverColours) => addHoverColours(secs, figmaDocP, hoverColours).catch(() => {}) }),
  ]);
  assertComparableNode(figmaDoc);
  const pagePng = pageData.screenshotPng;
  const figmaParse = parseFigmaSections(figmaDoc);

  // Decline rather than compare. Past this width the frame is not describing a
  // viewport, so every geometry number below it would be measured correctly
  // and mean nothing. The QA half is unaffected and still reports.
  if (figmaParse.frameWidth > MAX_VIEWPORT_WIDTH) {
    throw new Error(
      `Figma frame is ${figmaParse.frameWidth}px wide — wider than any real screen ` +
        `(max ${MAX_VIEWPORT_WIDTH}px). It is probably drawn at 2x. Open a frame at its ` +
        `true viewport width to get a visual diff.`
    );
  }

  // Normalise the pixel-diff at the width the user chose (capped to keep memory
  // bounded), so the reported "Compared width" matches their selection.
  const diffWidth = Math.min(w, 2000);
  const d = await diffImages(figmaPng, pagePng, { width: diffWidth });

  // Section-by-section spec comparison + a red-box annotated screenshot for
  // each flagged section.
  const cmp = compareSections(pageData.sections, figmaParse.sections, {
    frameHeight: figmaParse.frameHeight,
  });
  await annotateSections({ pagePng, pageSecs: pageData.sections, rows: cmp.rows });

  return {
    figmaUrl,
    pageUrl,
    width: d.width,
    height: d.height,
    // The viewport the page was captured at, and the frame that decided it.
    // `width` above is the diff's own normalised width (capped at 2000), which
    // is an implementation detail — captureWidth is the number that explains
    // the comparison, so it is the one the UI shows.
    captureWidth: w,
    frameWidth: figmaParse.frameWidth,
    mismatch: d.mismatch,
    changed: d.changed,
    total: d.total,
    // The above-the-fold figures, which diffImages computes and this function
    // used to drop on the floor. Without them report.js's `const long =
    // visual.longPage && visual.mismatchTop != null` was always false, so the
    // whole-page mismatch was always the one judged — the exact failure the
    // comment above that line says it was written to prevent, because a long
    // page drifts vertically against the frame for legitimate reasons. Measured:
    // a 9000px page at 40% was graded "Significant differences" in red.
    mismatchTop: d.mismatchTop,
    topHeight: d.topHeight,
    longPage: d.longPage,
    figmaPng,
    pagePng,
    diffPng: d.diffPng,
    sections: cmp,
  };
}

/**
 * The hover colour of each page text whose colour does not match the design,
 * set on the text as `hoverColour` for compareOneText to read.
 *
 * Done as a trial comparison while the page is still open, so that only the
 * texts that fail are looked at again. Each look restyles the page; measured on
 * hf4you, every text on the page took 7.5 seconds, the handful that fail a few
 * milliseconds. The trial's result is thrown away; compareAgainstFigma compares
 * again with the colours in place.
 */
export async function addHoverColours(pageSecs, figmaDocP, hoverColours) {
  const figmaDoc = await figmaDocP;
  const figmaParse = parseFigmaSections(figmaDoc);
  const trial = compareSections(pageSecs, figmaParse.sections, { frameHeight: figmaParse.frameHeight });
  // A row's `rect` is its page text's own rect object, which is how a row finds its way back to the text.
  const byRect = new Map(pageSecs.flatMap((s) => s.texts || []).map((t) => [t.rect, t]));
  const off = trial.rows
    .flatMap((r) => r.texts || [])
    .filter((t) => (t.flags || []).includes('colour'))
    .map((t) => byRect.get(t.rect))
    .filter((t) => t && t.ref != null);
  if (!off.length) return;
  const colours = await hoverColours([...new Set(off.map((t) => t.ref))]);
  for (const t of off) if (colours[t.ref]) t.hoverColour = colours[t.ref];
}

/* ---------------- Keeping a comparison small enough to store ----------------
 *
 * A comparison holds full-page renders: the Figma image, the page screenshot,
 * the diff, and a crop per flagged section. At 1920px on a tall page that is
 * hundreds of megabytes, which is fine in the memory cache the Compare screen
 * reads from and impossible in a run's stored results.
 *
 * Two things make it storable, and both are required:
 *
 *   Size. The report embeds the three main images at 520px wide and each
 *   section crop at about 480px (lib/report.js), so everything above roughly
 *   twice that is detail no reader ever sees. Downscaled here, the workbook is
 *   byte-for-byte the same to look at.
 *
 *   Encoding. `results` is JSON.stringify'd before it is gzipped (lib/db.js), and
 *   a Buffer through JSON becomes {"type":"Buffer","data":[…]} — one decimal
 *   number per byte, several times larger than the image. So these are base64
 *   strings, the way the crawl already stores page screenshots.
 *
 *   Bare base64, with no `data:` prefix: buildWorkbook calls `.toString('base64')`
 *   on whatever it is given, and String#toString ignores its argument, so a bare
 *   string passes through untouched while a prefixed one would reach ExcelJS
 *   with `data:image/png;base64,` still attached and fail to embed.
 */

/** Twice the width the report displays these at — see the note above. */
const STORED_MAIN_WIDTH = 1040;
const STORED_SECTION_WIDTH = 960;

async function shrinkToBase64(png, width) {
  if (!png) return null;
  try {
    const img = sharp(png);
    const meta = await img.metadata();
    // Never upscale: a frame narrower than the cap is already as small as it gets.
    const out =
      meta.width && meta.width > width
        ? await img.resize({ width, withoutEnlargement: true }).png({ compressionLevel: 9 }).toBuffer()
        : await img.png({ compressionLevel: 9 }).toBuffer();
    return out.toString('base64');
  } catch {
    // A comparison that rendered is worth keeping without one of its pictures.
    return null;
  }
}

/**
 * The same comparison, small enough to live in a run's stored results.
 *
 * Returns a copy: the caller may still be holding the full-size original, and
 * the Compare screen's in-memory cache must keep its own.
 */
export async function shrinkVisualForStorage(visual) {
  if (!visual || visual.error) return visual;
  const [figmaPng, pagePng, diffPng] = await Promise.all([
    shrinkToBase64(visual.figmaPng, STORED_MAIN_WIDTH),
    shrinkToBase64(visual.pagePng, STORED_MAIN_WIDTH),
    shrinkToBase64(visual.diffPng, STORED_MAIN_WIDTH),
  ]);
  const rows = await Promise.all(
    ((visual.sections && visual.sections.rows) || []).map(async (r) => ({
      ...r,
      annotatedPng: await shrinkToBase64(r.annotatedPng, STORED_SECTION_WIDTH),
    }))
  );
  return {
    ...visual,
    figmaPng,
    pagePng,
    diffPng,
    sections: visual.sections ? { ...visual.sections, rows } : visual.sections,
  };
}
