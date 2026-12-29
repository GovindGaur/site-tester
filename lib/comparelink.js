// The credential the Compare pane's live frame is served against.
//
// The frame is deliberately on a *different origin* from the app — that is what
// stops the framed site reaching the app's API with a signed-in admin's cookies,
// see proxyOrigin() in lib/proxy.js. A cross-origin frame sends no session
// cookie, so the proxy route cannot be authorised the way the rest of the API
// is. A review solves this with its share token in the path; Compare has no
// stored record to hang one off, so it mints a key here instead.
//
// In memory, and only in memory. A Compare is a one-off: two URLs typed into a
// form, looked at, and gone. Nothing about it should outlive the process, and a
// key that did would be a standing permission to fetch that origin through us.
//
// The key is the whole credential, so it is the same 24 characters from a
// 36-letter alphabet a review proxy host uses — about 124 bits, which is past
// guessing. Reused rather than restated so there is one answer to "how long is
// a key here".
import { newProxyKey } from './siteproxy.js';

// Long enough to read a page and click through a few, short enough that a
// laptop left open overnight is not still holding one.
export const LINK_TTL_MS = 30 * 60 * 1000;

// A ceiling on how many can be live at once, because minting is something a
// browser does rather than a person: every Compare click makes one. Oldest goes
// first — a key nobody has used in a while is the one least likely to be in a
// pane somebody is looking at.
export const MAX_LINKS = 200;

/**
 * @param ttlMs  how long a key lasts
 * @param max    how many may be live at once
 * @returns {{remember(url:string, now?:number):string,
 *            lookup(key:string, now?:number):string|null,
 *            size:number}}
 *
 * `now` is a parameter rather than a call to Date.now() inside, so expiry is
 * testable without a test that sleeps for half an hour.
 */
export function createLinkStore({ ttlMs = LINK_TTL_MS, max = MAX_LINKS } = {}) {
  // Insertion-ordered, which is what makes "drop the oldest" a first key rather
  // than a scan.
  const links = new Map();

  const sweep = (now) => {
    for (const [key, link] of links) {
      if (link.expires <= now) links.delete(key);
    }
  };

  return {
    remember(url, now = Date.now()) {
      sweep(now);
      while (links.size >= max) links.delete(links.keys().next().value);
      const key = newProxyKey();
      links.set(key, { url, expires: now + ttlMs });
      return key;
    },

    // null for unknown *and* for expired, deliberately: the route answers both
    // the same way, because telling the two apart tells a stranger which keys
    // were once real.
    lookup(key, now = Date.now()) {
      const link = links.get(key);
      if (!link) return null;
      if (link.expires <= now) {
        links.delete(key);
        return null;
      }
      return link.url;
    },

    get size() {
      return links.size;
    },
  };
}
