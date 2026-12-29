// Helpers shared by every page. Loaded as a classic script, so these become
// globals — each page uses them directly rather than redeclaring its own.

const $ = (id) => document.getElementById(id);

// Everything rendered with string concatenation goes through this. Much of it is
// text read off the *tested* site (URLs, page titles, console errors), so it
// cannot be treated as trusted markup.
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------------- Test evidence accordion ----------------
   A failing row's one-line detail says *that* something broke. This is the
   *where and why*: the steps the tester took, every individual thing it found
   wrong, the markup it was looking at, what the page put on the wire, and a
   screenshot with the offending element ringed in red.

   Built by lib/evidence.js and rendered identically on the live run page and in
   the dashboard's history, so a failure reads the same wherever you meet it.
   Everything here came off the *tested* site, so every value is escaped. */

// A URL read off the tested site, rendered as a clickable link only when it is
// one we are willing to put in an href. Anything else — a javascript: or data:
// URL in a menu's markup — is shown as plain text instead.
function evidenceLink(url, cls) {
  const safe = /^https?:\/\//i.test(String(url || ''));
  return safe
    ? '<a class="' + cls + '" href="' + esc(url) + '" target="_blank" rel="noreferrer noopener">' + esc(url) + '</a>'
    : '<span class="' + cls + '">' + esc(url) + '</span>';
}

// <details> is deliberate: it is open/closed state without any script, it
// survives a re-render, and it prints and searches like normal text.
// `status` only changes the wording: on a test that passed, the findings are
// things it tried on the way to a working answer, not defects.
function evidenceHtml(ev, shotSrc, status) {
  if (!ev) return '';
  const shot = shotSrc || ev.shot || null;
  const passed = status === 'pass';
  const sections = [];

  if (ev.fix) {
    sections.push('<p class="evd-fix"><b>Where to look:</b> ' + esc(ev.fix) + '</p>');
  }

  if (ev.url) {
    sections.push('<p class="evd-url">On ' + evidenceLink(ev.url, 'evd-on') + '</p>');
  }

  if (ev.steps && ev.steps.length) {
    sections.push('<h4>What the tester did</h4><ol class="evd-steps">' +
      ev.steps.map((s) => {
        const mark = s.ok === true ? 'ok' : s.ok === false ? 'bad' : 'info';
        return '<li class="' + mark + '"><span class="evd-act">' + esc(s.action) + '</span>' +
          (s.result ? '<span class="evd-res">' + esc(s.result) + '</span>' : '') + '</li>';
      }).join('') + '</ol>');
  }

  if (ev.findings && ev.findings.length) {
    // The builder can name this section — findings are not always defects. See
    // Trace.findingsAs() in lib/evidence.js.
    const heading = ev.findingsLabel
      ? ev.findingsLabel + ' (' + ev.findings.length + ')'
      : passed
        ? 'What it tried along the way (' + ev.findings.length + ')'
        : 'What was wrong (' + ev.findings.length + ')';
    sections.push('<h4>' + esc(heading) + '</h4><table class="evd-find"><tbody>' +
      ev.findings.map((f) =>
        '<tr>' +
        '<td class="evd-st">' + esc(f.status || '') + '</td>' +
        '<td>' + (f.label ? '<b>' + esc(f.label) + '</b>' : '') +
          (f.where ? '<span class="evd-where">' + esc(f.where) + '</span>' : '') +
          (f.detail ? '<span class="evd-res">' + esc(f.detail) + '</span>' : '') +
          (f.url ? evidenceLink(f.url, 'evd-link') : '') +
        '</td></tr>').join('') + '</tbody></table>');
  }

  if (ev.html && ev.html.length) {
    sections.push('<h4>The markup it was looking at</h4>' +
      ev.html.map((h) =>
        '<figure class="evd-code"><figcaption>' + esc(h.label) +
          (h.path ? ' — <code>' + esc(h.path) + '</code>' : '') +
        '</figcaption><pre><code>' + esc(h.code) + '</code></pre></figure>').join(''));
  }

  if (ev.network && ev.network.length) {
    sections.push('<h4>What the page sent</h4><table class="evd-find"><tbody>' +
      ev.network.map((r) =>
        '<tr><td class="evd-st">' + esc(r.status) + '</td><td>' +
          '<b>' + esc(r.method) + '</b> <span class="evd-res">' + esc(r.url) + '</span>' +
          (r.body ? '<pre class="evd-body"><code>' + esc(r.body) + '</code></pre>' : '') +
        '</td></tr>').join('') + '</tbody></table>');
  }

  if (shot) {
    // Lazy, and inside a closed <details> — so nothing is fetched until the
    // accordion is actually opened. That matters for the pinpointed shot, which
    // re-opens the page in a real browser and takes a few seconds.
    //
    // Shown as a thumbnail: a dozen full-width screenshots turn the issue list
    // into a scroll. A real <a href> around it rather than a click handler
    // alone, so middle-click and "open in new tab" behave, and the full image
    // is still reachable if the lightbox script never runs.
    const live = !!ev.pinpoint;
    const alt = live
      ? 'The page with the element this issue is about outlined in red'
      : 'The page as the tester saw it, with the element it was working on outlined in red';
    sections.push(
      '<h4>' + (live ? 'Where it is on the page' : 'What the tester saw') + '</h4>' +
      '<a class="evd-shotlink" href="' + esc(shot) + '" target="_blank" rel="noreferrer noopener"' +
        ' title="Click to see it full size">' +
        '<img class="evd-shot" loading="lazy" src="' + esc(shot) + '" alt="' + alt + '" />' +
      '</a>' +
      '<p class="evd-caption">Click to enlarge. ' + (live
        ? 'Captured just now, so it shows the page as it is today rather than during the run. ' +
          'The element is ringed in red where it can be shown — one inside a closed panel or parked off-screen ' +
          'has no place on the page to mark, and the markup above identifies it instead.'
        : 'Captured during the run.') + '</p>'
    );
  }

  if (!sections.length) return '';
  return '<details class="evd' + (passed ? ' evd-pass' : '') + '"><summary>' +
    (passed ? 'Show me what it checked' : 'Show me where &amp; how to fix it') + '</summary>' +
    '<div class="evd-body-wrap">' + sections.join('') + '</div></details>';
}

