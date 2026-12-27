import type { Metadata } from 'next';
import { NewsEventDetailPage } from '@/components/news-event-detail-page';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Macro Event Details — TraceFX Lens',
  description: 'Detailed USD macroeconomic release data, market context, and AI macro analysis.',
};

export default async function NewsEventPage({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  return <NewsEventDetailPage eventId={eventId} />;
}
