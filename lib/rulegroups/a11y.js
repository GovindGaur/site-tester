// The Accessibility tab, grouped: one row per axe rule rather than one per
// failing element.
//
// A violation's key is `a11y|<page>|<rule>|<target>` (lib/issues.js), and the
// rule id is read out of it with keyTail() — never by position, because the
// page URL and the CSS target can both contain a pipe.
//
// axe-core ships the catalogue: every rule in the WCAG 2.1 A/AA set carries a
// one-line `help`, a `description`, a `helpUrl` to Deque's guidance, and exactly
// one `cat.*` tag. So, unlike lib/seorules.js, nothing here is written per rule
// except where the generic wording is worth improving — a handful of rules that
// account for most real findings.
//
// The name and severity are read from the stored detail first
// (`[serious] Links must have discernible text — <target>`) and from axe only
// after. Stored issues outlive the run payload that produced them, and the
// detail is what was true for that run — axe re-grades between releases.
import { createRequire } from 'node:module';

import { keyTail } from '../issues.js';
import { AXE_TAGS } from '../audits.js';

const require = createRequire(import.meta.url);

// Read once, at load. axe is a large bundle to pull into the server and nothing
// about its rule list changes while the process runs. If it cannot be loaded the
// tab still works from the stored details — rows lose their description and
// guidance link, not their existence.
const AXE_RULES = (() => {
  try {
    const axe = require('axe-core');
    return new Map(axe.getRules(AXE_TAGS).map((r) => [r.ruleId, r]));
  } catch {
    return new Map();
  }
})();

// axe's own area for a rule, said the way someone fixing the page would say it.
const CATEGORY_BY_TAG = {
  'cat.name-role-value': 'Names & roles',
  'cat.text-alternatives': 'Text alternatives',
  'cat.color': 'Colour',
  'cat.forms': 'Forms',
  'cat.keyboard': 'Keyboard',
  'cat.structure': 'Structure',
  'cat.aria': 'ARIA',
  'cat.language': 'Language',
  'cat.tables': 'Tables',
  'cat.semantics': 'Semantics',
  'cat.parsing': 'Markup',
  'cat.time-and-media': 'Time & media',
  'cat.sensory-and-visual-cues': 'Visual cues',
};

// What goes wrong for somebody, by area. axe has no field for this, and one
// phrase per area is honest where one per rule would be guessing.
const IMPACT_BY_TAG = {
  'cat.name-role-value': 'Screen readers cannot announce it',
  'cat.text-alternatives': 'Invisible to screen readers',
  'cat.color': 'Hard to read with low vision',
  'cat.forms': 'Form hard to fill without a mouse or sight',
  'cat.keyboard': 'Unusable by keyboard',
  'cat.structure': 'Structure lost to assistive tech',
  'cat.aria': 'Assistive tech is told the wrong thing',
  'cat.language': 'Read aloud in the wrong language',
  'cat.tables': 'Table read out of order',
  'cat.semantics': 'Meaning lost to assistive tech',
  'cat.parsing': 'Assistive tech may misread the page',
  'cat.time-and-media': 'Content moves or plays unasked',
  'cat.sensory-and-visual-cues': 'Page cannot be zoomed or reflowed',
};

const CATEGORY_ORDER = [
  'Names & roles',
  'Text alternatives',
  'Colour',
  'Forms',
  'Keyboard',
  'Structure',
  'ARIA',
  'Language',
  'Tables',
  'Semantics',
  'Markup',
  'Time & media',
  'Visual cues',
  'Accessibility',
];

