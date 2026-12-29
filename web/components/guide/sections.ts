// The guide's content: one entry per part of the app, each answering the same
// four questions in the same order — what it is for, how to work it, what you
// get out of it, and what to do when it goes wrong.
//
// Kept as data rather than JSX so the words can be edited without touching the
// layout, and so the page can drop the sections a viewer has no access to using
// the sidebar's own rules (see `navKey`).
//
// Two bits of inline markup, and only two: **bold** for a label you will see on
// screen, and `code` for something you type or a file name. GuidePage renders
// them; anything else is shown as written.
//
// When a feature changes, change its section here. The README carries the long
// version with the reasoning; this is the short "how do I" one.

export interface GuideShot {
  /** File name in web/public/guide-shots, without `.webp`. */
  src: string;
  /** Says what the picture shows; also its alt text. */
  caption: string;
  /** Shown at a smaller width — for a tall, thin picture such as the sidebar. */
  narrow?: boolean;
}

export interface GuideStepGroup {
  /** A sub-heading inside "How to work it", when one task has several parts. */
  heading?: string;
  steps: string[];
  /**
   * Pictures shown under these steps. They are taken from a demo install by
   * `npm run guide:screenshots`, so a `src` here must be one that script saves.
   */
  shots?: GuideShot[];
}

export interface GuideSection {
  /** The anchor: /guide#<id>. GuideLink points at these, so do not rename one lightly. */
  id: string;
  title: string;
  /**
   * The sidebar item this section belongs to, by its nav.ts key. The section is
   * shown only when that item would be — so a plain account without a grant for
   * Alerts does not read how to set up Alerts. Absent means everybody.
   */
  navKey?: string;
  /** One or two sentences: what this part of the app is for. */
  what: string;
  how: GuideStepGroup[];
  /** What comes out of it — reports, downloads, tasks, links. */
  get?: string[];
  /** What has to be in place first, and who can do it. */
  setup?: string[];
  /** Common problems, as the question someone would actually ask. */
  problems?: { q: string; a: string }[];
}

export interface GuideGroup {
  title: string;
  sections: GuideSection[];
}

