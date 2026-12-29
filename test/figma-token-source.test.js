// Where the Figma token comes from.
//
// It is a credential that reads every file the account can see, so where it
// lives is a decision rather than a detail: not the database, which is a file
// people copy and back up, and not the browser, which kept it per-machine and
// put it in the body of every compare request. These pin the resolution order
// and — just as much — what is said when there is nothing to resolve.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FIGMA_TOKEN_MISSING,
  clearFigmaToken,
  figmaToken,
  figmaTokenEditable,
  figmaTokenSource,
  requireFigmaToken,
  saveFigmaToken,
  tokenFilePath,
} from '../lib/figma.js';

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

const tmpFile = (contents) => {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'figma-')), 'token.txt');
  fs.writeFileSync(p, contents);
  return p;
};

// A path in a directory of its own that holds nothing.
//
// Leaving FIGMA_TOKEN_FILE unset does NOT mean "no token": tokenFilePath() then
// falls back to figma-token.txt beside the app, which is exactly where the app
// writes a token saved from the Compare screen. So on any machine that has ever
// used the feature — a developer's, most likely — a test asserting "there is no
// token" read the real one and failed, and printed it into the test output on
// the way. Point at somewhere empty instead, so these assert about the code
// rather than about the machine.
const noTokenFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'figma-none-')), 'token.txt');

test('the environment is the first place looked, and cannot be replaced from the app', () => {
  withEnv({ FIGMA_TOKEN: 'figd_env', FIGMA_TOKEN_FILE: tmpFile('figd_file') }, () => {
    assert.equal(figmaToken(), 'figd_env');
    assert.deepEqual(figmaTokenSource(), { configured: true, from: 'environment', editable: false });
    // Writing the file would appear to work and change nothing, because the
    // environment is read first.
    assert.equal(figmaTokenEditable(), false);
    assert.throws(() => saveFigmaToken('figd_new'), /environment/);
    assert.throws(() => clearFigmaToken(), /environment/);
  });
});

test('a file is used when the environment has none', () => {
  const p = tmpFile('  figd_file\n');
  withEnv({ FIGMA_TOKEN: undefined, FIGMA_TOKEN_FILE: p }, () => {
    // Trimmed: a token pasted into a file arrives with a newline on the end, and
    // Figma answers 403 to a token with whitespace in it.
    assert.equal(figmaToken(), 'figd_file');
    assert.equal(figmaTokenSource().configured, true);
  });
});

test('an empty value is no value, whichever side it comes from', () => {
  withEnv({ FIGMA_TOKEN: '   ', FIGMA_TOKEN_FILE: noTokenFile() }, () => {
    assert.equal(figmaToken(), null);
  });
  withEnv({ FIGMA_TOKEN: undefined, FIGMA_TOKEN_FILE: tmpFile('\n  \n') }, () => {
    assert.equal(figmaToken(), null);
    assert.equal(figmaTokenSource().error, 'that file is empty');
  });
});

test('a configured file that is not there says so, rather than "not configured"', () => {
  // The two send you to different places: one is a setting you have not made,
  // the other is a setting pointing at nothing.
  withEnv({ FIGMA_TOKEN: undefined, FIGMA_TOKEN_FILE: path.join(os.tmpdir(), 'no-such-figma-token.txt') }, () => {
    const s = figmaTokenSource();
    assert.equal(s.configured, false);
    assert.equal(s.error, 'that file does not exist');
    assert.match(s.from, /no-such-figma-token/);
  });
});

test('with nothing configured, the app keeps its token beside itself', () => {
  // Asserted on the path rather than on the file, so this does not depend on
  // whether the machine running the tests happens to have a token saved.
  withEnv({ FIGMA_TOKEN: undefined, FIGMA_TOKEN_FILE: undefined }, () => {
    assert.match(tokenFilePath(), /figma-token\.txt$/);
    assert.equal(figmaTokenEditable(), true);
  });
});