// Better wording for the rules that make up most real findings. Everything not
// here is written from axe's own metadata, which is accurate but reads like a
// rule book.
const OVERRIDES = {
  'link-name': {
    one: '1 link has no text a screen reader can announce',
    many: '{n} links have no text a screen reader can announce, across {pages}',
    same: '{pages} have a link with no text a screen reader can announce',
    why: 'A screen reader announces a link by its text. These links have none it can read — an icon with no label, an empty anchor, or text hidden with display:none (which hides it from screen readers too) — so all it can say is "link", or the raw address.',
    fix: 'Give each link a name: visible text, an aria-label on the <a> ("Read our reviews on Trustpilot"), or alt text on the image inside it. To hide text visually but keep it for screen readers, use a visually-hidden class — not display:none or visibility:hidden. An empty <a href=""> with nothing in it should simply be removed.',
  },
  'color-contrast': {
    one: '1 element has text too faint to read',
    many: '{n} elements have text too faint to read, across {pages}',
    same: '{pages} have text too faint to read',
    why: 'The text and its background are too close in colour. WCAG AA asks for a contrast ratio of 4.5:1 for normal text and 3:1 for large text; below that, people with low vision or on a bright screen cannot read it.',
    fix: 'Darken the text or lighten the background until the ratio passes — the browser DevTools colour picker shows the ratio live. One template change usually fixes every page listed.',
  },
  'image-alt': {
    one: '1 image has no alt text',
    many: '{n} images have no alt text, across {pages}',
    same: '{pages} have an image with no alt text',
    why: 'A screen reader has nothing to say for an image without an alt attribute, so it reads the file name or skips it. Search engines lose the description as well.',
    fix: 'Add alt text that says what the image shows. A purely decorative image gets an empty alt="" so it is skipped rather than read out.',
  },
  'button-name': {
    one: '1 button has no name',
    many: '{n} buttons have no name, across {pages}',
    same: '{pages} have a button with no name',
    why: 'A screen reader announces these as just "button", so its user cannot tell what pressing it will do. Usually an icon-only button.',
    fix: 'Put text inside the button, or add an aria-label that says what it does ("Close", "Open menu", "Add to basket").',
  },
  'frame-title': {
    one: '1 frame has no accessible name',
    many: '{n} frames have no accessible name, across {pages}',
    same: '{pages} have a frame with no accessible name',
    why: 'An <iframe> — an embedded map, video or widget — is announced by its title. Without one a screen reader user cannot tell what it contains or whether it is worth entering.',
    fix: 'Add a title attribute to the <iframe> that says what it is, e.g. title="Map of our showroom".',
  },
  label: {
    one: '1 form field has no label',
    many: '{n} form fields have no label, across {pages}',
    same: '{pages} have a form field with no label',
    why: 'A screen reader announces a field by its label. Without one its user hears "edit text" and has to guess what to type. Placeholder text does not count — it disappears on typing.',
    fix: 'Add a <label for="…"> tied to each field, or an aria-label where a visible label does not fit the design.',
  },
  'html-has-lang': {
    one: '1 page does not say what language it is in',
    many: '{n} pages do not say what language they are in',
    same: '{pages} do not say what language they are in',
    why: 'Without a lang attribute on <html>, a screen reader reads the page with its default voice, so English text can come out in a French accent or vice versa.',
    fix: 'Add lang to the <html> tag — lang="en-GB" for British English — in the layout template.',
  },
};

const cleanHelpUrl = (url) => String(url || '').replace(/\?application=axeAPI$/, '');

/** The axe rule id inside an a11y issue, or null if the key does not have that shape. */
export function axeRuleOf(issue) {
  const tail = keyTail(issue);
  if (tail != null) {
    const bar = tail.indexOf('|');
    return bar >= 0 ? tail.slice(0, bar) : tail;
  }
  // A key keyTail cannot place — written before some change to how page URLs
  // are normalised. Rule ids never contain a pipe, so look for a segment that
  // *is* one, rather than dropping the finding.
  const parts = String((issue && issue.key) || '').split('|');
  for (let i = parts.length - 1; i >= 1; i--) if (AXE_RULES.has(parts[i])) return parts[i];
  return null;
}

export const a11yIdOf = (issue) => 'a11y:' + (axeRuleOf(issue) || 'unknown');

// `[serious] Links must have discernible text — <target>`, as lib/issues.js
// writes it.
const DETAIL = /^\[(\w+)\]\s+(.*?)\s+—\s/;

export function a11yRuleFor(id, sample) {
  const ruleId = id.replace(/^a11y:/, '');
  const axe = AXE_RULES.get(ruleId);
  const parsed = DETAIL.exec(String((sample && sample.detail) || ''));
  const impact = parsed ? parsed[1] : null;
  const help = (parsed && parsed[2]) || (axe && axe.help) || ruleId;
  const tag = axe ? axe.tags.find((t) => t.startsWith('cat.')) : null;
  const over = OVERRIDES[ruleId] || {};

  return {
    name: help,
    // Only serious and critical are ever raised (REPORTABLE_IMPACTS in
    // lib/audits.js), so these are the two that arrive. Serious is a warning
    // here, not critical: keeping axe's own top grade distinct is what lets the
    // severity chips separate the worst from the rest.
    severity: impact === 'critical' ? 'critical' : 'warning',
    category: (tag && CATEGORY_BY_TAG[tag]) || 'Accessibility',
    unit: 'elements',
    one: over.one || `1 element fails "${help}"`,
    many: over.many || `{n} elements fail "${help}", across {pages}`,
    same: over.same || `{pages} fail "${help}"`,
    why: over.why || (axe ? axe.description + '.' : ''),
    impact: (tag && IMPACT_BY_TAG[tag]) || '',
    fix:
      over.fix ||
      "Open a page from the list to see the exact element that fails, then follow axe's guidance for this rule — it explains what passes and shows examples.",
    ...(axe && axe.helpUrl ? { fixUrl: cleanHelpUrl(axe.helpUrl) } : {}),
  };
}

export const A11Y_CATALOGUE = {
  idOf: a11yIdOf,
  ruleFor: a11yRuleFor,
  categories: CATEGORY_ORDER,
};
