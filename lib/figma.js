// Where the Figma personal access token comes from, and how it is replaced.
//
// Not the database, and not the browser. A Figma PAT reads every file the
// account can see, and this app's position on a credential it can replay is
// already settled: the Google service-account key lives in a file or the
// environment and only its *path* is stored (see gsheets.js), and the
// `api_tokens` table was dropped on the grounds that a credential sitting in a
// backup is a liability (see db.js). `data.db` is a file people copy about.
//
// It used to live in localStorage and travel in the body of every compare
// request. That made it per-browser — retyped on each machine, and left behind
// in browsers long after the token was revoked — and put it on the wire far more
// often than calling Figma required.
//
// It is entered under Administration → Settings, beside the mail server, and the
// Compare screen only reports its state. One credential for the install, held on
// everybody's behalf, is not something to ask for again in the row of boxes you
// fill in each time you compare a page.
//
// A Figma token can be issued with an expiry as short as 30 days, so replacing
// one is routine rather than a setup step. That is why the file is writable from
// the app: editing .env and restarting every few weeks is a poor fit for
// something the person holding the token does from a browser. The environment
// still wins when it is set, so a deployment can pin the token and the field
// says so instead of pretending to work.
import fs from 'node:fs';
import { tokenFile, readTokenFile } from './tokenfile.js';

// Where a token set from the app is kept, by default: figma-token.txt alongside
// google-key.json, and gitignored with it. FIGMA_TOKEN_FILE names another file,
// and which of the two it is matters for reporting: a path somebody set and a
// path nobody set fail differently and deserve different sentences.
//
// Read at call time rather than at import: `npm start` loads .env before this
// module, but a token replaced from the app has to take effect on the next
// request rather than the next restart — which is the whole point of the field.
const store = tokenFile({
  envVar: 'FIGMA_TOKEN',
  fileEnvVar: 'FIGMA_TOKEN_FILE',
  defaultFile: 'figma-token.txt',
  problem: figmaTokenProblem,
});
const explicitPath = store.explicitPath;

export const tokenFilePath = store.filePath;
export const figmaToken = store.token;
export const figmaTokenEditable = store.editable;
// Replacing the stored token is owner-only where the platform honours it —
// the same class of secret as the key file next to it.
export const saveFigmaToken = store.save;
export const clearFigmaToken = store.clear;

// What to tell somebody looking at a Compare screen that will not run. "Not set"
// and "the file you pointed at is not there" send you to two different places,
// so they are not collapsed into one answer.
export function figmaTokenSource() {
  if (!figmaTokenEditable()) return { configured: true, from: 'environment', editable: false };

  const p = tokenFilePath();
  const contents = readTokenFile(p);
  if (contents) return { configured: true, from: explicitPath() ? `file ${p}` : 'file', editable: true };

  // A path somebody configured and that holds nothing is worth naming. The
  // default path not existing yet is just "no token set".
  if (explicitPath()) {
    return {
      configured: false,
      from: `file ${p}`,
      editable: true,
      error: fs.existsSync(p) ? 'that file is empty' : 'that file does not exist',
    };
  }
  return { configured: false, from: null, editable: true };
}

// The one sentence every endpoint says when it has nothing to call Figma with.
// Written once so the instruction cannot drift between them.
export const FIGMA_TOKEN_MISSING =
  'No Figma token is configured — a super admin can add one under Administration → Settings, ' +
  'or set FIGMA_TOKEN in .env. Create one at figma.com → Settings → Security → Personal ' +
  'access tokens.';

// Resolve or refuse. Every caller wants the same two lines, and a caller that
// forgets the check would otherwise send the literal string "null" to Figma and
// get back a 403 that reads as "your token is wrong".
export function requireFigmaToken() {
  const token = figmaToken();
  if (!token) throw new Error(FIGMA_TOKEN_MISSING);
  return token;
}

