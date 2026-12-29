# HTML → Next.js frontend migration

The hand-written frontend this replaced is kept in `../legacy` and is the functional
specification. The app is now a Next.js front end plus an Express API; there are no
`.html` files and no `.html` URLs anywhere in it.

`../server.js` and `../lib` changed only where serving pages, or naming a page, was
their job — listed in section 2. Every API route, payload, status code and auth rule
is untouched.

> **This document describes the migration as it happened and is not kept current.**
> Three things have changed since. The top navigation became a left sidebar
> (`components/shell/`). The single-run tester at `/` was removed along with its
> two endpoints, `GET /api/run` and `POST /api/report.xlsx` — `/` now redirects
> to `/dashboard`. And `prompt`, `confirm` and `alert`, listed under Browser APIs
> below, are no longer called anywhere: the first two are `components/Dialog.tsx`
> and the last is a toast. Everything below still records the state at migration
> time, which is what makes it useful; read it as history.

## 1. Audit of the existing frontend

### Pages

| URL | File | Auth | What it does |
|---|---|---|---|
| `/` | `public/index.html` | session | Live single-run tester. SSE stream, live log, page table, functionality list, Excel export. |
| `/login.html` | `public/login.html` | public | Sign in + "forgot password" request. (Sign-in has since moved from username to email, and the request became a self-service emailed link.) |
| `/setup.html` | `public/setup.html` | public | First-run account creation, password strength meter. |
| `/dashboard.html` | `public/dashboard.html` | session | Backoffice: sites, runs, versions, trends, test cases, checklists, users, reset requests, tokens (since removed), alerts, Google Sheets, reviews. |
| `/compare.html` | `public/compare.html` | session | Figma vs page split view, draggable divider, auto QA + visual diff, Excel export. |
| `/review.html?t=<token>` | `public/review.html` | **token only** | Guest review page. Served ahead of the auth gate by an explicit route in `server.js`. |

### Shared assets (`public/assets`, mounted ahead of the auth gate)

- `theme.css` — brand palette, evidence accordion, chart furniture.
- `app.js` — globals `$`, `esc`, `evidenceLink`, `evidenceHtml`, `testEvidenceHtml`,
  the screenshot lightbox, `sendJson`, `downloadResponse`.
- `charts.js` — `window.charts` = `sparkline`, `lineChart`, `divergingBars`, `trendTable`. Plain SVG, no chart library.

### Third-party libraries used by the frontend

None. No CDN scripts, no chart library, no CSS framework. This is preserved — the
migration adds Next/React/TypeScript and nothing else.

The one addition since is type: IBM Plex Sans and JetBrains Mono, pulled in through
`next/font/google` in `app/layout.tsx`. They are downloaded at build time and served
from this app's own origin, so there is still no third-party request at page load.

### Browser APIs in use

`EventSource` (SSE), `fetch`, `localStorage` (`figmaToken`, `siteTesterReviewerName`),
`navigator.clipboard`, `URL.createObjectURL` / `revokeObjectURL` (downloads and screenshot blobs),
`window.open`, `prompt`, `confirm`, `alert`, `document.hidden`, `getBoundingClientRect`,
pointer/mouse drag, `CSS.supports('-webkit-text-security')`, `<iframe sandbox>`.

### Environment variables

All nine are **server-side only** and none reach the browser today:
`PORT`, `DB_FILE`, `TRUST_PROXY`, `FORCE_SECURE_COOKIES`, `NOTIFY_WEBHOOK_URL`,
`DASHBOARD_URL`, `GOOGLE_SERVICE_ACCOUNT_KEY`, `GOOGLE_DRIVE_PARENT_FOLDER_ID`,
`GOOGLE_IMPERSONATE_USER`.

Every frontend API call uses a **same-origin relative path**, so the frontend needs no
configuration at all. No `NEXT_PUBLIC_*` variable was introduced, and no secret is exposed.

### Authentication / session behaviour

- `sid` cookie, `SameSite=Lax`, `HttpOnly`, rolling expiry rewritten past halfway.
- `server.js` gates every non-public path. For a `GET` with `Accept: text/html` it **redirects**
  to `/setup.html` or `/login.html`; otherwise it answers `401 {error, needsSetup}`.
- CSRF guard: state-changing requests must carry `Content-Type: application/json`
  (`DELETE` exempt), which is why every write goes through `sendJson`/`send`.
