// Route: / — the app's front door, which is now the dashboard.
//
// This used to be the live single-run tester: paste a URL, watch one crawl
// stream in, download its Excel. That page is gone — every site worth testing is
// registered on the dashboard, which runs the same suite, keeps the history and
// versions the results, so the ad-hoc page was a second way to do the same work
// with nothing to show for it afterwards.
//
// The route is kept as a redirect rather than deleted, because `/` is what is
// bookmarked, what proxy.ts gates, and what anyone typing the host lands on. A
// 404 there would be a worse answer than the dashboard.

import { redirect } from 'next/navigation';

export default function Page() {
  redirect('/dashboard');
}
