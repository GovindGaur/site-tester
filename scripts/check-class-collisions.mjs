// Which class names in the hand-written stylesheets are also Tailwind utility
// names? Those collide, and the collision is silent.
//
// web/styles/tailwind.css puts the hand-written CSS in a `legacy` cascade layer
// below Tailwind's utilities, so a utility on converted markup always wins. That
// is what makes the two systems co-exist — and it is also the trap this script
// exists for: when a legacy rule's class name happens to *be* a utility name,
// the utility wins there too, on markup that never asked for it.
//
// It has happened once already. `.delta.fixed` coloured the fixed-issue counts
// green; Tailwind's `.fixed` is `position: fixed`, sits in the later layer, and
// so took every one of those numbers out of the document flow and pinned it to
// the corner of the viewport. Nothing errored. The table simply had two values
// in the wrong cells. Renamed to `.delta.is-fixed` — Tailwind generates no
// `is-*` utility, so the prefix is collision-proof by construction.
//
// Run after `npm run build`, which is what produces the generated CSS to compare
// against: `npm run check:css`. A clean run prints zero.
//
// Note that the answer depends on the build. Tailwind only emits the utilities
// it finds used, so a name collides the moment some file mentions it as a bare
// token — which a legacy class name in a `className` does.

import { readFileSync, readdirSync } from 'node:fs';
import { chdir } from 'node:process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Run from the repo root whatever the caller's cwd is.
chdir(join(dirname(fileURLToPath(import.meta.url)), '..'));

const CSS_DIR = 'web/styles';
const CHUNKS = 'web/.next/static/chunks';

let chunkFiles;
try {
  chunkFiles = readdirSync(CHUNKS).filter((f) => f.endsWith('.css'));
} catch {
  console.error(`No build to check — ${CHUNKS} is not there. Run \`npm run build\` first.`);
  process.exit(2);
}

/** Every class name the stylesheets define, minus the ones inside comments. */
const names = new Map(); // class -> Set of files
for (const file of readdirSync(CSS_DIR).filter((f) => f.endsWith('.css'))) {
  // tailwind.css is the entry point rather than a stylesheet; its own prose
  // discusses utility names, and none of them are legacy classes.
  if (file === 'tailwind.css') continue;
  const text = readFileSync(join(CSS_DIR, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, name] of text.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)) {
    if (!names.has(name)) names.set(name, new Set());
    names.get(name).add(file);
  }
}

/**
 * Only what is inside Tailwind's own `@layer utilities{…}`.
 *
 * "Everything before the first legacy block" was the first attempt at this and
 * it lied: the per-route stylesheets are in their own chunks, so concatenating
 * the chunks put whole hand-written files inside the supposedly-Tailwind half
 * and reported 96 collisions, nearly all of them a file colliding with itself.
 */
const utilitiesBlock = (text) => {
  const marker = '@layer utilities{';
  const start = text.indexOf(marker);
  if (start === -1) return '';
  let depth = 0;
  for (let i = start + marker.length - 1; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
};

const generated = chunkFiles
  .map((f) => utilitiesBlock(readFileSync(join(CHUNKS, f), 'utf8')))
  .join('\n');

// A utility is emitted as `.name{` or `.name:hover{`. Tailwind's own names carry
// escaped colons, slashes and brackets, none of which a plain legacy class can
// contain, so these two exact forms are the whole test.
const hits = [...names]
  .filter(([name]) => generated.includes(`.${name}{`) || generated.includes(`.${name}:`))
  .map(([name, files]) => ({ name, files: [...files].join(', ') }))
  .sort((a, b) => a.name.localeCompare(b.name));

console.log(
  `${names.size} class names in ${CSS_DIR}; ${hits.length} collide with a generated utility.`
);
for (const h of hits) console.log(`  .${h.name.padEnd(18)} ${h.files}`);
if (hits.length) {
  console.log(
    '\nRename each one — an `is-` prefix is the convention here — or the utility\n' +
      'will silently apply to every element wearing the legacy class.'
  );
}
process.exit(hits.length ? 1 : 0);
