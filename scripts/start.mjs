// Runs the two halves of the app together: the Express API, and the Next.js
// front end that serves every page and proxies /api/* back to it.
//
// They are two processes because they are two servers — but you should not have
// to think about that, so `npm start` and `npm run dev` each start both and
// shut both down together.
//
// Ports:
//   PORT      the address people open. Next listens here.        (default 3000)
//   API_PORT  the Express API, internal to this machine.         (default 3001)
//
// PORT can be changed freely. API_PORT cannot be changed here alone: Next
// compiles the /api proxy destination into the build, so moving the API means
// setting API_ORIGIN before `npm run build` as well. See web/next.config.ts.
//
// No dependency for this: spawning two children and forwarding a signal is a
// dozen lines, and `concurrently` would be a package to install, audit and
// update for the privilege.

import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dev = process.argv.includes('--dev');

const WEB_PORT = process.env.PORT || '3000';
const API_PORT = process.env.API_PORT || '3001';

const children = [];
let shuttingDown = false;

function run(name, command, args, options) {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdio: 'inherit',
  });
  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    console.error(`\n  ${name} exited (${signal || code}). Stopping the other half too.`);
    stop(typeof code === 'number' ? code : 1);
  });
  children.push({ name, child });
  return child;
}

function stop(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of children) {
    if (!child.killed) child.kill();
  }
  // Give them a moment to close listeners before taking the process down.
  setTimeout(() => process.exit(code), 300).unref();
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => stop(0));
}

// Wait until something is accepting connections on `port`.
//
// Needed because the two halves do not take the same time to be ready. Next is
// up in well under a second; the API has to load the test engine, Playwright,
// axe-core, exceljs and sharp, and then run its migrations — seconds, on a large
// data.db. Starting Next into that gap means every /api/* request it proxies is
// refused, which it reports as a wall of ECONNREFUSED and, if the first page
// load lands there, leaves the browser on an error until somebody refreshes.
//
// A poll rather than a ready message from the child: "is the port open" is the
// thing Next actually depends on, and it stays true whatever the API prints.
function waitForPort(port, { timeoutMs = 120000, intervalMs = 150 } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (shuttingDown) return; // the API died; stop() is already on its way out
      const socket = net.connect({ host: '127.0.0.1', port: Number(port) });
      socket.setTimeout(2000);
      const retry = () => {
        socket.destroy();
        if (Date.now() > deadline) {
          reject(new Error(`the API did not start listening on ${port} within ${Math.round(timeoutMs / 1000)}s`));
        } else {
          setTimeout(attempt, intervalMs);
        }
      };
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('timeout', retry);
      socket.once('error', retry);
    };
    attempt();
  });
}

// The API first, and Next only once it is actually answering: the front end's
// auth-gate middleware asks the API who you are on the very first page load, so
// starting them together means racing it.
run('API', process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
  cwd: root,
  env: { API_PORT, WEB_PORT },
});

try {
  await waitForPort(API_PORT);
} catch (err) {
  console.error(`\n  ${err.message}. Stopping.`);
  stop(1);
}

// The Next CLI is run through Node directly rather than through npm. Going via
// npm means spawning npm.cmd on Windows, and Node refuses to spawn a .cmd
// without `shell: true` — which in turn concatenates arguments unescaped and
// breaks on the space in "C:\Program Files\nodejs". This has neither problem and
// is one process fewer on every platform.
const nextBin = path.join(root, 'web', 'node_modules', 'next', 'dist', 'bin', 'next');

// Anything after `--` on our own command line is handed to the Next CLI
// untouched, so `npm run dev -- --inspect` reaches `next dev --inspect` without
// this file having to know what the flag means. `--dev` is ours and is filtered
// out; everything else is Next's business.
const passthrough = process.argv.slice(2).filter((a) => a !== '--dev');

// Dev runs on webpack, not on Next 16's default of Turbopack.
//
// Turbopack is Rust and PostCSS is JavaScript, so to run Tailwind over
// styles/tailwind.css it has to start a Node child process. On this machine
// that child dies at DLL initialisation — exit 0xc0000142, before any of our
// code is reached:
//
//   Execution of evaluate_webpack_loader failed
//   creating new process
//   node process exited before we could connect to it with exit code: 0xc0000142
//
// Every page imports that stylesheet, so every page 500s. It is not our code:
// running PostCSS and Tailwind over the same file directly compiles it in about
// 140ms, and Turbopack's own pool-entry script runs fine when started by hand.
// webpack does the same work in process and never needs the child, so it is
// simply unaffected.
//
// Deliberately a default and not a hard-coding: pass --turbopack (or --turbo)
// and that wins, which is how to re-test whether the underlying problem has
// gone away. Only dev is affected — `next start` serves a finished build and
// compiles nothing, and `npm run build` is its own script in web/package.json.
const BUNDLER_FLAGS = ['--webpack', '--turbopack', '--turbo'];
const bundler = dev && !passthrough.some((a) => BUNDLER_FLAGS.includes(a)) ? ['--webpack'] : [];

// Guarded: stop() takes the process down on a timer, so without this a failed
// or dead API would still be followed by starting the front end.
if (!shuttingDown) {
  run('web', process.execPath, [nextBin, dev ? 'dev' : 'start', ...bundler, ...passthrough], {
    cwd: path.join(root, 'web'),
    env: { PORT: WEB_PORT, API_ORIGIN: `http://127.0.0.1:${API_PORT}` },
  });
}