test('a token saved from the app is the one the next call reads', () => {
  // No restart: a Figma token can be issued with a 30-day expiry, so replacing
  // one has to take effect on the next request rather than the next boot.
  // Token-length fixtures, not toy strings: saveFigmaToken refuses anything too
  // short to be a real token, so that a stray autofill cannot wipe a working one.
  const TYPED = 'figd_typed_in_0123456789abcdefghij';
  const ROTATED = 'figd_rotated_0123456789abcdefghij';
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'figma-')), 'token.txt');
  withEnv({ FIGMA_TOKEN: undefined, FIGMA_TOKEN_FILE: p }, () => {
    assert.equal(figmaToken(), null);
    saveFigmaToken(`  ${TYPED}  `);
    assert.equal(figmaToken(), TYPED, 'trimmed, because a paste brings whitespace');
    assert.equal(figmaTokenSource().configured, true);

    saveFigmaToken(ROTATED);
    assert.equal(figmaToken(), ROTATED);

    clearFigmaToken();
    assert.equal(figmaToken(), null);
    // Clearing what is already gone is the outcome asked for, not an error.
    assert.doesNotThrow(() => clearFigmaToken());
  });
});

test('an empty string is refused rather than saved as a token', () => {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'figma-')), 'token.txt');
  withEnv({ FIGMA_TOKEN: undefined, FIGMA_TOKEN_FILE: p }, () => {
    assert.throws(() => saveFigmaToken('   '), /not a token/);
    assert.equal(fs.existsSync(p), false, 'and nothing is written');
  });
});

test('a working token is not destroyed by something that cannot be one', () => {
  // Found in the wild: the file held an 11-character email address where a
  // 45-character figd_ token had been. The field is type="password" and saves on
  // blur, so a browser or password manager filling it in is enough — and the only
  // symptom is a 403 on the next comparison, which reads as "your token expired".
  const good = 'figd_ZZqqExampleTokenValue0123456789abcdef';
  for (const junk of ['gaur@simul', 'someone@example.com', 'figd short', 'abc123', 'x']) {
    const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'figma-')), 'token.txt');
    withEnv({ FIGMA_TOKEN: undefined, FIGMA_TOKEN_FILE: p }, () => {
      saveFigmaToken(good);
      assert.throws(() => saveFigmaToken(junk), /token|address|short|space/i, `"${junk}" was accepted`);
      assert.equal(figmaToken(), good, `"${junk}" overwrote a working token`);
    });
  }
});

test('the shapes Figma has actually issued are still accepted', () => {
  // A rule that rejects junk is only useful if it lets every real token through.
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'figma-')), 'token.txt');
  withEnv({ FIGMA_TOKEN: undefined, FIGMA_TOKEN_FILE: p }, () => {
    for (const real of [
      'figd_ZZqqExampleTokenValue0123456789abcdef',
      '1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d', // the older UUID-ish form
    ]) {
      assert.doesNotThrow(() => saveFigmaToken(real), `${real} was refused`);
      assert.equal(figmaToken(), real);
    }
  });
});

test('asking for a token that is not there fails with the instruction', () => {
  // Rather than sending the string "null" to Figma and reporting the 403 that
  // comes back, which reads as "your token is wrong".
  withEnv({ FIGMA_TOKEN: undefined, FIGMA_TOKEN_FILE: noTokenFile() }, () => {
    assert.throws(() => requireFigmaToken(), /FIGMA_TOKEN/);
    assert.match(FIGMA_TOKEN_MISSING, /\.env/);
  });
});

test('the value is read at call time, not at import', () => {
  // `npm start` loads .env before this module, but a test or a process manager
  // may set it afterwards — and a value captured once would be wrong for the
  // rest of the run.
  withEnv({ FIGMA_TOKEN: 'figd_one', FIGMA_TOKEN_FILE: undefined }, () => {
    assert.equal(figmaToken(), 'figd_one');
  });
  withEnv({ FIGMA_TOKEN: 'figd_two', FIGMA_TOKEN_FILE: undefined }, () => {
    assert.equal(figmaToken(), 'figd_two');
  });
});