- `/api/review/*` is public and token-authenticated; `/review.html` is served ahead of the gate.
- API tokens (`Bearer stk_…`) were a machine credential with a fixed path allow-list. **Removed
  since this audit** — every endpoint now requires a session, and the `api_tokens` table is
  dropped on start-up. Runs a token once triggered keep `trigger = 'api'` in their own row.

### Testing infrastructure

`npm test` at the repo root runs `node --test` over `../test/*.test.js` — **116 backend unit
tests**, all green before and after. They cover `lib/` only and never load a page. Two
mention page URLs:

- `reviews.test.js` asserted `shareUrl` → `…/review.html?t=rvw_abc`. This is the **one test
  line changed**, and only because the URL scheme it pins was deliberately changed: it now
  asserts `…/review?t=rvw_abc`, plus a new assertion that the link carries no file extension
  at all. It is not weaker — the origin-normalising and token-escaping checks either side of
  it are untouched.
- `notify.test.js` passes `http://localhost:3000/dashboard.html` as a *user-configured
  setting* and asserts only that `localhost:3000` appears in the message. Nothing to change:
  it never pinned our URL shape.

## 2. Architecture

**Next.js 16 App Router + TypeScript, running as its own server. Express serves the API only.**

Two processes, started and stopped together by `scripts/start.mjs`:

| | Port | Owns |
|---|---|---|
| Next.js (`web/`) | `PORT`, 3000 | Every page. Proxies `/api/*` to the API. |
| Express (`server.js`) | `API_PORT`, 3001 | The API, and nothing else. Internal. |

There are **no `.html` files and no `.html` URLs anywhere**. Pages are `/`,
`/login`, `/setup`, `/dashboard`, `/compare` and `/review?t=<token>`.

The browser only ever talks to Next, so `/api/*` is same-origin and the session
cookie travels untouched.

### What this cost, and what was checked

A proxy hop sits in front of the API now, so everything that is not a plain JSON
round trip was measured rather than assumed:

| Concern | Result |
|---|---|
| SSE (`/api/run` live log) | Streams. **Broke first — see below.** |
| 50MB JSON POST (`/api/report.xlsx`) | Capped at 10MB by default; fixed with `experimental.proxyClientMaxBodySize`. |
| Binary download (`.xlsx`, screenshots) | `Content-Disposition` and body pass through intact. |
| Session cookie | Forwarded both ways. |
| `Host` header | **Rewritten by the proxy — see below.** |

### The four things that broke, and the fixes

1. **The live run log stopped being live.** Next compresses responses by default,
   and gzip buffers a `text/event-stream`. Measured in the browser: all 31 events
   of a 7-second crawl arrived in one burst at 6.5s. `compress: false` restored
   it — first event at 20ms, spread across 10 distinct buckets.
2. **Review share links would have pointed at the API port.** Next's proxy
   replaces `Host` with the upstream address (verified: original moves to
   `X-Forwarded-Host`), and `originOf()` in server.js read the raw `Host`.
   It now prefers `X-Forwarded-*` and falls back to `Host` for a direct call.
3. **Uploads over 10MB failed with a 500.** Next's proxy body cap. Raised to
   50mb to match `express.json({ limit: '50mb' })`.
4. **`npm start` would not spawn on Windows.** Going through `npm` means
   spawning `npm.cmd`, which Node refuses without `shell: true`, which in turn
   concatenates arguments unescaped and breaks on the space in Node's default
   Windows install path. The Next CLI is now run directly with Node.

### The page auth gate

Express used to redirect an unauthenticated HTML request to `/login` or `/setup`.
Next serves the pages now, so that moved to `web/proxy.ts` (Next 16's replacement
for `middleware.ts`), which asks `/api/auth/status` the same question.

It is **not** a security boundary and does not need to be: every byte of data
still comes from `/api/*`, which Express gates on its own with the session
cookie. A request that slipped past the proxy would find nothing but 401s.

### Known constraint

Next compiles the `/api` proxy destination into the build. Changing `API_PORT` at
runtime alone does nothing — the proxy keeps dialling the baked address and
answers 500. Set `API_ORIGIN` before `npm run build` too, or leave the API on
3001.

## 3. Migration checklist

### Infrastructure
- [x] `theme.css` carried over byte-for-byte, imported once in the root layout.
- [x] Per-page CSS kept selector-identical and imported per route, so the cascade order
      (`theme.css` first, page CSS second) matches the original `<link>` + `<style>` order.
      No wrapper/scoping class was added — `theme.css` documents specificity ties with
      `.ilist li` and `.detail-wrap ol`, and a scoping class would have flipped them.