// Whether a string could be a Figma personal access token at all, said as the
// reason it could not — or null when it looks like one.
//
// This exists because saving is destructive and silent: whatever arrives replaces
// a token that was working, and the next comparison fails with a 403 that reads
// as "your token expired". Found in the wild — the file had been overwritten with
// an 11-character email address, because the field is `type="password"` and saves
// on blur, which is exactly what a browser or password manager fills in
// uninvited. The working token was gone and the only symptom was having to paste
// it again.
//
// Deliberately a shape check and nothing cleverer. Figma has issued `figd_…`
// tokens and, before them, hyphenated UUID-ish ones, so the rule only rejects
// what no token of either kind can be: too short, an address, or carrying
// whitespace (which Figma 403s on anyway).
const MIN_TOKEN_LENGTH = 20;
export function figmaTokenProblem(value) {
  const token = String(value ?? '').trim();
  if (!token) return 'That is not a token — paste the value Figma showed you.';
  if (/\s/.test(token)) return 'That has a space in it — paste the token on its own, with nothing around it.';
  if (token.includes('@')) {
    return `"${token}" is an email address, not a Figma token. A token looks like figd_… — make one at figma.com → Settings → Security → Personal access tokens.`;
  }
  if (token.length < MIN_TOKEN_LENGTH) {
    return `That is only ${token.length} characters, which is too short for a Figma token — they look like figd_… and are far longer. Nothing has been changed.`;
  }
  return null;
}

/* ---------------- Reading a response from Figma ---------------- */

/**
 * Fetch a Figma URL and read the whole body, giving up when the transfer
 * *stalls* rather than when it is merely slow.
 *
 * The rendered design of a long page is several megabytes, downloaded from
 * Figma's S3 bucket in Oregon. It used to be fetched under a flat 60-second
 * limit on the whole transfer, and on a connection that was only slow — 3.3MB
 * at 50kB/s — the limit fired while bytes were still arriving. The run then
 * reported "The operation was aborted due to timeout", which is Node's wording
 * and says nothing about what timed out or what to do.
 *
 * So the clock here restarts with every chunk that arrives. A download that
 * keeps moving finishes however slowly it goes, up to `maxMs`; one that stops
 * for `stallMs` is abandoned, retried `retries` times, and then reported by
 * `what` in a sentence a person can act on.
 *
 * @returns {Promise<{res: Response, body: Buffer}>} the body is read even for an
 *   error status, so a caller can report what Figma said.
 */
export async function fetchFigmaBody(
  url,
  { headers = {}, what = 'Talking to Figma', stallMs = 30000, maxMs = 300000, retries = 0 } = {}
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchBodyOnce(url, { headers, what, stallMs, maxMs });
    } catch (err) {
      // Only a stall is worth a second try. The cap means the link is too slow
      // for this file, and a second attempt would take as long again.
      if (err && err.stalled && attempt < retries) continue;
      throw err;
    }
  }
}

async function fetchBodyOnce(url, { headers, what, stallMs, maxMs }) {
  const ctl = new AbortController();
  let reason = null;
  const abort = (why) => {
    reason = why;
    ctl.abort();
  };
  let stall = setTimeout(() => abort('stall'), stallMs);
  const cap = setTimeout(() => abort('cap'), maxMs);
  const moved = () => {
    clearTimeout(stall);
    stall = setTimeout(() => abort('stall'), stallMs);
  };
  try {
    const res = await fetch(url, { headers, signal: ctl.signal });
    moved();
    const chunks = [];
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
        moved();
      }
    }
    return { res, body: Buffer.concat(chunks) };
  } catch (err) {
    if (!reason) throw err;
    const e = new Error(
      reason === 'stall'
        ? `${what} stopped: Figma sent nothing for ${Math.round(stallMs / 1000)} seconds, so the connection dropped or stalled. Run it again on a stable connection.`
        : `${what} was still going after ${Math.round(maxMs / 60000)} minutes, so the connection is too slow for this frame. Run it again on a faster connection.`
    );
    e.stalled = reason === 'stall';
    e.timedOut = true;
    throw e;
  } finally {
    clearTimeout(stall);
    clearTimeout(cap);
  }
}
