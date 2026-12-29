// Route: /guide — how to work each part of the app. Linked from the sidebar's
// account card and from "How to use this" at the top of every page.

import type { Metadata } from 'next';
import { GuidePage } from '@/components/guide/GuidePage';

export const metadata: Metadata = { title: 'Guide' };

export default function Page() {
  return <GuidePage />;
}
