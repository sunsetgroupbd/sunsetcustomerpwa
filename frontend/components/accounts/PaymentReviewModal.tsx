'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { PaymentTransaction } from '@/lib/types';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Textarea } from '@/components/ui/Textarea';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Icons } from '@/components/ui/Icons';
import { isPdfFile, PdfPreview } from '@/components/ui/PdfPreview';
import { PaymentLedgerTracker } from '@/components/application-form/PaymentLedgerTracker';
import { OfficialMoneyReceipt } from '@/components/application-form/OfficialMoneyReceipt';
import {
  bdDate,
  bdDateTime,
  isPreviousRecord,
  methodLabel,
  money,
  paymentLabel,
  paymentReceipts,
  planDifference,
} from './payment-format';

interface Props {
  payment: PaymentTransaction | null;
  onClose: () => void;
  /** Called after Verify / Reject so the list reloads. */
  onReviewed: (message: string) => void;
}

const Item = ({ label, value, strong = false }: { label: string; value: React.ReactNode; strong?: boolean }) => (
  <div className="min-w-0">
    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{label}</p>
    <p className={`mt-0.5 truncate text-xs ${strong ? 'font-extrabold text-slate-900' : 'font-semibold text-slate-800'}`}>
      {value || '—'}
    </p>
  </div>
);

