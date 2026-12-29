// Route: /compare — linked from the tester header and the dashboard nav.

import type { Metadata } from 'next';
import '@/styles/compare.css';
import '@/styles/comments.css';
import { ComparePage } from '@/components/compare/ComparePage';

export const metadata: Metadata = { title: 'Manual QA' };

export default function Page() {
  return <ComparePage />;
}