- [x] `app.js` → `lib/api.ts` (`sendJson`, `api`, `send`, `call`, `post`, `downloadResponse`),
      `lib/format.ts`, `components/Evidence.tsx` and `components/Lightbox.tsx`.
      `esc()` is gone on purpose: it existed because every one of those helpers built HTML by
      concatenation over strings read off the *tested* site. JSX escapes by construction, and
      nothing is inserted as markup any more — same output, one class of bug removed.
- [x] `charts.js` → `lib/charts.ts`, mounted through a ref (self-contained SVG builder).
- [x] `types/index.ts` mirrors every API response shape.

### Per page
- [x] `login` — sign in, forgot-password, status redirect, error/ok boxes, button busy states.
- [x] `setup` — strength meter, confirm-match check, status redirect.
- [x] `index` — SSE run, live log, page rows + expandable detail, perf panel, functionality
      list with evidence, summary cards, Excel POST download, mode hints, stop, sign out.
- [x] `compare` — Figma iframe, auto/iframe/screenshot page render, `zoom` fit, draggable
      divider, auto-compare, diff toggle, Excel download, `localStorage` Figma token, query prefill.
- [x] `review` — token load, iframe/screenshot stage, scaled canvas, pins in page coordinates,
      composer placement, sidebar threads, replies, resolve/reopen, labels, device + mode
      segments, name in `localStorage`, 20s poll, Esc/Ctrl+Enter, toasts.
- [x] `dashboard` — every panel and every delegated action (see below).

### Dashboard actions preserved
Sites CRUD, run/run-all with version bump, pause/resume, delete, inline mode + max-pages +
schedule + alerts editing, check-category chips, version history, three expandable run panels
(what-changed with issue tabs, test results, manual checklist), trends + sparklines, per-site and
library test cases with inline editor, apply-to-sites, users, roles, set-password, reset-request
queue (since removed), API tokens (since removed), alerts + webhook test, Google Sheets settings,
reviews with comment threads and labels, review/reset badges, activity strip with live log, 2s poll
with the `editingRow()` / `anyExpanded()` guards that stop a background re-render eating an edit.

The reset-request queue and its badge went when sign-in moved to email: people reset their own
password from a link sent to their address, so there is nothing for a super admin to action. The
manual route survives as **Set password** on a row in Users, for when mail cannot reach somebody.
`/reset-password` is a route this migration did not produce — it has no `public/*.html` ancestor,
and is the one page here styled with Tailwind alone rather than a stylesheet of its own.

## 4. Verification

Static:

- `npm run build` succeeds with no warnings; `tsc --noEmit` clean.
- `npm test` — **116/116 pass**. One assertion updated, deliberately (section 1).
- No `.html` file exists anywhere outside `../legacy`.
- No `NEXT_PUBLIC_*` variable, no hard-coded URL, secret or credential.

Against the running stack, unauthenticated:

- `/login`, `/review` → `200`. `/`, `/dashboard`, `/compare` → `307` to `/setup`.
- `/dashboard.html` → `404`.
- `/api/auth/status` proxied fine; `/api/sites` → `401`.

Driven in a real browser (Playwright), **23/23 checks passed**:

- First-run setup → `/dashboard`; sign out re-gates; sign back in.
- Add a site; inline mode/max-pages edits persist through a reload.
- Add a manual test case; two real runs producing v1.0.0 and v1.0.1.
- Version history, all five issue tabs clicked, 10 evidence accordions, and the
  `.evd-steps li` padding `theme.css` warns about still measuring **30px**.
- Checklist marking keeps the panel open and reaches the history tally.
- Trend charts: **5 rendered**, crosshair tooltip on hover, table fallback.
- Excel download of a stored run, and of a live run (the large POST).
- Review share link is `http://localhost:3000/review?t=…` — the web port, no
  extension — and a guest with no session opens it with zero console errors.
- Live SSE run: log grew 2 → 17 lines *during* the crawl.
- Every settings panel renders.
- **Zero console errors** across every page.

SSE streaming was measured directly rather than inferred, by timestamping
`EventSource` arrivals in the browser:

| | first event | spread |
|---|---|---|
| before `compress: false` | 6561ms | 451ms across 2 buckets — **buffered** |
| after | 20ms | 7129ms across 10 buckets — **streaming** |

## 5. Running it

```bash
npm install && npm run install:web   # once
npm run build                        # build the front end
npm start                            # API + Next together, http://localhost:3000
```

`npm run dev` for hot reload. `Ctrl-C` stops both halves.

Changing `API_PORT` also requires setting `API_ORIGIN` before `npm run build` —
see the constraint in section 2.
