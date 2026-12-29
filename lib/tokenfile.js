// A personal token kept in the environment or in a file beside the app — never
// in data.db. Shared by lib/figma.js and lib/clickup.js; lib/figma.js explains
// why a replayable credential lives here rather than in the database.
//
// Everything is read at call time, not at import: a token replaced from the
// settings panel has to work on the next request rather than the next restart.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const readTokenFile = (p) => {
  try {
    return fs.readFileSync(p, 'utf8').trim();
  } catch {
    return '';
  }
};

/**
 * @param {object} opts
 * @param {string} opts.envVar      holds the token itself, and wins when set
 * @param {string} opts.fileEnvVar  names a file to keep it in instead of the default
 * @param {string} opts.defaultFile the file beside the app when nothing is named
 * @param {(value: string) => string|null} opts.problem why a value cannot be a token, or null
 */
export function tokenFile({ envVar, fileEnvVar, defaultFile, problem }) {
  const explicitPath = () => (process.env[fileEnvVar] || '').trim();
  const filePath = () => explicitPath() || path.join(PROJECT_DIR, defaultFile);

  const token = () => {
    const direct = (process.env[envVar] || '').trim();
    if (direct) return direct;
    return readTokenFile(filePath()) || null;
  };

  // With the token in the environment the app must not offer to replace it:
  // writing the file would appear to work and change nothing.
  const editable = () => !(process.env[envVar] || '').trim();

  // Owner-only permissions where the platform honours them.
  const save = (value) => {
    if (!editable()) {
      throw new Error(`${envVar} is set in the environment, which takes precedence — change it there and restart.`);
    }
    // Before writing, because writing is what loses the old one.
    const reason = problem(value);
    if (reason) throw new Error(reason);
    const p = filePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, String(value).trim() + '\n', { mode: 0o600 });
    return p;
  };

  const clear = () => {
    if (!editable()) {
      throw new Error(`${envVar} is set in the environment — clear it there and restart.`);
    }
    try {
      fs.rmSync(filePath());
    } catch {
      // Already gone is the outcome asked for.
    }
  };

  return { explicitPath, filePath, token, editable, save, clear };
}
