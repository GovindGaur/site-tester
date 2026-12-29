'use client';

// Images attached to a review comment, on the guest page: choosing them, and
// showing the ones already there.
//
// The picker's checks are the same numbers the server enforces in
// lib/attachments.js, and they are here for one reason only — so a reviewer
// learns their 20MB photo is too big before they wait for it to upload, rather
// than after. Nothing here is a security control. The server re-checks every
// one of these and does not care what this file decided.
//
// Tailwind on a hand-written-CSS page, same as PinPreview: review.css is
// unlayered but only styles `html`, `body` and `main` as bare elements, so a
// component that carries none of its class names is out of its reach.

import { Icon } from '@/components/shell/Icons';
import { useLightbox } from '@/components/Lightbox';
import type { ReviewFile, ReviewUploadLimits } from '@/types';

/** Where one attached image is served from. */
export const fileUrl = (api: string, id: number) => `${api}/file/${id}`;

/** An image chosen in the browser but not sent yet. */
export interface PendingFile {
  /** Local identity for React and for removal. Not the server's id — it has none yet. */
  key: string;
  name: string;
  /** Data URL: both what is shown as the preview and what is posted. */
  dataUrl: string;
  size: number;
}

const readable = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`;

/**
 * Turn what the file input handed us into previews, refusing anything the
 * server is going to refuse anyway.
 *
 * Returns the error as a value rather than throwing: picking four files when
 * three are allowed is an ordinary thing to do, and the composer wants to say
 * so in its own line of text.
 */
export function readPicked(
  picked: File[],
  already: PendingFile[],
  limits: ReviewUploadLimits | undefined
): Promise<{ items: PendingFile[]; error: string | null }> {
  const maxFiles = limits?.maxFiles ?? 3;
  const maxBytes = limits?.maxBytes ?? 5 * 1024 * 1024;
  const accept = limits?.accept ?? [];

  const room = maxFiles - already.length;
  if (room <= 0) {
    return Promise.resolve({ items: [], error: `Up to ${maxFiles} images can be attached.` });
  }

  let error: string | null = null;
  const take: File[] = [];
  for (const f of picked) {
    // Checked by type rather than by extension: the picker's `accept` is a
    // suggestion a reviewer can override in the file dialog on every platform.
    if (accept.length && !accept.includes(f.type)) {
      error = 'Attachments must be images — PNG, JPEG, WebP or GIF.';
      continue;
    }
    if (f.size > maxBytes) {
      error = `Images must be ${readable(maxBytes)} or smaller — “${f.name}” is ${readable(f.size)}.`;
      continue;
    }
    if (take.length >= room) {
      error = `Up to ${maxFiles} images can be attached.`;
      continue;
    }
    take.push(f);
  }

  // The whole-review budget. Approximate on this side — the server charges the
  // re-encoded size, which is usually a good deal smaller — so this only catches
  // the case that is hopeless either way.
  const remaining = limits?.remainingBytes;
  if (remaining !== undefined && take.reduce((n, f) => n + f.size, 0) > remaining) {
    return Promise.resolve({
      items: [],
      error: 'This review has no room left for attached images. You can still comment without one.',
    });
  }

  return Promise.all(take.map(toPending)).then((items) => ({ items, error }));
}

function toPending(file: File): Promise<PendingFile> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('That file could not be read'));
    reader.onload = () =>
      resolve({
        // crypto.randomUUID is available everywhere this page runs, and a name
        // is not unique — a reviewer can attach two files both called
        // "Screenshot.png" from different folders.
        key: crypto.randomUUID(),
        name: file.name,
        dataUrl: String(reader.result || ''),
        size: file.size,
      });
    reader.readAsDataURL(file);
  });
}

/** What goes in the request body. */
export const toAttachments = (items: PendingFile[]) =>
  items.map((f) => ({ data: f.dataUrl, name: f.name }));

/* ---------------- Views ---------------- */

const FRAME =
  'block overflow-hidden rounded-md border border-[var(--line)] bg-[var(--panel2)]';

/**
 * Images already on a comment. Clicking one opens it over the page.
 *
 * It used to open in a new tab, on the reasoning that the browser's own image
 * view zooms better than anything worth building. That held while this was the
 * only picture on the screen; it stopped holding once a reviewer was working
 * down a list of twenty comments, because every screenshot they checked cost
 * them their place in it. The overlay keeps the list behind.
 *
 * Still an `<a>` with a real href, so the old behaviour is a middle-click or a
 * ctrl-click away — the browser does that for free, and only the plain click is
 * intercepted. And if no lightbox is above this component it is not
 * intercepted at all: Thumbs is on the dashboard as well as the review page,
 * and a handler that quietly did nothing would make the picture unopenable.
 */
export function Thumbs({
  api,
  files,
  size = 92,
}: {
  api: string;
  files: ReviewFile[];
  /** Tallest edge of each thumbnail. Smaller in the list than on the thread. */
  size?: number;
}) {
  const lightbox = useLightbox();
  if (!files?.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {files.map((f) => (
        <a
          key={f.id}
          href={fileUrl(api, f.id)}
          target="_blank"
          rel="noopener noreferrer"
          className={FRAME + ' hover:border-[var(--gold)]'}
          title={`${f.name} — ${f.width}×${f.height}`}
          onClick={(e) => {
            if (!lightbox.available || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            // Stop the card underneath treating this as "open that comment".
            e.stopPropagation();
            lightbox.open(fileUrl(api, f.id), f.name);
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={fileUrl(api, f.id)}
            alt={f.name}
            loading="lazy"
            // The stored dimensions scaled to a common height, so the row does
            // not reflow as each picture arrives.
            width={Math.max(24, Math.round((f.width / f.height) * size))}
            height={size}
            style={{ height: size, width: 'auto', maxWidth: 220, objectFit: 'cover' }}
          />
        </a>
      ))}
    </div>
  );
}

/** Images chosen but not sent yet, each with a way to change your mind. */
export function PendingThumbs({
  items,
  onRemove,
}: {
  items: PendingFile[];
  onRemove: (key: string) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {items.map((f) => (
        <span key={f.key} className={FRAME + ' relative'}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={f.dataUrl}
            alt={f.name}
            style={{ height: 64, width: 'auto', maxWidth: 140, objectFit: 'cover', display: 'block' }}
          />
          {/* `attachx` is not styling — it is how review.css is told to leave
              this button alone. That file is unlayered, so its
              `.composer button` and `.thread button` rules outrank every
              utility here; the carve-out beside `.threadclose` is the
              established way to opt out of them. */}
          <button
            type="button"
            onClick={() => onRemove(f.key)}
            aria-label={`Remove ${f.name}`}
            title={`Remove ${f.name}`}
            className="attachx absolute right-0.5 top-0.5 grid h-5 w-5 cursor-pointer
                       place-items-center rounded-full border-0 bg-black/65 text-[11px]
                       leading-none text-white hover:bg-black/85"
          >
            ✕
          </button>
        </span>
      ))}
    </div>
  );
}

/**
 * The paperclip. A button rather than a bare `<input type=file>`, because the
 * native control renders as an unstyleable "Choose file / no file chosen" that
 * would be the least considered thing on the page.
 */
export function AttachButton({
  onPick,
  disabled,
  full,
}: {
  onPick: (files: File[]) => void;
  disabled?: boolean;
  /** No room left — the control stays visible and explains itself. */
  full?: boolean;
}) {
  return (
    <label
      className={
        // shrink-0 because every row this sits in is a flex row that would
        // otherwise squeeze a 28px square down to a sliver.
        'inline-grid h-[28px] w-[28px] shrink-0 place-items-center rounded-md ' +
        'border border-[var(--line)] bg-[var(--panel2)] ' +
        (disabled || full
          ? 'cursor-not-allowed opacity-45'
          : 'cursor-pointer text-[var(--muted)] hover:border-[var(--gold)] hover:text-[var(--text)]')
      }
      title={full ? 'No room left for images on this review' : 'Attach an image'}
    >
      {/* h-4 w-4 rather than the shared `.icon` 1em: that rule is in the legacy
          layer, so a utility beats it, and 1em of a 13px box is too small to
          read as a paperclip. */}
      <Icon name="paperclip" className="h-4 w-4" />
      <span className="sr-only">Attach an image</span>
      <input
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif"
        disabled={disabled || full}
        className="hidden"
        onChange={(e) => {
          onPick(Array.from(e.target.files || []));
          // Cleared so picking the same file twice in a row still fires a
          // change event — otherwise removing an image and re-adding it does
          // nothing at all.
          e.target.value = '';
        }}
      />
    </label>
  );
}
