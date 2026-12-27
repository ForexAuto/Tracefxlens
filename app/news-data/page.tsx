import type { Metadata } from 'next';
import { NewsDataWorkspace } from '@/components/news-data-workspace';

export const metadata: Metadata = {
  title: 'News Data — TraceFX Lens',
  description: 'Browse saved macro calendar events and historical news predictions.',
};

export default function NewsDataPage() {
  return <NewsDataWorkspace />;
}