export const GUIDE: GuideGroup[] = [
  {
    title: 'Start here',
    sections: [
      {
        id: 'getting-started',
        title: 'Getting started',
        what:
          'Site Tester checks websites for you. It finds broken pages, links and images, slow pages, JavaScript errors, SEO and accessibility problems, and checks that shop features like search, cart and checkout still work. It can also compare a built page against its Figma design, and collect comments from clients.',
        how: [
          {
            heading: 'The usual first day',
            steps: [
              'Open **Automated QA** in the sidebar and add a site with **+ Add site**.',
              'Press **▶ Run** on its row. The **Activity** strip at the top shows the run as it goes.',
              'When it finishes, open **Reports** on the row, then **What changed** on the new version, to see what it found.',
              'Fix what matters, run again, and the next version shows what you fixed and anything new.',
              'Download **⬇ Excel** when you need to send the results to someone.',
            ],
          },
          {
            heading: 'Finding your way around',
            steps: [
              'The sidebar is grouped by job: **Testing**, **Test cases**, **Results & sharing**, and **Administration** (super admins only).',
              'Hover any sidebar item to see what it does.',
              'Every page has a **How to use this** link at the top right. It opens the matching part of this guide in a new tab.',
              'You only see the parts of the app you have been given. If something in this guide is missing from your sidebar, ask a super admin to switch it on for you under **Users**.',
            ],
            shots: [{ src: 'sidebar', caption: 'The sidebar, grouped by job. Your account and the Guide are at the bottom.', narrow: true }],
          },
        ],
        problems: [
          {
            q: 'A part of the app described here is not in my sidebar.',
            a: 'Either it has been switched off for everyone under **Menu & access**, or your account has not been given it under **Users**. Both are super admin settings.',
          },
        ],
      },
    ],
  },
  {
    title: 'Testing',
    sections: [
      {
        id: 'automated-qa',
        title: 'Automated QA: adding and running sites',
        navKey: 'dashboard',
        what:
          'The list of every site you look after. Add a site once, then test it whenever you like or on a schedule, without typing its settings again. Each finished run becomes a numbered version of the site (v0.1, v0.2 …), so you can see exactly what changed between runs.',
        how: [
          {
            heading: 'Add a site',
            steps: [
              'Open **Automated QA**.',
              'In the form at the top, paste the site’s **URL**. A **name** is optional; it is what the reports and ClickUp tasks call the site.',
              'Pick a **Mode**, which decides how much the run checks (see the table below).',
              'For **Full Crawl** or **SEO Testing**, set **Max pages**, meaning how many pages to visit. 30 is a good start. Every page is a real browser visit, so bigger numbers take longer.',
              'For **Design Match** you can paste a **Figma link** to compare the page against its design.',
              'Choose a **Schedule** if you want it to run by itself, then press **+ Add site**.',
            ],
            shots: [{ src: 'add-site', caption: 'The Add site form at the top of Automated QA.' }],
          },
          {
            heading: 'Pick the right mode',
            steps: [
              '**Full Crawl**: visits up to Max pages and runs every check, including the shop tests, accessibility, SEO, the SSL certificate and external links. The most thorough, and the slowest.',
              '**Functionality Testing**: loads only the first page and runs the shop tests (menu, search, filters, add to cart, cart, checkout, payment, newsletter, contact, login, robots.txt and sitemap). Use it for a quick “does the shop still work?” check.',
              '**SEO Testing**: visits up to Max pages looking for search problems and broken links. Skips the shop tests and accessibility.',
              '**Design Match**: checks the one URL you gave (links, images, JS errors, timings, SEO, SSL) and, if a Figma link is set, compares it against the design. The comparison is added to that run’s Excel report.',
            ],
          },
          {
            heading: 'Run it',
            steps: [
              '**▶ Run** on a row tests that site now. **▶ Run all** queues every site that is not paused.',
              'Runs happen one at a time, so the timings stay fair. The **Activity** strip shows what is running, what is waiting, and a live log.',
              'You can change a row’s **Mode**, **Max pages**, **Schedule**, **Alerts** and **Figma link** right in the table. Changes apply from the next run.',
              '**Pause** keeps a site listed but leaves it out of schedules and Run all, and stops a run already in progress. **Resume** puts it back.',
              '**Compare** (Design Match sites) opens Manual QA with the Figma link and page already filled in.',
              '**Delete** removes the site and all of its history. This cannot be undone.',
            ],
            shots: [
              { src: 'sites-table', caption: 'Each site is a row, with its settings and buttons.' },
              { src: 'activity', caption: 'The Activity strip: what is running, what is queued, and the live log.' },
            ],
          },
          {
            heading: 'Schedules',
            steps: [
              '**Off**: manual runs only. **Hourly**: about once an hour. **Daily**: once a day, in the hour you pick. **Weekly**: once a week, on the day and hour you pick.',
              'Schedules only run while the server is running. If it was off at the scheduled time, the run happens when it next starts inside that hour. Missed runs are not saved up and run later.',
            ],
          },
        ],
        get: [
          'A new version of the site after every finished run, with its number of issues, how many were fixed, and how many are new.',
          'The row buttons **Reports**, **Trends** and **Tests** open more detail underneath the row. See the sections below.',
        ],
        problems: [
          {
            q: 'A run failed. Did I lose a version?',
            a: 'No. Only finished runs get a version number, and a failed run is never used as the comparison for the next one. Just run it again.',
          },
          {
            q: 'A shop test says SKIP.',
            a: 'The test did not apply to this site, for example a site with no newsletter form. SKIP is not a failure.',
          },
          {
            q: 'The payment test did not check the payment page.',
            a: 'It never types card details or places an order. If the checkout only shows payment after the address step, it reports SKIP. Point **Manual QA** at the payment page, or add a manual checklist item for a real test order.',
          },
        ],
      },
      {
        id: 'reports',
        title: 'Reports: what a run found',
        navKey: 'dashboard',
        what:
          'Every version of a site, with what it found, what it fixed, and a downloadable report you can send to a client.',
        how: [
          {
            heading: 'Open a version',
            steps: [
              'Press **Reports** on a site row. The run history opens underneath, newest version first.',
              'Each version shows its issue count, plus how many were **Fixed** and how many are **New** compared with the version before it.',
            ],
            shots: [{ src: 'reports', caption: 'Reports open under the row, one line per version.' }],
          },
          {
            heading: 'What changed',
            steps: [
              'Press **What changed** on a version. It lists the issues that version introduced, the ones it fixed, and the ones still open.',
              'Use the tabs to narrow it down: **Functionality**, **Failed pages**, **Slow pages**, **JS errors**, **Site audit**, **Accessibility**, **Web Vitals**, **Certificate** and **Fixed**.',
              'Click **Show me where & how to fix it** on any issue. It shows where to look, the steps the tester took, every finding in full, the HTML involved, and a screenshot with the problem ringed in red.',
              'Click a screenshot to see it full size.',
            ],
            shots: [
              { src: 'what-changed', caption: 'What changed, with a tab per kind of problem.' },
              { src: 'evidence', caption: 'Show me where & how to fix it, opened on one issue.' },
            ],
          },
          {
            heading: 'Test results and Checklist',
            steps: [
              '**Test results** lists every shop test and your own automatic checks for that version, with PASS, FAIL or SKIP.',
              '**Checklist** is where you mark your manual test cases **Pass**, **Fail** or **Skip** for that version, with an optional note. See Test cases below.',
            ],
            shots: [
              { src: 'test-results', caption: 'Test results for one version.' },
              { src: 'checklist', caption: 'The Checklist, where manual test cases are marked Pass, Fail or Skip.' },
            ],
          },
          {
            heading: 'Share the results',
            steps: [
              '**⬇ Excel** downloads a workbook for that version. The file name includes the site, the date and the version.',
              '**📊 Google Sheet** (if Google Sheets is set up and switched on for you) writes the same report to Google Drive and gives you a link.',
            ],
          },
        ],
        get: [
          'The Excel workbook contains a **Summary**, **Issues** (with screenshots), **Pages**, **Slow Pages** and **Functionality** sheet. It also has **Accessibility**, **SEO**, **External Links** and **Manual Test Cases** sheets when those checks ran, and the design comparison sheets for a Design Match run with a Figma link.',
          'A sheet only appears when its check ran, so an empty sheet never pretends a check passed.',
        ],
        problems: [
          {
            q: 'Moving a site to another mode made issues look fixed or new.',
            a: 'It will not. A check is only compared when both versions actually ran it. Anything else is shown as still open.',
          },
          {
            q: 'A fixed issue has no “Show me where” button.',
            a: 'That is expected. It came from the previous version, and there is nothing left on the page to show.',
          },
        ],
      },
      {
        id: 'seo-audit',
        title: 'Site audit (SEO) and Send to ClickUp',
        navKey: 'dashboard',
        what:
          'A closer look at the search and link problems a run found, laid out like an SEO audit tool. From here you can send any problem to ClickUp as a task.',
        how: [
          {
            heading: 'Open the audit',
            steps: [
              'Open **Reports** on a site row, then **What changed** on a version, then the **🔍 Site audit** tab.',
              'Only runs that checked SEO have it: **Full Crawl**, **SEO Testing** and **Design Match**.',
            ],
          },
          {
            heading: 'Find the problems worth fixing',
            steps: [
              '**Overview** shows the totals: **Critical** (broken, fix these first), **Warnings** (wrong, but the page still works) and **Notices** (worth knowing, rarely urgent), and how they changed over recent versions.',
              '**Issues** lists every failing check. Search, filter by severity or area, and sort by severity, number of pages, or what is new.',
              'Click a check to see every page it affects. Click a page to see all the problems on that one page. Each check has a **How to fix** note.',
              'Each page is marked **New**, **Still open** or **Fixed**.',
              '**Export SEO issues** (top right) downloads a CSV file with one row for every page each problem was found on: the problem, its severity, the page link, the details, and how to fix it. It always includes every problem, even if you have filtered the list.',
            ],
            shots: [{ src: 'seo-overview', caption: 'The Overview tab of the site audit.' }],
          },
          {
            heading: 'Crawled Pages',
            steps: [
              '**Crawled Pages** lists every page the run visited, clean or not, worst first. Use it to confirm a page was actually checked.',
              '**Reaudit** on a page checks just that page again, now. It shows the old count beside the new one (for example 3 → 1) so you can confirm a fix. It does not change the saved version, so a report you already sent still matches.',
            ],
            shots: [{ src: 'crawled-pages', caption: 'Crawled Pages, worst first, with Reaudit on each row.' }],
          },
          {
            heading: 'Send a problem to ClickUp',
            steps: [
              'In **Issues**, press **Send to ClickUp** on the check you want fixed.',
              'One task is made per check, not per page. “154 images have no alt text” is one job, so it is one task.',
              'The task is titled with the site name and the problem. Every affected page is listed in a spreadsheet attached to the task.',
              'The button then changes to **✓ Sent**. Click it to open the task in ClickUp. It also tells everyone else the problem has already been raised.',
              'To send it again (for example if the task was deleted in ClickUp), hover the row and click the small **×** next to Sent. This only makes the app forget the task. It never deletes anything in ClickUp, and if the task still exists it asks you first.',
            ],
            shots: [{ src: 'seo-issues', caption: 'The Issues tab. Send to ClickUp is at the end of each row.' }],
          },
        ],
        get: ['A ClickUp task with a spreadsheet of every affected page, in the list chosen under Settings.'],
        setup: [
          'A super admin must add a ClickUp token and choose a list under **Administration → Settings → ClickUp**. Until then, the button reads **ClickUp not set up**.',
        ],
        problems: [
          {
            q: 'Why doesn’t it send every problem automatically?',
            a: 'On purpose. A run finds dozens of problems, and sending them all every week would bury the list in duplicates. You send the ones you have decided to act on.',
          },
          {
            q: 'Sending failed with an error under the button.',
            a: 'The message says which part is wrong: the token, the list, or ClickUp itself. A super admin can fix the token or list under Settings.',
          },
          {
            q: 'It says the task was made but the spreadsheet was not attached.',
            a: 'The task exists and is usable. Its description says where the page list should be. You can download the same data with **⬇ Excel**.',
          },
        ],
      },
      {
        id: 'trends',
        title: 'Trends',
        navKey: 'trends',
        what: 'Charts of one site over its recent versions, so you can see whether things are getting better or worse.',
        how: [
          {
            steps: [
              'Press **Trends** on a site row.',
              'Each measure has its own chart: issue counts, load time, and new against fixed (new above the line, fixed below).',
              'A gap in a line means that check did not run for that version, not that it scored zero.',
              'Press **Show these figures as a table** for the exact numbers.',
            ],
            shots: [{ src: 'trends', caption: 'Trends for one site: a chart per measure.' }],
          },
        ],
      },
      {
        id: 'manual-qa',
        title: 'Manual QA: Figma against the built page',
        navKey: 'compare',
        what:
          'Put a Figma design beside the live page and check how closely they match. It also runs the single-page QA checks on the page at the same time.',
        how: [
          {
            heading: 'Run a comparison',
            steps: [
              'Open **Manual QA**.',
              'Paste a **Figma share link**. It must point at one frame, so the link needs a `node-id` in it. In Figma, right-click the frame → **Copy link to selection**.',
              'Paste the **Page URL** and press **Compare**.',
              'The page opens at the frame’s own width, because that is the width the design is for.',
            ],
            shots: [{ src: 'manual-qa', caption: 'The two boxes, with the Figma token’s state underneath.' }],
          },
          {
            heading: 'Read the result',
            steps: [
              'The design is on the left and the page on the right. Drag the divider to resize them, and zoom to look closer.',
              'The page shows live when the site allows it, or as a screenshot when it does not. **Auto** picks for you, and you can force either one.',
              '**Show diff** paints the pixels that differ in red. On a long page the headline number covers the top of the page only, because lower down the page naturally drifts away from the design.',
              'The section comparison pairs each section of the page with the design by its text, then reports differences in font, size, weight, line height, colour and position. Red boxes mark exactly what is wrong. Sections outlined in grey were not compared.',
              'Use comment mode to leave notes pinned on the page.',
            ],
          },
          {
            heading: 'Share it',
            steps: ['**⬇ Download Excel report** gives the QA sheets plus **Visual Comparison** and **Sections** sheets, with screenshots.'],
          },
        ],
        get: ['An Excel report with the design, the page, the pixel diff, a row per section, and the page’s QA issues.'],
        setup: [
          'The Figma file must be shared as **Anyone with the link → can view**.',
          'The pixel diff and section comparison need a Figma token, which a super admin adds under **Administration → Settings**. The token’s state is shown under the two boxes. The side-by-side view works without it.',
        ],
        problems: [
          {
            q: 'The token shows “not set” or “Figma rejected it”.',
            a: 'Ask a super admin to paste a fresh token under Settings. Figma tokens can expire in as little as 30 days.',
          },
          {
            q: 'The download says the result has expired.',
            a: 'Results are kept in memory for a while only. Press **Compare** again, then download.',
          },
          {
            q: 'The pixel diff percentage looks high, but the page looks right.',
            a: 'Real pages always differ a little from designs (real copy, real images, fonts). The section comparison is the more useful of the two.',
          },
        ],
      },
    ],
  },
  {
    title: 'Test cases',
    sections: [
      {
        id: 'test-cases',
        title: 'Your own test cases and the Test library',
        navKey: 'library',
        what:
          'Add checks that only matter for one site, such as its phone number or a campaign page, and keep reusable ones in a shared library.',
        how: [
          {
            heading: 'Add a test case to a site',
            steps: [
              'Press **Tests** on the site’s row.',
              'Choose **⚙ Automatic check** for something the tester can check by itself: a page (every page, or one path like `/summer-sale`) **must contain** or **must NOT contain** some text. Examples: every page must contain `0800 123 4567`, or must NOT contain `Lorem ipsum`.',
              'Choose **✍ Manual checklist item** for something a person has to do, such as placing a real order or checking an email arrives. Give it steps and an expected result.',
              'Automatic checks run on every version and appear under **Test results**. A failing one counts as an issue.',
              'Manual items are marked **Pass / Fail / Skip** under **Checklist** on each version, and go into the Excel report.',
            ],
            shots: [{ src: 'site-tests', caption: 'A site’s own test cases, opened with Tests on its row.' }],
          },
          {
            heading: 'Share test cases between sites',
            steps: [
              'Open **Test library** in the sidebar and add a test case there.',
              'Press **Apply to sites…** to copy it onto the sites that need it.',
              'Or press **Save to library** on any site’s test case to turn it into a template.',
              'Copies are independent: editing one never changes the others or past results.',
            ],
            shots: [{ src: 'library', caption: 'The Test library.' }],
          },
        ],
        problems: [
          {
            q: 'The Tests button has gone from my site rows.',
            a: 'It comes and goes with **Test library**. If that is switched off or not given to you, the Tests and Checklist buttons are hidden too. Past results are kept.',
          },
        ],
      },
      {
        id: 'all-tests',
        title: 'All test cases',
        navKey: 'allTests',
        what: 'A read-only list of every check this tool performs: the built-in ones and everyone’s own additions.',
        how: [{ steps: ['Open **All test cases** in the sidebar to see what is checked and on which sites. Nothing can be changed here.'], shots: [{ src: 'all-tests', caption: 'All test cases: the full catalogue of checks.' }] }],
      },
    ],
  },
  {
    title: 'Results & sharing',
    sections: [
      {
        id: 'visual-feedback',
        title: 'Visual feedback: client comments on a page',
        navKey: 'reviews',
        what:
          'Send a client a link to a page. They click anywhere on it and write what needs to change, with no account needed. Their comments come back here.',
        how: [
          {
            heading: 'Create a review (your side)',
            steps: [
              'Open **Visual feedback**.',
              'Paste the page URL, add a title if you like, and press **+ Create review**.',
              'Copy the link and send it to whoever is signing off.',
              'New comments appear here, and the sidebar item shows a count so nothing is missed.',
              'On each review’s row: **🔗 Copy link**, **Open** to check it yourself, **Comments** to read and resolve the thread, and **⬇ Export** to download every comment as a spreadsheet.',
              '**Delete** is the only way to stop a link working, and it deletes every comment with it. Save an Export first if you want to keep them.',
              'Add your own **Labels** at the bottom of the panel for reviewers to tag comments with.',
            ],
            shots: [{ src: 'reviews', caption: 'The Visual feedback panel, with one review and its comments.' }],
          },
          {
            heading: 'What your client does',
            steps: [
              'They open the link and type their name and email once.',
              'In **Comment** mode they click the spot on the page and write their note. They can attach files, @mention people, add labels, and reply to each other.',
              '**Browse** mode shows the live site so they can click around. Pins only show in Comment mode.',
              'They can switch between **Desktop**, **Tablet** and **Phone**. Pins belong to the width they were left at. A **+** on a width means nobody has opened it yet, and opening it takes a picture of the page once.',
              'The comment count at the bottom opens the list of every comment.',
            ],
            shots: [{ src: 'review-guest', caption: 'What the client sees: the page with numbered pins, and the bar along the bottom.' }],
          },
        ],
        setup: [
          '**Confirm reviewers’ email addresses** (under the review table) emails a six-digit code before a reviewer’s first comment. It needs a mail server under Settings.',
          '**Alert me about new comments** posts each comment to your Alerts webhook. It is the same setting as **Review comments** on the Alerts page.',
        ],
        problems: [
          {
            q: 'The page has changed since I created the review.',
            a: 'The picture of each width is taken once and kept, so comments stay where they were placed. Create a new review for the new page.',
          },
          {
            q: 'The page shows “Proxied”.',
            a: 'The site does not allow framing, so the app loads it through itself. Most pages work. Heavily scripted pages may partly misbehave, and pages behind a login cannot be reviewed.',
          },
        ],
      },
      {
        id: 'alerts',
        title: 'Alerts',
        navKey: 'alerts',
        what: 'Post a message to Slack, Teams, Discord or Google Chat when a run finds something new, or when a client comments.',
        how: [
          {
            steps: [
              'In your chat tool, create an incoming webhook for the channel and copy its URL.',
              'Open **Alerts**, paste the URL, and save.',
              'Press **Send a test alert** and check the message arrives.',
              'On **Automated QA**, set the **Alerts** column for each site: **Off**, **On regression** (only when something new breaks, or the run fails) or **Every run** (including all clear). On regression is the useful default.',
              'Use the **Review comments** switch to choose whether client comments are posted too.',
            ],
            shots: [{ src: 'alerts', caption: 'The Alerts panel: the webhook, the test button, and the Review comments switch.' }],
          },
        ],
        problems: [
          {
            q: 'The URL field is locked.',
            a: 'It has been set on the server with `NOTIFY_WEBHOOK_URL`. Change it there.',
          },
          {
            q: 'An alert did not arrive.',
            a: 'The run is always saved first, so no results are lost. The failure is noted in the run log. Press Send a test alert to check the webhook.',
          },
        ],
      },
      {
        id: 'google-sheets',
        title: 'Google Sheets',
        navKey: 'sheets',
        what: 'Write a version’s report to a Google Sheet, which colleagues can open and work in, instead of downloading Excel.',
        how: [
          {
            heading: 'Simplest setup: write into your own sheet',
            steps: [
              'Create a spreadsheet in Google Sheets.',
              'Share it as **Editor** with the service account’s email address, shown in the **Google Sheets** panel.',
              'Paste the spreadsheet’s link into that site’s field in the panel.',
              'Each version you export is added as a new tab (`v0.1 — 26 Aug`, `v0.2 — 27 Aug` …), and the link never changes.',
            ],
            shots: [{ src: 'sheets', caption: 'The Google Sheets panel.' }],
          },
          {
            heading: 'Export a version',
            steps: ['Open **Reports** on a site row and press **📊 Google Sheet** on the version.'],
          },
          {
            heading: 'Folder per site and month (optional)',
            steps: [
              'Set a **Drive folder** in the panel and add the colleagues to **share with**. Reports are then filed as site → month → version.',
              'This needs a Shared Drive, or “create as this person” set up by a Google admin, because service accounts cannot own files. The panel explains both.',
            ],
          },
        ],
        setup: [
          'The server needs a Google service account key (`google-key.json`) with the Sheets and Drive APIs switched on. This is a one-off job for whoever runs the server. The steps are in the README and in the panel.',
          'Running `npm run check-google` tests every step and names the one to fix.',
        ],
        problems: [
          {
            q: '“The user’s Drive storage quota has been exceeded.”',
            a: 'This means the service account tried to own a file, which Google no longer allows. Use the “write into your own sheet” setup above, or a Shared Drive.',
          },
        ],
      },
    ],
  },
  {
    title: 'Administration',
    sections: [
      {
        id: 'users',
        title: 'Users',
        navKey: 'users',
        what: 'Who can sign in, what each person may open, and their sign-in history. Super admins only.',
        how: [
          {
            steps: [
              'Open **Users** and add a person with a username, email address, password and role. People sign in with their email.',
              'Choose which areas each person gets (Manual QA, Alerts, Google Sheets and so on). A plain user always has Automated QA.',
              'Open a person’s row to edit them. **Disable account** signs them out straight away and stops them signing in. You cannot disable yourself, and there must always be one active super admin.',
              'Setting someone’s password from their row is for when they cannot use the email reset. It signs them out everywhere.',
            ],
            shots: [{ src: 'users', caption: 'The Users panel.' }],
          },
        ],
      },
      {
        id: 'menu-access',
        title: 'Menu & access',
        navKey: 'menu',
        what: 'Switch parts of the app off for everyone, without deleting anything.',
        how: [
          {
            steps: [
              'Open **Menu & access** and flip the switch next to an area.',
              'A switched-off area disappears from everyone’s menu, including yours, and the server refuses it too. Switching it back on restores everything as it was.',
              'Some switches also remove buttons inside pages: **Trends** removes the Trends button on site rows, and **Test library** removes the Tests and Checklist buttons.',
              'Automated QA, Users, Menu & access and Settings cannot be switched off, because they are the way back in.',
            ],
            shots: [{ src: 'menu-access', caption: 'Menu & access: one switch per area.' }],
          },
        ],
      },
      {
        id: 'settings',
        title: 'Settings: mail, Figma and ClickUp',
        navKey: 'settings',
        what:
          'The three connections the whole app shares: the mail server for password resets, the Figma token for Manual QA, and ClickUp for Send to ClickUp. Super admins only.',
        how: [
          {
            heading: 'Mail server',
            steps: [
              'Pick a preset (Gmail/Google Workspace, Microsoft 365, SendGrid or Mailgun) to fill in the server and port.',
              'Enter the email (the full mailbox address, not just the part before @), the password and the from-address, then save.',
              'Press **Send a test email to myself**. If it fails, the error is the mail server’s own message.',
            ],
            shots: [{ src: 'settings-mail', caption: 'The mail server card in Settings.' }],
          },
          {
            heading: 'Figma token',
            steps: [
              'In Figma: **Settings → Security → Personal access tokens**, and create one with **File content → Read-only**.',
              'Paste it into **Figma token** and save. It works straight away. The field clears after saving, and the label shows whether the token is saved, rejected, or not set.',
            ],
          },
          {
            heading: 'ClickUp',
            steps: [
              'In ClickUp: your avatar → **Settings** → **ClickUp API** (under Integrations & ClickApps, not Apps) → **Generate**. The token starts `pk_`.',
              'Paste it into the ClickUp token field and save.',
              'Choose the list tasks should go into with the list picker. Or paste a list link: right-click the list in ClickUp’s sidebar → **Copy link**.',
              'Every site sends to this one list, and each task is titled with its site.',
            ],
            shots: [{ src: 'settings-clickup', caption: 'The ClickUp card: the token, and the list tasks go into.' }],
          },
        ],
        problems: [
          {
            q: 'A field is locked and will not save.',
            a: 'It is set on the server in `.env` (for example `SMTP_HOST`, `FIGMA_TOKEN`, `CLICKUP_TOKEN` or `CLICKUP_LIST_ID`). Change it there.',
          },
          {
            q: 'Gmail says 535 BadCredentials.',
            a: 'Use the full email address as the login, and an app password rather than your normal password.',
          },
        ],
      },
    ],
  },
  {
    title: 'Your account',
    sections: [
      {
        id: 'account',
        title: 'Password and signing in',
        what: 'Change your own password, or get back in if you have forgotten it.',
        how: [
          {
            steps: [
              'To change it, press the lock icon at the bottom of the sidebar. You will need your current password. Your other devices are signed out.',
              'Forgotten it? On the sign-in page press **Forgot your password?** and enter your email. The link works once, for one hour.',
              'Sessions end after 12 hours without use.',
            ],
            shots: [{ src: 'login', caption: 'The sign-in page, with Forgot your password? under the button.' }],
          },
        ],
        problems: [
          {
            q: 'The reset email never arrived.',
            a: 'The mail server may not be set up. Ask a super admin to set a new password for you from your row under Users.',
          },
          {
            q: 'The sign-in page says “Failed to fetch”.',
            a: 'That is not your password. The browser could not reach the server, so check it is running.',
          },
        ],
      },
    ],
  },
];
