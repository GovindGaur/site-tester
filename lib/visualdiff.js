// Visual comparison between a Figma frame and a rendered page:
//  - parseFigmaTarget: pull the file key + node id out of a Figma URL
//  - isFigmaShareLink / verifyFigmaToken: check a link and a token before use
//  - fetchFigmaImage: render that node to a PNG via the Figma REST API
//  - diffImages: pixel-diff two PNGs (normalised to the same size) and return a
//    red-highlighted diff image plus a mismatch ratio.
import sharp from 'sharp';
import pixelmatch from 'pixelmatch';

import { fetchFigmaBody } from './figma.js';

export function parseFigmaTarget(url) {
  let fileKey = null;
  let nodeId = null;
  try {
    const m = String(url).match(/figma\.com\/(?:file|proto|design|board)\/([A-Za-z0-9]+)/);
    if (m) fileKey = m[1];
    const nm = String(url).match(/node-id=([^&]+)/);
    if (nm) nodeId = decodeURIComponent(nm[1]).replace(/-/g, ':');
  } catch {
    /* ignore */
  }
  return { fileKey, nodeId };
}

/**
 * Is this actually a Figma share link, as opposed to a string a key can be
 * scraped out of?
 *
 * parseFigmaTarget above is an extractor, and deliberately lenient: it is handed
 * whatever somebody pasted into the Compare form, where a key that turns out to
 * be wrong simply fails to fetch and nothing is kept. That leniency is a
 * substring match, so it also says yes to
 *
 *   https://evil.example.com/?next=figma.com/design/abc   (in the query string)
 *   https://notfigma.com/design/abc                       (hostname suffix)
 *   javascript:alert(1)//figma.com/design/abc             (not even http)
 *
 * Harmless for a value used once and thrown away — the fetch goes to Figma's own
 * API with the extracted key, never to the host that was pasted. Not harmless
 * for one stored against a site and shown back as the design that site is
 * measured against, so anything persisted is checked through here as well.
 *
 * The host test is on the parsed hostname rather than the raw string, which is
 * what makes `notfigma.com` and `figma.com.attacker.net` fail where a substring
 * match passes them. Subdomains are allowed — that is a real suffix of a real
 * hostname, not of arbitrary text.
 */
export function isFigmaShareLink(url) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'figma.com' && !host.endsWith('.figma.com')) return false;
  return !!parseFigmaTarget(url).fileKey;
}

