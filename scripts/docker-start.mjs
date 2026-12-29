// The container's entry point (see the Dockerfile): check the database is on
// storage that survives a redeploy, then run scripts/start.mjs in this process —
// the same `npm start` as on a machine, without npm or .env in the way.
//
// The check is the reason this file exists. A container's own disk is wiped on
// every deploy, so a Railway service with no volume would start perfectly, take
// accounts, sites and a run history, and lose all of it on the next push —
// found out by whoever next tries to sign in. Refusing to start makes it a
// deploy log line instead.

import fs from 'node:fs';
import path from 'node:path';

const dbFile = path.resolve(process.env.DB_FILE || '/data/data.db');
const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
const onRailway = !!(process.env.RAILWAY_ENVIRONMENT_ID || process.env.RAILWAY_PROJECT_ID);

const inside = (dir, file) => {
  const rel = path.relative(path.resolve(dir), file);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

if (onRailway && !(volume && inside(volume, dbFile))) {
  console.error(
    volume
      ? `\n  Cannot start: the volume is mounted at ${volume}, but the database is ${dbFile}.\n` +
          `  Change the volume's mount path to /data, or set DB_FILE to a path inside it.\n`
      : '\n  Cannot start: no volume is attached to this service.\n\n' +
          "  The database is a file, and a container's disk is wiped on every deploy —\n" +
          '  accounts, sites and run history would all be lost. In Railway, right-click\n' +
          '  the service → Attach volume, mount path /data, then redeploy.\n'
  );
  process.exit(1);
}

fs.mkdirSync(path.dirname(dbFile), { recursive: true });
console.log(`\n  Database: ${dbFile}${volume ? ' (on the Railway volume)' : ''}`);

await import('./start.mjs');
