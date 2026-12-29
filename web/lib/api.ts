// Talking to the Express API. Ported from public/assets/app.js and the copies
// that the dashboard and review pages kept of their own.
//
// Every path here is relative, so the browser sends the session cookie to the
// same origin that served the page — exactly as the hand-written pages did.
// There is deliberately no base-URL setting and no NEXT_PUBLIC_ variable: the
// API has always lived alongside the frontend, and inventing a configurable
// origin would break the cookie.

/** Thrown with the server's own error text, which is written to be shown. */
const messageFrom = (data: { error?: string }, status: number) => data.error || 'HTTP ' + status;

/**
 * A failed request, with the server's reply kept rather than reduced to its
 * message. Most callers only want the message and `errorText` still gives them
 * that — but a refusal can carry a fact the page has to act on rather than
 * report, and the review page's `needsVerification` is one: the right response
 * to it is to open a dialog, not to show the sentence.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly data: Record<string, unknown>;
  constructor(message: string, status: number, data: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

const isJson = (r: Response) => (r.headers.get('content-type') || '').includes('application/json');

/**
 * The message to show for something that was thrown. Everything here rejects
 * with an Error, so this is the message; anything else is stringified rather
 * than rendered as "undefined".
 */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * A JSON request body, with the content type that also satisfies the server's
 * CSRF guard — it refuses a state-changing request that is not declared JSON.
 */
const jsonInit = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body || {}),
});

/** Parse a reply, throwing the server's own error text when it failed. */
async function parsed<T>(r: Response): Promise<T> {
  const data = isJson(r) ? await r.json().catch(() => ({})) : {};
  if (!r.ok) {
    throw new ApiError(
      messageFrom(data as { error?: string }, r.status),
      r.status,
      data as Record<string, unknown>
    );
  }
  return data as T;
}

/**
 * POST/PATCH JSON and return the parsed reply.
 *
 * Used by the pages that have no session-expiry handling of their own — the
 * login and setup forms, and the live-run and compare pages. Unlike the others
 * it reads the body whatever content type came back, because these endpoints
 * answer in JSON or not at all.
 */
export async function sendJson<T = unknown>(
  url: string,
  body?: unknown,
  method: string = 'POST'
): Promise<T> {
  const r = await fetch(url, jsonInit(method, body));
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(messageFrom(data, r.status));
  return data as T;
}

/**
 * The dashboard's fetch. Identical to sendJson's error handling, except that an
 * expired or revoked session sends you back to the login page rather than
 * leaving a dashboard full of stale data on screen.
 */
export async function api<T = unknown>(url: string, opts?: RequestInit): Promise<T> {
  const r = await fetch(url, opts);
  if (r.status === 401) {
    location.replace('/login');
    throw new Error('Signed out');
  }
  return parsed<T>(r);
}

/** Shorthand for the JSON POST/PATCH the CSRF guard requires, via api(). */
export const send = <T = unknown>(url: string, method: string, body?: unknown): Promise<T> =>
  api<T>(url, jsonInit(method, body));

/**
 * The review page's fetch. No session to expire — the token in the path is the
 * whole credential — so a 401 is nothing special and there is nowhere to bounce.
 */
export async function call<T = unknown>(path: string, opts?: RequestInit): Promise<T> {
  return parsed<T>(await fetch(path, opts));
}

/**
 * `extra` is merged over the JSON init, for the callers that need to bound a
 * request — an AbortSignal, mainly — or to add a header, which the review page
 * does to say which verified reviewer is writing.
 *
 * Headers are merged rather than replaced. A spread alone would drop the content
 * type along with everything else the caller did not restate, and the server's
 * CSRF guard refuses a state-changing request that does not declare itself JSON
 * — so adding one header would have silently broken the request it was added to.
 */
export const post = <T = unknown>(
  path: string,
  payload?: unknown,
  extra?: RequestInit
): Promise<T> => {
  const base = jsonInit('POST', payload);
  return call<T>(path, {
    ...base,
    ...(extra || {}),
    headers: { ...(base.headers as Record<string, string>), ...(extra?.headers || {}) },
  });
};

/**
 * Save a response body as a file download, honouring the filename the server put
 * in Content-Disposition. Throws with the server's error message when the
 * request failed, so callers can report it in their own way.
 */
export async function downloadResponse(response: Response, fallbackName: string): Promise<void> {
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(messageFrom(data as { error?: string }, response.status));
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
