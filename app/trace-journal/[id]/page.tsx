import { TraceJournalTradeDetail } from '@/components/trace-journal-trade-detail';

export default async function TraceJournalTradePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TraceJournalTradeDetail id={id} />;
}
