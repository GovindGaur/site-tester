# Site Tester

Local QA tooling for e-commerce websites, built on Express + Playwright (Chromium).
It has three tools behind one app:

1. **Automated QA** (`/dashboard`) — manage all the sites you look after, run QA
   on any of them on demand or on a schedule, and keep the history. Every run
   belongs to a site, so it gets a version number and a diff against last time.
2. **Manual QA** (`/compare`) — put a Figma frame and a live page side by
   side, check them by hand, and pin comments on what you find.
3. **Visual feedback** (in the sidebar, under *Results & sharing*) — share a
   page on a link and let clients pin comments straight onto it, without an
   account here.

The first two produce a downloadable Excel (`.xlsx`) report.

**In-app guide.** `/guide` (the **?** icon on the account card at the foot of the
sidebar) explains how to work every part of the app, step by step, and every page
has a **How to use this** link at the top right that opens the matching section.
It shows only the sections for areas the viewer can open. The words live in
`web/components/guide/sections.ts` — when a feature changes, update its section
there as well as here.

The guide's screenshots are generated, not taken by hand:

```bash
npm run guide:screenshots            # fresh demo data (crawls take a few minutes)
npm run guide:screenshots -- --reuse # reuse the last demo data, re-shoot only
```

It builds a throwaway install in your temp folder — a new database with made-up
sites and accounts, its own ClickUp/Figma token files, no mail server — crawls
`books.toscrape.com` and `quotes.toscrape.com` (sandbox sites made for
practising crawlers), and saves the pictures to `web/public/guide-shots/`. It
never reads your `data.db` or your tokens. That matters because `public/` is
served without a sign-in and is committed, so a picture of the real dashboard
would publish client names. It runs its own API and `next dev` on ports 3301 and
3305 (`GUIDE_API_PORT`, `GUIDE_WEB_PORT`) and builds into `web/.next-guide`, so a
dev server you already have running is left alone. Re-run it after a UI change.

> There was a fourth: a **Site Tester** page at `/` that crawled a one-off URL and
> streamed the results live, without registering it as a site. It has been
> removed — it ran the same suite as a dashboard run but left nothing behind, no
> version, no history and no diff. `/` now redirects to the dashboard. Its two
> endpoints (`GET /api/run`, `POST /api/report.xlsx`) are gone with it; use
> `POST /api/sites/:id/run` and `GET /api/runs/:id/report.xlsx`.

## Tests

```
npm test
```

Runs the suite with Node's built-in test runner — no extra dependency. It covers
the pure logic where a silent regression would be worst: version numbering and
the run-to-run issue diff (`lib/issues.js`), password hashing, validation,
cookies and login throttling (`lib/auth.js`), the alert decision and message
(`lib/notify.js`), where the reset link is built from (`lib/mailer.js`), and the
share-link rules behind reviews (`lib/reviews.js`) — token shape, when a review
stops accepting comments, and an exact assertion that the unauthenticated
endpoint answers with an allow-list and cannot leak a column added to the table
later.

Two files go wider than a unit test, because what they protect only means
anything end to end:

- `auth-email.test.js` runs the real server against a temporary database and a
  throwaway SMTP server, and follows a forgotten password all the way from the
  sign-in page to a new one — the token that goes out in the mail has to be the
  token the reset endpoint accepts.
- `user-email-migration.test.js` brings databases created before email sign-in up
  to the schema that requires it, including the ones that must refuse to migrate.

Everything hits `localhost` only and reaches no network. The browser-driven
checks are exercised by running a real site — see the testing walkthrough at the
end of this file.

## Run it

```bash
cd site-tester
npm install          # API deps + Chromium (first time only)
npm run install:web  # front-end deps (first time only)
npm run build        # build the Next.js front end
npm start
```

Then open **http://localhost:3000**. The first time, you'll be asked to create an
account; after that everything is behind a login.

Change the port with `PORT=4000 npm start`.

For development with hot reload, `npm run dev` instead of `npm run build && npm start`.

### How it's put together

Two processes, started together by `npm start` (and stopped together — see
`scripts/start.mjs`):

| | |
|---|---|
| **Front end** | Next.js 16, App Router, TypeScript, React — in [`web/`](web/). Owns every page URL and listens on `PORT` (3000). |
| **API** | This Express app. Listens on `API_PORT` (3001), internal to the machine. |

The browser only ever talks to Next, which proxies `/api/*` through to Express
from its own origin — so the session cookie, the SSE run stream and the file
downloads all behave exactly as they did when one server did both jobs.

They start in order, not together: `npm start` waits for the API to accept
connections before starting Next. The two are not ready in the same time — Next
is up in a fraction of a second, while the API loads the test engine, Playwright,
axe-core, exceljs and sharp and then runs its migrations. Starting Next into
that gap used to produce a wall of `ECONNREFUSED 127.0.0.1:3001` from the proxy,
and left the first page load on an error until somebody refreshed. If the API
cannot start at all, its own error is printed and the front end is not started.

URLs carry no file extension: `/dashboard`, `/login`, `/review?t=…`.

**`API_PORT` is a build-time setting**, not just a runtime one: Next compiles the
proxy destination into the build. To move the API, set `API_ORIGIN` before
`npm run build` as well, or leave it alone — it is internal and has no reason to
move.

The hand-written HTML this was migrated from is kept in `legacy/` for reference.
See [`web/MIGRATION.md`](web/MIGRATION.md) for the audit, the architecture, and
the four regressions found and fixed while verifying it.

---

## Accounts & access

Every page and API endpoint requires a signed-in user. There are two roles: a
**super admin**, who decides who else is a super admin and which areas of the app
are switched on, and a plain **user**, who can do everything else — including
managing sites and other accounts.

**People sign in with their email address**, not their username. Every account
needs one, it must be unique, and it's where a password reset link is sent. The
username stays as the display name you see in the sidebar and in the "triggered
by" column on a run.

- **First run** sends you to `/setup` to create the first account, which becomes
  the super admin. That page closes permanently once an account exists, so it
  can't be used to add a back-door account later. (On an existing database, the
  oldest account is promoted automatically the first time you start this
  version.)
- **Add people** from **Users** in the sidebar, under *Administration*. Username,
  email and password are all required. A super admin also picks the new account's
  role there. You can disable an account (which immediately kills its sessions)
  or delete it. You can't disable or delete your own account, and at least one
  active account — and at least one active super admin — must always remain.
- **Change roles** from the same page, if you're a super admin.
- **Set someone else's password** with **Set password** on their row, if you're a
  super admin. People reset their own by email now, so this is the break-glass
  path: mail is down, or they've lost access to the mailbox itself. It signs that
  account out everywhere. It isn't offered on your own row: your own password
  goes through **🔑 Password**, which asks for the current one first.
- **Change your password** from **🔑 Password**. Doing so signs out your other
  devices.

Both usernames and email addresses are case-insensitive — `govind@example.com`
and `Govind@Example.com` are the same account.

### Forgotten passwords

Self-service, by email. No super admin is involved:

1. On the sign-in page the person clicks **Forgot your password?** and enters
   their email address.
2. They get a link, good for **one hour** and usable **once**.
3. Opening it asks for a new password, and setting it signs that account out
   everywhere — so if the reason for the reset was that somebody else had got in,
   this is what removes them.

Only the SHA-256 of each token is stored, so a copy of `data.db` is not a set of
live reset links. Asking again invalidates the link already sent, which means a
link an attacker is sitting on dies the moment the real person asks for a new one.

Because the form is necessarily open to anyone who can reach the sign-in page, it
always gives the same reply whether or not the address has an account, sends
nothing for a disabled account, and is rate-limited on its own counter so it
can't be used to lock people out of the login form.

**This needs a mail server** — set one up in **Administration → Settings** (see
below). Without it the app still runs, but *Forgot your password?* reaches
nobody: it still gives its usual reply (saying otherwise would tell a stranger
which addresses are registered), logs the failure loudly on the server, and says
so at startup.

Reset links are built from the app's configured address and never from the
request's `Host` header. That's deliberate: a link built from a header the caller
controls is how reset poisoning works — someone requests a reset for your address
with their own `Host`, and the mail that lands in your inbox points at their
server.

### Settings (mail server and app address)

