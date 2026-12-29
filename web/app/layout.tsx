// Root layout — a Server Component. It carries the shared stylesheet and the
// document shell that every hand-written page repeated in its own <head>.
//
// Per-page CSS is imported by each route instead, so it is code-split the same
// way the original <style> blocks were scoped to their own document. The
// selectors in those files are bare element and class names (`header`, `table`,
// `.card`), and they are deliberately left that way: theme.css documents
// specificity ties with `.ilist li` and `.detail-wrap ol`, and wrapping page CSS
// in a scoping class would raise its specificity and flip them.
//
// shell.css is loaded here rather than per page because the sidebar is now the
// one thing all three signed-in pages share. It loads *before* any page CSS for
// the same reason — see the specificity note at the top of that file for why
// every rule in it is reached through a class.

import type { Metadata, Viewport } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
// The app's one tooltip, mounted here so that every page has it and no page has
// to know it exists. It listens on the document and draws hover labels for any
// element carrying `data-tip` or `title` — see the note at the top of that file
// for why it replaced the browser's own, and why it could not be done in CSS.
import { Tooltips } from '@/components/Tooltip';
// Tailwind first, and deliberately: it declares the cascade-layer order that
// the two stylesheets below rely on to be overridable. Loaded here rather than
// per route because a utility class has to mean the same thing on every page.
import '@/styles/tailwind.css';
import '@/styles/theme.css';
import '@/styles/shell.css';

// The two families the whole app is set in. Inter for UI, JetBrains Mono for the
// places that show machine output — run logs, version strings, code evidence.
//
// next/font downloads both at build time and serves them from our own origin, so
// there is no request to Google on page load and nothing to leak a visitor's IP
// there. It also generates a fallback face scaled to each font's own metrics,
// which is why swapping the system stack for a webfont does not reflow the
// tables on first paint.
//
// Both are variable fonts and need no weight list — which also means the 800
// the sidebar's brand line asks for costs nothing extra, where the static faces
// this used to load would have needed another file per weight.
//
// Only the CSS variables are exposed here. theme.css composes them into
// --font-sans and --font-mono, and that pair is the only thing the rest of the
// stylesheets name — including Tailwind, whose `font-sans` and `font-mono`
// utilities resolve to the same two tokens. So changing either family means
// editing this call and nothing else.
const sans = Inter({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-inter',
});

const mono = JetBrains_Mono({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-jetbrains',
});

// `template` puts the product name in every tab without each page repeating it,
// so the pages below carry only their own half ('Dashboard', 'Sign in'). The
// favicon needs no entry here — app/icon.svg is picked up by file convention.
export const metadata: Metadata = {
  title: {
    default: 'Simul Digital Automated QA',
    template: '%s — Simul Digital Automated QA',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The font classes go on <html> rather than <body> so the variables are in
    // scope for :root in theme.css, which is where the tokens are built.
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        {children}
        <Tooltips />
      </body>
    </html>
  );
}
