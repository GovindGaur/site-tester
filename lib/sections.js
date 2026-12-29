// Section-by-section comparison between a Figma frame and a rendered page.
//  - extractPageSections: walk the live DOM for sections + typography + geometry
//  - fetchFigmaFileNodes / parseFigmaSections: same, from the Figma file tree
//  - compareSections: pair sections by matching text content and flag type/height/gap diffs
//  - annotateSections: box flagged sections in red on the page screenshot, the rest in grey
import sharp from 'sharp';
import { withPreparedPage } from './screenshot.js';
import { fetchFigmaBody } from './figma.js';

// ---- Live page ----------------------------------------------------------

// Measures the sections *and* takes the screenshot from one page load, so the
// geometry and the pixels the report annotates always agree.
//
// `probe(sections, hoverColours)` runs before the page closes: a caller that
// needs a second look at some texts asks for it there. See readHoverColours.
export function extractPageSections(url, width = 1440, { probe = null } = {}) {
  return withPreparedPage(url, width, async (page) => {
    const sections = await page.evaluate(() => {
      const vwInner = window.innerWidth;
      const styleOf = (el) => {
        if (!el) return null;
        const s = getComputedStyle(el);
        return {
          fontFamily: s.fontFamily,
          fontSize: s.fontSize,
          fontWeight: s.fontWeight,
          color: s.color,
          lineHeight: s.lineHeight,
        };
      };
      const isVisible = (el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      };
      const MIN_H = 60;
      const bigThreshold = window.innerHeight * 1.8;
      const qualifies = (el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        return r.height >= MIN_H && r.width >= vwInner * 0.5;
      };
      // Whether descending from `el` to its one qualifying child would leave
      // anything behind. Nothing else of any size beside it means the child is
      // the parent redrawn — a layout wrapper, not a choice.
      const dropsContent = (parent, kept) =>
        [...parent.children].some((k) => {
          if (k === kept) return false;
          const r = k.getBoundingClientRect();
          return r.height >= 24 && r.width >= 24;
        });
      const dropsText = (parent, kept) =>
        [...parent.children].some((k) => {
          if (k === kept || !isVisible(k)) return false;
          const r = k.getBoundingClientRect();
          return r.height >= 24 && r.width >= 24 && (k.innerText || '').trim().length > 0;
        });

      // A single wrapper often holds all the real sections. If a candidate is
      // much taller than the viewport, drill into its block children instead.
      //
      // The depth budget is spent on splits, not on wrappers. It used to be
      // charged for both, and a theme that nests the page body a few divs deep
      // exhausted it before reaching any content: measured on an Elementor page,
      //
      //   section#wrapper > .container > .row > #content-wrapper >
      //   section#main > section#content > .elementor > six real sections
      //
      // is six wrappers before the split, each one the whole page with nothing
      // beside it. Five levels of budget ran out one level short, so the entire
      // 4722px body was reported as a single section and the report compared
      // three sections — header, everything, footer — against the design's
      // eight. Peeling a wrapper cannot go wrong the way splitting can: it
      // returns the same pixels with a shorter ancestry, so it is free.
      const explode = (el, depth) => {
        const r = el.getBoundingClientRect();
        if (depth < 5 && r.height > bigThreshold) {
          const kids = [...el.children].filter(qualifies);
          if (kids.length >= 2) return kids.flatMap((k) => explode(k, depth + 1));
          // Unwrap a single wrapper — charged only if a sibling is being
          // dropped to do it, which makes it a choice rather than a peel.
          if (kids.length === 1) {
            // A narrow text column beside the kept child (a product page's details beside its gallery) would be lost.
            if (dropsText(el, kids[0])) return [el];
            return explode(kids[0], dropsContent(el, kids[0]) ? depth + 1 : depth);
          }
        }
        return [el];
      };

      const cands = [
        ...document.querySelectorAll(
          'header, section, footer, main, main > div, [class*="section" i], [class*="hero" i], [class*="banner" i], [data-section]'
        ),
      ].filter(qualifies);
      // Keep only outermost candidates (drop those nested in another candidate)…
      const outer = cands.filter((el) => !cands.some((o) => o !== el && o.contains(el)));
      // …then explode oversized wrappers into their real section children.
      let els = outer.flatMap((el) => explode(el, 0));
      // Dedup by identity and drop any that ended up nested in another kept one.
      els = [...new Set(els)].filter((el, _i, arr) => !arr.some((o) => o !== el && o.contains(el)));

      // Full-width blocks between sections that no selector names, such as an announcement bar beside <header>.
      const spans = els.map((el) => {
        const r = el.getBoundingClientRect();
        return [r.top, r.bottom];
      });
      const strips = [];
      for (const el of document.body.querySelectorAll('*')) {
        if (strips.some((s) => s.contains(el))) continue;
        const r = el.getBoundingClientRect();
        if (r.height < 24 || r.width < vwInner * 0.5 || r.right <= 0 || r.left >= vwInner) continue;
        if (spans.some(([t, b]) => r.top < b - 1 && r.bottom > t + 1)) continue;
        if (!isVisible(el) || getComputedStyle(el).position === 'fixed' || !(el.innerText || '').trim()) continue;
        strips.push(el);
      }
      els = els.concat(strips);

      const picked = els.map((el) => ({ el, r: el.getBoundingClientRect() }));
      picked.sort((a, b) => a.r.top + scrollY - (b.r.top + scrollY));
      picked.splice(40); // cap to keep the report manageable

      // Every text a section could call its heading. Which one it *is* is
      // decided in Node — see pickHeading — so the rule can be tested without
      // standing up a browser, and so both sides of the comparison answer the
      // question the same way.
      const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
      const CANDIDATE_SEL = 'h1,h2,h3,h4,h5,h6,p,span,div,a,li,strong,em,figcaption,blockquote';
      // Largest first, so what a cap drops is the small print. It was 24, and a
      // section holding a product grid lost every label below its names and
      // prices: measured on hf4you's category page, 7 of 45 texts were compared,
      // "More Sizes", "Save £16.00" and both card badges never among them, and the
      // report read as though the grid had been checked.
      const MAX_CANDIDATES = 80;
      // A fading carousel keeps every slide in the DOM; only the one showing is the design's.
      const shownOpacity = (n) => {
        let o = 1;
        for (let a = n; a && o >= 0.5; a = a.parentElement) o *= parseFloat(getComputedStyle(a).opacity) || 0;
        return o;
      };
      // Only elements that write text themselves are considered, and only so
      // many of them. Every wrapper on the page reports its children's
      // textContent, so without this a section of a few hundred divs becomes a
      // few hundred candidates and the nesting check below — which is
      // quadratic — stops being free. Measured: a WordPress page where this
      // ran for minutes before returning.
      const MAX_SCANNED = 300;
      const writesText = (n) => {
        for (const c of n.childNodes) if (c.nodeType === 3 && c.textContent.trim()) return true;
        return false;
      };
      // Where the letters actually are, rather than where the element's box is.
      // A centred heading is a block spanning its container, so its box starts at
      // the container's left edge while the words start half way across — and
      // Figma's text layer hugs the words. Comparing the two reported a heading
      // as 616px out of place when it was centred exactly as drawn.
      const glyphRect = (n) => {
        const range = document.createRange();
        range.selectNodeContents(n);
        const rects = [...range.getClientRects()].filter((r) => r.width && r.height);
        if (!rects.length) return null;
        const left = Math.min(...rects.map((r) => r.left));
        const right = Math.max(...rects.map((r) => r.right));
        const top = Math.min(...rects.map((r) => r.top));
        const bottom = Math.max(...rects.map((r) => r.bottom));
        return {
          top: Math.round(top + scrollY),
          left: Math.round(left + scrollX),
          width: Math.round(right - left),
          height: Math.round(bottom - top),
        };
      };

      // The card or button a text sits in: the nearest element, the text's own
      // included, that draws a box somebody can see. The Figma side answers the
      // same question with the smallest filled layer around the text.
      const opaque = (c) => {
        const m = /rgba?\(([^)]+)\)/.exec(c || '');
        if (!m) return false;
        const parts = m[1].split(/[,\s/]+/).filter(Boolean);
        return parts.length < 4 || parseFloat(parts[3]) > 0;
      };
      const drawsBox = (el) => {
        const s = getComputedStyle(el);
        if (opaque(s.backgroundColor) || s.backgroundImage !== 'none' || s.boxShadow !== 'none') return true;
        // A border on all four sides. One side alone is an underline or a rule,
        // and the Figma side has nothing to pair it with.
        return ['Top', 'Right', 'Bottom', 'Left'].every(
          (side) => parseFloat(s['border' + side + 'Width']) > 0 && s['border' + side + 'Style'] !== 'none' && opaque(s['border' + side + 'Color'])
        );
      };
      // Whether a box holds text a visitor cannot see right now — a closed
      // accordion, a hidden tab, a "read more". Its size then depends on a
      // state, not on a stylesheet. Measured on a real run: an accordion item
      // drawn open in Figma and closed on the page read as "465×72px where the
      // design has 465×161px", a difference nobody can fix.
      const MAX_HIDDEN_SCAN = 200;
      const hidesText = (el) => {
        let scanned = 0;
        for (const d of el.querySelectorAll('*')) {
          if (++scanned > MAX_HIDDEN_SCAN) break;
          if (!d.textContent.trim()) continue;
          if (!d.getClientRects().length) return true;
          const s = getComputedStyle(d);
          if (s.visibility === 'hidden') return true;
          if (d.getBoundingClientRect().height < 2 && s.overflow !== 'visible') return true;
        }
        return false;
      };
      const boxOf = (n, root) => {
        for (let a = n; a; a = a.parentElement) {
          const r = a.getBoundingClientRect();
          // Full-bleed elements are section backgrounds, not boxes anybody sized.
          if (r.width && r.height && r.width < vwInner * 0.98 && drawsBox(a)) {
            if (hidesText(a)) return null;
            return {
              top: Math.round(r.top + scrollY),
              left: Math.round(r.left + scrollX),
              width: Math.round(r.width),
              height: Math.round(r.height),
            };
          }
          if (a === root) break;
        }
        return null;
      };

      // How much of a text a visitor can see: the share of its lines of glyphs
      // inside every ancestor that clips its overflow, and across, inside the
      // viewport. Measured line by line, so a title clamped to two of its three
      // lines is two thirds shown and kept.
      //
      // Across: a carousel lays its next card out beside the window it scrolls
      // in, and only the window shows. Measured on hf4you: the fifth Bestsellers
      // card started at x=1918 of a 1920px viewport, 2px of it on screen, and its
      // price was paired with a label in the design's own clipped fifth card and
      // reported as "25px where the design has 13px".
      //
      // Down: hf4you's category description is a box cut to two lines with "read
      // more", and its remaining paragraphs — "Simple and Practical Bed Base" and
      // the rest, 340px of them — are laid out beneath it and drawn nowhere. One
      // was paired with the design's badge and reported as "16px where the design
      // has 13px" and "300 where the design has 700". Not the viewport down: the
      // page is measured whole, and below the fold is still the page.
      const MIN_SHOWN = 0.5;
      const shownPart = (n) => {
        const range = document.createRange();
        range.selectNodeContents(n);
        const lines = [...range.getClientRects()].filter((r) => r.width && r.height);
        if (!lines.length) return 0;
        let left = 0;
        let right = vwInner;
        let top = -Infinity;
        let bottom = Infinity;
        for (let a = n.parentElement; a; a = a.parentElement) {
          const s = getComputedStyle(a);
          // display: contents has no box of its own to clip with.
          if (s.display === 'contents') continue;
          const ar = a.getBoundingClientRect();
          if (s.overflowX !== 'visible') {
            left = Math.max(left, ar.left);
            right = Math.min(right, ar.right);
          }
          if (s.overflowY !== 'visible') {
            top = Math.max(top, ar.top);
            bottom = Math.min(bottom, ar.bottom);
          }
        }
        let shown = 0;
        let total = 0;
        for (const r of lines) {
          total += r.width * r.height;
          const w = Math.min(r.right, right) - Math.max(r.left, left);
          const h = Math.min(r.bottom, bottom) - Math.max(r.top, top);
          if (w > 0 && h > 0) shown += w * h;
        }
        return total ? shown / total : 0;
      };

      // Every candidate is tagged so a later look at one of them — its hover
      // colour, see readHoverColours — can find the element again. Spelled out
      // here and there: this function runs in the browser and sees no module scope.
      const REF_ATTR = 'data-st-ref';
      let refs = 0;

      const headingCandidates = (root) => {
        const found = [];
        let order = 0;
        for (const n of root.querySelectorAll(CANDIDATE_SEL)) {
          if (found.length >= MAX_SCANNED) break;
          if (!writesText(n)) continue;
          const text = (n.textContent || '').trim().replace(/\s+/g, ' ');
          if (!text) continue;
          const s = getComputedStyle(n);
          if (s.display === 'none' || s.visibility === 'hidden') continue;
          const box = n.getBoundingClientRect();
          if (!box.width || !box.height) continue;
          if (box.right <= 0 || box.left >= vwInner || shownOpacity(n) < 0.5) continue;
          const hr = glyphRect(n) || {
            top: Math.round(box.top + scrollY),
            left: Math.round(box.left + scrollX),
            width: Math.round(box.width),
            height: Math.round(box.height),
          };
          if (shownPart(n) < MIN_SHOWN) continue;
          // A closed <details> keeps its content laid out — a box, a size, a
          // place on the page — and draws none of it. Measured on hf4you: "Read
          // our bed size guide", inside the closed Size Guide accordion, was
          // paired with the design's "Delivery & Returns" row and reported as
          // set in the wrong weight. Only the summary of a closed one shows.
          // checkVisibility answers the same for anything else the browser is
          // skipping rendering of.
          const closed = n.closest('details:not([open])');
          if (closed && !n.closest('summary')) continue;
          if (n.checkVisibility && !n.checkVisibility()) continue;
          n.setAttribute(REF_ATTR, String(refs));
          // Set in more than one size: its textContent runs a smaller label into
          // a bigger price, and its style is the bigger one's. See positionPairs.
          let mixed = false;
          let looked = 0;
          for (const d of n.querySelectorAll('*')) {
            if (++looked > 50) break;
            if (d.textContent.trim() && getComputedStyle(d).fontSize !== s.fontSize) {
              mixed = true;
              break;
            }
          }
          found.push({
            ref: refs++,
            mixed,
            el: n,
            order: order++,
            text,
            isHeading: HEADING_TAGS.has(n.tagName),
            fontSize: Math.round(parseFloat(s.fontSize) || 0),
            fontFamily: s.fontFamily,
            inNav: !!n.closest('nav, [role="navigation"]'),
            ariaHidden: !!n.closest('[aria-hidden="true"]'),
            style: {
              fontFamily: s.fontFamily,
              fontSize: s.fontSize,
              fontWeight: s.fontWeight,
              color: s.color,
              lineHeight: s.lineHeight,
            },
            rect: hr,
            // The element's own box top, not the glyphs'. Figma reports a text
            // layer's box, which includes its leading, so this is the one that
            // lines up with it — measured, after anchoring on glyph tops moved
            // three stretches by up to 60px on display type with tall leading.
            boxTop: Math.round(box.top + scrollY),
            box: boxOf(n, root),
          });
        }
        // Keep the outermost of a nest that renders at one size. A headline split
        // across spans is one heading, not three fragments, and it is the wrapper
        // that holds the whole string.
        return found
          .filter((c) => !found.some((o) => o !== c && o.fontSize === c.fontSize && o.el.contains(c.el)))
          .sort((a, b) => b.fontSize - a.fontSize)
          .slice(0, MAX_CANDIDATES)
          .sort((a, b) => a.order - b.order) // back into document order for the tie-break
          .map(({ el: _el, order: _order, ...rest }) => rest);
      };

      // The content container: the widest box inside a section that is narrower
      // than the viewport. A layout lives in one — a max-width wrapper centred
      // in a full-bleed section — and it is the number somebody reads off Figma's
      // dev mode when they say "this section is 1584 wide".
      //
      // Deliberately measured off boxes rather than text: a heading is a block
      // that fills its container, while the same heading in Figma hugs its
      // glyphs, so comparing text extents would report a difference that is only
      // a difference in how the two tools draw a box.
      const MIN_CONTAINER_RATIO = 0.3;
      const MIN_CONTAINER_H = 40;
      const containerOf = (root) => {
        let best = null;
        for (const n of root.querySelectorAll('*')) {
          const r = n.getBoundingClientRect();
          if (r.height < MIN_CONTAINER_H) continue;
          if (r.width >= vwInner * 0.98 || r.width < vwInner * MIN_CONTAINER_RATIO) continue;
          if (!best || r.width > best.width) {
            best = { left: Math.round(r.left + scrollX), width: Math.round(r.width) };
          }
        }
        return best;
      };

      const out = [];
      let prevBottom = null;
      picked.forEach((p, i) => {
        const el = p.el;
        const r = el.getBoundingClientRect();
        const top = r.top + scrollY;
        out.push({
          index: i,
          container: containerOf(el),
          tag: el.tagName.toLowerCase(),
          className: typeof el.className === 'string' ? el.className.trim() : '',
          top: Math.round(top),
          left: Math.round(r.left + scrollX),
          height: Math.round(r.height),
          width: Math.round(r.width),
          gapAbove: prevBottom == null ? 0 : Math.round(top - prevBottom),
          candidates: headingCandidates(el),
          body: styleOf(el.querySelector('p, li')),
        });
        prevBottom = top + r.height;
      });
      return out;
    });

    const screenshotPng = await page.screenshot({ fullPage: true, type: 'png' });
    const shaped = sections.map(toSection);
    // Asked while the page is still open, and after the screenshot, so nothing
    // a look at hover styles leaves behind can reach the pixels.
    if (probe) await probe(shaped, (refs) => page.evaluate(readHoverColours, refs));
    return { sections: shaped, screenshotPng };
  });
}