// Does Figma accept this token at all?
//
// /v1/me answers for the token alone and says nothing about any file, which is
// exactly what makes it worth a separate call: a 403 from the images or nodes
// endpoint cannot tell "this token is wrong" from "this token is fine but cannot
// see this file", and those have different fixes. Asking before a file is
// involved separates them.
//
// A rejection is a *result*, not an error — it is the answer we went looking
// for, and the caller wants to report it. Only being unable to ask at all
// (network down, Figma slow, an unexpected status) throws, because "we could not
// check" must never be shown as "your token is bad".
export async function verifyFigmaToken(token) {
  if (!token) return { valid: false, reason: 'no token was given' };

  let r;
  try {
    r = await fetch('https://api.figma.com/v1/me', {
      headers: { 'X-Figma-Token': token },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    if (err.name === 'TimeoutError') throw new Error('Figma did not respond in time');
    throw err;
  }

  if (r.status === 401 || r.status === 403) {
    return {
      valid: false,
      reason: 'Figma rejected it — it may be expired, revoked, or copied incompletely',
    };
  }
  if (!r.ok) throw new Error(`Figma API returned ${r.status}`);

  // The handle, not the email. It confirms *which* account the token belongs to,
  // which is the useful part when you keep more than one, without reading back
  // an address to whoever happened to paste the token.
  const me = await r.json().catch(() => ({}));
  return { valid: true, handle: me.handle || '' };
}

// Render a single node to PNG through the Figma API. Requires a personal access
// token (https://www.figma.com/developers/api#access-tokens).
export async function fetchFigmaImage({ fileKey, nodeId, token, scale = 1 }) {
  if (!token) throw new Error('No Figma access token provided');
  if (!fileKey) throw new Error('Could not read the Figma file key from the link');
  if (!nodeId) throw new Error('Figma link has no node-id (open a specific frame and copy its link)');

  // Rendering a large frame can take a while, so allow a generous timeout and
  // surface a clear message if Figma is still too slow.
  const api =
    `https://api.figma.com/v1/images/${fileKey}` +
    `?ids=${encodeURIComponent(nodeId)}&format=png&scale=${scale}`;
  let r;
  try {
    r = await fetch(api, {
      headers: { 'X-Figma-Token': token },
      signal: AbortSignal.timeout(90000),
    });
  } catch (err) {
    if (err.name === 'TimeoutError')
      throw new Error('Figma took too long to render this frame — try a smaller/simpler frame');
    throw err;
  }
  if (r.status === 403) throw new Error('Figma API 403 — token invalid or lacks access to this file');
  if (r.status === 404) throw new Error('Figma API 404 — file or node not found (check the link)');
  if (!r.ok) throw new Error(`Figma API returned ${r.status}`);
  const data = await r.json();
  if (data.err) throw new Error(`Figma API: ${data.err}`);
  const imgUrl = data.images && data.images[nodeId];
  if (!imgUrl) throw new Error('Figma returned no image for that node id (open the frame and copy its link)');

  // The big transfer: the whole frame as a PNG, several megabytes for a long
  // page. Timed by stalls rather than by a flat limit — see fetchFigmaBody.
  const { res: img, body } = await fetchFigmaBody(imgUrl, {
    what: 'Downloading the rendered design from Figma',
    retries: 1,
  });
  if (!img.ok) throw new Error(`Fetching rendered Figma image failed (${img.status})`);
  return body;
}

// Normalise both images to a common width/height and pixel-diff them.
export async function diffImages(figmaPng, pagePng, { width = 1200 } = {}) {
  const W = width;
  const a = await sharp(figmaPng).resize({ width: W }).png().toBuffer({ resolveWithObject: true });
  const b = await sharp(pagePng).resize({ width: W }).png().toBuffer({ resolveWithObject: true });
  const H = Math.min(a.info.height, b.info.height);

  const crop = (buf) =>
    sharp(buf).extract({ left: 0, top: 0, width: W, height: H }).ensureAlpha().raw().toBuffer();
  const [aRaw, bRaw] = await Promise.all([crop(a.data), crop(b.data)]);

  const diff = Buffer.alloc(W * H * 4);
  const changed = pixelmatch(aRaw, bRaw, diff, W, H, {
    threshold: 0.15,
    includeAA: false,
    alpha: 0.35,
    diffColor: [255, 40, 60],
  });
  const diffPng = await sharp(diff, { raw: { width: W, height: H, channels: 4 } })
    .png()
    .toBuffer();

  // The same comparison over the first screenful only.
  //
  // pixelmatch compares (x,y) against (x,y), so it is only measuring design
  // difference while the two images are still aligned. A built page carries more
  // content than the frame in places and less in others, and that drift
  // accumulates downwards — measured on a case study page, from 21px at the top
  // to 793px at the bottom. Fed a page against a copy of itself shifted 400px,
  // pixelmatch reports 46.3% on pixel-identical content.
  //
  // So the whole-page figure on a long page is largely a measure of alignment.
  // The top of the page has no drift to accumulate yet, which makes this the
  // number that still means what a reader thinks the headline means.
  const topH = Math.min(FOLD_PX, H);
  const changedTop = pixelmatch(
    aRaw.subarray(0, W * topH * 4),
    bRaw.subarray(0, W * topH * 4),
    null,
    W,
    topH,
    { threshold: 0.15, includeAA: false }
  );

  return {
    mismatch: changed / (W * H),
    changed,
    total: W * H,
    width: W,
    height: H,
    diffPng,
    figmaHeight: a.info.height,
    pageHeight: b.info.height,
    // Above the fold, where the two images are still aligned.
    mismatchTop: changedTop / (W * topH),
    topHeight: topH,
    // Whether this comparison is long enough for drift to dominate the
    // whole-page number. Two screenfuls is where it stops being a fair summary.
    longPage: H > FOLD_PX * 2,
  };
}

// One screenful at desktop height. The band of the page where a mismatch
// percentage is still comparing like with like.
const FOLD_PX = 1080;