**Administration → Settings**, super admin only. It holds three things the whole
install shares: the mail server (below), the [Figma token](#figma-token) and the
[ClickUp connection](#clickup-connection). The mail server is server, port,
encryption, email, password and the from-address.
(The email is the SMTP login — for every hosted provider it is the full mailbox
address. It was labelled "Username" and that reliably got the local part typed
into it, which Gmail answers with an unhelpful `535 BadCredentials`.)
One-click presets for Gmail/Google Workspace, Microsoft 365, SendGrid and Mailgun
fill in the host and port and tell you which password that provider wants. Saved
to `data.db` and used immediately — no restart.

**Send a test email to myself** connects, authenticates and sends to your own
account's address, so a failure gives you the mail server's own words rather than
a guess. Use it before you need it.

The address reset links are built from is **not** in the panel. On one machine it
falls back to `http://localhost:3000`, which is right for local use; set `APP_URL`
in `.env` when you deploy. The panel's status line always shows where links
currently point. It is never read from the request's `Host` header either way —
see the note above on reset poisoning.

The panel is deliberately not switchable off in *Menu & access* and cannot be
granted to a plain account — it's where the route back into a locked-out account
is configured, so it sits with **Users** rather than among the optional areas.

**Pinning it from the environment.** If you'd rather these decisions were made on
the server than by whoever holds the super admin account, set `SMTP_HOST` and
friends in `.env` (see `.env.example`). A field set there overrides whatever was
saved in the app, and the panel shows it locked and refuses to edit it. That's
worth doing on a shared deployment: anyone who can change where reset email comes
from can redirect every reset link.

**On the SMTP password.** It's stored in `data.db` as given, not hashed — it has
to be replayable to the mail server, so there's no way round that. It's never
sent back to the browser (the panel is only told whether one exists). Same trust
boundary as everything else here: protect the database file.

## Google Sheets export

Excel is a download; a Google Sheet is a link a colleague can work in. Any
version can be exported to Sheets and filed in Drive like this:

```
Site Tester Reports/
  Timeless/
    2026-08 Aug/   Timeless v0.1 — 27 Aug 2026 14:32
                   Timeless v0.2 — 28 Aug 2026 09:15
    2026-09 Sep/   Timeless v0.3 — 03 Sep 2026 11:40
  Another Site/
    2026-09 Sep/   …
```

One folder per site, one subfolder per month. Month folders are named
`YYYY-MM Mon` so they sort chronologically and still read naturally.

Access is granted on the **site folder**, not on each sheet — add a colleague
once and they can open every report for that site, including ones exported
later. Re-exporting a version returns the existing sheet rather than creating a
duplicate, so nothing anyone has written gets stranded in an orphaned copy.

### Important: service accounts have no Drive storage

Google removed storage quota from service accounts in 2024. A service account can
read, edit and share files, and can create **folders** (0 bytes) — but it cannot
**own** a spreadsheet, so creating one fails with
`The user's Drive storage quota has been exceeded`. That error is about storage,
not permissions: sharing can be perfectly configured and it still happens.

There are three ways round it. The first needs nothing from a Google admin:

| Approach | What you do | Result |
|---|---|---|
| **Write into your sheet** (simplest) | Create a spreadsheet, share it with the service account as **Editor**, paste its link into the site's field in the Google Sheets panel | Each version is appended as a new tab. The link never changes. |
| **Shared Drive** | Create a Shared Drive, add the service account as **Content manager**, point the destination folder at a folder inside it | Full folder-per-site/month structure; files owned by the Drive |
| **Act as a person** | Enable domain-wide delegation in the Google admin console, then set "Create sheets as this person" | Full folder structure; files owned by that person |

With the first approach the folder layout below doesn't apply — everything lands
in the one spreadsheet you nominated, one tab per version
(`v0.1 — 26 Aug`, `v0.2 — 27 Aug`, …), each tab holding the Summary,
Issues, Functionality, Pages and other tables stacked one after another.

### Setting it up (once, ~5 minutes)

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project.
2. **APIs & Services → Library**: enable **Google Sheets API** and **Google Drive API**.
3. **APIs & Services → Credentials → Create credentials → Service account.**
4. Open the service account → **Keys → Add key → Create new key → JSON** → download.
5. Save it as `google-key.json` in the project folder. **Don't commit it** —
   anyone holding it can write to your Drive folder.
6. Open the file and copy `client_email` (ends `@…iam.gserviceaccount.com`).
7. In Google Drive create a folder (e.g. **Site Tester Reports**), **Share** it
   with that address, role **Editor**.
8. Open the folder and copy its id from the URL —
   `drive/folders/`**`THIS_PART`**.
9. Start the app with both values set:

```bat
set GOOGLE_SERVICE_ACCOUNT_KEY=C:\laragon\www\site-tester\google-key.json
set GOOGLE_DRIVE_PARENT_FOLDER_ID=THE_FOLDER_ID
npm start
```

The same instructions are in the **Google Sheets** panel, reached from the
sidebar under *Results & sharing* — which is also where you list the
colleagues to share with.

### Checking it works

```bash
npm run check-google
```

This tests each stage separately — key file, sign-in, folder access, creating a
sheet, writing cells, sharing — and names the exact thing to fix when a stage
fails. It creates a throwaway folder and sheet and deletes them again, so a
successful run leaves your Drive exactly as it was.

### Forgot your password / locked out

Normally this is handled entirely in the app: the person uses **Forgot your
password?** on the sign-in page and follows the emailed link, or a super admin
sets one directly with **Set password** on their row in **👥 Users** (see
[Accounts & access](#accounts--access)). When neither works — SMTP isn't
configured, or nobody can sign in at all including the super admin — recover from
the command line on the machine running the app:

```bash
npm run users                                    # list accounts, with the address each signs in with
npm run reset-password -- <who> "<password>"     # set a new password
npm run reset-password -- <who> "<password>" --create --email=a@b.com   # create if missing
npm run reset-password -- <who> "<password>" --superadmin               # also make them super admin
```

`<who>` is a username or an email address, whichever you have to hand.

The reset works directly on `data.db` and doesn't need the server running. It
signs out every existing session for that account and re-enables the account if
it had been disabled. Your sites, versions and history are untouched.

This is safe by design rather than a back door: anyone who can read `data.db`
can already read the session table, so **filesystem access is the trust
boundary**. Protect the database file and this tool is no weaker than the app.

If the login page says **"Failed to fetch"** rather than *"Incorrect email or
password"*, that isn't a credentials problem at all — the browser couldn't reach
the server. Check it's actually running (`npm start`) and that you're on the
right port.

Passwords are hashed with scrypt and a per-user salt, and compared in constant
time. Sessions are random 256-bit ids stored server-side and referenced by an
`HttpOnly`, `SameSite=Lax` cookie that expires after 12 hours of inactivity —
there's no signing secret to manage and nothing forgeable in the cookie.

Failed logins are throttled per IP **and** per email address: 8 failures within
15 minutes locks further attempts for 15 minutes. Login failures are deliberately
indistinguishable between "no such account", "wrong password" and "account
disabled", so the login form can't be used to discover which addresses are
registered.

### Upgrading a database from before email sign-in

Email used to be an optional contact field that nothing was ever sent to, so an
older `data.db` can hold accounts with no address — and those accounts can no
longer sign in. **The server refuses to start** in that case rather than letting
somebody discover it when they try to log in. It prints exactly which accounts
are affected and changes nothing. Fix them with:

```bash
npm run set-emails            # walk through each account that needs one
npm run set-emails -- --check # just list them, change nothing
```

The next start finds every row filled and tightens the column. The same applies
if two accounts share an address — each needs its own.

### Running it on a network

The defaults are safe on localhost. If colleagues will reach it over a LAN or the
internet, put HTTPS in front of it (nginx, Caddy, IIS) and start it with:

```bash
TRUST_PROXY=1 npm start
```

`TRUST_PROXY=1` lets Express see the real client IP (so rate limiting works
per-visitor rather than per-proxy) and detect HTTPS, which adds the `Secure` flag
to the session cookie. If your TLS termination isn't visible to Express, force
the flag on with `FORCE_SECURE_COOKIES=1`. The server prints a reminder at
startup while neither is set.

Without HTTPS the session cookie travels in clear text and anyone on the network
can read it — treat plain HTTP as localhost-only.

### Deploying to Railway

The repo carries its own Railway setup: [`railway.toml`](railway.toml) tells
Railway to build the [`Dockerfile`](Dockerfile), which runs both halves in one
container exactly as `npm start` does, with Chromium and its fonts installed.
The database stays SQLite — the app runs as a single instance by design (the
scheduler, the run queue and the rate limits are all in-process), so a database
server would buy nothing and cost a rewrite of `lib/db.js`.

1. **New project → Deploy from GitHub repo**, and pick this repo.
2. **Attach a volume** to the service with mount path **`/data`**. The database
   and the tokens saved from Settings live there. Without a volume the deploy
   refuses to start and says why in the deploy log, because a container's own
   disk is wiped on every deploy — it would otherwise run happily and lose every
   account on the next push.
3. **Networking → Generate domain** (or add your own) with target port
   **3000** — the front end. Never 3001: that is the internal API, and a domain
   pointed at it answers every page with a redirect to itself
   (`ERR_TOO_MANY_REDIRECTS`), because the API only knows how to send a
   signed-out browser to `/setup`, not how to serve it.
4. **Variables.** Two matter on day one:
   - `PORT=3000` — pins the front end to the port the domain targets.
   - `APP_URL=https://<your domain>` — where password reset links point. Can
     be set under Administration → Settings instead.

   Do not set `API_PORT`. The front end's route to the API is compiled into the
   build at 3001, so moving it at runtime breaks every `/api` call.

   The rest are optional and all described in [`.env.example`](.env.example):
   `SMTP_*` / `MAIL_FROM`, `FIGMA_TOKEN`, `CLICKUP_TOKEN`, `NOTIFY_WEBHOOK_URL`,
   `DASHBOARD_URL`. For Google Sheets, paste the whole key file's JSON into
   `GOOGLE_SERVICE_ACCOUNT_KEY` — there is no key file to upload.

   Already set by the image, so leave them alone: `TRUST_PROXY=1` (HTTPS ends
   at Railway's edge), and `DB_FILE`, `FIGMA_TOKEN_FILE`, `CLICKUP_TOKEN_FILE`
   pointing into `/data`.
5. Open the domain. First-run setup creates the super admin.

**Reviews of sites that refuse framing** are browsed through a proxy on a
subdomain per review (`<key>.<your domain>`, see
[Browsing a site that refuses to be framed](#browsing-a-site-that-refuses-to-be-framed)),
so they need a wildcard. A `*.up.railway.app` domain cannot have one. Add a
custom domain **and** its wildcard to the service — say `qa.example.com` and
`*.qa.example.com` — and create the DNS records Railway shows for both; the
wildcard's certificate needs its `_acme-challenge` record too. Or put the proxy
on a domain of its own with `PROXY_BASE`. Everything else works without this.
No DNS to add? Set `PROXY_BASE=off`: reviews then use the older proxy on the
app's own address. The site's own ajax, cookies and redirects go through it
too, each review's cookies kept to that review's path, so consent banners and
currency pickers work and stay chosen. Sites that route in the browser (React,
Vue, Next…) are served as well, a full page load per click, but are more likely
to misbehave than on a hostname of their own.

The Compare pane's proxied page wants a second origin (`PROXY_ORIGIN`). With a
custom domain as the main address, the service's Railway-generated domain is a
second hostname for free: `PROXY_ORIGIN=https://<service>.up.railway.app`.

Worth knowing:

- **One replica.** Railway will not run two containers on one volume anyway, so
  each deploy has a few seconds of downtime while the old container stops. A run
  in progress at that moment is marked *Interrupted — server restarted*.
- **Backups:** turn on scheduled backups on the volume. `data.db` on it is
  everything.
- **Memory** is mostly Chromium. If runs die with *Target crashed* or the
  service restarts mid-run, raise the service's memory limit.
- **Locked out?** `railway ssh` into the service and run
  `npm run reset-password` — the image's `DB_FILE` means it opens the volume's
  database, not an empty one.
- **Without Railway:** `docker build -t site-tester .` then
  `docker run -p 3000:3000 -v site-tester-data:/data site-tester`.

---

## 1. Automated QA (all your sites)

If you look after more than one site, this is the place to start. Add each site
once, then run QA against any of them without re-entering settings.

Every site row shows its current version, schedule, when it last ran and by whom,
whether it passed, and how many issues that version found, fixed and introduced.
The **Mode** column sets how much of that site each run covers — **Full Crawl**
or **Functionality Testing** (see [Modes](#modes)). Change it inline; it applies
to the next run, manual or scheduled.

Actions per row:

- **▶ Run** — test this site now, producing a new version
- **Reports** — the run history, each version with an Excel download and a
  "What changed" breakdown
- **Trends** — the charts for this site over its last runs
- **Tests** — this site’s own test cases
- **Pause / Resume** — keep the site listed but exclude it from schedules and Run all
- **Delete** — remove the site and its history

Reports, Trends and Tests are three views of the same row, so opening one closes
the other two, and the button you opened it with stays lit.

Two of the three can be switched off under *Administration → Menu & access*:
**Trends** has a switch of its own, and **Tests** goes with **Test library**
(see [Shared test library](#shared-test-library)). Switching one off removes the
button for everyone and refuses the endpoint behind it. **Reports** has no switch
— it is the run history, which is what the dashboard is for.

**▶ Run all** queues every enabled site.

### Site versions

Every completed run is a **version** of the site, starting at `0.1`. Run it,
fix what it found, run it again — the new version records exactly what your fix
changed:

| Version | Issues | Fixed | New | Still open |
|---|---|---|---|---|
| v0.3 | 0 | −3 | 0 | 0 |
| v0.2 | 3 | −1 | +1 | 2 |
| v0.1 | 3 | — | — | — |

**What changed** on any version lists the individual issues it fixed, the ones it
introduced, and the ones still outstanding — so a regression is attributable to
the version that caused it.

Versions count in tenths: `0.1`, `0.2` … `0.9`, then `1.0`, `1.1`, and so on.
Each run takes one step. A `major` step (`1.4` → `2.0`) is available through the
API — pass `bump` on the run endpoints below — but the dashboard doesn't ask:
the common case is a routine re-test, so it just takes the next step.

Only completed runs consume a version number. A run that fails or is interrupted
doesn't advance the version and doesn't become the baseline the next one is
compared against.

**How issues are matched between versions.** Comparing raw issue text would make
every run look completely different, so each issue is reduced to a stable
identity first: cache-busting query parameters (`?v=`, `?t=`, …) are stripped
from URLs, and bundle hashes, line numbers and long digit runs are normalised out
of JavaScript error messages. A redeploy that only changes asset fingerprints
therefore reports "no change" rather than a screenful of false fixes and
regressions. Issues are also tracked individually rather than per page — if a
page had three broken images and you fix one, that shows as one fixed issue and
two still open.

### Your own test cases

The 12 built-in tests cover what's common to every store. **Tests** on a site row
is where you add the checks specific to *that* site. Two kinds:

**⚙ Automatic check** — a rule the crawler evaluates on every version, reported
alongside the built-in tests. Right now the rule is text-based:

> *[every crawled page | one specific page]* **must contain** / **must NOT
> contain** *"your text"*, optionally case-sensitive.

That covers a lot in practice:

| You want to know | Set it up as |
|---|---|
| The footer shows the right phone number | every page **must contain** `0800 123 4567` |
| No placeholder copy survived launch | every page **must NOT contain** `Lorem ipsum` |
| No PHP notices are leaking | every page **must NOT contain** `Warning:` |
| A campaign landing page is live | `/summer-sale` **must contain** `Summer Sale` |
| The old price didn't come back | `/product/chair` **must NOT contain** `£99.00` |

A failing check counts as an issue, so it flows into the version history exactly
like a built-in failure — you'll see it under "what changed" as soon as it
appears or gets fixed.

**✍ Manual checklist item** — a test case a person performs: a title, optional
steps and an expected result. The tool never runs it. After each version, open
**Checklist** on that version and mark each item **Pass / Fail / Skip** with an
optional note. Results are recorded against that specific version, with who
marked them and when, and land in the Excel report on their own sheet.

Use manual items for anything that can't be automated — placing a real order,
checking a confirmation email arrives, or eyeballing a layout on a real phone.

### Shared test library

**Test library** in the sidebar, under *Test cases*, holds reusable test cases. Add one there, then
**Apply to sites…** to copy it onto whichever sites need it — useful when all
your client sites need the same checks (no `Lorem ipsum`, cookie banner wording,
and so on).

You can also push in the other direction: **Save to library** on any site's test
case makes it a template.

Test cases are one switchable area, not two. Switching **Test library** off under
*Administration → Menu & access* — or not granting it to an account — also takes
away the **Tests** button on every site row and the **Checklist** button under
every version, and refuses the endpoints behind both.

What stays is the reporting. A run still evaluates a site's automatic checks and
still lists them under **Test results**, and manual results already ticked off
stay visible there and in the Excel report — nothing is deleted. You just can't
see or edit the list, or mark anything new, until the area is back on.

**All test cases** is a separate switch, covering only the read-only catalogue of
what this tool checks.

Copies are **independent**. Editing a site's copy never changes the template, and
editing the template never rewrites what a site already ran — so applying a
template can't retroactively alter history.

### Alerts

A scheduled run used to record a regression and tell nobody. Now it can post to a
chat channel. Open **🔔 Alerts**, paste an incoming-webhook URL, then set the
**Alerts** column on each site.

Slack, Microsoft Teams, Discord and Google Chat are all supported by one URL — the
right payload shape is picked from the hostname, so there is nothing else to
configure. **Send a test alert** proves the webhook before a real regression
depends on it.

| Mode | When it speaks up |
|---|---|
| **Off** (default) | never |
| **On regression** | when a version introduces something new, or the run fails outright. Silent when a run is clean or only fixes things. |
| **Every run** | always, including "all clear" |

**On regression** is the useful default. The message names what is new — with the
detail, not just the category — so five accessibility findings on one page read as
five different elements rather than the same line five times.

Alerting is best-effort and deliberately last: the run is recorded first, so a
webhook that is down or misconfigured can never cost you the results. Failures are
noted in the run log.

Set the webhook with `NOTIFY_WEBHOOK_URL` instead if you'd rather keep it out of the
database — the panel then shows it as read-only. The panel requires `https`; the
environment variable does not, so an internal `http` receiver is possible for
operators who want one.

### Trend charts

Click **Trends** on a site row. Every completed run leaves a summary row behind for
ever (only the large result payloads are pruned), so this history was always there —
it just had nowhere to be seen.

There was also a sparkline beside each site's **Issues** number. It is gone: it
cost a `/api/trends` request **per site** on every dashboard load — the whole
history fetched for twelve pixels — while the charts it hinted at were one click
away on the same row. The table now fetches nothing it does not show.

Each metric gets **its own chart** rather than sharing one plot: issue counts and
milliseconds have no common scale, and two y-axes on one chart invent a correlation
that isn't in the data. New-vs-fixed is drawn as a diverging bar chart — introduced
above the line, fixed below — because that is an above/below-a-baseline story.

A gap in a line means that check was switched off for that run, not that it scored
zero. Every value is also available as a table (**Show these figures as a table**),
so nothing is reachable only by hovering.

### Scheduling

Set each site's schedule inline in its row:

| Schedule | Fires |
|---|---|
| Off | Never — manual runs only |
| Hourly | Roughly every hour |
| Daily | Once a day, in the hour you pick |
| Weekly | Once a week, on the day and hour you pick |

The scheduler checks every minute while the server is running. It only fires
inside the chosen hour, so if the machine was off at the scheduled time the run
is picked up when the server next starts within that window — it doesn't fire a
backlog of missed runs.

### How runs are executed

Runs are queued and executed **one at a time**, whether triggered manually or by
a schedule. Each run drives a full Chromium instance, so running several at once
would thrash the machine and make every load-time measurement useless — the
numbers are only comparable when each run gets the machine to itself. The
Activity panel shows what's running now, what's queued, and a live log.

### Storage

Everything — sites, versions, issues and accounts — is stored in a single
**`data.db`** SQLite file next to the app, via Node's built-in `node:sqlite`.
Nothing to install and no database server to run. Delete the file to start over
(including the accounts, which puts you back at first-run setup).

Version history is kept forever: the numbers, and the per-issue records that make
the "what changed" comparison work. The **full result payload** (which embeds
page screenshots, and is what the Excel report is built from) is kept only for
the **5 most recent versions per site**; older versions still show their history
and change breakdown, but their Excel report says "not stored".

Point it elsewhere with `DB_FILE=/path/to/other.db npm start`. Opening an older
`data.db` upgrades it in place — existing sites and runs are preserved, and
versioning starts from the next run.

Back up `data.db` and you've backed up everything.

### API

The dashboard is a thin client over these endpoints, if you want to script it.
All of them require a session cookie except the sign-in, setup and forgot-password
endpoints, and all writes must send `Content-Type: application/json`.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/auth/status` | Who's signed in, and whether setup is still needed |
| `POST` | `/api/auth/login` | Sign in with `email` + `password` (429 when rate-limited) |
| `POST` | `/api/auth/logout` | Sign out |
| `POST` | `/api/auth/password` | Change your own password |
| `POST` | `/api/auth/forgot` | Email yourself a reset link (no session needed) |
| `GET` | `/api/auth/reset/:token` | Is this reset link still good? (no session needed) |
| `POST` | `/api/auth/reset` | Spend the link and set a new password (no session needed) |
| `GET` | `/api/mail` | The Settings panel's payload — mail server, app address, what's misconfigured. Never the SMTP password (super admin only) |
| `POST` | `/api/mail` | Save any subset of the mail settings; `clearPassword: true` removes the stored one (super admin only) |
| `POST` | `/api/mail/test` | Send a test message to your own address (super admin only) |
| `GET` | `/api/users` | List accounts |
| `POST` | `/api/users` | Add an account; `email` is required, `role` is `user` (default) or `superadmin` |
| `POST` | `/api/users/:id/password` | Set another account's password (super admin only) |
| `PATCH` | `/api/users/:id` | Enable/disable an account, or set its `role` (super admin only) |
| `DELETE` | `/api/users/:id` | Delete an account |
| `GET` | `/api/sites` | All sites with last-version status, plus queue state |
| `POST` | `/api/sites` | Add a site; `mode` is `full`, `functionality` or `links` |
| `PATCH` | `/api/sites/:id` | Update any subset of a site's settings |
| `DELETE` | `/api/sites/:id` | Delete a site and its history |
| `POST` | `/api/sites/:id/run` | Queue one site; optional body `{bump}`, default `patch` (409 if queued or paused) |
| `POST` | `/api/runs/all` | Queue every enabled site; optional body `{bump}`, default `patch` |
| `GET` | `/api/runs/state` | What's running and what's queued |
| `GET` | `/api/sites/:id/runs` | Version history for a site |
| `GET` | `/api/runs/:id/changes` | Issues fixed, introduced and outstanding in a version |
| `GET` | `/api/runs/:id/tests` | Every test in a version, with the evidence behind each result |
| `GET` | `/api/runs/:id/tests/:slot/shot` | The screenshot one failing test captured, as a JPEG. `slot` comes from `/tests` |
| `GET` | `/api/runs/:id/pages/:slot/shot` | The page screenshot the crawl stored for a page with a problem |
| `GET` | `/api/runs/:id/issues/shot?key=…` | Re-opens the page now and rings the element that issue is about |
| `GET` | `/api/runs/:id/report.xlsx` | Excel report for a version (410 if pruned) |
| `GET` | `/api/sites/:id/tests` | A site's test cases |
| `POST` | `/api/sites/:id/tests` | Add a test case to a site |
| `PATCH` | `/api/tests/:id` | Edit a test case |
| `DELETE` | `/api/tests/:id` | Delete a test case |
| `POST` | `/api/tests/:id/save-to-library` | Copy a site's test case into the library |
| `GET` | `/api/library` | Library templates |
| `POST` | `/api/library` | Add a library template |
| `POST` | `/api/library/:id/apply` | Copy a template onto sites; body `{siteIds}` |
| `GET` | `/api/runs/:id/checklist` | Manual checklist for a version |
| `POST` | `/api/runs/:id/checklist` | Record a verdict; body `{testCaseId, status, note}` |
| `GET` | `/api/trends/:id` | Per-version series for the trend charts |
| `GET` | `/api/notify/settings` | Webhook status (the URL itself is not echoed back) |
| `POST` | `/api/notify/settings` | Set the webhook and dashboard link |
| `POST` | `/api/notify/test` | Send a sample alert |

`POST /api/sites` and `PATCH /api/sites/:id` also accept `checkA11y`, `checkSeo`,
`checkSsl`, `notify` (`off`/`new`/`always`) and `crawlTabs` — how many pages the
crawl loads at once, a whole number from 1 to 8 (default 4; 1 crawls one page at
a time). `checkMobile` is still accepted and ignored - see
[The mobile pass](#the-mobile-pass).

Every endpoint above needs a signed-in session — there is no machine credential.
`overall` on a run row is `PASS` or `ISSUES FOUND`, alongside `failed_pages`,
`func_fail`, `new_issues` and the rest.

---

## 2. What a run checks

Everything below is what a run does — **▶ Run** on a site row, **▶ Run
all**, or a scheduled run. They are the same suite; only what starts it differs.
A run crawls the site (same domain only) and reports as it goes, with the
Activity strip streaming the log live.

### What it checks on every crawled page

- HTTP status code (flags 4xx / 5xx / errors)
- Page load time (flags slow pages > 4s — the threshold is `SLOW_PAGE_MS` in
  [lib/thresholds.js](lib/thresholds.js), read by every place that reports it)
- Broken images — analytics/tracking pixels are filtered out, so 1×1 beacons
  don't show up as false positives
- JavaScript console / runtime errors
- Internal & external links discovered
- A performance breakdown (TTFB, DOM ready, request count, page weight, plus the
  slowest and largest individual resources) so slow pages explain *why*
- **Core Web Vitals** — Largest Contentful Paint and Cumulative Layout Shift, the
  measurements Google actually ranks on. Collected on every page because they ride
  along with the load and cost nothing extra. Only values in Google's **poor** band
  (LCP over 4000ms, CLS over 0.25) are raised as issues; anything better is recorded
  for the trend charts but not flagged. INP needs a real interaction, so it is
  reported only when something was actually clicked.

Pages with an issue also get a screenshot captured for the report (capped at 80).

A page that fails is **retried once** before it is believed. A momentary 502 or DNS
hiccup used to be recorded as a regression, which is exactly the noise that makes
people stop trusting alerts. A 404 is not retried — it is already a definite answer.

### Optional check categories

Four further categories cost extra run time, so they are set per site rather
than globally. There were five: a **Mobile** pass re-visited a handful of pages
at phone width. It was the most expensive check per page and is switched off for
everyone now - see [The mobile pass](#the-mobile-pass).

**Adding a site, the mode decides them** — there is nothing separate to tick.
**Full Crawl** means every check, **SEO Testing** means External links and SEO,
and **Functionality Testing** means none of them. The menu names each mode's set
under it, derived from `IGNORED_BY_MODE` in
`web/components/dashboard/SiteCells.tsx`, so a flag is never stored for work that
will not happen. The engine reads the same derivation rather than being told
twice — every gate inside a run tests the `checks` object built from these flags,
so what a run is recorded as having examined is what it examined.

**After that, changing the mode on the site's row changes them with it** — the
**Mode** cell rewrites the five flags exactly as the add form does, so the two
can never drift. The mode is the only control over them: there are no per-check
toggles in the UI any more, and the trade is deliberate — a full crawl without,
say, the accessibility pass is no longer expressible from the dashboard.

Scripts still have it. `POST /api/sites` and `PATCH /api/sites/:id` take
`checkA11y`, `checkSeo`, `checkSsl` and `checkExternal`
individually, and a site patched that way keeps what it was given until its mode
is changed. Existing sites keep whatever they already had, so a run carries on
reproducing exactly what it always did until somebody touches its mode.

| Check | What it does | Cost |
|---|---|---|
| **Accessibility** | Accessibility violations via [axe-core](https://github.com/dequelabs/axe-core), against WCAG 2.1 A/AA — the level EN 301 549 and the European Accessibility Act point at. Only **serious** and **critical** findings are raised individually; moderate and minor are counted so a missing form label isn't buried under 200 of them. Each finding names the rule, the CSS selector and a link to the fix. | ~1s per page, first 10 pages |
| **SEO** | Missing or malformed `<title>`, meta description, `<h1>` (missing *or* duplicated), canonical link (including one pointing at another host), hreflang, image **alt text**, `Lorem ipsum` placeholder text, sitemap pages nothing links to, plus a warning if the page is `noindex`. Note this catches images with no alt text — distinct from a *broken* image, which the crawler already found. | negligible |
| **SSL** | Reads the certificate the host actually serves: trust, hostname match, and a countdown to expiry. Reported as a failure inside 7 days, a warning inside 30. This is the highest-consequence check here — an expired certificate takes a shop fully offline. | one connection per run |
| **Mobile** | Re-visits up to 8 pages at 390×844 with a phone user-agent and looks for the classic mobile defects: content wider than the screen (sideways scrolling, naming the widest element), tap targets under 24×24px, and a missing viewport tag. One page per *template* first — `/products/a` and `/products/b` are one layout — so the budget buys different pages rather than eight of the same. Each finding carries a screenshot taken at phone width, not the desktop crawl's. Mobile Web Vitals are captured separately from the desktop ones. | ~3s per page, 8 pages |
### E-commerce functionality tests

1. **Homepage loads** — 200 OK + real content
2. **Cookie consent banner** — GDPR/cookie banner is shown
3. **Main & mega-menu links** — every header/nav link resolves, including
   mega-menu panels that only appear on hover
4. **Product search** — finds the search box (including ones hidden behind a
   toggle icon), searches for a product name read off the page, and verifies the
   results page actually lists products or reports no matches
5. **Product filters (faceted search)** — finds the filter panel and exercises it
6. **Product page + Add to cart** — finds a real product, clicks Add-to-cart,
   confirms the cart updated. Products are found from the product cards on the
   homepage and a few category pages, by the class names of common shop themes
   (PrestaShop, WooCommerce, Shopify, Magento). A theme with its own markup is
   recognised by what its cards hold instead: a picture, a link and a price,
   repeated as a grid, never in the header, menu or footer. When no product
   is found, checkout and payment are skipped too, since there's no basket to
   reach.
7. **Cart page reachable** — the cart/basket page loads
8. **Checkout page reachable** — adds an item, then confirms the checkout page loads
9. **Payment gateway on checkout** — on the order page, reports which payment
   providers are offered (~30 recognised, incl. Stripe, PayPal, Klarna, Adyen,
   Worldpay, Opayo, Braintree, Clearpay), whether their scripts and iframes
   actually load, whether card fields are present, whether the checkout is
   running **live or test credentials**, and whether the page is served over
   HTTPS. See the note below on what it deliberately does not do
10. **Newsletter subscription** — finds the newsletter form, submits, verifies response
11. **Contact page + form** — finds the contact page and a working form
12. **Login / account page** — the sign-in page loads with email + password fields
13. **robots.txt & XML sitemap** — both are present and reachable (SEO)

Works on any URL — the functionality tests use platform-agnostic heuristics
(tuned against PrestaShop, incl. amazzingfilter / faceted search; selectors also
cover WooCommerce / Shopify / Magento / custom grids). Tests that don't apply to
a given site are reported as **SKIP** rather than failing.

#### What the payment test does and doesn't do

It is **read-only and informational by design**. It puts an item in the cart,
opens the checkout and looks: no card details are typed, no personal details are
submitted, and **no order is ever placed** — nothing automated should be putting
transactions through a live shop, and a provider's test cards only work against
test keys the tester has no way of knowing.

So the verdict is drawn narrowly:

- **PASS** — it names what the checkout offers: providers whose own code is
  wired into the page, providers offered by name only (the normal state of a
  redirect gateway like PayPal until the shopper commits), card fields, and
  offline methods such as bank transfer. A provider request that came back 4xx
  or was blocked is flagged in the row without failing it: that can be an idle
  probe being turned away, or it can be expired gateway credentials, and only a
  manual test order tells the two apart.
- **FAIL** — only for something a real shopper would hit too: a provider that
  could not be reached at all (DNS, connection, TLS) or answered 5xx, or a
  checkout running **test credentials on a production-looking domain**.
- **SKIP** — the checkout was reached but shows no payment step until the
  address and delivery steps are filled in, which this test does not do. Point
  a **Design Match** site straight at the payment URL to check that one page,
  or add a custom test case for it.

Whether the gateway *takes money* is the one thing on this list that still needs
a human and one real test order.

#### Test credentials vs live credentials

A shop left on its gateway's **test credentials** is the one payment defect worth
failing a run over, because nothing about it looks wrong: the card form loads,
the checkout behaves, every other test passes — and no money is ever taken. So
the test reads the credentials the page hands its gateway (publishable keys like
`pk_test_…` / `pk_live_…`, and provider sandbox hosts such as
`sandbox.paypal.com`, `checkoutshopper-test.adyen.com`, `pi-test.sagepay.com`,
`playground.klarna.com`) and reports which set it found.

Whether a site is *meant* to be taking real money is not something the tester can
know, so it goes on what the hostname says about itself:

- a host naming itself `staging.`, `dev.`, `test.`, `uat.`, `demo.`, `.local`,
  localhost and so on — test credentials are correct, and the row says so
- anything else — test credentials **fail** the run, naming the host and the key,
  because that checkout cannot take a real payment

Note the corollary: **you cannot test payments end-to-end against a live site.**
Live credentials reject a gateway's test cards, and real cards take real money.
Point the tester at a staging copy with test keys for that, and use the live run
to confirm the checkout is on live keys and the providers are reachable.

### Show me where & how to fix it

A one-line result tells you *that* something broke. `1 broken of 70: 404 …` and
`Submitted newsletter but no confirmation/error detected` are both true and
neither one tells you where to go. So **every row carries evidence**, folded into
an accordion — click **Show me where & how to fix it** on the live run page, or
on any issue or test on the dashboard.

It covers both kinds of finding:

- **Functionality tests** record their evidence as they run — the steps taken,
  what the page put on the wire, a screenshot at the moment the test gave up.
- **Page-level findings** (broken image, JS error, slow page, accessibility, SEO,
  Web Vitals, a dead page) have no test behind them, so theirs is rebuilt from
  what the crawl already stored. Nothing extra is measured. A dead page lists
  **every crawled page that links to it**; a slow page shows its TTFB, weight and
  slowest resources; an axe violation carries its CSS selector and a link to the
  Deque docs for that rule. Each also carries the page screenshot, which the
  crawler already captures for any page with a problem.

So the accordion is on the **All** tab and every category tab, not only on the
functionality ones.

What each section holds:

- **Where to look** — the one thing to go and check, written for the failure that
  actually happened. A newsletter form whose subscribe call returned a 500 gets a
  different line from one that fired no request at all.
- **What the tester did** — the numbered steps it took, each marked ✓, ✗ or ·.
  This is what separates "the button is broken" from "the button was never
  reached because a modal was covering it".
- **What was wrong** — every individual finding, in full. The summary line names
  five broken links; this names all of them, and for a menu link it also names
  the **menu path it sits under** (`Sofas → Chesterfield Sofas`) and says when the
  link only appears on hover — which is why a dead mega-menu entry is invisible
  until you know which panel to open.
- **The markup it was looking at** — the element's own HTML, with a CSS path you
  can paste into devtools.
- **What the page sent** — for a submitted form, the requests it fired and what
  came back, response body included. "Nothing happened" is nearly always either a
  request that never fired or one that returned an error, and neither is visible
  on the page.
- **What the tester saw** — a screenshot of the page at the moment the test gave
  up, with the element it was working on **ringed in red**. For a broken menu
  link it's the destination, so you can tell a real 404 from a redirect loop or a
  bot block at a glance.
- **Where it is on the page** — for a page-level finding that names an element
  (an axe violation, a broken `<img>`, the widest element on a phone), the page
  is re-opened on demand and *that element* is ringed in red. This is the
  difference between "which page?" and "which element?" — a page shot cannot
  answer the second for a 20px link or one broken image among thirty.

  It is captured live rather than stored: one screenshot per issue would be
  hundreds of JPEGs in every run payload, nearly all never looked at. So it
  shows the page as it is **today**, not as it was during the run, and the
  caption says so. Consent banners and currency modals are hidden first (by
  CSS, never by clicking Accept — that would set a cookie and change the page),
  and an element inside a closed tab or accordion is revealed so the marker has
  somewhere to sit. One parked off-screen entirely cannot be shown, and the
  caption says that too rather than handing back a picture with nothing on it.

Only the parts that apply appear, so a passing test is usually just its steps and
a failing one is the full set. Your own automated test cases get the same
treatment: a "must contain" rule that fails lists every page missing the text —
not the first five — plus a screenshot of the page it checked.

A **fixed** issue deliberately gets no accordion: it came from the *previous*
version's payload, so this run holds nothing to show for it, and there is nothing
left to go and look at.

A functionality test's evidence is recorded during the run, so it exists for runs
from this version onwards; older versions show their one-line detail as they
always did. Page-level evidence is derived on request from the stored payload, so
it appears for any run whose payload is still kept — including runs recorded
before this was added. Screenshots are fetched only when you open an accordion,
so a version with hundreds of findings loads no slower than before.

### Modes

Every run picks one of four levels of coverage, in the **Mode** menu:

| Mode | Pages loaded | Tests run | Extra checks | Use it when |
|---|---|---|---|---|
| **Full Crawl** | up to Max pages | all 12 | all four | A full audit. Thorough, and the slowest. |
| **Functionality Testing** | just the entry page | all 12 | none | You only need to know the shop still works — search, filters, add-to-cart, cart, checkout, newsletter, contact, login, robots/sitemap. No crawl and no extra checks, so it finishes in a fraction of the time. |
| **SEO Testing** | up to Max pages | `robots.txt & XML sitemap` only | External links, SEO | An SEO audit. Crawls the site for search findings and link problems, and skips the 11 shop tests. |
| **Design Match** | just the site's own URL | none | none | One page against its Figma design, and only that. No crawl, no shop tests, and none of the page's own SEO, link, image or timing findings — the comparison is the report. |

The **Extra checks** column is not a separate choice — picking the mode picks
those too, and the menu names them under each mode. Changing a site's mode later
rewrites them the same way.

**SEO Testing** keeps **External links** because a dead outbound link and an
internal link pointing at a page that errors are both search findings — and the
internal ones are only knowable from the crawl's page statuses. It leaves out
Accessibility, which is a different discipline, along with SSL.

Its one functionality test is the one whose group in the catalogue is already
`SEO`: whether `robots.txt` exists and the sitemap it points at resolves. It is
selected by that group rather than by name, so adding another SEO-group test to
the suite brings it into this mode automatically. The rest of the sitemap
findings — orphans, wrong URLs, `noindex` contradictions — come from the crawl
and do not need it.

**Design Match** audits the site's own URL and nothing else, so there is no
**Max pages** field — the site's URL *is* the page. It is the mode for a single
page you care about a lot: a landing page, a campaign page, a page still being
built against a design.

Its **Figma share link** is optional and lives on the site, so it is pasted once
rather than retyped every time. When one is set, **the run compares the page
against it**, and the run history offers a **⬇ Word** button in place of the
Excel one.

That document is the report for this mode: the findings as a numbered list — one
plain sentence each, with the annotated screenshot of that section under it — in
a `.docx` that uploads to Drive and opens as a document. The whole-page pixel
diff is deliberately not in it: rendered at page width most of it is red, which
is not something a reader can act on. It stays in the workbook.
It is the workbook's opposite by design: the workbook is columns of measurements
for someone auditing, this is prose for someone being told what to fix. The
crawling modes keep the Excel; this mode has no crawl to tabulate.

A **Compare** button on the site row still opens
[Manual QA](#3-manual-qa-the-design-beside-the-page) with both boxes filled, for
looking at it live.

The button is decided from the **run's** own recorded checks, not the site's
current mode — a site switched out of Design Match last week would otherwise hide
the button on exactly the runs that have a comparison, and show it on crawl runs
that do not. Runs recorded before this existed have no such flag and keep the
Excel.

The comparison is **best-effort**: no token, a revoked one, an unreachable file
or a frame drawn at 2x costs you the comparison and nothing else. The run records
its page findings as normal and the sheet says *"Visual diff not run: …"* with
the reason. On the dashboard, the result of such a run carries a
**⚠ Design not compared** note, in the sites table and in the version history.
Without it the result reads as a verdict on the design when it was decided by
something else, such as a broken external link. The reason is under
**Reports → Design**. The usual one is a Figma link copied from a single layer
instead of the page's top-level frame.

**Missing sections.** A design section whose text matches nothing on the page,
and that no page section sits over, is reported as *"The design has a “FAQs”
section between … that is not on the page."* The check looks between the
nearest two page sections that did match, so an empty spacer section between
them doesn't hide a missing one. Sections the design draws one under another on
the bare canvas, with no background frame of their own, are split at each
section heading and checked one by one. Each gets its own finding and its own
picture, cut where nothing is drawn between them. A strip the design draws with
its own frame or background, like a promo banner, counts as a section even with
a single line of text.

**Missing blocks.** Inside a section the page does have, a block is the design's
texts that share one card or box, plus the heading drawn just above it and lined
up with it. A block whose texts match nothing on the page, and where no page
text stands, is reported as *"The design has an “Add-on service” block in the …
section that is not on the page."* Its picture is cut to the block alone. Boxes
that repeat in a section (product cards, review cards, questions) are skipped:
fewer cards on the page is different data, not a missing block.

Each section compares its 80 largest texts, enough to include the small labels
in a product grid ("More Sizes", "Save £x", badges) and not just names and
prices.

**What the comparison covers.** Every text in a section is matched to its Figma
layer by content and compared on family, size, weight, line height, colour and
where it starts across the page; the section itself is compared on height and the
gap above it. It used to be judged on one text — the largest that matched — so a
section whose heading was drawn correctly passed in silence with its body copy in
the wrong font. The **Sections** sheet stays one row per section and states each
difference once with a count (*"14 of 14 texts"*), and the **Text elements**
sheet beside it lists every compared text individually.

Three things are deliberately outside it. **Images and icons** are not compared:
there is no content to match them by, and matching by position is exactly the
confident-but-wrong answer the matcher is built to refuse. **Spacing between
elements inside a section** is not judged. And a text that matches nothing, or
whose words appear in two Figma sections neither of which is its own section's, is
**skipped rather than guessed at** — a repeated label like "Call 24/7" is measured
against the copy in its own section, never the first one in the file —
the per-section text counts are what keep that silence visible, the same way
`compared` does for whole sections.

**What it can and cannot say.** The comparison's whole vocabulary is seven
flags — section height, the gap above a section, font family, size, weight,
colour, and **box size**. So the document reports type, spacing and box drift
with evidence: *"In the “Ready to Discuss Your Case?” section, the box around
“Ready to Discuss Your Case?” is 1280×242px where the design has 1268×274px."*
It will not tell you that a border is missing or that a banner is cut off on a
phone, because nothing measures either. Those stay a person's job, and the
document is named for what it is rather than implying otherwise.

**Box size** is the card or button a matched text sits in. On the page that is
the nearest element, the text's own included, with a background, a shadow or a
border on all four sides; in Figma it is the smallest visible filled, outlined
or shadowed layer that contains the text — usually a rectangle drawn behind it,
not a parent of it. Full-width backgrounds are sections, not boxes, and are
ignored. A difference of **10px or less** in width or height is not reported
(895×160 built against 895×157 drawn is a border or a rounding). A box is
skipped rather than guessed at when either side has none, when the two are less
than half each other's width (a button against the card it sits in) or height (a
product card on the page against the text panel drawn under its image in Figma),
or when the page's box holds text a visitor cannot currently see — a closed
accordion drawn open in the design differs in size because of a click, not a
stylesheet. Two texts in one card are one finding about that card.

**Colour** allows for a design drawn in its hover state. Designers often draw
one card of a row as it looks under the pointer, so when a text's colour does not
match, the page is asked what that text turns on hover. If the hover colour is
the design's, it is not a finding. The hover rules are read from the page's
stylesheets, not by moving a mouse, so no menu opens and no script runs. Hover
rules in a stylesheet from another domain cannot be read, so for those texts the
colour at rest is all that is judged.

**Text a visitor cannot see is not compared, on either side.** On the page a text
counts only when at least half of its lines are showing: across, inside the
window, and in both directions, inside any box that clips what overflows it.
That drops a carousel's next card laid out past the edge, and the rest of a
description cut to two lines with "read more". A title clamped to two of its
three lines still counts. In Figma a text counts when at least half its width is
inside the frame and inside any frame set to clip its content. The inside of a closed accordion (`<details>`) is also
skipped: the browser lays it out but draws none of it. Only its summary counts.

**Matching a word to a phrase.** Texts are matched by their words, and a
near-identical text still counts as a match (a cut-off ending, a different
ellipsis). A single word inside a longer phrase does not count: the label
"Headboard" is not the selected option "No Headboard". A page text set in two
sizes, such as a price with a small "from" inside it, is compared only when its
words match the design. It is never paired by position, because it has no single
style to compare. A Figma layer that mixes styles is treated the same way.

**Pop-ups are hidden before the page is measured**, and only pop-ups. A cookie
banner, a currency or country picker, or a newsletter box that floats over the
page is hidden, matched on its wording or on whole words of its class or id.
A **sticky** element is left in place unless it says it is a dialog, because
it is part of the page, not something in front of it. A block that holds the
site's header or menu is never treated as a pop-up. Measured on hf4you: the old
rule hid the header (its class has the word "region") and a product page's whole
buying panel (it says "Free Delivery to your room"), so neither was ever compared.
The same rule is used for crawl screenshots, issue screenshots and the Manual QA
live frame.

Line height and **horizontal position** are measured and reported as data but
are **not** findings. Line height because a page that sets its own leading
against a design that states one is a difference somebody chose, not a fault.
Position because clients read every left edge as a defect: it reported
*"Initial Consultation starts 17px further left"* about a card built at exactly
its drawn size. The same goes for where the content container starts — only its
width is judged. Runs stored before this change have their position findings
dropped when a report is downloaded; the red boxes already drawn on their
section crops cannot be. Font families are compared on their core words, so
`linotype-sabon` and `Sabon LT Pro` are one typeface while `Helvetica Neue` and
`Neue Haas Grotesk` are not.

Its findings are **not** issues — they do not appear in the issue list, the
**Fixed** / **New** columns or **What changed**. Sections are matched fuzzily
between the page and the Figma layers, so adding or reordering one section
renumbers the rest; keyed per section, a harmless edit would retire every finding
and raise it again, reported as everything fixed and everything new at once. That
is the failure that got **Broken links only** removed and the
[check-aware diff](#what-a-run-examined) built, and a drift table is not worth
reintroducing it for.

The stored images are scaled to about twice the width the report displays them
at, and held as base64 rather than raw buffers. A full-page render at 1920px can
be hundreds of megabytes, and a run's results are JSON before they are gzipped —
where a buffer becomes one decimal number per byte. Neither is visible in the
workbook, which never showed them above 520px anyway.

**It reports the comparison and nothing else.** No SEO findings, no broken links,
no broken images, JS errors, load times or Web Vitals — the mode was asked one
question and answers it. Four of those had never been switchable at all, since
every mode until this one wanted them; `checks.pageAudit` is the switch that now
turns them off.

The one exception is **Page failed to load**. A page that never answered cannot be
compared either, and with everything else suppressed the run would otherwise
finish as a pass with nothing in it. A dead page is never a pass.

So a Design Match run normally shows **0 issues** on the dashboard. That is not
the mode failing to find anything — its findings are in the Excel, by
[the decision above](#design-match). The row is how you produce the report; the
workbook is where the answer is.

The engine still carries an internal-link HTTP pass for a non-crawling mode with
External links switched on — a crawl learns a link's status by fetching its
target, and with one page there is nothing to fetch. Design Match does not use
it, because it checks no links at all.

**Functionality Testing** still loads the entry page once — not to report on it,
but to harvest its internal links, which is what lets the cart, contact and
listing checks find their targets without a crawl. On a typical homepage that's
20–30 links, enough for the suite to work with.

Because only one page is loaded, a custom test rule scoped to *"every crawled
page"* checks just that page in this mode.

#### Two modes that used to be here

> **Single page only** tested just the entry URL with only the checks that page
> needed. It stopped being a site setting when Manual QA took that job, and
> stopped having any caller at all when Manual QA's automated half moved to
> **Design Match** — which is what one page is tested with now. It survives in
> the engine only because runs recorded while Compare ran it still carry
> `mode: "single"` and are read back through `resolveMode`; `POST /api/sites`
> refuses it.

> **Broken links only** crawled like a full run and reported link problems alone.
> It went for two reasons. It could not find anything **Full Crawl**
> misses — every `linksOnly` branch in the engine subtracts work, none adds a
> finding, so it was a strict subset. And moving a site into or out of it
> falsified the **Fixed** and **New** columns, back when `diffIssues()` compared
> issue keys without knowing the two runs looked for different things: a whole
> run's worth of accessibility, SEO and image findings read as *fixed* on the way
> in and *new* on the way back — numbers that reach a client's spreadsheet. The
> one thing it bought was speed, and a site holds a single mode and a single
> schedule, so "hourly link check plus weekly full audit" was never expressible
> anyway.
>
> That second reason no longer applies to anything — see
> [What a run examined](#what-a-run-examined) — which is why **SEO Testing** is
> offered as a subset mode where this one was not. The first reason still stands:
> a links-only mode would find nothing a Full Crawl misses.
>
> Broken links are unaffected: a full crawl reports dead pages as **Page failed
> to load**, the pages linking to them as an **SEO** finding, and outbound ones
> as **Broken external link**. Like `single`, the mode stays in the engine —
> runs recorded while it was a setting still carry `mode: "links"`, and changing
> what they report when read back is the same false-*fixed* problem in reverse.
> `POST /api/sites` refuses `mode: "links"` and says where the coverage went.

### The mobile pass

There was a fifth check. **Mobile** re-visited up to 8 pages at 390×844 with a
phone user-agent, looking for content wider than the screen, viewport tags that
were missing or blocked pinch-zoom, and tap targets under 24px, and it captured
mobile Web Vitals separately from the desktop ones. It was the most expensive
check per page — a second visit to the site — and it is switched off for
everyone. No mode offers it, `checks.mobile` in `lib/tester.js` is `false`
whatever a site row says, and `POST`/`PATCH /api/sites` accept `checkMobile` and
store `0`, so nothing can put a site back into a state no run honours.

Findings recorded while it ran are **hidden rather than deleted**
(`isRetiredMobileKey` in `lib/issues.js`, applied in `db.getRunIssues`). Left
visible they would sit in every future run's *still open* list, never re-checked
and never clearable — and reach a client's spreadsheet as work nobody can act on.
The rows are still in the database and each past version's issue *count* is
untouched, so an old version shows a total a little higher than the list under
it, the same way retired `<img src="">` findings do.

The engine keeps the pass — `MOBILE_VIEWPORT`, `mobileTargets`,
`viewportProblems`, `auditMobilePage` in `lib/audits.js`, and the block in
`lib/tester.js` — along with its tests. Turning it back on means restoring the
`checkMobile` entry to `CHECK_TOGGLES`, making `checks.mobile` read the flag
again, and **deleting `isRetiredMobileKey`**, or new findings would be generated
and then silently swallowed on their way out of the database.

### What a run examined

Two of the three modes run less than everything, and the five check categories
can be switched individually through the API besides. So a run records which
categories it actually looked at — `checks` in `lib/tester.js`, stored on the run
as `checks_done` — and the version diff refuses to judge a category unless
**both** runs looked at it:

- a finding missing from a run that never checked its category is **not fixed**
- a finding present in a run whose predecessor never checked its category is
  **not new** — it was newly *discovered*, not newly *introduced*

Either way it is reported as still open, which is the truth. Without this, moving
a site to **SEO Testing** would report its whole accessibility backlog as
repaired and moving it back would report the lot as a regression — straight into
the **Fixed** / **New** columns, the webhook alert and the Excel.

It is stored as its own column rather than read out of the crawl payload because
that payload is pruned after a few runs while the issue rows live forever, so a
baseline being compared against routinely no longer has one. A run from before
the column exists reads as *everything was examined*, which is what every run
before it did — both modes then ran every check — so no past version's history is
rewritten.

### Other options

- **Max pages** — how many pages to crawl (default 30). Applies to the
  crawling modes, **Full Crawl**, **SEO Testing** and Broken links, so the field
  disappears for **Functionality Testing** and **Design Match**, both of which
  visit one URL. The UI and server both accept up to 100000, but be realistic:
  every page is a real browser navigation. A run that stops at its limit with
  pages still unvisited logs *"Stopped at Max pages"* and records
  `crawlCapped` on its results.

  For a while (from 9fb4a5c) Full Crawl and SEO Testing ignored Max pages and
  crawled the whole site up to a 50,000-page safety limit. Max pages was brought
  back for them, and each site's stored value was kept throughout, so sites
  went back to the number they were saved with. Runs from that stretch still
  show without a "/ N" page limit, unless the safety limit is what stopped them.
- **Check external links** — also HTTP-check outbound links. These are checked
  **8 at a time** rather than one after another: link checking is pure HTTP with no
  page being measured, so it is the one part of a run that parallelises without
  distorting any timing. That is why the cap is now 400 rather than 50. Each broken
  link is reported **with the pages that link to it**, so you know where to go and
  fix it rather than just that it's dead.

### Site audit (SEO) tab

**Reports → What changed → 🔍 Site audit** on any version from a run that checked
SEO (**Full Crawl**, **SEO Testing**, **Design Match**). It has three views:

- **Overview** — totals by severity (**Critical**: broken, fix first;
  **Warnings**: wrong but the page still works; **Notices**: rarely urgent) and
  how they moved over recent versions.
- **Issues** — one row per failing check, with search, severity and area
  filters, and sorting by severity, page count or what is new. Click a check for
  every page it affects, and a page for everything wrong on it. Each check has a
  **How to fix** note, and each page is marked **New**, **Still open** or
  **Fixed**.
- **Export SEO issues** (top right, beside the site name) downloads
  `seo-issues-<site>-v<version>.csv`: **one row per affected URL**, with the
  issue, area, severity, the page's details and HTTP status, and the issue's
  impact, why it matters and how to fix it. It covers every
  check, whatever the filters on screen. On a broken external link the URL is
  the dead link, and the pages that point at it are in Details.
- **Crawled Pages** — every page the run visited, clean ones included, worst
  first. **Reaudit** re-checks one page now and shows the old count beside the
  new (`3 → 1`). It changes nothing stored, so a report already sent to a client
  still matches its version.

#### Send to ClickUp

Each row on **Issues** has a **Send to ClickUp** button. It files **one task per
check**, not per page — "154 images have no alt text" is one fix on one template.
The task is titled `<site> — <check>`, its priority follows the check's severity,
and every affected page is listed in a spreadsheet attached to the task.

- It is **manual on purpose**. A run raises dozens of checks, and filing them all
  on every crawl would bury the list in duplicates. Nothing files itself.
- Once sent the button becomes **✓ Sent**, a link to the task, for everyone —
  it doubles as "has anyone raised this yet?". The same check cannot be sent
  twice for a site.
- The small **×** beside **Sent** (on hover) forgets the filing so the check can
  be sent again — for a task deleted in ClickUp. It never deletes the ClickUp
  task, and if that task still exists it asks before forgetting it.
- With no token or list configured the button reads **ClickUp not set up**
  rather than disappearing, so whoever sees it knows there is something to ask a
  super admin for.

#### ClickUp connection

**Administration → Settings → ClickUp**, super admin only.

1. In ClickUp: your avatar → **Settings** → **ClickUp API** (under
   *Integrations & ClickApps*, not *Apps*) → **Generate**. The token starts
   `pk_` and does not expire.
2. Paste it into the token field. It is written to `clickup-token.txt` beside
   the app (gitignored), never to the database, and never sent back to a
   browser.
3. Pick the destination with the list picker, or paste a list link —
   right-click the list in ClickUp's sidebar → **Copy link**. (The address of a
   list you are *looking at* is usually a saved view and carries no id.) Every
   site files into this one list.

To pin either from the server, set `CLICKUP_TOKEN` and/or `CLICKUP_LIST_ID` in
`.env`; the panel then shows the field locked. The code is `lib/clickup.js`.

### Failed pages, JS errors and Accessibility tabs

These three use the same grouped table as the site audit: **one row per kind of
problem, not one per page**, with a severity, how many pages it affects, what is
new since the last version, a trend, the impact, **How to fix** and **View
URLs**. On one real 1,000-page crawl that turned 602 JS error rows into 8, 20
failed pages into 2 and 28 accessibility rows into 3. The tab badge still counts
findings, so it reads larger than the number of rows.

- **Failed pages** are grouped by how the page failed — each HTTP status on its
  own (404, 500…), timeouts, and connection errors. A page the crawler could not
  reach because **its own** connection dropped (`ERR_NETWORK_IO_SUSPENDED`,
  `ERR_INTERNET_DISCONNECTED`, `ERR_NAME_NOT_RESOLVED`) goes in a separate
  **Not reached during this crawl** row, graded a Notice: the site was never
  asked. Run again on a stable connection before treating those as real.
- **JS errors** are grouped by kind: failed requests by status, React errors by
  number (with a link to React's own explanation), `x is not defined` by the
  missing name (with the product named where it is known — `fbq` is the Meta
  Pixel), CSP violations, failed `fetch()` calls, and so on. A message none of
  these match still gets a row of its own, named after the message, with no
  advice rather than borrowed advice.
- **Accessibility** is grouped by axe rule. **How to fix** links to axe's own
  guidance for the rule. axe runs on the first 10 pages of a crawl only, so the
  tab says so above the table and its percentages are of the pages checked, not
  the pages crawled.

Send to ClickUp is on the site audit only for now. The grouping lives in
[lib/rulegroups/](lib/rulegroups/) and is read at display time — stored issues
are not changed, so older versions group the same way.

### Excel report

When a run finishes, **⬇ Download Excel** builds a workbook with:

| Sheet | Contents |
|---|---|
| Summary | Overall result and headline counts, plus the certificate verdict |
| Issues | Every problem found, with the page screenshot where one was captured. A failing functionality test brings its evidence with it — the steps it took and every finding in full, plus its own screenshot. |
| Accessibility | One row per (rule, element) — impact, page, CSS selector, how to fix, and a link to the rule. Ends with the moderate/minor totals that weren't raised individually. Only when A11y is on. |
| SEO | Per page: title, meta description, H1 count and every finding. Only when SEO is on. |
| Pages | Every crawled page with status, timings, **LCP and CLS**, weight, a11y/SEO counts and performance notes |
| Slow Pages | Only pages > 4s, with a diagnosis and the slowest/largest resources |
| Functionality | The built-in tests **and** your automated test cases, with a Source column marking which is which |
| Manual Test Cases | Your manual checklist for that version, with result, note and who checked it (only when filled in) |
| External Links | Only if external checking was enabled |

A sheet is present only when its category actually ran, so an empty column never
reads as a clean bill of health for a check that was switched off. The Google
Sheets export gains the same tabs.

Reports downloaded from the dashboard are named with the version, e.g.
`site-tester-example.com-2026-08-27-v0.3.xlsx`.

---

## 3. Manual QA (the design beside the page)

Open **Manual QA** in the sidebar, under *Testing*. Paste a Figma share link and
a page URL, and hit **Open**. The width is not a choice: the page is opened at
the frame's own width, because that is what the design is a statement about, and
it is also the width any comment you pin is placed against.

The left pane embeds the Figma frame. The right pane shows your page — as a live
iframe when the site allows framing, or as a server-side screenshot when
`X-Frame-Options` / CSP `frame-ancestors` blocks it (**Auto** decides; you can
force either mode). Drag the divider to resize. Switch to **Comment** and click
the page to pin a note; those notes are review comments, so they appear in
[Visual feedback](#5-visual-feedback) and on the share link like any other.

This screen is for checking by hand. It used to also run an automated
comparison — a page QA pass, a pixel diff and a section-by-section drift table —
and that moved to [Design Match](#modes) in Automated QA, where it belongs to a
run that can be repeated, versioned and diffed rather than to a screen somebody
has open. The pairing rules below are still how that comparison works; they now
run during a Design Match run.

#### How a page section is paired with the design

By text content, never by position. Pairing sections top-to-bottom looks obvious
and is a trap: one extra section on the page and every row below it is compared
against the wrong thing, which reads as a broken page rather than a mismatched
list.

So each section offers its texts, largest first, and each is looked for in the
whole Figma file:

- **Largest text wins, markup is only the tie-break.** Figma already calls a
  frame's biggest text its heading; the page side used to call it the first
  `h1`–`h6`. On a real page those disagree — a hero whose 68px headline is a
  styled `div`, with a 16px `<h1>` logotype above it, matched the design on the
  word in the logotype and never looked at the headline.
- **Spelling is normalised before comparing**: `…` against `...`, curly quotes
  against straight, en/em dashes, non-breaking spaces. A design typed with three
  dots and a page rendering one character are not a design difference.
- **A fragment only counts when it is most of what it matched** and matches in
  one place only. "Paid Media" occurs inside a footer's list of services, and
  matching on that paired a section half way up the page with the footer.
- **Navigation is never an anchor.** It says the same thing on every page and
  would match a design's menu layer every time.

A section whose text matches nothing is not compared — and not guessed at.

#### What is compared

| | |
|---|---|
| **Type** | font family, size, weight, line height and colour of the text that matched — each only when both sides state it |
| **Position** | where that text starts across the frame, measured off the glyphs rather than the element box, so a centred heading is not reported as 600px out of place |
| **Content width** | the container the layout repeats down the page, page against design, reported once in the Summary sheet |
| **Height and gap** | per section, but only when the frame's children really are a stack of sections |

Every column in the Sections sheet is one of these — something that either passes
or is a finding. Two measurements that were shown but never judged, **Stretch**
(vertical distance) and **Width** (the matched text's own box), have been removed:
a number a reader cannot act on gets read as a defect, and the reports go to
clients. The reasoning for the vertical one is below; Width went for the same
reason, because a Figma text layer set to a fixed width states that box while one
set to hug states its glyphs, so the two disagreed on text laid out exactly as
drawn. Horizontal position is still checked — that is **Left**, which has a real
12px tolerance.

**Vertical distance down the page is deliberately not compared.** There was a
**Stretch** measurement here: the distance between each pair of matched texts,
page against design, reported as a finding when it drifted. It has been removed.

A built page carries more content than the frame in some places and less in
others — a paragraph that runs to three lines instead of two, a card grid that
wraps differently — so the distance between two texts is not evidence of a defect
the way a font family or a left edge is. Measured on a case study built exactly to
its design: the page ran 773px shorter over a 12,524px frame, spread evenly down
it, which flagged **seven of eight** compared sections while every horizontal
measurement landed within 3px and the content container matched exactly
(1760/1760). Those rows went out in client reports and were read as defects, which
cost a conversation each time to explain away.

Nothing replaced it. The pixel diff still covers every section, including the ones
with no text of their own, and a section that matches no Figma text is now
reported plainly as **not compared** rather than measured against a yardstick that
could not mean anything.

**Height and gap are withheld when the design is not built as a stack.** Measured
on a real file: its first child is a background rectangle 14,192px tall inside a
12,524px frame, and one group holds three sections' worth of content. Comparing a
393px section against a 5,572px layer produces a confident "92.9% shorter" about
two things that were never the same block, so those two columns are left empty.

Tolerances, so rounding noise is never a finding: 1px on font size, 50 on weight
(a variable font reporting 450 against a design's 400 is the same intent), 2px on
line height, 12px across the page and on the container, and 10% *and* 20px on
height with 8px on gaps where those apply.

**The page is scrolled before it is measured.** Reveal-on-scroll is ordinary now,
and none of it fires for a page nobody scrolls: measured on a case study page,
7,300px of its 11,752 captured as flat dark grey — eight whole sections of copy
and photography, gone — and growing the viewport to the full document recovered
none of it.

**A page is photographed at the size it is read at.** The viewport is still grown
to the length of the document while the page loads — that is what stops the
browser dropping images it has decoded — but it is put back before the shutter.
`vh`, `vmin` and `vmax` resolve against the viewport at paint, so photographing
at a viewport thousands of pixels tall silently rewrites every length on the page
written in them. Measured on a real shop: `margin-top: 3vmax` on the block under
the hero is 43px at a 1440×900 window and 184px photographed at 1440×6138 — 140px
of white space in a picture whose entire job is to be signed off as what the page
looks like. Nineteen rules on that one site are written in those units.

The bar above the panes counts two groups, and every section on the page is in
exactly one of them: **compared** by text, or **not checked**. They add up to the
number of sections found, so the bar and the Excel report can be read against
each other.

**⬇ Download Excel report** produces the QA sheets above plus a **Visual
Comparison** sheet (both images and the diff, embedded) and a **Sections** sheet:
per-section numbers — height, gap, where the matched text starts, font and
size — a plain-English description of each difference, and a screenshot of every
section. The layout's content width is in the **Summary** sheet, once,
because a container repeats down a page rather than belonging to any one row.

### Figma token

The pixel diff and section comparison need a Figma personal access token
(figma.com → Settings → Security → Personal access tokens; the *File content →
Read-only* scope is all this uses). Paste it into the **Figma token** field under
**Administration → Settings**, beside the mail server. It takes effect on the
next request — no restart — because a Figma token can be issued with an expiry as
short as 30 days, and replacing one is routine rather than a setup step.

One token serves the whole install: whoever runs a comparison uses it, and nobody
has to hold their own. Settings is super admin only and cannot be granted, so
replacing an expired token is a super admin's job — the Manual QA screen tells
everybody else who to ask.

The field is **write-only**: what you type is sent to the server and cleared, and
the value is never sent back. Its label carries the state instead, checked when
the panel opens — `✓ saved · @you`, `⚠ Figma rejected it`, or `not set`. The same
state is shown under the two URL boxes on the Manual QA screen, so an expired token
is visible before a run rather than at the end of one.

**It is not stored in the database.** A Figma PAT reads every file the account
can see, and `data.db` is a file people copy and back up — the same reason the
Google service-account key lives in a file and only its *path* is stored, and the
reason the old `api_tokens` table was dropped. A token saved from the app is
written to `figma-token.txt` beside it (gitignored, owner-only where the platform
honours that); `FIGMA_TOKEN_FILE` moves that file elsewhere.

To pin it instead — a deployment, or a machine where nobody should change it from
a browser — set `FIGMA_TOKEN` in `.env`. That is read first, so the field says so
and stops accepting edits rather than appearing to work.

It used to live in the browser's `localStorage` and travel in the body of every
compare request, which made it per-machine, left it behind in browsers after it
was revoked, and put it on the wire far more often than calling Figma needs.

The side-by-side view works without a token — only the automated half needs it.

Your Figma link must point at a **specific frame** (the URL needs a `node-id`),
and the file must be shared as "Anyone with the link → can view".

---

## 4. Visual feedback (client sign-off)

Everything above tests a site against rules. This is the other half of sign-off:
the part no crawler can answer, because "the hero image is the wrong one" is not
a defect a rule can describe.

Open **Visual feedback** in the sidebar. Paste a page URL, optionally tie it
to a site, and hit **Create review**. You get a link:

```
http://localhost:3000/review.html?t=rvw_…
```

Send it to whoever is signing off. **They need no account here** — they type
their name and email once, click anywhere on the page, and write what needs to
change. Comments land back in the panel, and the sidebar item carries a count so
nothing sits unnoticed.

### Confirming the reviewer's address

The address is how you go back to somebody about their feedback three weeks
later, so it is worth more than whatever was typed into a box. **Confirm
reviewers' email addresses** — the Yes/No switch under the review table — mails
a six-digit code and asks for it back before the first comment.

This is deliberately not a "detect a fake address" check. Format rules,
disposable-domain blocklists and MX lookups all guess, need maintaining, and are
wrong in both directions: they reject real company mailboxes and admit
throwaways registered this morning. Mailing a code does not guess — the address
either received it or it did not.

How it behaves:

- **Off by default.** Turning it on without a mail server would stop every link
  already with a client from taking feedback, so the switch is disabled until
  one is set up under *Administration → Settings*, and an install that upgrades
  into this version behaves exactly as it did.
- **A code, not a link.** The reviewer is mid-way through a dialog on the review
  page; a link would open a second tab and lose the page — and the scroll
  position — they were commenting on.
- **Ten minutes, five guesses, single use.** Six digits is a million values, so
  what makes it safe is the window and the attempt cap, not the length. Asking
  for a code is capped per address *and* per caller, so the endpoint cannot be
  used to mail somebody else's inbox.
- **Thirty days, across every review.** Proving you read a mailbox is not a fact
  about the page you were sent, so a regular client is not asked again for the
  next link. The link itself is still the only credential for the review; this
  only decides whose name goes on the feedback.
- **Links already sent keep working.** The code is asked for when the reviewer
  next writes, not on arrival, and reading a review never needs one.
- **Turning it off unblocks everyone immediately** — the escape hatch when mail
  stops being delivered.

Comments left while it was on are marked **✓ confirmed** beside the address in
the panel. An unmarked comment is not a claim the address is wrong: it is what
every comment looked like before this existed.

See `lib/reviewers.js` for the numbers and the reasoning behind each.

### What the reviewer sees

The page is presented one of two ways, decided automatically by the same
framability check the Manual QA view uses:

The two modes show genuinely different surfaces, and that is the point:

| | **Comment** | **Browse** |
|---|---|---|
| Surface | the stored full-page capture | the live site, at window height |
| Pins | yes — this is what they are placed on | none |
| Links and buttons | part of the picture | work, as a visitor's would |
| Available on | every site | every site |

**Why commenting happens on a capture rather than the live page.** A pin's Y is
an offset into a document, so a live frame would have to be laid out at its full
page height — and at that height the site's own `position: fixed` overlays are
sized to a viewport thousands of pixels tall. A cookie notice or promo modal
then covers the *entire* page and swallows every click, and being cross-origin
there is no way to reach in and dismiss it. Measured on a real page: a frame
1440 × 7052 with the site's backdrop over all of it.

The capture has none of that, because `dismissOverlays()` ran while it was
taken — the same function the QA screenshots use. So Comment gets a clean,
stable surface, and Browse gets a frame only as tall as the window, where the
site's fixed elements sit where they belong and its cookie banner can simply be
clicked away.

### Browsing a site that refuses to be framed

Most commercial sites send `X-Frame-Options` or a CSP `frame-ancestors`, which
tells the browser that only they may put their pages in a frame. Browse would
have nothing live to show — so the page is fetched and **served from this app
instead**, at which point those headers no longer apply, because the document is
no longer coming from them. The bar says **Proxied** while that is happening.

Two decisions make it small and safe.

**`<base href>` instead of URL rewriting.** The proxied HTML gets a `<base>`
pointing at the real page, so every relative URL in it — stylesheets, scripts,
images, `srcset`, fonts — resolves against the real site and loads directly from
there. Only the HTML document passes through us, and only its links need
touching: an injected script sends same-origin clicks and GET forms back through
the proxy, and opens anything off-site in a new tab.

**A second origin, so the frame can be trusted with its own storage.** The
site's own scripts need `allow-same-origin` or every `localStorage` and
`document.cookie` access throws, which breaks carts, currency pickers and
consent banners. But granting that to a frame served from *this app's* origin
would let the reviewed site's JavaScript read this page and call this API with a
signed-in admin's session. So the proxy answers on an origin of its own: the
frame is same-origin with itself and cross-origin to the app. Pastel does the
same — their proxy answers on `…proxy.usepastel.com`.

In development that is free, because `localhost` and `127.0.0.1` are different
origins served by the same process. Deployed anywhere else, point a second
hostname at the app and set it:

```bash
PROXY_ORIGIN=https://review-proxy.example.com npm start
```

Without one the page is still proxied, but sandboxed more tightly — the bar says
**Proxied (restricted)** and some sites will partly misbehave.

**What the proxy will and will not fetch.** It is the only route here that
fetches a URL on a caller's behalf, so the guard is the point of it: the *only*
reachable origin is the one the review already points at. A different host, a
different port, plain HTTP of the same host, `file:`, `data:`, cloud metadata
addresses and this app's own API are all refused, and the landing URL is checked
again after redirects so an open redirect on the site cannot become a second
hop. Cookies are never forwarded in either direction.

### One capture per width

A review is not a single picture. Each width — desktop 1440, tablet 991, phone
390 — gets its own capture, with its own page height, in `review_captures`.

Tablet is 991 because a reviewer signs off a layout, not a gadget: sites
overwhelmingly switch to their desktop layout at 992, so 991 is the last pixel
of the tablet band — the widest that layout ever gets, and where it breaks.

A capture is stored with the width it was taken at, and is only offered for
commenting while that still matches what the width means. Change a width in
`DEVICES` and the pictures taken at the old one quietly re-shoot on next open,
rather than being stretched to fill a frame they were never drawn for.

They are taken **on demand and then kept**. Creating a review captures desktop
only, so creating one stays a single page load; the first time anyone opens
another width, that width is captured and stored. Switching back is instant
afterwards. That is why there is no width to pick when creating a review — the
reviewer chooses on the page, and the choice costs one capture.

An image is stored for every capture, framable site or not, because commenting
happens on the image either way. A review captured by an older version has a
height but no picture; it is re-captured the first time it is opened, which is
why an old review may pause on *Capturing…* once.

That is what keeps this from being unbounded work on a public link: the width
list is fixed at three and an unrecognised width is refused, so a review can
only ever cause **three** captures however many times anyone clicks.

**Pins belong to a width.** A pin is a position on a rendering, and the phone
layout is a different rendering — a desktop pin has no meaningful place on it.
So the page shows only the pins left at the width you are looking at, while the
list shows every comment, each tagged with the width it was left at.

Either way the page is laid out at its **full height** and scrolled by the review
page rather than inside the frame. That is what keeps a pin where it was put: a
comment is stored as a fraction across the width and a pixel offset down the
document, so it lands in the same place whatever size window the next person
opens it on.

Reviewers can reply to each other, tag comments with a label, and resolve them.
Resolving is open to guests on purpose — the person who raised a point is usually
the one who can say it has been dealt with.

#### The review bar

Everything the reviewer needs sits in one bar along the bottom, in three groups:

| Left | Centre | Right |
|---|---|---|
| logo · page title · status · comment count · width | **Browse ⟷ Comment** | **Share** · who you are |

- **Clicking a pin opens its thread on the pin**, as a popover — the comment is
  about that spot, and it reads best next to it. Reply and resolve are in there.
  Clicking the same pin again closes it.
- **The comment count opens and closes the list**, for scanning everything at
  once — including comments left at other widths, which have no pin on the page
  in front of you. The list **floats over** the page and starts **closed**: the
  page under review is the point of the screen, and a permanent column was
  taking a third of it even on a review with no comments yet.
- **Browse ⟷ Comment** is the switch you touch constantly, so it is centred on
  the window rather than laid out between the other two groups — a long review
  title would otherwise shift it sideways. Below about 1180px there is no room
  to reserve the middle, so it becomes an ordinary middle item; below 880px it
  drops to its own row.

  It swaps the surface, so pins are visible in Comment and gone in Browse. That
  is not a limitation to work around: a pin is a position on the capture, and
  the live frame scrolls itself — an offset we cannot read across origins — so
  there is no honest place to draw one.
- **The width** is named — Desktop / Tablet / Phone — rather than shown as a
  single device icon, because which width you are on decides which pins you can
  see, and an icon would hide it. A **+** on a width means nobody has opened it
  yet; opening it captures it once.
- **A capture is taken once and never re-taken.** A width that has no image yet
  gets one the moment somebody switches to it, and after that the image is
  fixed for the life of the review. There is deliberately no re-capture: it is
  the one piece of work on a share link that could be repeated forever, and
  every capture is a full headless page load through a limiter the rest of the
  app shares. A page that has changed since it was captured needs a new review.
- **Share** copies the link. Not a privilege — anyone reading the page already
  holds it — just quicker than the address bar.

### Managing a review

- **Copy link / Open** — hand it out, or check it yourself
- **Comments** — the whole thread, in the panel, with resolve and delete
- **Pause** — link keeps working, commenting stops
- **Close** — the review is finished, and stays readable
- **Delete** — the only way to kill a link. The review and every comment on it
  go with it; there is no way to cut off access and keep the feedback.

**Labels** at the bottom of the panel are the vocabulary reviewers tag with. Five
come as standard; add your own with any colour. Deleting a label leaves comments
already tagged with it alone.

### Comment alerts

If a webhook is configured under **🔔 Alerts**, each new comment can be posted to
it — Slack, Teams, Discord or Google Chat, the same hook the run alerts use.

There is a **Yes / No** switch for exactly that, in **both** of the places you
might look for it — **Visual feedback → Alert me about new comments**, and
**Alerts → Review comments**. They are the same setting, so changing it in one
shows in the other:

| | |
|---|---|
| **Yes** (default) | every new comment posts to the webhook |
| **No** | comments are collected silently — the count on **Visual feedback** is how you find them |

It is deliberately separate from the per-site **Alerts** column, because these are
different events: a run alert says a check failed, a comment alert says a person
wrote something. Turning comments off leaves run alerts working, and vice versa.

Worth knowing before you leave it on: an active review is chatty. A client going
through a page can easily leave a dozen notes in a few minutes, and each one is a
message. If that is too much for the channel, switch it to **No** and work from
the panel.

### A note on the share link

This is the one part of the app somebody without an account can reach, so it is
worth knowing exactly what the link is:

- The token is 192 random bits and is the entire credential. Anyone holding it
  can read and comment on that one review — nothing else. It reaches no site
  list, no run history, and no account.
- Unlike a password it is stored in plaintext, because the app has to be able
  to show you the link again. A leaked database row is therefore comment access
  to one page.
- Guessing is rate-limited, and posting is capped per address, so neither the
  token space nor the comments table can be walked.
- **Deleting the review is the only way to cut a link off.** There is no revoke:
  a link stays live for as long as the review exists, and killing it takes every
  comment on it too. **Pause** and **Close** do not help here — both leave the
  page readable to anyone holding the URL. Worth weighing when you decide who to
  send one to.
- Treat it like any unlisted URL: it is as private as the people you send it to.

### Known limits

- A pin cannot be anchored to a DOM element, only to a position on the page.
  Reading the DOM inside a cross-origin iframe is impossible without proxying
  the site, which this deliberately does not do. In practice this means a pin
  drifts if the page's layout changes above it.
- **A proxied page is not a perfect copy.** The document comes through us but
  everything it loads comes from the site, so its own scripts run against a
  different origin than they expect. Same-origin `fetch`/XHR is the usual
  casualty: the request goes to the real host and CORS blocks reading the
  reply, so a heavily JS-driven page may partly misbehave. Content and category
  pages are generally fine.
- **No cookies are forwarded**, so a proxied page is always the logged-out view.
  Anything behind a sign-in cannot be reviewed this way.
- `history.pushState` to a real-site path, followed by a reload, leaves the
  proxy.
- A site that allows framing is framed **directly**, with none of the above —
  `checkFramable()` decides, per capture, and direct is always preferred.
- Pins are placed on the capture, not on the live page, so they are not anchored
  to DOM elements. A capture is never re-taken, so the image a reviewer pins on
  stays as it was — but it also means a review of a page that has since changed
  is a review of the old page, and the only way to move on is a new review.
  Same-origin proxying does make DOM anchoring possible later.
- Only web pages. PDFs, images and video are not supported.

---

## Notes

- The crawl stays on the same domain as the site's URL.
- The dashboard and the compare view share one run engine, so the QA a compare
  reports is the same suite a scheduled run performs.
- A run's log streams into the Activity strip while it is in flight — no need to
  wait for the whole run to see what it is doing.
- Comparison results are cached in server memory for the Excel download, bounded
  to ~300 MB total. If you leave it a long while and the cache has rotated,
  click **Compare** again before downloading.
- Live pages legitimately differ from designs (real copy, real images, font
  fallbacks), so some pixel mismatch is always expected. The section comparison
  is the more actionable of the two.

---

## Testing the new features

A walkthrough for checking each addition by hand. Nothing here touches your real
`data.db` if you follow the first step.

### 0. Work on a copy first

```bash
cp data.db test.db
DB_FILE=./test.db PORT=3999 npm start
```

Open <http://localhost:3999>. Everything below assumes that server. Delete
`test.db`, `test.db-wal` and `test.db-shm` when you're finished.

Opening an existing database migrates it automatically: the new columns are added
with every optional check **off**, so all three of your sites keep behaving
exactly as they did until you switch something on.

### 1. Unit tests — 30 seconds

```bash
npm test
```

Expect **0 failing**. The pass count climbs as tests are added, so the failure
count is the signal — this is the fastest check that nothing fundamental broke.

### 2. Optional checks on one page — ~1 minute

Fastest end-to-end proof. On any site row set **Mode** to `Functionality Testing`
— no crawl, and it runs the 12 tests and nothing else —
then **▶ Run**.

Watch the Activity log. You should see, in order:

- `N accessibility issue(s) on <url>` (most real sites have some)
- `Certificate: … valid for another N day(s)` — or a red line if it's expiring
- `Checking 1 page(s) at 390px mobile width…`

Then open **Reports → What changed** and check the new tabs appear: **♿
Accessibility**, **🔍 SEO**, **🔒 Certificate**, **📈 Web Vitals**.
Each item should name something specific — a CSS selector, a tap-target size, a
metric value — not just a category.

A tab is absent when that category found nothing. That's correct, not a bug: a
site with good meta tags has no SEO tab.

### 3. The Excel report

**Reports → ⬇ Excel**. The workbook should now contain **Accessibility** and
**SEO** sheets, and the **Pages** sheet should have LCP and CLS columns
colour-coded green/amber/red. The Summary sheet gains the certificate verdict.

Only categories that ran get a sheet.

### 4. Certificate check against a known-bad host

Worth doing once, because it's the check you most want to be right:

```bash
node -e "import('./lib/tls.js').then(async m => {
  for (const h of ['https://example.com','https://expired.badssl.com','https://wrong.host.badssl.com']) {
    const r = await m.checkCertificate(h);
    console.log(h, '->', r.ok, r.daysLeft, r.detail);
  }})"
```

`expired.badssl.com` must report `false` with a negative day count, and
`wrong.host.badssl.com` must report `false` for a hostname mismatch even though
its certificate is still in date.

### 5. Alerts

You need somewhere for the message to land. To prove it without a real Slack,
run a throwaway receiver:

```bash
node -e "require('http').createServer((q,s)=>{let b='';q.on('data',c=>b+=c);
  q.on('end',()=>{console.log(b);s.writeHead(200);s.end('{}')})}).listen(4555)"
```

Then restart the app with `NOTIFY_WEBHOOK_URL=http://localhost:4555/hook` and
click **🔔 Alerts → Send a test alert**. The message should appear in the
receiver's output.

For a real channel, paste a Slack/Teams/Discord/Chat webhook into the Alerts panel
(it requires `https`) and use the same button.

To see a *real* alert: set a site's **Alerts** to `Every run` and run it. Then set
it to `On regression` and run twice in a row — the second run should stay silent,
because nothing new was introduced.

### 6. Trend charts

Trends need at least two completed versions, so run a site twice. Then click
**Trends** on its row:

- One chart per metric, each with its own y-axis — never two scales on one plot
- **Issues introduced vs fixed** as a diverging bar chart, new above the line and
  fixed below, with a legend
- Hover anywhere on a chart: a crosshair snaps to the nearest version and one
  tooltip lists every series at that point
- Tab to a chart and press ← / → : the same readout, from the keyboard
- **Show these figures as a table** reveals every number without hovering

A gap in a line means the check was off for that run, not that it scored zero.

### 7. Retry confirmation

Hard to force deliberately, but you can see the mechanism: point a site at a URL
that intermittently fails, or read the log line — a page that failed and then
succeeded is logged as `(confirmed on retry)`. 404s are not retried, by design.

### 8. Regression check

The most important one. Take a site that has never had an extra check switched
on — an existing site keeps its flags until its mode is changed, or patch them
off with `PATCH /api/sites/:id` — and run it. The run should produce exactly what
it always did: the same summary counts, the same
issue types, no accessibility/SEO/mobile/certificate entries anywhere. The only
additions are LCP and CLS, which are measured on every page because they cost
nothing — and only ever raise an issue in Google's *poor* band.

### 9. Visual feedback

Both presentation modes are worth seeing, and the difference is decided by the
target page's headers — so use two targets.

**Framing blocked (image mode).** Point a review at one of this app's own pages,
which send `X-Frame-Options: SAMEORIGIN`:

```
Visual feedback → URL: http://localhost:3999/login.html → Create review
```

The row should read *image — framing blocked*. Open the link **in a private
window** to prove it needs no session. Click the page, give a name, comment. The
pin should land exactly where you clicked, and the comment should appear in the
Visual feedback panel under **Comments**.

**Framable (live mode).** Serve something that blocks nothing:

```bash
node -e "require('http').createServer((q,s)=>{s.writeHead(200,
  {'Content-Type':'text/html'});s.end('<h1>Framable</h1>'+'<p>tall</p>'.repeat(400))
}).listen(4001)"
```

Review `http://localhost:4001/`. The row should read *live in a frame*, and the
review page should show **Comment / Browse** and a device switcher. Check that:

- the whole page scrolls in the review page, not inside the frame
- **Browse** lets you click links in the site; **Comment** places pins instead
- switching to **Phone** re-renders the site live, hides the pins, and says why
  commenting is off — then switching back puts every pin exactly where it was

**The guards.** Each of these should refuse:

```bash
# a made-up token
curl -s http://localhost:3999/api/review/rvw_00000000000000000000000000000000
# a URL that would be an XSS sink
curl -s -b cj.txt -X POST http://localhost:3999/api/reviews \
     -H 'Content-Type: application/json' -d '{"url":"javascript:alert(1)"}'
```

Then **Pause** a review and try to comment (409), and **Delete** it and reload
the link (404, indistinguishable from a token that never existed).
