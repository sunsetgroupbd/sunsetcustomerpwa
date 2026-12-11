'use client';

import React, { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { OwnershipTransfer } from '@/lib/types';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { TransferCard } from './TransferCard';
import { TransferRequestForm } from './TransferRequestForm';

const NOT_TRANSFERABLE = new Set(['draft', 'rejected', 'on_hold', 'cancelled']);

interface Props {
  applicationId: number;
  applicationNumber: string;
  applicationStatus: string;
  currentOwner: string | null;
  viewer: { id: number | string; role: string };
  /** Reload the application after a transfer completes (owner details change). */
  onTransferred: () => void;
}

/** Share transfer section on the application page: request, status and history. */
export function ApplicationTransferPanel({
  applicationId,
  applicationNumber,
  applicationStatus,
  currentOwner,
  viewer,
  onTransferred,
}: Props) {
  const [transfers, setTransfers] = useState<OwnershipTransfer[]>([]);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const completedRef = useRef<number | null>(null);

  useEffect(() => {
    let stale = false;
    api.transfers
      .list({ applicationId })
      .then((data) => {
        if (stale) return;
        setTransfers(data);
        // A newly completed transfer changes the owner: reload the application.
        const completed = data.filter((t) => t.status === 'completed').length;
        if (completedRef.current !== null && completed !== completedRef.current) onTransferred();
        completedRef.current = completed;
      })
      .catch(() => {
        if (!stale) setTransfers([]);
      });
    return () => {
      stale = true;
    };
    // onTransferred is a page callback that changes every render; reloadKey drives reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applicationId, reloadKey]);

  const changed = () => setReloadKey((k) => k + 1);

  const hasOpen = transfers.some((t) => t.status === 'pending_subadmin' || t.status === 'pending_accounts');
  const canRequest =
    ['cr', 'admin', 'subadmin'].includes(viewer.role) && !hasOpen && !NOT_TRANSFERABLE.has(applicationStatus);

  return (
    <Card
      title="Share Transfer"
      subtitle="Move this share to a new owner (needs approval)."
      action={
        canRequest ? (
          <Button size="sm" variant="outline" onClick={() => setIsFormOpen(true)}>
            Transfer share
          </Button>
        ) : undefined
      }
    >
      {transfers.length === 0 ? (
        <p className="text-sm text-slate-500">No transfers yet.</p>
      ) : (
        <div className="space-y-3">
          {transfers.map((t) => (
            <TransferCard key={t.id} transfer={t} viewer={viewer} onChanged={changed} />
          ))}
        </div>
      )}

      <TransferRequestForm
        isOpen={isFormOpen}
        onClose={() => setIsFormOpen(false)}
        applicationId={applicationId}
        applicationNumber={applicationNumber}
        currentOwner={currentOwner}
        onCreated={changed}
      />
    </Card>
  );
}
