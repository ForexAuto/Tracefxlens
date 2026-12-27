import type { Metadata } from 'next';
import { NewsEventDetailPage } from '@/components/news-event-detail-page';
import { getCalendarEventByNumericId } from '@/lib/news-event-store';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Macro Event Details — TraceFX Lens',
  description: 'Detailed USD macroeconomic release data, market context, and AI macro analysis.',
};

export default async function NewsEventPage({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  let event = null;
  try {
    event = await getCalendarEventByNumericId(eventId);
  } catch {
    event = null;
  }
  return <NewsEventDetailPage event={event} />;
}