// The colour each tagged text turns when the pointer is over it, for those that
// change.
//
// A design often draws one card of a row in its hover state. Measured on hf4you:
// the first "Shop by Bed Size" card is plum with white text in Figma, the page
// shows it at rest, plum on cream, and "Small Single" was reported as #420c30
// where the design has #ffffff — exactly the colour it turns on hover.
//
// Read from the stylesheets rather than by moving a mouse. A real hover runs the
// page's own handlers — a mega menu opens, a slider pauses — and one text at a
// time across a page is seconds of waiting for each to settle. Here every
// `:hover` rule is copied with the pseudo-class spelled as an attribute, of the
// same specificity, and the attribute is set on the text and every ancestor, as
// a pointer over the text would set :hover on all of them. Transitions are off
// while it looks, or the colour read would be the one the fade starts from.
//
// A stylesheet from another origin cannot be read, so its hover rules are not
// seen; a text whose hover lives there is reported as it was before.
function readHoverColours(refs) {
  const REF_ATTR = 'data-st-ref';
  const HOVER_ATTR = 'data-st-hover';
  const rules = [];
  for (const sheet of document.styleSheets) {
    let list;
    try {
      list = sheet.cssRules;
    } catch {
      continue;
    }
    // Not the media feature: `@media (hover: hover)` wraps Tailwind's hover variants.
    for (const r of list) {
      if (r.cssText.includes(':hover')) rules.push(r.cssText.replace(/(?<!\(\s*(?:any-)?hover\s*):hover\b/g, `[${HOVER_ATTR}]`));
    }
  }
  if (!rules.length) return {};
  const style = document.createElement('style');
  style.textContent = '*, *::before, *::after { transition: none !important }\n' + rules.join('\n');
  document.head.appendChild(style);
  const out = {};
  try {
    for (const ref of refs) {
      const el = document.querySelector(`[${REF_ATTR}="${ref}"]`);
      if (!el) continue;
      const before = getComputedStyle(el).color;
      const chain = [];
      for (let a = el; a && a !== document.documentElement; a = a.parentElement) chain.push(a);
      chain.forEach((a) => a.setAttribute(HOVER_ATTR, ''));
      const during = getComputedStyle(el).color;
      chain.forEach((a) => a.removeAttribute(HOVER_ATTR));
      if (during !== before) out[ref] = during;
    }
  } finally {
    style.remove();
  }
  return out;
}

// What a section's heading is, given every text it contains.
//
// The Figma side has always answered this by size: the largest text in a frame
// is its heading (see parseFigmaSections). The page side answered it by markup —
// the first h1–h6, else anything with "title" or "heading" in its class — and on
// a real page the two disagree. Measured on a case study built exactly to its
// design: its hero matched Figma on the word "Heylo", a 16px logotype, while the
// 68px headline beside it was a styled div nobody looked at; three more sections
// carried a 40px headline in a div and were reported as "not compared" for
// having no heading at all.
//
// So both sides now answer the same way. Biggest text wins; markup is only the
// tie-break, and the filters below are there to stop the largest glyph on the
// page — a nav icon, a decorative character — from being called a headline.
const MIN_HEADING_CHARS = 3;
const MAX_HEADING_CHARS = 120; // past this it is a paragraph, whatever its size
const ICON_FONT_RE = /icon|fontawesome|font awesome|material symbols|material icons|glyphicon/i;

// The texts in a section that stand for the section itself. Navigation is the
// one worth naming: it is site chrome, it says the same thing on every page, and
// it will match a design's menu layer on every comparison — an anchor that is
// always there and never means anything.
export const usableCandidates = (candidates = []) =>
  (candidates || []).filter(
    (c) =>
      c &&
      typeof c.text === 'string' &&
      c.text.length >= MIN_HEADING_CHARS &&
      c.text.length <= MAX_HEADING_CHARS &&
      !c.inNav &&
      !c.ariaHidden &&
      !ICON_FONT_RE.test(c.fontFamily || '')
  );

export function pickHeading(candidates = []) {
  const usable = usableCandidates(candidates);
  if (!usable.length) return null;
  return usable.reduce((best, c) => {
    if (c.fontSize !== best.fontSize) return c.fontSize > best.fontSize ? c : best;
    if (c.isHeading !== best.isHeading) return c.isHeading ? c : best;
    return best; // equal on both counts: the one that comes first on the page
  });
}

// The browser hands back measurements and candidates; the section shape the
// comparison reads is assembled here, heading and all.
export function toSection(s) {
  const h = pickHeading(s.candidates);
  let label = s.tag;
  if (h) label += ' — ' + h.text.slice(0, 40);
  else if (s.className) label += ' .' + s.className.split(/\s+/)[0];
  return {
    index: s.index,
    label,
    top: s.top,
    left: s.left,
    height: s.height,
    width: s.width,
    gapAbove: s.gapAbove,
    heading: h ? h.style : null,
    headingText: h ? h.text : '',
    headingRect: h ? h.rect : null,
    container: s.container || null,
    // Everything this section could be matched on, largest first. The heading is
    // only the first thing tried — see matchFigmaText.
    texts: usableCandidates(s.candidates)
      .sort((a, b) => b.fontSize - a.fontSize)
      .map((c) => ({ ref: c.ref, text: c.text, fontSize: c.fontSize, style: c.style, rect: c.rect, boxTop: c.boxTop, box: c.box || null, ...(c.mixed ? { mixed: true } : {}) })),
    body: s.body,
  };
}

// ---- Figma --------------------------------------------------------------

// The widest viewport we are willing to open a browser at, and so the widest
// Figma frame we will accept as a statement of intended width.
//
// A QHD monitor is 2560 across; above that nobody is browsing. A frame wider
// than this is almost always a design drawn at 2x — a 1440 layout living in a
// 2880 box — and opening the page at 2880 renders its widest desktop layout
// against a design that meant something else entirely. Every section flags, the
// mismatch reads 60%, and it all looks like a broken page rather than a
// mismeasured one.
//
// So a frame past this is declined rather than halved. Halving is a guess, and a
// wrong guess here is indistinguishable from a real result — which is the one
// failure this comparison must not produce.
export const MAX_VIEWPORT_WIDTH = 2560;

export async function fetchFigmaFileNodes({ fileKey, nodeId, token }) {
  // The same three guards fetchFigmaImage states. Without them a missing file
  // key reached Figma as the literal string "null" and came back a 404, which
  // reads as "your frame is gone" rather than "that link was not a frame link".
  if (!token) throw new Error('No Figma access token provided');
  if (!fileKey) throw new Error('Could not read the Figma file key from the link');
  if (!nodeId) throw new Error('Figma link has no node-id (open a specific frame and copy its link)');

  const api = `https://api.figma.com/v1/files/${fileKey}/nodes?ids=${encodeURIComponent(nodeId)}`;
  // Timed by stalls, like the image download: a large frame's tree runs to
  // hundreds of kilobytes, and a flat limit fired on a slow link mid-transfer
  // with Node's own "The operation was aborted due to timeout" as the message.
  const { res: r, body } = await fetchFigmaBody(api, {
    headers: { 'X-Figma-Token': token },
    what: 'Reading the frame from Figma',
    maxMs: 120000,
    retries: 1,
  });
  if (r.status === 403) throw new Error('Figma API 403 — token invalid or lacks access to this file');
  if (r.status === 404) throw new Error('Figma API 404 — file or node not found (check the link)');
  if (!r.ok) throw new Error(`Figma nodes API returned ${r.status}`);
  const data = JSON.parse(body.toString('utf8'));
  const node = data.nodes && data.nodes[nodeId];
  if (!node || !node.document) throw new Error('Figma node document not found');
  return node.document;
}

/**
 * The device a Figma *page* previews its prototypes on — e.g.
 * `{ type: 'PRESET', presetIdentifier: 'APPLE_IPHONE_14_MIDNIGHT',
 *    size: { width: 390, height: 844 } }`.
 *
 * On the canvas, not on the frame. The frame node carries no trace of it, which
 * is why this is a second request rather than another read of the document
 * fetchFigmaFileNodes already has: `?depth=2` returns every canvas with its
 * device, plus the frames directly on it, which is what says which canvas ours
 * belongs to. 5kB, against 213kB for the frame itself.
 *
 * Only the shell drawn around the page pane uses this. Nothing about the
 * comparison depends on it, so every failure is a null — no device, rather than
 * a compare that will not start. A frame nested inside a group rather than
 * sitting on the canvas is one of those: depth=2 does not reach it.
 */
export async function fetchFigmaPrototypeDevice({ fileKey, nodeId, token }) {
  if (!token || !fileKey || !nodeId) return null;
  const api = `https://api.figma.com/v1/files/${fileKey}?depth=2`;
  let r;
  try {
    r = await fetch(api, { headers: { 'X-Figma-Token': token }, signal: AbortSignal.timeout(30000) });
  } catch {
    // Including a timeout, which used to escape as a thrown error and take the
    // pane down with it — the opposite of what the comment above promises.
    return null;
  }
  if (!r.ok) return null;
  const data = await r.json().catch(() => null);
  const canvases = (data && data.document && data.document.children) || [];
  const canvas = canvases.find((c) => (c.children || []).some((f) => f.id === nodeId));
  const device = canvas && canvas.prototypeDevice;
  // NONE is what a page with no device set reports, and it is not a device.
  if (!device || device.type === 'NONE') return null;
  return device;
}

/**
 * A frame's real sections, told apart from its scenery.
 *
 * Every visible direct child used to be taken as a section. On a real design
 * that is wrong twice over: a frame carries backgrounds drawn behind the whole
 * layout, and often groups that hold several sections at once. Both then read as
 * "sections" that swallow their neighbours, and figmaSectionsAreStacked refuses
 * the entire frame — costing the height and gap comparison on every section,
 * silently, because of one rectangle.
 *
 * Measured on a real run: 15 children against 8 sections on the page, `stacked`
 * false, and every heightFigma and gapFigma reported as the — sentinel.
 *
 * The distinction is containment, not size. A full-bleed hero is as tall as the
 * viewport and contains nothing; a backdrop contains the things drawn on it. So
 * a child whose vertical span holds two or more of its siblings is scenery:
 *
 *   - it has no text of its own  →  a GROUP, and its children are the sections,
 *                                   so descend rather than lose them
 *   - it has text                →  a BACKDROP with content drawn on it, dropped
 *
 * Two, not one: a card deliberately overlapping the section below it contains
 * exactly one neighbour, and is a section.
 */
function sectionChildren(document) {
  const visible = (node) =>
    ((node && node.children) || []).filter((c) => c.visible !== false && c.absoluteBoundingBox);

  // Text drawn at this level, not text anywhere beneath it. A wrapper holding
  // three sections contains plenty of text — in its children. What tells it
  // apart from a section is that none of that text is its own.
  const drawsText = (node) =>
    ((node && node.children) || []).some((c) => c.type === 'TEXT' && c.visible !== false);

  const span = (c) => {
    const b = c.absoluteBoundingBox;
    return { top: b.y, bottom: b.y + b.height, height: b.height };
  };

  // Is this just a container for a vertical run of blocks? Its children have to
  // be the substance of it — two or more, filling most of its height — or a
  // section with a couple of cards in it would be taken apart.
  const isGroupOfSections = (c) => {
    if (drawsText(c)) return false;
    const kids = visible(c);
    if (kids.length < 2) return false;
    const me = span(c);
    if (!me.height) return false;
    const top = Math.min(...kids.map((k) => span(k).top));
    const bottom = Math.max(...kids.map((k) => span(k).bottom));
    return (bottom - top) >= me.height * 0.8;
  };

  // Bounded: a frame nested many levels deep is a design problem, not a shape to
  // chase, and unbounded recursion here would be a way to hang a run.
  const collect = (node, depth) => {
    const kids = visible(node);
    if (!kids.length) return [];
    if (depth > 3) return kids;

    const out = [];
    for (const c of kids) {
      // A backdrop: its span holds two or more of its SIBLINGS, so it is drawn
      // behind them rather than beside them. Two, not one, because a card
      // deliberately overlapping the section below it holds exactly one.
      const me = span(c);
      const holdsSiblings = kids.filter((o) => {
        if (o === c) return false;
        const t = span(o);
        return t.top >= me.top - OVERLAP_TOL_PX && t.bottom <= me.bottom + OVERLAP_TOL_PX;
      }).length;

      if (kids.length > 1 && holdsSiblings >= 2) {
        // Scenery. If it carries no text of its own it is a wrapper, and its
        // children are the real sections.
        if (isGroupOfSections(c)) out.push(...collect(c, depth + 1));
        continue;
      }
      // Not behind its siblings, but still only a container for a run of blocks.
      if (isGroupOfSections(c)) {
        out.push(...collect(c, depth + 1));
        continue;
      }
      out.push(c);
    }
    // Every child was classified away — the rule does not fit this frame, and
    // the old behaviour beats having no sections at all.
    return out.length ? out : kids;
  };

  return collect(document, 0).sort((a, b) => a.absoluteBoundingBox.y - b.absoluteBoundingBox.y);
}

const shown = (n) => n.visible !== false && n.opacity !== 0;
// How much of a text's width has to be inside the frame for the design to be
// showing it. The page walk holds its own copy, since it runs in the browser.
const MIN_SHOWN_ACROSS = 0.5;

// A flat frame's sections: its full-bleed layers, plus a band for each stretch of loose content between them.
export function figmaBands(document, maxDepth = 4) {
  const F = document.absoluteBoundingBox;
  if (!F || !F.width) return [];
  const layers = [];
  const walk = (n, depth) => {
    for (const c of n.children || []) {
      if (!shown(c) || !c.absoluteBoundingBox) continue;
      layers.push(c);
      if (depth < maxDepth) walk(c, depth + 1);
    }
  };
  walk(document, 0);

  const spanOf = (n) => ({ top: n.absoluteBoundingBox.y - F.y, bottom: n.absoluteBoundingBox.y - F.y + n.absoluteBoundingBox.height });
  const holds = (a, b) => b.top >= a.top - OVERLAP_TOL_PX && b.bottom <= a.bottom + OVERLAP_TOL_PX;
  let cands = layers
    .filter((n) => {
      const b = n.absoluteBoundingBox;
      return b.x <= F.x + F.width * 0.02 && b.x + b.width >= F.x + F.width * 0.98 && b.height >= 40;
    })
    .map((n) => ({ node: n, name: n.name || 'Layer', ...spanOf(n) }));

  cands = cands.filter((c) => {
    const inside = cands.filter((o) => o !== c && holds(c, o) && !holds(o, c));
    return !inside.some((a) => inside.some((b) => a !== b && (a.bottom <= b.top + OVERLAP_TOL_PX || b.bottom <= a.top + OVERLAP_TOL_PX)));
  });
  cands = cands.filter((c, i) => !cands.some((o, j) => o !== c && holds(o, c) && (!holds(c, o) || j < i)));
  cands.sort((a, b) => a.top - b.top);

  const content = layers.filter((n) => n.type !== 'FRAME' || !(n.children || []).length).map(spanOf);
  const hasContent = (top, bottom) => content.some((s) => (s.top + s.bottom) / 2 > top && (s.top + s.bottom) / 2 < bottom);
  const bands = [];
  let cursor = 0;
  const fill = (top, bottom, above, below) => {
    if (bottom - top >= 40 && hasContent(top, bottom)) {
      bands.push({ node: null, name: `Between ${above || 'top'} and ${below || 'bottom'}`, top, bottom });
    }
  };
  for (const c of cands) {
    fill(cursor, c.top, bands.length ? bands[bands.length - 1].name : null, c.name);
    bands.push(c);
    cursor = Math.max(cursor, c.bottom);
  }
  fill(cursor, F.height, bands.length ? bands[bands.length - 1].name : null, null);
  return bands;
}

export function parseFigmaSections(document) {
  const frameBox = document.absoluteBoundingBox || { x: 0, y: 0, width: 0, height: 0 };
  const asBlock = (n) => ({
    node: n,
    name: n.name,
    top: n.absoluteBoundingBox.y - frameBox.y,
    bottom: n.absoluteBoundingBox.y - frameBox.y + n.absoluteBoundingBox.height,
  });
  let blocks = sectionChildren(document).map(asBlock);
  const stackedLayers = (bs) =>
    bs.every((b, i) => i === 0 || b.top >= bs[i - 1].bottom - OVERLAP_TOL_PX) && bs.every((b) => b.bottom - b.top <= frameBox.height);
  if (!stackedLayers(blocks)) {
    const bands = figmaBands(document);
    if (bands.length >= 2 && stackedLayers(bands)) blocks = bands;
  }

  // Texts the design does not show: past the frame's side edge, or a clipping
  // frame's. The page side drops the same texts for the same reason; see
  // shownPart in extractPageSections. Measured on hf4you: the design's fifth
  // Bestsellers card starts at the frame's right edge, x=1920, wholly outside it.
  const offFrame = new Set();
  const findOffFrame = (node, left, right) => {
    if (!shown(node)) return;
    const b = node.absoluteBoundingBox;
    if (node.type === 'TEXT' && b && b.width > 0) {
      const seen = Math.max(0, Math.min(right, b.x + b.width) - Math.max(left, b.x));
      if (seen < b.width * MIN_SHOWN_ACROSS) offFrame.add(node);
    }
    if (node !== document && node.clipsContent && b) {
      left = Math.max(left, b.x);
      right = Math.min(right, b.x + b.width);
    }
    if (node.children) node.children.forEach((c) => findOffFrame(c, left, right));
  };
  // A tree with no frame box says nothing about where its edges are.
  if (frameBox.width > 0) findOffFrame(document, frameBox.x, frameBox.x + frameBox.width);

  const findText = (node, acc = []) => {
    if (!shown(node)) return acc;
    if (node.type === 'TEXT' && node.style && !offFrame.has(node)) acc.push(node);
    if (node.children) node.children.forEach((c) => findText(c, acc));
    return acc;
  };
  const centreY = (n) => n.absoluteBoundingBox.y - frameBox.y + n.absoluteBoundingBox.height / 2;
  // Texts outside every kept layer still belong to the section they sit in; dropped as scenery, they could never be matched.
  const owned = new Set(blocks.flatMap((b) => (b.node ? findText(b.node) : [])));
  const loose = findText(document).filter((t) => t.absoluteBoundingBox && !owned.has(t));
  const textsOfBlock = (b) => {
    const mine = loose.filter((t) => centreY(t) >= b.top && centreY(t) <= b.bottom);
    return [...(b.node ? findText(b.node) : []), ...mine];
  };

  // The same rule the page walk uses: the widest box inside this layer that is
  // narrower than the frame. Boxes, not text — see containerOf in
  // extractPageSections for why.
  const findBoxes = (node, acc = []) => {
    if (node.visible !== false && node.absoluteBoundingBox) acc.push(node.absoluteBoundingBox);
    if (node.children) node.children.forEach((c) => findBoxes(c, acc));
    return acc;
  };
  const allBoxes = findBoxes(document).filter((b) => b !== document.absoluteBoundingBox);
  // Where something is drawn, down the frame: every visible layer with no
  // children — a text, an image, an icon — as [top, bottom]. Containers are left
  // out because one wrapping two sections would leave no gap between them. Read
  // by canvasParts, to cut a stretch of bare canvas where nothing is drawn.
  const leafSpans = [];
  const findLeaves = (node) => {
    if (!shown(node)) return;
    if (node.children && node.children.length) return node.children.forEach(findLeaves);
    const b = node.absoluteBoundingBox;
    if (node !== document && b && b.height > 0) leafSpans.push([Math.round(b.y - frameBox.y), Math.round(b.y - frameBox.y + b.height)]);
  };
  findLeaves(document);
  const boxesOfBlock = (b) =>
    b.node
      ? findBoxes(b.node)
      : allBoxes.filter((x) => x.y - frameBox.y >= b.top - 1 && x.y - frameBox.y + x.height <= b.bottom + 1);
  const containerOf = (block) => {
    let best = null;
    for (const b of boxesOfBlock(block)) {
      if (b.height < 40) continue;
      if (b.width >= frameBox.width * 0.98 || b.width < frameBox.width * 0.3) continue;
      if (!best || b.width > best.width) {
        best = { left: Math.round(b.x - frameBox.x), width: Math.round(b.width) };
      }
    }
    return best;
  };
  // Every layer somebody can see as a box: a card, a button, a panel. Across the
  // whole frame rather than up a text's ancestry, because designs are drawn with
  // the card as a sibling rectangle behind the text, not a parent of it —
  // measured on a real file, "Initial Consultation" sits in front of "Rectangle
  // 6" (895×157) inside a group that has no fill of its own.
  const painted = (n) =>
    (n.fills || []).some((f) => f.visible !== false && (f.opacity ?? 1) > 0 && (!f.color || (f.color.a ?? 1) > 0)) ||
    ((n.strokes || []).some((s) => s.visible !== false) && (n.strokeWeight || 0) > 0) ||
    (n.effects || []).some((e) => e.visible !== false && e.type === 'DROP_SHADOW');
  const boxLayers = [];
  const findBoxLayers = (node) => {
    if (node.visible === false || node.opacity === 0) return;
    const b = node.absoluteBoundingBox;
    // Full-bleed layers are section backgrounds, not boxes anybody sized.
    if (node !== document && node.type !== 'TEXT' && b && b.width < frameBox.width * 0.98 && painted(node)) {
      boxLayers.push(b);
    }
    if (node.children) node.children.forEach(findBoxLayers);
  };
  findBoxLayers(document);
  const boxAround = (t) => {
    const tb = t.absoluteBoundingBox;
    if (!tb) return null;
    let best = null;
    for (const b of boxLayers) {
      const holds = b.x <= tb.x + 1 && b.y <= tb.y + 1 && b.x + b.width >= tb.x + tb.width - 1 && b.y + b.height >= tb.y + tb.height - 1;
      if (holds && (!best || b.width * b.height < best.width * best.height)) best = b;
    }
    return best
      ? { left: Math.round(best.x - frameBox.x), top: Math.round(best.y - frameBox.y), width: Math.round(best.width), height: Math.round(best.height) }
      : null;
  };

  const toHex = (c) => {
    if (!c) return '';
    const h = (x) => Math.round((x || 0) * 255).toString(16).padStart(2, '0');
    return '#' + h(c.r) + h(c.g) + h(c.b);
  };

  const solidOf = (fills) => {
    const fill = (fills || []).find((f) => f.type === 'SOLID' && f.visible !== false);
    return fill ? toHex(fill.color) : '';
  };
  // A layer's style is only its base; per-character overrides can replace all of it.
  const styleAt = (t, id) => {
    const o = (id && t.styleOverrideTable && t.styleOverrideTable[id]) || {};
    return { ...t.style, ...o, fills: o.fills || t.fills };
  };
  // The style of characters [from, to), or null when they do not share one.
  const uniformStyle = (t, from, to) => {
    const ids = t.characterStyleOverrides || [];
    let first = null;
    for (let c = from; c < to; c++) {
      const st = styleAt(t, ids[c] || 0);
      const key = [st.fontFamily, st.fontSize, st.fontWeight, solidOf(st.fills)].join('|');
      if (!first) first = { key, st };
      else if (first.key !== key) return null;
    }
    return first ? first.st : styleAt(t, 0);
  };

  const styleOfText = (t) => {
    const uniform = uniformStyle(t, 0, (t.characters || '').length);
    const st = uniform || styleAt(t, 0);
    return {
      chars: (t.characters || '').trim().replace(/\s+/g, ' '),
      fontFamily: st.fontFamily || '',
      fontSize: Math.round(st.fontSize || 0),
      fontWeight: st.fontWeight || '',
      color: solidOf(st.fills),
      lineHeight: st.lineHeightPx ? Math.round(st.lineHeightPx) : null,
      // Several styles in one layer: no single one of them is the design's.
      mixed: !uniform,
      // Where this text sits down the frame. The layer that contains it may be a
      // background the height of the whole design, but the text itself is
      // somewhere definite — which is what makes it usable as an anchor.
      y: t.absoluteBoundingBox ? Math.round(t.absoluteBoundingBox.y - frameBox.y) : null,
      // And where it sits across it. The frame and the page are the same width,
      // so these are directly comparable — which is the only way a container
      // that came out narrower than it was drawn ever gets noticed.
      x: t.absoluteBoundingBox ? Math.round(t.absoluteBoundingBox.x - frameBox.x) : null,
      width: t.absoluteBoundingBox ? Math.round(t.absoluteBoundingBox.width) : null,
      // The card or button this text sits in, if any. See boxLayers.
      box: boxAround(t),
    };
  };

  // A footer column drawn as one text layer is several links on the page; each line is offered on its own as well.
  const linesOf = (t, whole) => {
    const raw = (t.characters || '').split('\n');
    if (raw.length < 2 || whole.y == null) return [];
    const left = !t.style.textAlignHorizontal || t.style.textAlignHorizontal === 'LEFT';
    const out = [];
    let start = 0;
    let y = whole.y;
    for (const line of raw) {
      const st = uniformStyle(t, start, start + line.length);
      const lh = (st && st.lineHeightPx) || t.style.lineHeightPx;
      if (!lh) return [];
      const chars = line.trim().replace(/\s+/g, ' ');
      if (st && chars) {
        out.push({
          ...whole,
          chars,
          fontFamily: st.fontFamily || '',
          fontSize: Math.round(st.fontSize || 0),
          fontWeight: st.fontWeight || '',
          color: solidOf(st.fills),
          lineHeight: Math.round(lh),
          mixed: false,
          y: Math.round(y),
          x: left ? whole.x : null,
          width: null,
          box: null,
        });
      }
      start += line.length + 1;
      y += lh;
    }
    return out;
  };

  const out = [];
  let prevBottom = null;
  blocks.forEach((k, i) => {
    const height = k.bottom - k.top;
    const width = k.node ? k.node.absoluteBoundingBox.width : frameBox.width;
    // All text nodes in this section, largest first (largest is the fallback heading).
    const texts = textsOfBlock(k)
      .sort((a, b2) => (b2.style.fontSize || 0) - (a.style.fontSize || 0))
      .flatMap((t) => {
        const whole = styleOfText(t);
        return [whole, ...linesOf(t, whole)];
      });
    out.push({
      index: i,
      name: k.name || 'Layer ' + i,
      y: Math.round(k.top),
      width: Math.round(width),
      height: Math.round(height),
      gapAbove: prevBottom == null ? 0 : Math.round(k.top - prevBottom),
      heading: texts[0] || null,
      texts, // full list for text-content matching
      container: containerOf(k),
      // False for a stretch of canvas between two full-bleed layers: where it starts and ends is nobody's decision.
      drawn: !!k.node,
      // Bare canvas only, where canvasParts may need to cut it. A layer as tall as the stretch is its background, not content.
      ...(k.node ? {} : { spans: leafSpans.filter(([t, b2]) => b2 > k.top && t < k.bottom && b2 - t < height * 0.9) }),
    });
    prevBottom = k.bottom;
  });
  return { frameWidth: Math.round(frameBox.width), frameHeight: Math.round(frameBox.height), sections: out };
}

// ---- Compare ------------------------------------------------------------

// A font family as the two sides happen to spell it. Figma stores the human name
// — "Owners XNarrow" — while the page reports the CSS family it was loaded under,
// "owners-xnarrow, sans-serif". Measured: five sections of a page using exactly
// the design's font were reported as using the wrong one, because a hyphen is
// not a space. The separator is not part of the name.
export const normFont = (f) =>
  (f || '')
    .replace(/["']/g, '')
    .split(',')[0]
    .replace(/[\s_-]+/g, ' ')
    .trim()
    .toLowerCase();

/**
 * Do two font names describe the same typeface?
 *
 * The two sides name a font differently by nature: Figma stores the human name
 * ("Sabon LT Pro") while the page reports the CSS family it was loaded under
 * ("linotype-sabon, sans-serif"). normFont above already fixed the separator
 * half of this — its comment records five sections of a page using exactly the
 * design's font being reported as wrong because a hyphen is not a space.
 *
 * Measured again, on a real run: the same five sections, the same false
 * positive, a different cause. A substring test cannot see that "linotype-sabon"
 * and "Sabon LT Pro" are one typeface, because neither string contains the
 * other; what they share is the only word that names the face.
 *
 * So the comparison is on the core words. Foundry prefixes and the qualifiers
 * that decorate a release are dropped, and a match needs the shared words to be
 * MORE THAN HALF of the shorter name. That majority is what stops the stripping
 * from over-matching: "Helvetica Neue" and "Neue Haas Grotesk" share one word of
 * two, which is not a majority, and stay different fonts.
 *
 * Null when either side says nothing — a blank is not a disagreement.
 */
const FONT_NOISE = new Set([
  // Foundries and distributors, which one side names and the other does not.
  'linotype', 'monotype', 'adobe', 'itc', 'urw', 'bitstream', 'ff', 'fb', 'mt', 'lt',
  // Release qualifiers.
  'std', 'pro', 'com', 'regular', 'roman', 'book', 'normal',
]);

export function sameFontFamily(pageFont, figmaFont) {
  const a = normFont(pageFont);
  const b = normFont(figmaFont);
  if (!a || !b) return null;
  if (a === b || a.includes(b) || b.includes(a)) return true;

  const core = (n) => new Set(n.split(' ').filter((w) => w && !FONT_NOISE.has(w)));
  const ca = core(a);
  const cb = core(b);
  // Everything stripped away on one side: nothing left to compare on, so fall
  // back to the original answer rather than inventing agreement.
  if (!ca.size || !cb.size) return false;

  let shared = 0;
  for (const w of ca) if (cb.has(w)) shared++;
  return shared > Math.min(ca.size, cb.size) / 2;
}

// The two sides describe the same weight in different alphabets: a page reports
// "bold" or "700", Figma reports a number.
const WEIGHT_WORDS = { thin: 100, light: 300, lighter: 300, normal: 400, medium: 500, semibold: 600, bold: 700, bolder: 700, black: 900 };
export const normWeight = (w) => {
  if (w == null || w === '') return null;
  const s = String(w).trim().toLowerCase();
  if (WEIGHT_WORDS[s]) return WEIGHT_WORDS[s];
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? n : null;
};

// A line height worth comparing is one both sides state in pixels. A page that
// says "normal" is leaving it to the browser, and there is no number there to
// disagree with.
export const lineHeightPx = (lh) => {
  if (lh == null || lh === '') return null;
  if (typeof lh === 'number') return Math.round(lh);
  const s = String(lh).trim().toLowerCase();
  if (!s.endsWith('px')) return null;
  const n = parseFloat(s);
  return Number.isFinite(n) ? Math.round(n) : null;
};

// Figma stores a colour as floats and we render it to hex; a page reports
// `rgb(255, 255, 255)`. Same colour, two alphabets again.
export const normColour = (c) => {
  if (!c) return '';
  const s = String(c).trim().toLowerCase();
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hex) {
    const h = hex[1];
    return '#' + (h.length === 3 ? h.split('').map((x) => x + x).join('') : h);
  }
  const rgb = s.match(/^rgba?\(([^)]+)\)/);
  if (!rgb) return '';
  const parts = rgb[1].split(',').map((x) => parseFloat(x.trim()));
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return '';
  // Text that is all but invisible has no colour worth comparing — it is being
  // animated in, or it is a screen-reader label.
  if (parts.length >= 4 && parts[3] < 0.5) return '';
  return (
    '#' +
    parts
      .slice(0, 3)
      .map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0'))
      .join('')
  );
};

// CIE76 distance between two #rrggbb colours; about 2.3 is the smallest step an eye can see.
export function colourDistance(a, b) {
  const lab = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (t * 24389) / 27 / 116 + 16 / 116);
    const x = f((r * 0.4124 + g * 0.3576 + bl * 0.1805) / 0.95047);
    const y = f(r * 0.2126 + g * 0.7152 + bl * 0.0722);
    const z = f((r * 0.0193 + g * 0.1192 + bl * 0.9505) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const p = lab(a);
  const q = lab(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

// Tolerances — differences within these are treated as a match, so 1–2px noise
// never gets flagged as an issue.
const HEIGHT_TOL_PCT = 10; // section height must differ by more than this %…
const HEIGHT_TOL_PX = 20; // …AND this many px to count
const GAP_TOL_PX = 8; // inter-section gap tolerance
const SIZE_TOL_PX = 1; // font-size tolerance: only ≤1px (rounding noise) is ignored; 2px+ flags
// A variable font reporting 450 where the design says 400 is the same intent.
// 400 against 700 is not.
const WEIGHT_TOL = 50;
const LINE_TOL_PX = 2;
const COLOUR_TOL_DE = 3;
// The card or button around a text. A box is a number somebody typed, so a real
// difference is tens of pixels; 895×160 built against 895×157 drawn is a border
// or a rounding, and asked for: nothing up to 10px is reported.
const BOX_TOL_PX = 10;
// Two boxes this different in width are not the same box: a button on one side
// and the card it sits in on the other. Skipped, not reported.
const BOX_MIN_WIDTH_RATIO = 0.5;
// The same across the other axis: a card on one side, a panel inside it on the other.
const BOX_MIN_HEIGHT_RATIO = 0.5;

// How each section's crop is drawn and sized in the report. See annotateSections.
const BOX_RED = [255, 32, 32]; // something is wrong here
const BOX_GREY = [110, 110, 110]; // this is the section, nothing is claimed about it
const FLAGGED_CROP_W = 480;
const PLAIN_CROP_W = 320;
const PLAIN_CROP_MAX_H = 1400; // page pixels of a tall section worth showing

// Two tools spelling the same words differently is not a design difference.
// Measured on a real comparison: the only thing standing between a section and
// its own Figma layer was that the design writes "NEXT UP..." with three dots
// where the page renders "NEXT UP…" as one character. A CMS curling straight
// quotes on the way out does the same damage, and so does a non-breaking space.
export const normText = (s) =>
  (s || '')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/…/g, '...')
    .replace(/[‐-―]/g, '-')
    .replace(/[   ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const MIN_MATCH_CHARS = 3;
// A <br> reaches textContent as nothing, where Figma's line break reads as a space.
const matchKey = (s) => normText(s).replace(/\s+/g, '');
// How much of the longer string a fragment match has to cover. Measured: a
// section's largest text was "Paid Media", which occurs inside the footer's list
// of services — so a section half way up the page was paired with the footer and
// its height reported as thousands of pixels out. Confidently wrong is the one
// answer this comparison must not give, so a fragment counts only when it is
// most of what it matched.
const SUBSTR_MIN_RATIO = 0.6;
const wordCount = (s) => normText(s).split(' ').filter(Boolean).length;

// Which Figma text a page section is talking about.
//
// The section's own texts are tried largest first, not just its heading. A
// section whose biggest text is "Paid Media" can still be the one Figma titles
// "How we made it happen" — the smaller text is the true anchor where the
// bigger one matches nothing, and refusing to look at it throws the section away.
export function matchFigmaText(pageTexts, allFigmaTexts) {
  // The section's anchor: the first text that matches, tried largest first. Its
  // two rules now live in matchOneFigmaText, which matchAllFigmaTexts uses as
  // well — one implementation, so the anchor and the rest of the section can
  // never come to disagree about what counts as a match.
  const prepared = prepareFigmaTexts(allFigmaTexts);
  for (const pt of pageTexts || []) {
    const figma = matchOneFigmaText(pt, prepared);
    if (figma) return { figma, page: pt };
  }
  return null;
}

/**
 * Figma's texts with their normalised content computed once.
 *
 * Deriving `normText(f.chars)` per candidate per call was cheap while one text
 * per section was matched; matching every text takes it from tens of calls to
 * thousands, over the same unchanging strings. Hand the result to
 * matchOneFigmaText below.
 */
export function prepareFigmaTexts(allFigmaTexts) {
  return (allFigmaTexts || []).map((f) => ({ f, norm: matchKey(f.chars) }));
}

/**
 * The Figma text one page text is talking about, or null.
 *
 * The body of matchFigmaText's loop, lifted out so it can be asked about one
 * text at a time. Same two rules, unchanged: an exact content match wins, and a
 * fragment counts only when it is most of what it matched *and* lives in exactly
 * one Figma section — the same words in two sections means we do not know which
 * one this is, and a confident wrong answer is the one outcome to avoid.
 *
 * An exact match obeys the same rule. It used to take the first layer with the
 * words anywhere in the file, and short labels repeat: measured on a real run, a
 * "Call 24/7" button in the closing call-to-action was measured against another
 * "Call 24/7" 4,300px above it and reported as "219px further right", with the
 * other button's dark text as a colour finding. So `preferSi` — the
 * Figma section this page section is already anchored to — settles a tie, and
 * a tie it cannot settle is skipped.
 */
export function matchOneFigmaText(pageText, prepared, preferSi = null, anchor = null, { taken = null, exactOnly = false } = {}) {
  const t = matchKey(pageText && pageText.text);
  if (t.length < MIN_MATCH_CHARS) return null;

  const fits = (c) => !(taken && taken.has(c.f)) && placedAlike(pageText, c.f, anchor);
  const exact = prepared.filter((c) => c.norm === t && fits(c));
  if (exact.length) {
    const own = preferSi == null ? [] : exact.filter((c) => c.f._si === preferSi);
    if (own.length) return nearestTo(pageText, own, anchor).f;
    // Twins inside one section are the same answer either way; twins across
    // sections are a guess.
    return new Set(exact.map((c) => c.f._si)).size === 1 ? nearestTo(pageText, exact, anchor).f : null;
  }

  if (exactOnly) return null;
  const words = wordCount(pageText && pageText.text);
  const near = prepared.filter((c) => {
    if (c.norm.length < MIN_MATCH_CHARS) return false;
    if (!c.norm.includes(t) && !t.includes(c.norm)) return false;
    if (Math.min(c.norm.length, t.length) / Math.max(c.norm.length, t.length) < SUBSTR_MIN_RATIO) return false;
    // One word inside a longer text is a label inside its value, not a fragment of it. Measured on hf4you: the selected
    // option "No Headboard" took the design's "Headboard" label and was reported 17px bold where the design has 13px.
    if (Math.min(words, wordCount(c.f.chars)) === 1 && Math.max(words, wordCount(c.f.chars)) > 1) return false;
    return fits(c);
  });
  if (near.length && new Set(near.map((c) => c.f._si)).size === 1) return nearestTo(pageText, near, anchor).f;
  return null;
}

// Down the page, measured from the section's anchor. Across is not gated: a unique text laid out differently is still that text.
const PLACE_Y_TOL_PX = 300;
const PLACE_Y_TOL_SECTION = 0.5;

export function anchorOf(hit, pageSection) {
  if (!hit) return null;
  const pageTop = topOf(hit.page);
  if (pageTop == null || hit.figma.y == null) return null;
  return { pageTop, figmaY: hit.figma.y, sectionHeight: (pageSection && pageSection.height) || 0 };
}

const topOf = (pageText) => {
  if (!pageText) return null;
  if (pageText.boxTop != null) return pageText.boxTop;
  return pageText.rect ? pageText.rect.top : null;
};

// Across, the least of the left, centre and right offsets: a centred Figma text box starts where its glyphs do not.
export function placementOff(pageText, figmaText, anchor = null) {
  const r = pageText && pageText.rect;
  let dx = null;
  if (r && figmaText.x != null) {
    dx = Math.abs(r.left - figmaText.x);
    if (figmaText.width != null && r.width != null) {
      const pr = r.left + r.width;
      const fr = figmaText.x + figmaText.width;
      dx = Math.min(dx, Math.abs((r.left + pr) / 2 - (figmaText.x + fr) / 2), Math.abs(pr - fr));
    }
  }
  let dy = null;
  const top = topOf(pageText);
  if (anchor && top != null && figmaText.y != null) {
    dy = Math.abs(figmaText.y - anchor.figmaY - (top - anchor.pageTop));
  }
  return { dx, dy };
}

function placedAlike(pageText, figmaText, anchor) {
  const { dy } = placementOff(pageText, figmaText, anchor);
  if (dy != null && dy > Math.max(PLACE_Y_TOL_PX, anchor.sectionHeight * PLACE_Y_TOL_SECTION)) return false;
  return true;
}

function nearestTo(pageText, candidates, anchor) {
  const cost = (c) => {
    const { dx, dy } = placementOff(pageText, c.f, anchor);
    return (dx || 0) + (dy || 0);
  };
  return candidates.reduce((best, c) => (cost(c) < cost(best) ? c : best));
}

/**
 * Every text in a section that can be matched to Figma, largest first.
 *
 * The section used to be judged on the first of these and nothing else — so a
 * section whose heading was right passed while its body copy sat in the wrong
 * font at the wrong size, and the report said nothing. The ones that match
 * nothing are left out rather than guessed at; the caller counts them, which is
 * what keeps "nothing found here" distinguishable from "nothing was looked at".
 */
// Exact matches first, and each design text is paired once: "No Storage" must not take the "STORAGE" label "Storage" already matched.
export function matchAllFigmaTexts(pageTexts, prepared, preferSi = null, anchor = null) {
  const taken = new Set();
  const byPage = new Map();
  for (const exactOnly of [true, false]) {
    for (const pt of pageTexts || []) {
      if (byPage.has(pt)) continue;
      const figma = matchOneFigmaText(pt, prepared, preferSi, anchor, { taken, exactOnly });
      if (!figma) continue;
      taken.add(figma);
      byPage.set(pt, figma);
    }
  }
  return (pageTexts || []).filter((pt) => byPage.has(pt)).map((pt) => ({ page: pt, figma: byPage.get(pt) }));
}

// Every text a page section offers for matching, largest first. A section
// measured by an older build carries only its heading, which is still a text.
const textsOf = (p) => {
  if (p.texts && p.texts.length) return p.texts;
  if (!p.headingText) return [];
  return [
    {
      text: p.headingText,
      fontSize: p.heading ? Math.round(parseFloat(p.heading.fontSize)) || 0 : 0,
      style: p.heading,
    },
  ];
};

// Whether the frame's children can be read as a stack of sections at all.
//
// They often cannot. Measured on a real design: its first child is a background
// rectangle 14,192px tall inside a 12,524px frame, and four of the thirteen
// children start above the bottom of the one before them — one of them 2,244px
// above. Those are layers, not sections, and comparing a page section's height
// to one of them produces a confident "92.9% shorter" about two things that were
// never the same block. So when the frame looks like this, the height and gap
// comparisons are withheld rather than published.
export function figmaSectionsAreStacked(figmaSecs, frameHeight = 0) {
  if (!figmaSecs || figmaSecs.length < 2) return true;
  if (tallLayers(figmaSecs, frameHeight).length) return false;
  return !overlappingLayers(figmaSecs).length;
}

// The two things that stop a frame reading as a stack: children taller than the
// frame, and children starting well above the bottom of the one before.
const tallLayers = (secs, frameHeight) => (frameHeight ? secs.filter((s) => s.height > frameHeight) : []);
const overlappingLayers = (secs) => secs.filter((s, i) => i > 0 && s.gapAbove < -OVERLAP_TOL_PX);

// A child starting this far above the previous one's bottom is overlapping it on
// purpose — a card breaking a boundary is a few pixels, a background behind the
// whole design is hundreds.
const OVERLAP_TOL_PX = 20;

// Vertical distance between matched texts used to be measured here and reported
// as a "Stretch" finding. It was removed deliberately: a built page carries more
// content than the frame in some places and less in others, so the distance
// between two texts is not evidence of a defect the way a font family or a left
// edge is. Measured on a case study built exactly to its design, it flagged
// seven of eight compared sections — the page ran 773px shorter over a 12,524px
// frame, spread evenly down it, with every horizontal measurement landing within
// 3px. Clients read those rows as defects and asked for fixes that did not
// exist.
//
// What replaced it is nothing. The pixel diff still covers every section,
// including the ones with no text of their own, and the type and position
// checks below only ever compare things both sides actually state.

// The content width a layout actually uses.
//
// One number, because a layout has one: the same container repeats down the
// page, and a section that does not use it is full-bleed rather than
// differently constrained. So this is the width that appears in the most
// sections, not the widest or the average — one unusual section cannot move it.
//
// Widths are bucketed to 4px before counting, because a container that is 1584
// in one section and 1583.5 in the next is the same container.
export function dominantContainer(boxes) {
  const seen = new Map();
  for (const b of boxes || []) {
    if (!b || !b.width) continue;
    const key = Math.round(b.width / 4) * 4;
    const hit = seen.get(key) || { count: 0, width: b.width, left: b.left };
    hit.count++;
    seen.set(key, hit);
  }
  let best = null;
  for (const v of seen.values()) {
    if (!best || v.count > best.count || (v.count === best.count && v.width > best.width)) best = v;
  }
  return best ? { width: best.width, left: best.left, sections: best.count } : null;
}

// How far the built container may be off the drawn one. A container is a number
// somebody typed into a stylesheet, so a real difference here is tens of pixels,
// not one or two.
const CONTAINER_TOL_PX = 12;

/**
 * One page text against the Figma text it matched: its type, and the box it sits in.
 *
 * Lifted out of compareSections so the section's anchor and every other text in
 * it are judged by the same code. They used to be judged by different amounts of
 * it — the anchor by all of this, the rest not at all.
 *
 * Every check only fires when both sides state the thing. A page that leaves
 * line height to the browser has no number to disagree with, and inventing a
 * finding out of a blank is worse than staying quiet.
 */
export function compareOneText(pageText, figmaText) {
  const pStyle = (pageText && pageText.style) || null;
  const pRect = (pageText && pageText.rect) || null;
  const flags = [];

  const typed = !figmaText.mixed;
  const fontMatch = typed ? sameFontFamily(pStyle && pStyle.fontFamily, figmaText.fontFamily) : null;
  if (fontMatch === false) flags.push('font');

  const sizePage = pStyle ? Math.round(parseFloat(pStyle.fontSize)) : null;
  const sizeFigma = Math.round(figmaText.fontSize);
  const sizeDiff = sizePage != null ? sizePage - sizeFigma : null;
  if (typed && sizeDiff != null && Math.abs(sizeDiff) > SIZE_TOL_PX) flags.push('font-size');

  const weightPage = normWeight(pStyle && pStyle.fontWeight);
  const weightFigma = normWeight(figmaText.fontWeight);
  if (typed && weightPage && weightFigma && Math.abs(weightPage - weightFigma) > WEIGHT_TOL) flags.push('weight');

  // Line height is measured and reported as data, but is no longer a finding.
  //
  // Asked for: on a real run it fired on four of six sections, and a page that
  // sets its own leading against a design that states one is a difference
  // somebody chose, not a fault to fix. Both numbers still travel — they are in
  // the Text elements sheet for anyone who wants to look — so nothing is lost
  // except the claim that a difference here is wrong.
  //
  // Unlike the mobile pass, nothing has to be retired: section findings go to
  // the Excel and never become issues, so no stored run has a key that would
  // now read as repaired.
  const linePage = lineHeightPx(pStyle && pStyle.lineHeight);
  const lineFigma = lineHeightPx(figmaText.lineHeight);

  const colourPage = normColour(pStyle && pStyle.color);
  const colourFigma = normColour(figmaText.color);
  // A design drawn in its hover state is matched by the page's hover state. See readHoverColours.
  const colourHover = normColour(pageText && pageText.hoverColour);
  const colourOff = (c) => colourDistance(c, colourFigma) > COLOUR_TOL_DE;
  if (typed && colourPage && colourFigma && colourOff(colourPage) && !(colourHover && !colourOff(colourHover))) flags.push('colour');

  // Where the text starts across the frame: measured and kept as data, but no
  // longer a finding. Asked for: on a real run it read "Initial Consultation
  // starts 17px further left" about a card built at exactly the drawn size, and
  // a client reads a left edge as a defect whether or not anything is wrong.
  const leftPage = pRect ? pRect.left : null;
  const leftFigma = pRect && figmaText.x != null ? figmaText.x : null;

  // The card or button the text sits in — its size is what a designer reads off
  // Figma ("W Fixed 895px, H Fixed 157px") and expects the build to hold. Only
  // when both sides have one, and only when they are plausibly the same box.
  const boxPage = (pageText && pageText.box) || null;
  const boxFigma = figmaText.box || null;
  if (boxPage && boxFigma && sameBox(boxPage, boxFigma)) {
    const off = Math.max(Math.abs(boxPage.width - boxFigma.width), Math.abs(boxPage.height - boxFigma.height));
    if (off > BOX_TOL_PX) flags.push('box');
  }

  return {
    text: (pageText && pageText.text) || '',
    figmaText: figmaText.chars || '',
    fontPage: (pStyle && pStyle.fontFamily) || '',
    fontFigma: figmaText.fontFamily || '',
    sizePage,
    sizeFigma,
    sizeDiff,
    weightPage,
    weightFigma,
    linePage,
    lineFigma,
    colourPage,
    colourFigma,
    leftPage,
    leftFigma,
    boxPage: boxPage && boxFigma ? sizeOf(boxPage) : null,
    boxFigma: boxPage && boxFigma ? sizeOf(boxFigma) : null,
    rect: pRect,
    // Where the page's box is, so the report can draw it. Not compared.
    boxRect: boxPage,
    flags,
  };
}

const sizeOf = (b) => ({ width: Math.round(b.width), height: Math.round(b.height) });

// A button on the page against the whole card in Figma is two different boxes,
// and the difference between them says nothing about either.
//
// Height too, and for the same reason. Measured on hf4you: a product card is one
// 428×529 element on the page, while the design draws it as an image rectangle
// with a 428×222 text panel beneath, in a group with no fill. The panel is the
// smallest painted layer around the price, so it stood in for the card, and
// every card in two sections read as "428×529px where the design has 428×222px".
const ratio = (a, b) => Math.min(a, b) / Math.max(a, b);
const sameBox = (a, b) =>
  a.width > 0 &&
  b.width > 0 &&
  a.height > 0 &&
  b.height > 0 &&
  ratio(a.width, b.width) >= BOX_MIN_WIDTH_RATIO &&
  ratio(a.height, b.height) >= BOX_MIN_HEIGHT_RATIO;

/**
 * How many of a section's texts carry a flag, and the difference most of them
 * report.
 *
 * A wrong font family is almost always one @font-face substitution: reported per
 * text, a fourteen-text section produces fourteen identical lines and a page
 * produces hundreds. So each difference is stated once with a count, the way the
 * SEO audit reports one row per rule with the pages under it.
 *
 * The commonest pair wins the wording, and `others` says how many texts disagree
 * differently — a section where two fonts are wrong in two ways should not read
 * as though only one of them is.
 */
export function groupTextFlag(textRows, flag, pageKey, figmaKey) {
  const hit = textRows.filter((t) => t.flags.includes(flag));
  if (!hit.length) return null;
  const tally = new Map();
  for (const t of hit) {
    const key = JSON.stringify([t[figmaKey], t[pageKey]]);
    const at = tally.get(key);
    if (at) at.n++;
    else tally.set(key, { n: 1, page: t[pageKey], figma: t[figmaKey] });
  }
  const sorted = [...tally.values()].sort((a, b) => b.n - a.n);
  return {
    count: hit.length,
    total: textRows.length,
    page: sorted[0].page,
    figma: sorted[0].figma,
    others: sorted.length - 1,
  };
}

/**
 * The distinct boxes in a section that are off, furthest out first.
 *
 * Every text in a card carries that card's box, so a heading and a paragraph in
 * one card would otherwise read as two findings about the same thing. They are
 * the same box when the page drew them in the same place.
 */
export function flaggedBoxes(textRows) {
  const seen = new Map();
  for (const t of textRows || []) {
    if (!(t.flags || []).includes('box') || !t.boxPage || !t.boxFigma) continue;
    const r = t.boxRect || t.boxPage;
    const key = [r.left, r.top, r.width, r.height, t.boxFigma.width, t.boxFigma.height].join(',');
    if (!seen.has(key)) seen.set(key, t);
  }
  const off = (t) =>
    Math.max(Math.abs(t.boxPage.width - t.boxFigma.width), Math.abs(t.boxPage.height - t.boxFigma.height));
  return [...seen.values()].sort((a, b) => off(b) - off(a));
}

/** "895×157" */
export const dims = (b) => `${b.width}×${b.height}`;

/** "(14 of 14 texts)", or nothing at all when the section has a single text. */
function textTally(g) {
  if (!g || g.total <= 1) return '';
  return ` (${g.count} of ${g.total} texts${g.others ? `, ${g.others} differing another way` : ''})`;
}

// A page text whose copy differs from the design (placeholder copy, mostly) pairs with the Figma text at the same spot.
const POS_X_TOL_PX = 8;
const POS_Y_TOL_PX = 16;
// Anything else this close is a rival: a product name sits 24-27px above its price.
const POS_Y_WINDOW_PX = 40;
// Two sections' offsets this close mean nothing between them moved, so the stretch between can borrow it.
const NEIGHBOUR_OFFSET_TOL_PX = 40;

// The offsets of the nearest matched section above and below, whichever exist.
export function neighbourOffsets(offsets, i) {
  let above = null;
  let below = null;
  for (let j = i - 1; j >= 0 && above == null; j--) above = offsets[j];
  for (let j = i + 1; j < offsets.length && below == null; j++) below = offsets[j];
  return [above, below].filter((o) => o != null);
}

export function neighbourOffset(offsets, i) {
  const near = neighbourOffsets(offsets, i);
  if (near.length < 2 || Math.abs(near[0] - near[1]) > NEIGHBOUR_OFFSET_TOL_PX) return null;
  return (near[0] + near[1]) / 2;
}

export function positionPairs(pageTexts, matched, offsets, figmaTexts) {
  const sectionTries = [].concat(offsets).filter((o) => o != null);
  // Placed from the nearest text already paired, a row-mate first: a long section drifts row by row (measured 38px at one row
  // of a product grid, 14px two rows down), and a promo card's text sits differently in its card. Pairs made here join them.
  const local = matched
    .filter((m) => topOf(m.page) != null && m.page.rect && m.figma.y != null)
    .map((m) => ({ top: topOf(m.page), left: m.page.rect.left, offset: m.figma.y - topOf(m.page) }));
  const triesFor = (pt) => {
    if (!local.length) return sectionTries;
    const top = topOf(pt);
    const score = (m) => Math.abs(m.top - top) + (Math.abs(m.left - pt.rect.left) <= POS_X_TOL_PX ? 0 : 2);
    return [local.reduce((best, m) => (score(m) < score(best) ? m : best)).offset];
  };
  if (!sectionTries.length && !local.length) return [];
  const usedPage = new Set(matched.map((m) => m.page));
  const usedFigma = new Set(matched.map((m) => m.figma));
  const dyOf = (pt, f) => Math.min(...triesFor(pt).map((o) => Math.abs(f.y - o - topOf(pt))));
  const inColumn = (pt, f) => pt.rect && f.x != null && f.y != null && Math.abs(pt.rect.left - f.x) <= POS_X_TOL_PX;
  const at = (pt, f) => inColumn(pt, f) && dyOf(pt, f) <= POS_Y_TOL_PX;
  const sameType = (pt, f) =>
    pt.style && sameFontFamily(pt.style.fontFamily, f.fontFamily) !== false && Math.abs(Math.round(parseFloat(pt.style.fontSize)) - f.fontSize) <= SIZE_TOL_PX;
  // The only design text in the column nearby, or the only one set in the same type; the second pass also takes one clearly
  // nearest. Otherwise no pair rather than a guess.
  const pick = (pt, sure) => {
    const near = figmaTexts.filter((f) => !usedFigma.has(f) && inColumn(pt, f) && dyOf(pt, f) <= POS_Y_WINDOW_PX);
    const typed = near.filter((f) => sameType(pt, f));
    // Alone is not enough far out: with only a promo card to steer by, a product name's lone neighbour was its price.
    if (near.length === 1 && (typed.length === 1 || dyOf(pt, near[0]) <= POS_Y_TOL_PX)) return near[0];
    if (typed.length === 1) return typed[0];
    if (sure) return null;
    const [best, next] = (typed.length ? typed : near).slice().sort((a, b) => dyOf(pt, a) - dyOf(pt, b));
    if (!best || dyOf(pt, best) > 8) return null;
    return !next || dyOf(pt, next) >= 3 * Math.max(dyOf(pt, best), 4) ? best : null;
  };
  const out = [];
  // A page text set in two sizes has no one style to compare, so it is not paired by where it sits — as a mixed Figma layer is
  // not judged on type. Measured on hf4you's category page: the price is `<span 26px bold><span 13px>from</span>£143.99</span>`,
  // its glyphs start at the small "from", and it was paired with the design's "from" label and reported as 26px where the
  // design has 13px, on every card. Matched by its words it is still compared as before.
  const topDown = (pageTexts || []).filter((pt) => topOf(pt) != null && pt.rect && !pt.mixed).sort((a, b) => topOf(a) - topOf(b));
  for (const sure of [true, false]) {
    for (const pt of topDown) {
      if (usedPage.has(pt)) continue;
      const f = pick(pt, sure);
      if (!f) continue;
      // Two page texts on one spot are stacked slides; neither is the one drawn.
      if ((pageTexts || []).filter((o) => o !== pt && at(o, f)).length) continue;
      usedFigma.add(f);
      usedPage.add(pt);
      out.push({ page: pt, figma: f, byPosition: true });
      local.push({ top: topOf(pt), left: pt.rect.left, offset: f.y - topOf(pt) });
    }
  }
  return out;
}

// The run of Figma blocks that is this section's alone, so its height can be compared with theirs; null when it is shared.
// A run, because a mobile design draws a section's image and its text panel as two blocks.
export function figmaBlockOf(i, pageSecs, figmaSecs, hits, pairs, offset) {
  if (!hits[i]) return null;
  const j = hits[i].figma._si;
  if (!figmaSecs[j]) return null;
  const claimedByOther = (b) =>
    pageSecs.some((_q, k) => k !== i && ((hits[k] && hits[k].figma._si === b) || pairs[k].some((m) => m.figma._si === b)));
  let first = j;
  let last = j;
  const p = pageSecs[i];
  if (offset != null && figmaSecs[j].y != null) {
    const top = p.top + offset;
    const bottom = top + p.height;
    const covered = (g) => g && g.y != null && Math.min(bottom, g.y + g.height) - Math.max(top, g.y) > Math.max(20, g.height * 0.5);
    while (covered(figmaSecs[first - 1])) first--;
    while (covered(figmaSecs[last + 1])) last++;
  }
  if (pairs[i].some((m) => m.figma._si < first || m.figma._si > last)) return null;
  for (let b = first; b <= last; b++) if (claimedByOther(b)) return null;
  const y = figmaSecs[first].y;
  const height = figmaSecs.slice(first, last + 1).reduce((h, g) => h + g.height + (g === figmaSecs[first] ? 0 : g.gapAbove || 0), 0);
  const edgesDrawn = figmaSecs[first].drawn !== false && figmaSecs[last].drawn !== false;
  const block = { first, last, y, height, gapAbove: figmaSecs[first].gapAbove, edgesDrawn };
  if (offset == null || y == null) return block;
  const top = y - offset;
  const bottom = top + height;
  const swallows = pageSecs.some((q, k) => {
    if (k === i) return false;
    const overlap = Math.min(bottom, q.top + q.height) - Math.max(top, q.top);
    return overlap > Math.max(40, q.height * 0.5);
  });
  return swallows ? null : block;
}

// A design block whose own text matched nothing, between the two nearest page sections that matched something, where no page
// section between them covers it.
//
// The nearest that matched, not the next one along. Measured on hf4you's product page: an empty 105px section sat between
// "Excellent" and "You might also like", matched nothing, and so broke every pair it was part of — the design's FAQs block
// lay in between, the page had no FAQs at all, and nothing was reported. A section that matched nothing still counts as
// covering a block, placed by its neighbours, so one that is there but worded differently is not called missing.
export function missingDesignSections(pageSecs, figmaSecs, pairs, offsets) {
  const out = [];
  const bandsOf = (i) => pairs[i].map((m) => m.figma._si).filter((si) => figmaSecs[si]);
  const matched = new Set(pairs.flat().map((m) => m.figma));
  const anchored = pageSecs.map((_, i) => i).filter((i) => bandsOf(i).length);
  for (let n = 0; n + 1 < anchored.length; n++) {
    const i = anchored[n];
    const j = anchored[n + 1];
    const lo = Math.max(...bandsOf(i));
    const hi = Math.min(...bandsOf(j));
    // Where in its own block each matched section's matches lie: a block cut into parts can hold the section above, a
    // missing part, and the section below, and only what is between the two is this pair's to report.
    const ys = (k, b) => pairs[k].filter((m) => m.figma._si === b && m.figma.y != null).map((m) => m.figma.y);
    for (let b = lo; b <= hi; b++) for (const g of canvasParts(figmaSecs[b])) {
      if (b === lo || b === hi) {
        // An end block that was not cut is the matched section's own.
        if (g === figmaSecs[b]) continue;
        const y = g.texts && g.texts[0] && g.texts[0].y;
        if (y == null) continue;
        if (b === lo && !(y > Math.max(...ys(i, b)))) continue;
        if (b === hi && !(y < Math.min(...ys(j, b)))) continue;
      }
      const texts = g.texts || [];
      const heading = texts[0];
      // One text is enough when the design gives it a frame or background of its own: that is a strip somebody drew as a
      // section. Measured on hf4you's category design: the "Up to 20% Off All Ottoman Beds" banner is a 58px strip with
      // one 22px line, the page had no such banner, and the two-text rule passed over it. On bare canvas a lone large text
      // is still not a section — it may be a label the page sets inside something else.
      if (!heading || heading.fontSize < 20 || (texts.length < 2 && g.drawn === false)) continue;
      if (texts.some((t) => [...matched].some((m) => m.chars === t.chars && m.y === t.y && m.x === t.x))) continue;
      const covers = pageSecs.slice(i, j + 1).some((sec, d) => {
        const k = i + d;
        if (g.y == null) return false;
        // The two that matched are placed by their own matches; only those between them borrow a neighbour's.
        const tries = k === i || k === j ? [offsets[k]] : [offsets[k], offsets[i], offsets[j]];
        return tries.some((off) => {
          if (off == null) return false;
          const top = sec.top + off;
          const overlap = Math.min(top + sec.height, g.y + g.height) - Math.max(top, g.y);
          return overlap > g.height * 0.5;
        });
      });
      if (covers) continue;
      out.push({ band: b, name: g.name, heading: heading.chars, y: g.y, height: g.height, after: i, before: j });
    }
  }
  return out;
}

// A card-sized box: past this it is a panel holding a section, not a block in one.
const BLOCK_MAX_HEIGHT_PX = 600;
// A heading this far above a box, and starting where it starts across, is the block's own title. Lined up, not merely
// above: measured on hf4you's header, "Order direct: 01274 850720" sits over the right half of the search box and was
// taken for its title, and the two read as a block the page did not have.
const BLOCK_HEAD_GAP_PX = 60;
// How far outside a box a page text may land and still be standing in it.
const BLOCK_SLACK_PX = 16;

/**
 * Blocks inside a matched design section that the page does not have.
 *
 * A missing section is found by its heading; a missing block inside a section
 * that is otherwise there was not found at all. Measured on hf4you's product
 * design: an "Add-on service" box — "Remove & recycle", a line of copy and
 * "+£75" — sits in the buying panel, the page had no add-on of any kind, and the
 * panel matched on its title and options, so nothing said so.
 *
 * A block is the design's texts that share one painted box, with the heading
 * drawn just above it. It is missing when none of its texts was matched on the
 * page, by words or by place, and no unmatched page text stands where it is
 * drawn. A box whose size repeats in the section is a card in a set — products,
 * reviews, questions — and a set with fewer cards on the page is different data,
 * not a missing block, so those are passed over.
 */
export function missingDesignBlocks(pageSecs, figmaSecs, pairs) {
  const out = [];
  const all = pairs.flat();
  const isMatched = (t) => all.some((m) => m.figma.chars === t.chars && m.figma.y === t.y && m.figma.x === t.x);
  const sis = [...new Set(all.map((m) => m.figma._si))].filter((si) => figmaSecs[si]);
  for (const si of sis) {
    const texts = (figmaSecs[si].texts || []).filter((t) => t.y != null && t.x != null);
    const groups = new Map();
    for (const t of texts) {
      const b = t.box;
      if (!b || b.height > BLOCK_MAX_HEIGHT_PX) continue;
      const key = [b.left, b.top, b.width, b.height].join(',');
      if (!groups.has(key)) groups.set(key, { box: b, texts: [] });
      groups.get(key).texts.push(t);
    }
    const boxes = [...groups.values()].map((g) => g.box);
    for (const { box: b, texts: inside } of groups.values()) {
      if (boxes.some((o) => o !== b && Math.abs(o.width - b.width) <= 4 && Math.abs(o.height - b.height) <= 4)) continue;
      const head = texts
        .filter((t) => !inside.includes(t) && t.y < b.top && t.y >= b.top - BLOCK_HEAD_GAP_PX)
        .filter((t) => Math.abs(t.x - b.left) <= BLOCK_SLACK_PX && (!t.box || t.box.height > b.height))
        .sort((p, q) => q.y - p.y)[0];
      const mine = head ? [head, ...inside] : inside;
      if (new Set(mine.map((t) => matchKey(t.chars))).size < 2) continue;
      if (mine.some(isMatched)) continue;
      // A page text standing where the block is drawn, its heading included, placed by the nearest text of its section
      // that was matched.
      const areaTop = Math.min(b.top, head ? head.y : b.top);
      const within = (fy, fx) =>
        fy >= areaTop - BLOCK_SLACK_PX && fy <= b.top + b.height + BLOCK_SLACK_PX && fx >= b.left - BLOCK_SLACK_PX && fx <= b.left + b.width + BLOCK_SLACK_PX;
      let home = -1;
      let homePairs = 0;
      const present = pageSecs.some((p, k) => {
        const anchors = pairs[k].filter((m) => m.figma._si === si && m.page.rect && m.figma.y != null && topOf(m.page) != null);
        if (!anchors.length) return false;
        if (anchors.length > homePairs) {
          home = k;
          homePairs = anchors.length;
        }
        const used = new Set(pairs[k].map((m) => m.page));
        return (p.texts || []).some((pt) => {
          if (used.has(pt) || !pt.rect || topOf(pt) == null) return false;
          const top = topOf(pt);
          const near = anchors.reduce((best, m) => (Math.abs(topOf(m.page) - top) < Math.abs(topOf(best.page) - top) ? m : best));
          return within(top + (near.figma.y - topOf(near.page)), pt.rect.left);
        });
      });
      if (present || home < 0) continue;
      const top = Math.min(b.top, head ? head.y : b.top) - 10;
      out.push({
        band: si,
        name: figmaSecs[si].name,
        heading: (head || inside.slice().sort((p, q) => (q.fontSize || 0) - (p.fontSize || 0))[0]).chars,
        kind: 'block',
        within: home,
        y: top,
        height: b.top + b.height + 10 - top,
        left: Math.max(0, b.left - 10),
        width: b.width + 20,
      });
    }
  }
  return out;
}

// A section heading starts a new part only this far below the last one, so a heading the design set on two lines — offered
// line by line as well as whole, see linesOf — stays one part.
const PART_MIN_GAP_PX = 150;
// Within this of the largest text in the block is a section heading's size; the rest is the sections' content.
const PART_HEADING_RATIO = 0.9;
// How far above its heading a part starts when the design gives no layers to place the cut by.
const PART_LEAD_PX = 80;

// Where to cut between two headings: the middle of the widest stretch in which nothing is drawn. A heading set beside an
// image starts below the image's top, so a cut placed off the heading alone splits the picture between two parts.
function cutBetween(spans, from, to) {
  const inside = (spans || []).filter(([t, b]) => b > from && t < to).sort((a, b) => a[0] - b[0]);
  let best = null;
  let edge = from;
  for (const [t, b] of inside) {
    if (t > edge && (!best || t - edge > best[1] - best[0])) best = [edge, t];
    edge = Math.max(edge, b);
  }
  if (to > edge && (!best || to - edge > best[1] - best[0])) best = [edge, to];
  return best ? Math.round((best[0] + best[1]) / 2) : null;
}

/**
 * A stretch of bare canvas, cut into one part per section heading in it.
 *
 * Measured on hf4you's category design: "Ottoman Beds FAQs", "Ottoman Divan
 * Beds with Maximum Storage" and "Designed for Everyday Living" are drawn one
 * under another with no background of their own, so they came out as one
 * 2377px block between the reviews and the footer. The page had none of the
 * three and the report named one — the block's first heading — and a page with
 * the FAQs but not the other two would have reported nothing, the FAQs having
 * matched. Cut at each heading, each is found or missed on its own.
 *
 * Only bare canvas. A block drawn as a frame is a section somebody drew, however
 * many large texts are in it; two lines of a hero's headline are not two sections.
 */
export function canvasParts(g) {
  const texts = (g && g.texts) || [];
  if (!g || g.drawn !== false || g.y == null || !texts.length) return g ? [g] : [];
  const top = Math.max(...texts.map((t) => t.fontSize || 0));
  const heads = texts
    .filter((t) => t.y != null && t.fontSize >= 20 && t.fontSize >= top * PART_HEADING_RATIO)
    .sort((a, b) => a.y - b.y);
  const kept = [];
  for (const h of heads) if (!kept.length || h.y - kept[kept.length - 1].y >= PART_MIN_GAP_PX) kept.push(h);
  if (kept.length < 2) return [g];
  const bottom = g.y + g.height;
  const starts = kept.map((h, k) => {
    if (k === 0) return g.y;
    const cut = cutBetween(g.spans, kept[k - 1].y + 1, h.y);
    return cut != null ? cut : Math.max(kept[k - 1].y + 1, h.y - PART_LEAD_PX);
  });
  return kept.map((h, k) => {
    const y0 = starts[k];
    const y1 = k + 1 < kept.length ? starts[k + 1] : bottom;
    // Largest first, as a block's texts are: the first is what the part is called.
    const mine = texts.filter((t) => t.y != null && t.y >= y0 && t.y < y1).sort((a, b) => (b.fontSize || 0) - (a.fontSize || 0));
    return { ...g, y: y0, height: y1 - y0, texts: mine };
  });
}

export function compareSections(pageSecs, figmaSecs, { frameHeight = 0 } = {}) {
  const rows = [];

  // All Figma text nodes across every section, tagged with their section index,
  // so a content match also tells us which Figma section the text lives in.
  const allFigmaTexts = figmaSecs.flatMap((s, si) => (s.texts || []).map((t) => ({ ...t, _si: si })));

  // Match by CONTENT (whole file) before measuring anything. This is the one
  // reliable correspondence — it anchors the font check and the section geometry.
  // Normalised once for the whole file rather than per candidate per call — see
  // prepareFigmaTexts. Matching every text instead of one made that difference
  // the difference between tens of derivations and thousands.
  const prepared = prepareFigmaTexts(allFigmaTexts);
  const hits = pageSecs.map((p) => {
    for (const pt of textsOf(p)) {
      const figma = matchOneFigmaText(pt, prepared);
      if (figma) return { figma, page: pt };
    }
    return null;
  });
  const offsets = pageSecs.map((p, i) => {
    const a = anchorOf(hits[i], p);
    return a ? a.figmaY - a.pageTop : null;
  });
  // An anchor out of page order is a twin from elsewhere: match again near where the neighbours put this section.
  // Order, not distance: a page missing a whole section moves everything below it, which is still in order.
  const yOf = (k) => (hits[k] && hits[k].figma.y != null ? hits[k].figma.y : null);
  const outOfOrder = (i) => {
    const y = yOf(i);
    if (y == null) return false;
    for (let k = i - 1; k >= 0; k--) if (yOf(k) != null) { if (yOf(k) > y + OVERLAP_TOL_PX) return true; break; }
    for (let k = i + 1; k < hits.length; k++) if (yOf(k) != null) { if (yOf(k) < y - OVERLAP_TOL_PX) return true; break; }
    return false;
  };
  pageSecs.forEach((p, i) => {
    const near = neighbourOffsets(offsets, i);
    if (!near.length) return;
    if (offsets[i] != null && !outOfOrder(i)) return;
    // Of two anchors out of order with each other, a heading the design uses once is not the wrong copy; short labels repeat.
    const key = hits[i] ? matchKey(hits[i].page.text) : '';
    if (key.length >= 12 && prepared.filter((c) => c.norm === key).length === 1) return;
    hits[i] = null;
    // A re-match must sit between the neighbours' matches: measured, a category title took the header menu's "Beds" above them.
    const between = (f) => {
      if (f.y == null) return true;
      for (let k = i - 1; k >= 0; k--) if (yOf(k) != null) { if (f.y < yOf(k) - OVERLAP_TOL_PX) return false; break; }
      for (let k = i + 1; k < hits.length; k++) if (yOf(k) != null) { if (f.y > yOf(k) + OVERLAP_TOL_PX) return false; break; }
      return true;
    };
    for (const expected of near) {
      const guide = { pageTop: 0, figmaY: expected, sectionHeight: p.height || 0 };
      for (const pt of textsOf(p)) {
        const figma = matchOneFigmaText(pt, prepared, null, guide);
        if (figma && between(figma)) {
          hits[i] = { figma, page: pt };
          break;
        }
      }
      if (hits[i]) break;
    }
    const a = anchorOf(hits[i], p);
    offsets[i] = a ? a.figmaY - a.pageTop : null;
  });
  const pairs = pageSecs.map((p, i) =>
    hits[i] ? matchAllFigmaTexts(textsOf(p), prepared, hits[i].figma._si, anchorOf(hits[i], p)) : []
  );
  const known = [...offsets];
  pageSecs.forEach((p, i) => {
    const extra = positionPairs(textsOf(p), pairs[i], known[i] != null ? known[i] : neighbourOffsets(known, i), allFigmaTexts);
    if (!extra.length) return;
    pairs[i] = [...pairs[i], ...extra];
    if (!hits[i]) {
      hits[i] = extra[0];
      const a = anchorOf(hits[i], p);
      offsets[i] = a ? a.figmaY - a.pageTop : null;
    }
  });
  const offsetFor = (i) => (offsets[i] != null ? offsets[i] : neighbourOffset(offsets, i));
  const blocks = pageSecs.map((p, i) => figmaBlockOf(i, pageSecs, figmaSecs, hits, pairs, offsetFor(i)));
  const stacked = figmaSectionsAreStacked(figmaSecs, frameHeight);
  const shared = stacked ? hits.filter((h, i) => h && figmaSecs[h.figma._si] && !blocks[i]).length : 0;
  const undrawn = stacked ? blocks.filter((b) => b && !b.edgesDrawn).length : 0;
  const missingSecs = stacked ? missingDesignSections(pageSecs, figmaSecs, pairs, offsets) : [];
  // Blocks inside a section already reported missing are part of that finding, not more of their own.
  const missingBlocks = missingDesignBlocks(pageSecs, figmaSecs, pairs).filter(
    (k) => !missingSecs.some((m) => k.y >= m.y - 1 && k.y + k.height <= m.y + m.height + 1)
  );
  const missing = [...missingSecs, ...missingBlocks];
  // Why height and gap are missing, in a sentence, whenever they are.
  //
  // They were withheld in silence before: the Excel printed a column of — and
  // nothing said what it meant, so a check that measured nothing read as a
  // section that matched. Measured on a real run, all eight sections were
  // withheld and it went unnoticed for weeks.
  const stackedReason = stacked
    ? [
        shared
          ? `Section height and gap were not compared for ${shared} section${shared > 1 ? 's' : ''}: in this Figma frame ` +
            `${shared > 1 ? 'each shares its block' : 'it shares its block'} with a neighbouring section, so the block's height is not ${shared > 1 ? 'theirs' : 'its own'}.`
          : '',
        undrawn
          ? `Section height and gap were not compared for ${undrawn} section${undrawn > 1 ? 's' : ''} drawn on the bare canvas ` +
            `with no background layer of ${undrawn > 1 ? 'their' : 'its'} own, so the design does not say where ${undrawn > 1 ? 'they start and end' : 'it starts and ends'}.`
          : '',
      ]
        .filter(Boolean)
        .join(' ') || null
    : (() => {
        const tall = tallLayers(figmaSecs, frameHeight).length;
        const over = overlappingLayers(figmaSecs).length;
        const why = tall
          ? `${tall} layer${tall > 1 ? 's are' : ' is'} taller than the frame itself`
          : `${over} layer${over > 1 ? 's overlap' : ' overlaps'} the one above`;
        return (
          `Section height and gap were not compared: of the ${figmaSecs.length} layers in this ` +
          `Figma frame, ${why}, so they cannot be read as a stack of sections. Everything else ` +
          `on this page was still compared.`
        );
      })();

  for (let i = 0; i < pageSecs.length; i++) {
    const p = pageSecs[i];
    const hit = hits[i];
    const fHead = hit ? hit.figma : null;
    // The page text that actually matched, which is what its font is compared
    // against — comparing the section's heading to a layer matched on some other
    // string would be measuring two different pieces of text.
    const pHead = hit ? hit.page : null;
    const gSec = fHead ? figmaSecs[fHead._si] : null;
    const geomConfident = !!gSec;

    const flags = [];
    let hDiff = null;
    let hPct = null;
    let gapDiff = null;
    let heightFigma = null;
    let gapFigma = null;
    // Only when the frame's children really are a stack of sections. Otherwise
    // this compares a section to a layer that contains three of them.
    const block = blocks[i];
    if (geomConfident && stacked && block && block.edgesDrawn) {
      heightFigma = block.height;
      hDiff = p.height - block.height;
      hPct = block.height ? (hDiff / block.height) * 100 : 0;
      if (Math.abs(hPct) > HEIGHT_TOL_PCT && Math.abs(hDiff) > HEIGHT_TOL_PX) flags.push('height');
      // The gap above is only the design's gap when the section above is paired with the block above.
      if (i === 0 || (blocks[i - 1] && blocks[i - 1].edgesDrawn && blocks[i - 1].last === block.first - 1)) {
        gapFigma = block.gapAbove;
        gapDiff = p.gapAbove - block.gapAbove;
        // Skip the gap when either section overlaps its neighbour (negative gap).
        if (Math.abs(gapDiff) > GAP_TOL_PX && p.gapAbove >= 0 && block.gapAbove >= 0) flags.push('gap');
      }
    }

    let pSize = null;
    let fSize = null;
    let sizeDiff = null;
    // The rest of the type, and where the text sits across the page. Each is
    // only judged when both sides actually state it — a page leaving line height
    // to the browser has no number to disagree with, and saying so would be
    // inventing a finding out of a blank.
    let pWeight = null;
    let fWeight = null;
    let pColour = '';
    let fColour = '';
    let leftPage = null;
    let leftFigma = null;
    // Every text in this section that could be matched, not just the anchor.
    // The section used to be judged on the anchor alone, so a section whose
    // heading was right passed while its body copy sat in the wrong font at the
    // wrong size — and the report said nothing about the difference.
    const textRows = pairs[i].map((m) => {
      const row = compareOneText(m.page, m.figma);
      if (!m.byPosition) return row;
      // Placeholder copy drawn as a sale price is red, and a button grows with its label: neither is the template's doing.
      return { ...row, flags: row.flags.filter((f) => f !== 'colour' && f !== 'box'), byPosition: true };
    });
    for (const t of textRows) for (const f of t.flags) if (!flags.includes(f)) flags.push(f);

    if (fHead) {
      // The anchor keeps the row's headline fields. Consumers read these flat
      // values — the Excel columns, the Compare screen, the annotator — and they
      // still mean what they always meant: the section's largest matched text.
      const head = compareOneText(
        pHead || { text: p.headingText, style: p.heading, rect: p.headingRect },
        fHead
      );
      pSize = head.sizePage;
      fSize = head.sizeFigma;
      sizeDiff = head.sizeDiff;
      pWeight = head.weightPage;
      fWeight = head.weightFigma;
      pColour = head.colourPage;
      fColour = head.colourFigma;
      leftPage = head.leftPage;
      leftFigma = head.leftFigma;
      // The anchor is one of the texts above, so its flags are already folded
      // into `flags`. Nothing to add here.
    }

    // Each type difference summarised once across the section's texts — see
    // groupTextFlag. The anchor's own values are the fallback for a section that
    // matched but produced no text rows, which keeps a single-text section
    // reading exactly as it did before.
    const gFont = groupTextFlag(textRows, 'font', 'fontPage', 'fontFigma');
    const gSize = groupTextFlag(textRows, 'font-size', 'sizePage', 'sizeFigma');
    const gWeight = groupTextFlag(textRows, 'weight', 'weightPage', 'weightFigma');
    const gColour = groupTextFlag(textRows, 'colour', 'colourPage', 'colourFigma');
    const desc = [];
    if (flags.includes('font'))
      desc.push(
        `Font family: Figma uses "${gFont ? gFont.figma : fHead.fontFamily}" but the page uses ` +
          `"${gFont ? gFont.page : ((pHead && pHead.style) || p.heading).fontFamily}"${textTally(gFont)}.`
      );
    if (flags.includes('font-size'))
      desc.push(
        `Font size: Figma is ${gSize ? gSize.figma : fSize}px but the page is ` +
          `${gSize ? gSize.page : pSize}px${textTally(gSize)}.`
      );
    if (flags.includes('height'))
      desc.push(`Section height: page ${p.height}px vs Figma ${heightFigma}px (${hDiff > 0 ? '+' : ''}${hDiff}px, ${hPct > 0 ? '+' : ''}${hPct.toFixed(1)}%).`);
    if (flags.includes('gap'))
      desc.push(`Gap above section: page ${p.gapAbove}px vs Figma ${gapFigma}px (${gapDiff > 0 ? '+' : ''}${gapDiff}px).`);
    if (flags.includes('weight'))
      desc.push(
        `Font weight: Figma is ${gWeight ? gWeight.figma : fWeight} but the page is ` +
          `${gWeight ? gWeight.page : pWeight}${textTally(gWeight)}.`
      );
    if (flags.includes('colour'))
      desc.push(
        `Text colour: Figma is ${gColour ? gColour.figma : fColour} but the page is ` +
          `${gColour ? gColour.page : pColour}${textTally(gColour)}.`
      );
    if (flags.includes('box')) {
      // Worded from the box furthest out, with a count when there are more. One
      // card holding a heading and a paragraph is one box, not two findings.
      const boxes = flaggedBoxes(textRows);
      const b = boxes[0];
      if (b) {
        desc.push(
          `Box size: the box around "${String(b.text).slice(0, 40)}" is ${dims(b.boxPage)}px on the page ` +
            `but ${dims(b.boxFigma)}px in Figma${boxes.length > 1 ? ` (${boxes.length} boxes differ)` : ''}.`
        );
      }
    }
    let description;
    if (flags.length) description = desc.join(' ');
    // "within tolerance" was precise and read as a hedge: to anyone outside this
    // codebase it says the section does *not* quite match and we are letting it
    // go, which invites "so how far off is it?" about a section that passed.
    else if (hit) description = 'Matches the design.';
    else description = 'Not compared — no confident Figma match for this section (skipped to avoid false alarms).';

    rows.push({
      index: i,
      // Whether this row is a comparison at all. A section with no heading text
      // never matches a Figma text node, so it is skipped — and a skipped row
      // carries no flags, which is indistinguishable from a row that passed
      // unless the difference is stated. Counting all rows as "compared" is how
      // "0 of 14 sections differ" comes to mean "6 checked, 8 never looked at".
      compared: !!hit,
      // How much of this section was actually examined. `compared` says the
      // section matched at all; these say how many of its texts did — the same
      // distinction one level down, and the reason this row is no longer a
      // verdict drawn from a single string.
      textsCompared: textRows.length,
      textsTotal: textsOf(p).length,
      // Every matched text, with its own comparison. The Text elements sheet in
      // lib/report.js is built from these; the flat fields below stay the
      // anchor's, because every other consumer reads them.
      texts: textRows,
      pageLabel: p.label,
      figmaName: geomConfident ? gSec.name : fHead ? (hit.byPosition ? '(matched by position)' : '(matched by text)') : '—',
      heightPage: p.height,
      heightFigma: heightFigma != null ? heightFigma : '—',
      heightDiff: hDiff,
      heightPct: hPct != null ? +hPct.toFixed(1) : 0,
      gapPage: p.gapAbove,
      gapFigma: gapFigma != null ? gapFigma : '—',
      gapDiff: gapDiff != null ? gapDiff : 0,
      fontPage: ((pHead && pHead.style) || p.heading || {}).fontFamily || '',
      fontFigma: fHead ? fHead.fontFamily : '',
      sizePage: pSize,
      sizeFigma: fSize,
      sizeDiff,
      // Where the matched text starts across the frame. Its width is deliberately
      // not reported — see above.
      leftPage,
      leftFigma,
      flags,
      description,
    });
  }
  return {
    rows,
    pageCount: pageSecs.length,
    figmaCount: figmaSecs.length,
    compared: rows.filter((r) => r.compared).length,
    // Findings among the sections that were matched by text.
    flagged: rows.filter((r) => r.compared && r.flags.length).length,
    // Whether the frame's children could be read as sections at all. When they
    // cannot, the height and gap columns are empty on purpose.
    stacked,
    stackedReason,
    // The layout's content width, measured the same way on both sides. This is
    // a property of the page, not of any one section — the container repeats —
    // so it is reported once rather than on every row.
    content: contentBox(pageSecs, figmaSecs),
    // Design sections with nothing on the page between the two page sections either side of them.
    missing,
  };
}

// The sentence compareSections used to write for a horizontal offset, and the
// tally that may follow it.
const POSITION_SENTENCE_RE = /\s*Text starts \d+px further (?:left|right) than in Figma[^]*?from the left edge\)(?: \([^)]*\))?\./;

/**
 * A stored comparison with its horizontal-position findings taken out.
 *
 * Runs recorded before the position check was retired carry the flag and its
 * sentence, and both reports are built from the stored run on download — so
 * without this, an old run would keep saying "starts 17px further left" after
 * the check that wrote it was gone. The pixels a crop was annotated with cannot
 * be taken back; everything else is.
 */
export function withoutPositionFindings(visual) {
  if (!visual || !visual.sections || !Array.isArray(visual.sections.rows)) return visual;
  const noX = (flags) => (flags || []).filter((f) => f !== 'x');
  const rows = visual.sections.rows.map((r) => {
    if (!(r.flags || []).includes('x')) return r;
    const flags = noX(r.flags);
    let description = String(r.description || '').replace(POSITION_SENTENCE_RE, '').trim();
    if (!flags.length && r.compared) description = 'Matches the design.';
    return {
      ...r,
      flags,
      description,
      texts: (r.texts || []).map((t) => ({ ...t, flags: noX(t.flags) })),
    };
  });
  return {
    ...visual,
    sections: {
      ...visual.sections,
      rows,
      flagged: rows.filter((r) => r.compared && r.flags.length).length,
    },
  };
}

function contentBox(pageSecs, figmaSecs) {
  const page = dominantContainer(pageSecs.map((s) => s.container));
  const figma = dominantContainer(figmaSecs.map((s) => s.container));
  if (!page || !figma) return null;
  const widthDiff = page.width - figma.width;
  const leftDiff = page.left - figma.left;
  return {
    pageWidth: page.width,
    figmaWidth: figma.width,
    widthDiff,
    pageLeft: page.left,
    figmaLeft: figma.left,
    leftDiff,
    pageSections: page.sections,
    figmaSections: figma.sections,
    // Width only. Where the container starts is kept as data but is not judged,
    // for the same reason a text's left edge is not — see compareOneText.
    off: Math.abs(widthDiff) > CONTAINER_TOL_PX,
  };
}

// ---- Per-section visual diff -------------------------------------------

// Every section gets a crop of the page screenshot around it, so the report can
// show what each row is talking about — including the ones that were never
// compared, where "skipped" on its own tells you nothing about what was skipped.
//
// What is drawn on the crop is what separates them. A flagged section gets red
// boxes over exactly what is wrong (heading for font issues, the whole section
// for height, the gap band for spacing). A section that passed, or that was
// skipped, gets a plain grey outline: red has to keep meaning "this is the
// problem", or a skipped row would read as a failure next to its own green cell.
export async function annotateSections({ pagePng, pageSecs, rows }) {
  const meta = await sharp(pagePng).metadata();
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

  for (const row of rows) {
    const flagged = row.flags.length > 0;
    try {
      const p = pageSecs[row.index];
      if (!p) continue;
      const gapForCrop = row.flags.includes('gap') ? Math.max(p.gapAbove, 0) : 0;
      const pad = 30;
      const cropTop = clamp(p.top - gapForCrop - pad, 0, meta.height - 1);
      let cropBottom = clamp(p.top + p.height + pad, cropTop + 1, meta.height);
      // A tall section would otherwise become a skyscraper in a spreadsheet cell.
      // Only the plain crops are cut: a flagged one is the evidence for the row,
      // and trimming it could hide the very difference being reported.
      if (!flagged) cropBottom = Math.min(cropBottom, cropTop + PLAIN_CROP_MAX_H);
      const cropH = cropBottom - cropTop;
      const W = meta.width;

      // Build the highlight rectangles (coords relative to the crop).
      const boxes = [];
      // A box on every text the row is actually complaining about.
      //
      // This used to box the heading alone, whatever the row said — which was
      // honest while only the heading was compared, and became a lie the moment
      // every text was. A reader shown one red box around a correct heading, in
      // a row reporting a font difference, is being pointed at the wrong thing.
      const TYPE_FLAGS = ['font', 'font-size', 'weight', 'colour'];
      const flaggedTexts = (row.texts || []).filter((t) => t.flags.some((f) => TYPE_FLAGS.includes(f)));
      for (const t of flaggedTexts) {
        if (!t.rect) continue;
        boxes.push({ x: t.rect.left, y: t.rect.top - cropTop, w: t.rect.width, h: t.rect.height });
      }
      // A box that is the wrong size is outlined itself, not the text inside it.
      for (const t of flaggedBoxes(row.texts)) {
        const r = t.boxRect;
        if (r) boxes.push({ x: r.left, y: r.top - cropTop, w: r.width, h: r.height });
      }
      // Rows recorded before the per-text comparison existed carry no `texts`,
      // so they fall back to the heading they were judged on.
      if (!flaggedTexts.length && p.headingRect && TYPE_FLAGS.some((f) => row.flags.includes(f))) {
        boxes.push({ x: p.headingRect.left, y: p.headingRect.top - cropTop, w: p.headingRect.width, h: p.headingRect.height });
      }
      if (row.flags.includes('height')) {
        boxes.push({ x: p.left || 1, y: p.top - cropTop, w: p.width, h: p.height });
      }
      if (row.flags.includes('gap') && p.gapAbove > 0) {
        boxes.push({ x: 1, y: p.top - gapForCrop - cropTop, w: W - 2, h: gapForCrop });
      }
      if (!boxes.length) boxes.push({ x: p.left || 1, y: p.top - cropTop, w: p.width, h: p.height });

      const crop = await sharp(pagePng)
        .extract({ left: 0, top: cropTop, width: W, height: cropH })
        .toBuffer();

      // Draw the rectangle borders (red when flagged, grey otherwise) directly into
      // a raw RGBA overlay of the exact crop size — deterministic, no SVG/DPI
      // size-mismatch issues.
      const overlayRaw = Buffer.alloc(W * cropH * 4, 0);
      const [lineR, lineG, lineB] = flagged ? BOX_RED : BOX_GREY;
      const setPx = (x, y) => {
        if (x < 0 || y < 0 || x >= W || y >= cropH) return;
        const o = (y * W + x) * 4;
        overlayRaw[o] = lineR;
        overlayRaw[o + 1] = lineG;
        overlayRaw[o + 2] = lineB;
        overlayRaw[o + 3] = 255;
      };
      const thick = flagged ? 5 : 3;
      for (const b of boxes) {
        const x0 = clamp(Math.round(b.x), 0, W - 1);
        const y0 = clamp(Math.round(b.y), 0, cropH - 1);
        const x1 = clamp(Math.round(b.x + b.w), 0, W - 1);
        const y1 = clamp(Math.round(b.y + b.h), 0, cropH - 1);
        for (let t = 0; t < thick; t++) {
          for (let x = x0; x <= x1; x++) {
            setPx(x, y0 + t);
            setPx(x, y1 - t);
          }
          for (let y = y0; y <= y1; y++) {
            setPx(x0 + t, y);
            setPx(x1 - t, y);
          }
        }
      }
      const overlay = await sharp(overlayRaw, { raw: { width: W, height: cropH, channels: 4 } })
        .png()
        .toBuffer();
      // Composite and resize as SEPARATE passes — chaining .composite().resize()
      // makes sharp resize the base first, breaking the size match.
      const composited = await sharp(crop)
        .composite([{ input: overlay, top: 0, left: 0 }])
        .png()
        .toBuffer();
      // A flagged crop is read closely, a plain one is glanced at, and every row
      // in the sheet is as tall as its image — so the ones nobody needs to study
      // are narrower, and the sheet stays scrollable.
      const out = await sharp(composited)
        .resize({ width: flagged ? FLAGGED_CROP_W : PLAIN_CROP_W })
        .png()
        .toBuffer({ resolveWithObject: true });
      row.annotatedPng = out.data;
      row.annotatedW = out.info.width;
      row.annotatedH = out.info.height;
    } catch (err) {
      row.annotateError = err.message;
    }
  }
  return rows;
}
