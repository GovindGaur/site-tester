// Route: /review — the URL lib/reviews.js shareUrl() builds, and the one page
// proxy.ts lets through without a session. The token in ?t= is the whole
// credential and /api/review/:token checks it.

import type { Metadata } from 'next';
import '@/styles/review.css';
import '@/styles/comments.css';
import { ReviewPage } from '@/components/review/ReviewPage';

export const metadata: Metadata = { title: 'Review' };

export default function Page() {
  return <ReviewPage />;
}