// The evidence for one row, wherever it came from.
//
// A live run carries its screenshot inline as a data URI. A stored run fetches
// it from the run's own endpoint: `shotKind` says which one, because a
// functionality test's shot is indexed against the test list and a page-level
// finding's against the crawled page list. Defaults to the test endpoint, which
// is what the /tests view passes.
function testEvidenceHtml(item, runId, status) {
  if (!item || !item.evidence) return '';
  const ev = item.evidence;
  let src = null;
  if (runId != null && ev.pinpoint) {
    // A page-level issue that names an element: re-opened live and ringed, so
    // you see the thing itself rather than the page it sits on.
    src = '/api/runs/' + encodeURIComponent(runId) + '/issues/shot?key=' + encodeURIComponent(item.key);
  } else if (ev.hasShot && runId != null && item.slot != null && item.slot >= 0) {
    const kind = item.shotKind || 'tests';
    src = '/api/runs/' + encodeURIComponent(runId) + '/' + kind + '/' + encodeURIComponent(item.slot) + '/shot';
  }
  return evidenceHtml(ev, src, status !== undefined ? status : item.status);
}

/* ---------------- Evidence screenshot lightbox ----------------
   The thumbnail is 300px so a long issue list stays readable; the full image
   opens over the page rather than in a new tab, so you keep your place in the
   dashboard and the tab you were reading.

   Attached once at the document level, because the issue list is re-rendered
   from strings on a timer — a listener bound to each image would be lost on
   every re-render. */

let lightbox = null;

function closeLightbox() {
  if (!lightbox) return;
  lightbox.remove();
  lightbox = null;
  document.body.style.removeProperty('overflow');
}

function openLightbox(src, alt) {
  closeLightbox();
  lightbox = document.createElement('div');
  lightbox.className = 'evd-lightbox';
  // A dialog rather than a bare div, so assistive tech announces it as one.
  lightbox.setAttribute('role', 'dialog');
  lightbox.setAttribute('aria-modal', 'true');
  lightbox.setAttribute('aria-label', alt || 'Screenshot, full size');
  // The image and its close button share a wrapper sized to the image, so the
  // ✕ sits on the picture's own corner. Anchored to the viewport instead it
  // ends up stranded in empty space, reading as part of the page behind.
  lightbox.innerHTML =
    '<div class="evd-lightbox-inner">' +
      '<img src="' + esc(src) + '" alt="' + esc(alt || '') + '" />' +
      '<button type="button" class="evd-lightbox-close" aria-label="Close">✕</button>' +
    '</div>';
  document.body.appendChild(lightbox);
  // Stop the page behind scrolling while the overlay is up.
  document.body.style.setProperty('overflow', 'hidden');
  lightbox.querySelector('.evd-lightbox-close').focus();
}

document.addEventListener('click', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;

  // Anywhere except the picture itself closes it: the backdrop, the wrapper's
  // edge, or the ✕.
  if (lightbox && (target === lightbox || target.closest('.evd-lightbox-close') ||
      target.classList.contains('evd-lightbox-inner'))) {
    closeLightbox();
    return;
  }

  const link = target.closest('a.evd-shotlink');
  if (!link) return;
  // Ctrl/Cmd/middle-click and shift-click keep their normal meaning — the
  // href is real, so the browser can open it however the reader asked.
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  e.preventDefault();
  const img = link.querySelector('img');
  openLightbox(link.getAttribute('href'), img ? img.getAttribute('alt') : '');
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeLightbox();
});

// POST/PATCH JSON and return the parsed reply. Throws with the server's own
// error message, which is written for the person reading it.
// The JSON content type is also what satisfies the server's CSRF guard.
async function sendJson(url, body, method = 'POST') {
  const r = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'HTTP ' + r.status);
  return data;
}

// Save a response body as a file download, honouring the filename the server
// put in Content-Disposition. Throws with the server's error message when the
// request failed, so callers can report it in their own way.
async function downloadResponse(response, fallbackName) {
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'HTTP ' + response.status);
  }
  const match = (response.headers.get('Content-Disposition') || '').match(/filename="(.+?)"/);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await response.blob());
  a.download = match ? match[1] : fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(a.href);
}
