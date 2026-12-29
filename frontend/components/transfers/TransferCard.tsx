'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { OwnershipTransfer, TransferStatus } from '@/lib/types';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import { Alert } from '@/components/ui/Alert';
import { Icons } from '@/components/ui/Icons';
import { isoToBd } from '@/components/ui/DateInput';
import { unitRanges } from '@/components/share-units/ShareUnitsPanel';

export const TRANSFER_STATUS: Record<TransferStatus, { label: string; variant: 'warning' | 'info' | 'success' | 'danger' | 'default' }> = {
  pending_subadmin: { label: 'Waiting for Sub-admin', variant: 'warning' },
  pending_accounts: { label: 'Waiting for Accounts', variant: 'info' },
  completed: { label: 'Completed', variant: 'success' },
  rejected: { label: 'Rejected', variant: 'danger' },
  cancelled: { label: 'Cancelled', variant: 'default' },
};

const money = (v: number | null | undefined) => (v == null ? '—' : `৳ ${Math.round(v).toLocaleString('en-IN')}`);

const when = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
  return `${day} ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
};

interface Viewer {
  id: number | string;
  role: string;
}

type ReviewMode = 'approve' | 'reject' | null;

/** What this viewer may do with the transfer right now. */
export const transferActions = (t: OwnershipTransfer, viewer: Viewer) => {
  const isOwnRequest = String(t.requested_by_id ?? '') === String(viewer.id);
  const subadminStage =
    t.status === 'pending_subadmin' &&
    (viewer.role === 'admin' || (viewer.role === 'subadmin' && !isOwnRequest));
  const accountsStage = t.status === 'pending_accounts' && (viewer.role === 'accounts' || viewer.role === 'admin');
  const open = t.status === 'pending_subadmin' || t.status === 'pending_accounts';
  const canCancel = open && (viewer.role === 'admin' || viewer.role === 'subadmin' || isOwnRequest);
  return { canReview: subadminStage || accountsStage, accountsStage, canCancel };
};

const Row = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div className="flex justify-between gap-3 text-sm">
    <span className="text-slate-500 shrink-0">{label}</span>
    <span className="font-medium text-slate-800 text-right break-words">{value || '—'}</span>
  </div>
);

interface Props {
  transfer: OwnershipTransfer;
  viewer: Viewer;
  onChanged: () => void;
  showApplicationLink?: boolean;
}

export function TransferCard({ transfer: t, viewer, onChanged, showApplicationLink = false }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<ReviewMode>(null);
  const [notes, setNotes] = useState('');
  const [feeMethod, setFeeMethod] = useState('');
  const [feeReference, setFeeReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const { canReview, accountsStage, canCancel } = transferActions(t, viewer);
  const status = TRANSFER_STATUS[t.status];
  const b = t.buyer;

  const openReview = (next: ReviewMode) => {
    setMode(next);
    setNotes('');
    setFeeMethod('');
    setFeeReference('');
    setError(null);
  };

  const submitReview = async () => {
    if (!mode) return;
    if (mode === 'reject' && !notes.trim()) {
      setError('Write the reason for rejecting.');
      return;
    }
    setIsSaving(true);
    setError(null);
    try {
      await api.transfers.review(t.id, {
        action: mode,
        notes: notes.trim() || undefined,
        fee_payment_method: accountsStage ? feeMethod.trim() || undefined : undefined,
        fee_reference: accountsStage ? feeReference.trim() || undefined : undefined,
      });
      setMode(null);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setIsSaving(false);
    }
  };

  const cancelRequest = async () => {
    if (!window.confirm('Cancel this transfer request?')) return;
    try {
      await api.transfers.cancel(t.id);
      onChanged();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Could not cancel.');
    }
  };

  const steps = [
    { label: 'Requested', by: t.requested_by_name, at: t.created_at, note: t.reason },
    t.subadmin_reviewed_at && {
      label: t.status === 'rejected' && !t.accounts_reviewed_at ? 'Rejected by Sub-admin' : 'Approved by Sub-admin',
      by: t.subadmin_reviewed_by_name,
      at: t.subadmin_reviewed_at,
      note: t.subadmin_notes,
    },
    t.accounts_reviewed_at && {
      label: t.status === 'rejected' ? 'Rejected by Accounts' : 'Fee confirmed by Accounts',
      by: t.accounts_reviewed_by_name,
      at: t.accounts_reviewed_at,
      note: [t.fee_payment_method, t.fee_reference, t.accounts_notes].filter(Boolean).join(' · '),
    },
  ].filter(Boolean) as Array<{ label: string; by: string | null; at: string | null; note: string | null }>;

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {showApplicationLink ? (
              <Link href={`/cr/applications/${t.application_id}`} className="font-bold text-slate-900 hover:text-[#008751]">
                {t.application_number}
              </Link>
            ) : (
              <span className="font-bold text-slate-900">Transfer #{t.id}</span>
            )}
            <Badge variant={status.variant}>{status.label}</Badge>
            {t.is_partial && <Badge variant="info">Partial · {t.selected_units?.length ?? 0} units</Badge>}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            {[t.project_name, t.package].filter(Boolean).join(' · ')}
            {t.created_at ? ` · requested ${when(t.created_at)}` : ''}
          </p>
        </div>
        {t.transfer_fee > 0 && (
          <span className="text-xs font-semibold rounded-full bg-sky-50 text-sky-700 px-2.5 py-1">
            Fee {money(t.transfer_fee)}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 text-sm">
        <div className="flex-1 min-w-0 rounded-lg bg-slate-50 px-3 py-2">
          <p className="text-[11px] uppercase tracking-wide text-slate-400">From</p>
          <p className="font-semibold text-slate-800 truncate">{t.seller.name || '—'}</p>
          <p className="text-xs text-slate-500 truncate">{t.seller.mobile}</p>
        </div>
        <Icons.ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
        <div className="flex-1 min-w-0 rounded-lg bg-emerald-50 px-3 py-2">
          <p className="text-[11px] uppercase tracking-wide text-emerald-600">To</p>
          <p className="font-semibold text-slate-800 truncate">{b.full_name_en}</p>
          <p className="text-xs text-slate-500 truncate">{b.mobile}</p>
        </div>
      </div>

      {t.buyer_existing_account && (
        <p className="text-xs text-amber-700">
          ⚠ Buyer&apos;s number already has an account: {t.buyer_existing_account.name}. The share will be added to it.
        </p>
      )}

      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="text-xs font-semibold text-[#008751] hover:underline"
      >
        {expanded ? 'Hide details' : 'Show details'}
      </button>

      {expanded && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 border-t border-slate-100 pt-3">
          <div className="space-y-1.5">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Buyer</p>
            <Row label="Name (Bangla)" value={b.full_name_bn} />
            <Row label="Father" value={b.father_name} />
            <Row label="Mother" value={b.mother_name} />
            <Row label="Spouse" value={b.spouse_name} />
            <Row label="Date of birth" value={b.date_of_birth ? isoToBd(b.date_of_birth) : null} />
            <Row label="NID / Passport" value={b.nid_number || b.passport_number} />
            <Row label="Email" value={b.email} />
            <Row label="Present address" value={b.present_address} />
            <Row label="Permanent address" value={b.permanent_address} />
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500 pt-2">Nominee</p>
            <Row label="Name" value={`${b.nominee_name} (${b.nominee_relationship})`} />
            <Row label="Mobile" value={b.nominee_mobile} />
            <Row label="NID" value={b.nominee_nid} />
          </div>
          <div className="space-y-1.5">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Share</p>
            <Row label="Total price" value={money(t.total_price)} />
            <Row label="Paid (verified)" value={money(t.paid_amount)} />
            <Row label="Due" value={money(t.due_amount)} />
            <Row label="Transfer date" value={t.transfer_date ? isoToBd(t.transfer_date) : null} />
            <Row label="Seller customer ID" value={t.seller.customer_id_number} />
            {t.is_partial && t.status !== 'completed' && t.selected_units && t.selected_units.length > 0 && (
              <Row label={`Units to transfer (${t.selected_units.length})`} value={unitRanges(t.selected_units).join(', ')} />
            )}
            {t.unit_codes && t.unit_codes.length > 0 && (
              <Row label={`Units transferred (${t.unit_codes.length})`} value={unitRanges(t.unit_codes).join(', ')} />
            )}
            {t.split && t.split.problem && <Alert type="warning">{t.split.problem}</Alert>}
            {t.split && !t.split.problem && (
              <>
                <Row label="Buyer price / paid / due" value={`${money(t.split.buyer_value)} / ${money(t.split.buyer_paid)} / ${money(t.split.buyer_due)}`} />
                <Row label="Seller keeps price / paid / due" value={`${money(t.split.seller_value)} / ${money(t.split.seller_paid)} / ${money(t.split.seller_due)}`} />
              </>
            )}
            {t.split_application_id && (
              <Row
                label="Buyer's new application"
                value={
                  <Link href={`/cr/applications/${t.split_application_id}`} className="font-semibold text-[#008751] hover:underline">
                    {t.split_application_number || `#${t.split_application_id}`}
                  </Link>
                }
              />
            )}
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500 pt-2">History</p>
            <ol className="space-y-2">
              {steps.map((s, i) => (
                <li key={i} className="text-sm">
                  <p className="font-medium text-slate-800">{s.label}</p>
                  <p className="text-xs text-slate-500">{[s.by, when(s.at)].filter(Boolean).join(' · ')}</p>
                  {s.note && <p className="text-xs text-slate-600 mt-0.5">“{s.note}”</p>}
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}

      {(canReview || canCancel) && (
        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
          {canCancel && (
            <Button type="button" size="sm" variant="ghost" onClick={cancelRequest}>
              Cancel request
            </Button>
          )}
          {canReview && (
            <>
              <Button type="button" size="sm" variant="outline" className="text-rose-600 border-rose-200 hover:bg-rose-50" onClick={() => openReview('reject')}>
                Reject
              </Button>
              <Button type="button" size="sm" className="bg-[#008751] hover:bg-[#007043]" onClick={() => openReview('approve')}>
                {accountsStage ? 'Confirm fee received' : 'Approve'}
              </Button>
            </>
          )}
        </div>
      )}

      <Modal
        isOpen={mode !== null}
        onClose={() => !isSaving && setMode(null)}
        title={mode === 'reject' ? 'Reject transfer' : accountsStage ? 'Confirm transfer fee' : 'Approve transfer'}
        description={`${t.application_number}: ${t.seller.name || '—'} → ${b.full_name_en}`}
        maxWidth="sm"
      >
        <div className="space-y-3">
          {error && <Alert type="error">{error}</Alert>}
          {mode === 'approve' && accountsStage && (
            <>
              <p className="text-sm text-slate-700">Fee: <b>{money(t.transfer_fee)}</b></p>
              <Input label="Payment method" value={feeMethod} onChange={(e) => setFeeMethod(e.target.value)} placeholder="Cash, bank, bKash…" />
              <Input label="Reference / receipt no." value={feeReference} onChange={(e) => setFeeReference(e.target.value)} />
            </>
          )}
          {mode === 'approve' && !accountsStage && (
            <p className="text-sm text-slate-700">
              {t.transfer_fee > 0
                ? 'After your approval, Accounts must confirm the fee.'
                : 'The share will move to the buyer now.'}
            </p>
          )}
          <Textarea
            label={mode === 'reject' ? 'Reason' : 'Note (optional)'}
            required={mode === 'reject'}
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setMode(null)} disabled={isSaving}>
              Back
            </Button>
            <Button
              type="button"
              variant={mode === 'reject' ? 'danger' : 'primary'}
              className={mode === 'reject' ? '' : 'bg-[#008751] hover:bg-[#007043]'}
              isLoading={isSaving}
              disabled={isSaving}
              onClick={submitReview}
            >
              {mode === 'reject' ? 'Reject' : accountsStage ? 'Confirm' : 'Approve'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