/** One payment, checked on its own: its schedule row, its money details and its own receipt files. */
export function PaymentReviewModal({ payment: tx, onClose, onReviewed }: Props) {
  const [mode, setMode] = useState<'view' | 'reject'>('view');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [fileIndex, setFileIndex] = useState(0);
  const [showLedger, setShowLedger] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);

  const close = () => {
    if (isSaving) return;
    setMode('view');
    setReason('');
    setError(null);
    setFileIndex(0);
    setShowLedger(false);
    onClose();
  };

  if (!tx) return null;

  const isPending = tx.verification_status === 'pending_verification';
  const files = paymentReceipts(tx);
  const file = files[Math.min(fileIndex, Math.max(0, files.length - 1))];
  const diff = planDifference(tx);

  const review = async (action: 'verify' | 'reject') => {
    if (action === 'reject' && !reason.trim()) {
      setError('Write why this payment is rejected.');
      return;
    }
    setIsSaving(true);
    setError(null);
    try {
      await api.applications.verifyPayment(String(tx.application_id), tx.id, action, action === 'reject' ? reason.trim() : undefined);
      setIsSaving(false);
      const message =
        action === 'verify'
          ? `${paymentLabel(tx)} of ${money(tx.amount)} approved. Money receipt issued.`
          : `${paymentLabel(tx)} of ${money(tx.amount)} rejected. CR has been notified.`;
      close();
      onReviewed(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
      setIsSaving(false);
    }
  };

  return (
    <Modal
      isOpen={!!tx}
      onClose={close}
      title={`${paymentLabel(tx)} · ${money(tx.amount)}`}
      description={`${tx.application_number || `#${tx.application_id}`} · ${tx.customer_name || 'Customer'}${tx.project_name ? ` · ${tx.project_name}` : ''}`}
      maxWidth="4xl"
    >
      <div className="space-y-4 text-xs">
        {error && <Alert type="error">{error}</Alert>}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Payment details */}
          <div className="space-y-3 lg:col-span-5">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">This payment</span>
                <Badge status={tx.verification_status} className="text-[10px]" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Item label="For" value={paymentLabel(tx)} strong />
                <Item label="Due date" value={tx.schedule_due_date ? bdDate(tx.schedule_due_date) : null} />
                <Item label="Planned" value={tx.scheduled_amount != null ? money(tx.scheduled_amount) : null} />
                <Item label="Paid now" value={money(tx.amount)} strong />
                <Item label="Due before" value={tx.carried_due ? money(tx.carried_due) : '৳ 0'} />
                <Item label="Left after" value={tx.outstanding_after != null ? money(tx.outstanding_after) : null} />
              </div>
              {diff && (
                <p className={`mt-2 text-[11px] font-semibold ${diff.kind === 'short' ? 'text-rose-600' : 'text-sky-700'}`}>
                  {diff.kind === 'short' ? '⚠ ' : ''}Paid {diff.text} of the planned amount.
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 p-3">
              <Item label="Payment date" value={bdDate(tx.payment_date)} />
              <Item label="Method" value={methodLabel(tx.payment_method)} />
              <Item label="Bank / branch" value={[tx.bank_name, tx.branch_name].filter(Boolean).join(', ')} />
              <Item label="Trx / reference" value={tx.transaction_reference} />
              <Item label="Into our account" value={tx.company_bank_account} />
              <Item label="Recorded by" value={tx.recorded_by_name} />
              <Item label="Recorded at" value={bdDateTime(tx.created_at)} />
              <Item label="Customer mobile" value={tx.customer_phone} />
            </div>

            {isPreviousRecord(tx) && (
              <p className="rounded-lg bg-slate-100 px-3 py-2 text-[11px] text-slate-600">Previous payment record (entered from old files).</p>
            )}
            {tx.notes && !isPreviousRecord(tx) && (
              <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600">Note: {tx.notes}</p>
            )}
            {tx.verification_status === 'verified' && (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800">
                <span>
                  Approved by <b>{tx.verified_by_name || 'Accounts'}</b> · {bdDateTime(tx.accounts_verified_at)}
                </span>
                {tx.receipt_number && (
                  <button type="button" onClick={() => setShowReceipt(true)} className="font-bold underline">
                    {tx.receipt_number}
                  </button>
                )}
              </div>
            )}
            {tx.verification_status === 'rejected' && (
              <p className="rounded-lg bg-rose-50 px-3 py-2 text-[11px] text-rose-700">
                Rejected{tx.verified_by_name ? ` by ${tx.verified_by_name}` : ''}: {tx.rejection_reason || '—'}
              </p>
            )}
          </div>

          {/* This payment's own receipt files */}
          <div className="rounded-xl border border-slate-200 p-3 lg:col-span-7">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Receipt from CR {files.length > 1 ? `(${files.length})` : ''}
              </span>
              <div className="flex items-center gap-1.5">
                {files.length > 1 &&
                  files.map((f, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setFileIndex(i)}
                      className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                        i === fileIndex ? 'bg-[#008751] text-white' : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {i + 1}
                    </button>
                  ))}
                {file && (
                  <a href={file.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-bold text-[#008751] hover:underline">
                    <Icons.ExternalLink className="h-3.5 w-3.5" /> Open
                  </a>
                )}
              </div>
            </div>
            {!file ? (
              <div className="flex h-56 flex-col items-center justify-center rounded-lg bg-amber-50 text-center text-amber-800">
                <Icons.AlertCircle className="mb-1.5 h-5 w-5" />
                <p className="font-bold">No receipt attached to this payment</p>
                <p className="mt-0.5 text-[11px]">Check the bank / Trx reference, or reject and ask CR to attach it.</p>
              </div>
            ) : isPdfFile(file.url, file.name) ? (
              <PdfPreview url={file.url} fileName={file.name} heightClass="h-80" />
            ) : (
              <a href={file.url} target="_blank" rel="noopener noreferrer" className="flex h-80 items-center justify-center rounded-lg bg-slate-950 p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={file.url} alt={file.name} className="max-h-full w-auto rounded object-contain" />
              </a>
            )}
          </div>
        </div>

        {/* Full schedule, for context */}
        <div className="rounded-xl border border-slate-200">
          <button
            type="button"
            onClick={() => setShowLedger((v) => !v)}
            className="flex w-full items-center justify-between px-3 py-2.5 text-left text-xs font-bold text-slate-700"
          >
            <span>Full payment schedule — every EMI &amp; installment</span>
            <Icons.ChevronDown className={`h-4 w-4 text-slate-400 transition-transform ${showLedger ? 'rotate-180' : ''}`} />
          </button>
          {showLedger && (
            <div className="border-t border-slate-100 p-3">
              <PaymentLedgerTracker applicationId={tx.application_id} />
            </div>
          )}
        </div>

        {mode === 'reject' && (
          <Textarea
            label="Why is it rejected?"
            required
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Amount does not match the slip, slip is blurry, Trx ID not found…"
          />
        )}

        <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-3 sm:flex-row sm:items-center sm:justify-between">
          <Link
            href={`/cr/applications/${tx.application_id}`}
            target="_blank"
            className="inline-flex items-center justify-center gap-1 text-xs font-bold text-[#008751] hover:underline sm:justify-start"
          >
            Full application <Icons.ExternalLink className="h-3.5 w-3.5" />
          </Link>
          {isPending && (
            <div className="flex flex-col gap-2 sm:flex-row">
              {mode === 'reject' ? (
                <>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setMode('view')} disabled={isSaving}>
                    Back
                  </Button>
                  <Button type="button" variant="danger" size="sm" onClick={() => review('reject')} isLoading={isSaving} disabled={isSaving}>
                    Confirm reject
                  </Button>
                </>
              ) : (
                <>
                  <Button type="button" variant="outline" size="sm" className="border-rose-200 text-rose-600 hover:bg-rose-50" onClick={() => setMode('reject')} disabled={isSaving}>
                    Reject
                  </Button>
                  <Button type="button" size="sm" className="bg-[#008751] font-bold hover:bg-[#007043]" onClick={() => review('verify')} isLoading={isSaving} disabled={isSaving}>
                    Approve payment
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {showReceipt && (
        <OfficialMoneyReceipt applicationId={tx.application_id} transactionId={tx.id} onClose={() => setShowReceipt(false)} />
      )}
    </Modal>
  );
}
