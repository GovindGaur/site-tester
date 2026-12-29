// The key the crawl de-duplicates pages on, shared with lib/issues.js so a rule
// comparing URLs (sitemap against crawl) agrees with what the crawl visited.

// A query value that is or carries a URL is a return-to pointer, not part of the page's identity.
const RETURN_URL_VALUE_RE = /:\/\/|^\/|\?[^=&]*=/;
// Named return-to parameters, whatever they hold: `/login?back=my-account` is the same page as `/login`.
const RETURN_PARAM_RE = /^(back|continue|return(_?to|_?url)?|redirect(_?to|_?uri|_?url)?)$/i;

// Kept, a login page linking on with `?back=<this page>` mints a longer, unseen URL every hop.
export function crawlKey(urlStr) {
  try {
    const u = new URL(urlStr);
    u.hash = '';
    for (const [name, value] of [...u.searchParams]) {
      if (RETURN_PARAM_RE.test(name) || RETURN_URL_VALUE_RE.test(value)) u.searchParams.delete(name);
    }
    let s = u.toString();
    if (s.endsWith('/') && u.pathname !== '/') s = s.slice(0, -1);
    return s;
  } catch {
    return urlStr;
  }
}
