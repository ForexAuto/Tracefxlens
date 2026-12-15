'use client';

import React from 'react';
import { Trash2, Lock } from 'lucide-react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import type { SignalHistoryRecord } from '@/lib/trading-data';

interface DeleteHistoryDialogProps {
  open: boolean;
  record: SignalHistoryRecord | null;
  isDeleting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function DeleteHistoryDialog({
  open,
  record,
  isDeleting,
  onConfirm,
  onCancel,
}: DeleteHistoryDialogProps) {
  const isLocked = record?.outcome === 'WON' || record?.outcome === 'LOST';
  const identity = record
    ? `${record.pair} · ${record.timeframe} · ${record.signalType}`
    : 'this archived signal';
  const detail = record
    ? ` ${identity}. Entry ${record.entryPrice}.${isLocked ? ` Its outcome is locked as ${record.outcome}.` : ''}`
    : '';

  return (
    <ConfirmDialog
      open={open && Boolean(record)}
      title="Delete Signal Record?"
      description={`This signal and its archived chart snapshot will be permanently removed from History and the database. This action cannot be undone.${detail}`}
      confirmLabel="Delete Record"
      cancelLabel="Cancel"
      variant="danger"
      icon={isLocked ? <Lock className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
      isLoading={isDeleting}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
