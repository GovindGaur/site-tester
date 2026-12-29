// Every name a module calls is actually bound in it.
//
// This exists because of a real failure. `compareAgainstFigma` moved out of
// server.js into lib/figmacompare.js, and one of the functions it calls —
// `fetchFigmaImage` — was not carried over with the other imports. Nothing
// caught it:
//
//   - `node --check` passes: it is valid syntax.
//   - Importing the module passes: ESM resolves *imports* at load, but a free
//     identifier inside a function body is only looked up when that body runs.
//   - The test suite passes: nothing calls it, because calling it needs Figma.
//
// So the first sign was a finished run whose report read "Visual diff not run:
// fetchFigmaImage is not defined" — a whole sheet missing, hours later, in a
// file a client was going to open.
//
// The check below is a crude one. It cannot see through dynamic access, and it
// deliberately ignores member calls (`a.b()`), so it proves nothing about those.
// What it does cover is the exact shape of the mistake above: a bare call to a
// name that was never imported or declared — which is what moving a function
// between files produces when an import is forgotten.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Globals and syntax that look like bare calls but are not free identifiers. */
const AMBIENT = new Set([
  // Keywords that precede a parenthesis.
  'if', 'for', 'while', 'switch', 'catch', 'return', 'await', 'typeof', 'function',
  'async', 'new', 'do', 'else', 'yield', 'void', 'delete', 'in', 'of',
  // Standard globals these modules legitimately reach for.
  'Promise', 'Math', 'Error', 'TypeError', 'String', 'Number', 'Boolean', 'Object',
  'Array', 'Buffer', 'JSON', 'Map', 'Set', 'Date', 'RegExp', 'URL', 'URLSearchParams',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent',
  'decodeURIComponent', 'fetch', 'AbortSignal', 'console', 'structuredClone',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'require', 'import',
]);

function freeCalls(file) {
  const src = fs.readFileSync(file, 'utf8');

  // Code only. Comments and string bodies are full of words followed by "(".
  let code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  code = code.replace(/`[^`]*`/g, '""').replace(/'[^']*'/g, '""').replace(/"[^"]*"/g, '""');

  const bound = new Set(AMBIENT);
  // Imported names, including `import x from` and `{ a, b as c }`.
  for (const m of src.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from/g)) bound.add(m[1]);
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from/g)) {
    for (const n of m[1].split(',')) {
      const name = n.trim().split(/\s+as\s+/).pop().trim();
      if (name) bound.add(name);
    }
  }
  for (const m of src.matchAll(/import\s*\*\s*as\s+([A-Za-z_$][\w$]*)/g)) bound.add(m[1]);
  // Anything declared in the file, including parameters — a parameter named
  // `emit` is called as `emit(...)` and is not a free identifier.
  for (const m of code.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) bound.add(m[1]);
  for (const m of code.matchAll(/\(([^)]*)\)\s*(?:=>|\{)/g)) {
    for (const p of m[1].split(',')) {
      const name = p.trim().split(/[=:\s]/)[0].replace(/[{}[\].]/g, '');
      if (/^[A-Za-z_$][\w$]*$/.test(name)) bound.add(name);
    }
  }

  const missing = new Set();
  // A bare call: not preceded by a dot, and not a method shorthand.
  for (const m of code.matchAll(/(^|[^.\w$])\b([a-zA-Z_$][\w$]*)\s*\(/g)) {
    if (!bound.has(m[2])) missing.add(m[2]);
  }
  return [...missing].sort();
}

// Only the file that moved.
//
// Pointed at lib/sections.js as well to begin with, and it reported five names
// that are all perfectly well declared there — the file carries code written to
// run inside the browser via page.evaluate, with its own globals and nested
// template literals, and the stripping above loses its footing in them.
//
// Widening the net would mean carrying an allowlist that grows with every false
// positive, which is how a test stops being read and then gets deleted. This
// guards the one file the comparison was moved into, where the mistake actually
// happened and where the heuristic holds.
const WATCHED = ['figmacompare.js'];

for (const name of WATCHED) {
  test(`lib/${name} calls nothing it has not imported or declared`, () => {
    const found = freeCalls(path.join(ROOT, 'lib', name));
    assert.deepEqual(found, [], `unbound in lib/${name}: ${found.join(', ')}`);
  });
}
