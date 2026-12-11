'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { PaymentLedgerSummary, PaymentScheduleRowSummary } from '@/lib/types';
import { compressImageIfNeeded } from '@/lib/image';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { DateInput } from '@/components/ui/DateInput';
import { Icons } from '@/components/ui/Icons';
import { Modal } from '@/components/ui/Modal';

type PaymentCategory = 'installment' | 'booking_money' | 'down_payment' | 'one_time_full';
type PaymentMethod = 'mfs' | 'bank_transfer' | 'pos' | 'bangla_qr';

const CATEGORIES: Array<{
  id: PaymentCategory;
  label: string;
  hint: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'booking_money',
    label: 'Booking Money',
    hint: 'Collect against the booking schedule',
    icon: <Icons.CreditCard className="w-4 h-4" />,
  },
  {
    id: 'installment',
    label: 'EMI / Installment',
    hint: 'Collect against a scheduled EMI row, including advance payments',
    icon: <Icons.Clock className="w-4 h-4" />,
  },
  {
    id: 'down_payment',
    label: 'Down Payment',
    hint: 'One-off down payment received',
    icon: <Icons.Layers className="w-4 h-4" />,
  },
  {
    id: 'one_time_full',
    label: 'Full Settlement',
    hint: 'Close the full outstanding balance',
    icon: <Icons.CheckCircle className="w-4 h-4" />,
  },
];

const METHODS: Array<{ id: PaymentMethod; label: string }> = [
  { id: 'mfs', label: 'MFS (Bkash / Nagad / Rocket)' },
  { id: 'bank_transfer', label: 'Bank Transfer / Card' },
  { id: 'pos', label: 'POS' },
  { id: 'bangla_qr', label: 'Bangla QR' },
];

const CATEGORY_LABELS: Record<PaymentCategory, string> = {
  installment: 'EMI / Installment',
  booking_money: 'Booking Money',
  down_payment: 'Down Payment',
  one_time_full: 'Full Settlement',
};

const formatCurrency = (value: number) => `৳ ${Number(value || 0).toLocaleString('en-IN')}`;
const isRestDueRow = (row: PaymentScheduleRowSummary) => row.is_rest_due || row.row_type === 'rest_due';
const rowBalanceInCents = (row: PaymentScheduleRowSummary) =>
  Math.max(0, Math.round(row.due_amount * 100) - Math.round(row.carried_due * 100));

const formatScheduleDate = (value?: string | null) => {
  if (!value) return '—';
  const parsed = new Date(value.includes('T') ? value : `${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

function ReceiptPicker({ target, disabled, onSelect }: {
  target: string;
  disabled: boolean;
  onSelect: (files: File[]) => void;
}) {
  return (
    <label className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 focus-within:ring-2 focus-within:ring-[#008751] ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-slate-50'}`}>
      <Icons.Upload className="h-3.5 w-3.5" />
      Attach money receipt
      <input
        type="file"
        multiple
        accept="image/*,.pdf"
        aria-label={`Attach money receipt for ${target}`}
        disabled={disabled}
        className="sr-only"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (files.length) onSelect(files);
        }}
      />
    </label>
  );
}

function ReceiptPreview({ file, onClose }: { file: File; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4" onClick={onClose}>
      <div className="max-h-[85vh] w-full max-w-2xl overflow-auto rounded-2xl bg-white p-3" onClick={(event) => event.stopPropagation()}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="truncate text-xs font-bold text-slate-800">{file.name}</span>
          <Button type="button" size="sm" variant="outline" onClick={onClose}>Close</Button>
        </div>
        {url && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
          ? <iframe src={url} title="Receipt PDF" className="h-[70vh] w-full rounded-lg" />
          : <img src={url} alt={file.name} className="max-h-[70vh] w-full object-contain" />)}
      </div>
    </div>
  );
}

interface RecordPaymentPanelProps {
  applicationId: string | number;
  backHref: string;
  onRecorded?: () => void;
}

export const RecordPaymentPanel: React.FC<RecordPaymentPanelProps> = ({
  applicationId,
  backHref,
  onRecorded,
}) => {
  const [ledger, setLedger] = useState<PaymentLedgerSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedCategory, setCategory] = useState<PaymentCategory | null>(null);
  const [selectedRow, setSelectedRow] = useState<string>('');
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('mfs');
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().split('T')[0]);
  const [bankName, setBankName] = useState('');
  const [branchName, setBranchName] = useState('');
  const [trxRef, setTrxRef] = useState('');
  const [notes, setNotes] = useState('');
  const [receiptsByPayment, setReceiptsByPayment] = useState<Record<string, File[]>>({});
  const [previewFile, setPreviewFile] = useState<File | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [recordedSummary, setRecordedSummary] = useState<string | null>(null);
  const [splitRow, setSplitRow] = useState<PaymentScheduleRowSummary | null>(null);
  const [splitParts, setSplitParts] = useState([{ due_date: '', amount: '' }, { due_date: '', amount: '' }]);
  const [splitError, setSplitError] = useState('');
  const [savingSplit, setSavingSplit] = useState(false);

  const emiLocked = ledger?.booking_money_complete === false;
  const emiLockReason = 'Regular EMI is locked until Accounts verifies the full booking money payment.';
  const category = selectedCategory ?? (emiLocked ? 'booking_money' : 'installment');
  const categoryBlocked = category === 'installment' && emiLocked;
  const usesSchedule = category === 'installment' || category === 'booking_money';
  const rows = useMemo<PaymentScheduleRowSummary[]>(
    () => (ledger?.schedule_breakdown || []).filter((row) => row.schedule_type === category),
    [ledger, category]
  );
  const activeRow = rows.find((row) => String(row.installment_no) === selectedRow) || null;
  const restRows = rows.filter(isRestDueRow);
  const restLabel = (row: PaymentScheduleRowSummary) => restRows.length > 1
    ? `Rest Due · Part ${restRows.indexOf(row) + 1}` : 'Rest Due';
  const splitTotal = splitParts.reduce((sum, part) => sum + Math.round(Number(part.amount) * 100), 0);
  const receiptKeyFor = (row?: PaymentScheduleRowSummary | null) =>
    `${applicationId}:${category}:${row?.installment_no ?? 'unscheduled'}`;
  const receiptKey = receiptKeyFor(activeRow);
  const receiptFiles = receiptsByPayment[receiptKey] ?? [];
  const numericAmount = Number(amount) || 0;
  const rowStillCollectible = activeRow
    ? Math.max(0, activeRow.due_amount - activeRow.pending_amount)
    : 0;
  const remainingAfter = activeRow
    ? Math.max(0, activeRow.due_amount - activeRow.pending_amount - numericAmount)
    : null;

  const loadLedger = async (showLoading = true) => {
    if (showLoading) setIsLoading(true);
    setLoadError(null);
    try {
      const res = await api.applications.getPaymentLedger(String(applicationId));
      setLedger(res);
    } catch (err: any) {
      setLoadError(err.message || 'Failed to load the payment ledger.');
    } finally {
      if (showLoading) setIsLoading(false);
    }
  };

  useEffect(() => {
    if (applicationId) loadLedger();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applicationId]);

  const resetEntry = (nextCategory: PaymentCategory = category) => {
    setCategory(nextCategory);
    setSelectedRow('');
    setAmount('');
    setPaymentMethod('mfs');
    setPaymentDate(new Date().toISOString().split('T')[0]);
    setBankName('');
    setBranchName('');
    setTrxRef('');
    setNotes('');
    setPreviewFile(null);
    setStatusMsg(null);
    setRecordedSummary(null);
  };

  const selectRow = (row: PaymentScheduleRowSummary) => {
    const rowId = String(row.installment_no);
    if (rowId === selectedRow) return;
    setSelectedRow(rowId);
    setAmount('');
    setPreviewFile(null);
    setStatusMsg(null);
  };

  const openSplit = (row: PaymentScheduleRowSummary) => {
    setSplitRow(row);
    setSplitParts([{ due_date: row.date?.slice(0, 10) ?? '', amount: '' }, { due_date: '', amount: '' }]);
    setSplitError('');
  };

  const saveSplit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!splitRow || !usesSchedule || savingSplit) return;
    if (splitTotal !== rowBalanceInCents(splitRow)) {
      setSplitError('The amounts must add up to the Rest Due balance.');
      return;
    }
    setSavingSplit(true);
    setSplitError('');
    try {
      await api.applications.splitRestDue(String(applicationId), {
        category,
        installment_number: splitRow.installment_no,
        parts: splitParts,
      });
      setSplitRow(null);
      if (selectedRow === String(splitRow.installment_no)) setAmount('');
      setStatusMsg({ type: 'success', text: 'Rest Due schedule saved. No payment was recorded.' });
      await loadLedger(false);
    } catch (error) {
      setSplitError(error instanceof Error ? error.message : 'Could not save the Rest Due schedule.');
    } finally {
      setSavingSplit(false);
    }
  };

  const attachReceipts = (files: File[], row?: PaymentScheduleRowSummary) => {
    if (row) selectRow(row);
    const key = receiptKeyFor(row);
    setReceiptsByPayment((previous) => ({ ...previous, [key]: [...(previous[key] ?? []), ...files] }));
  };

  const receiptList = receiptFiles.length > 0 && (
    <ul className="space-y-1">
      {receiptFiles.map((file, index) => (
        <li key={`${file.name}-${index}`} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs">
          <button type="button" onClick={() => setPreviewFile(file)} className="min-w-0 flex-1 truncate text-left font-semibold text-slate-700 underline" title={file.name}>
            {file.name}
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            aria-label={`Remove ${file.name}`}
            onClick={() => setReceiptsByPayment((previous) => ({
              ...previous,
              [receiptKey]: (previous[receiptKey] ?? []).filter((_, i) => i !== index),
            }))}
            className="shrink-0 px-1.5 py-1 font-semibold text-rose-700"
          >
            Remove
          </button>
        </li>
      ))}
    </ul>
  );

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (categoryBlocked) {
      setStatusMsg({ type: 'error', text: emiLockReason });
      return;
    }
    if (numericAmount <= 0) {
      setStatusMsg({ type: 'error', text: 'Enter a payment amount greater than zero.' });
      return;
    }
    if (usesSchedule && rows.length > 0 && !activeRow) {
      setStatusMsg({ type: 'error', text: 'Select the installment being paid.' });
      return;
    }

    setIsSubmitting(true);
    setStatusMsg(null);
    try {
      const formData = new FormData();
      formData.append('category', category);
      if (activeRow) {
        formData.append('installment_number', String(activeRow.installment_no));
      }
      formData.append('amount', String(numericAmount));
      formData.append('payment_method', paymentMethod);
      formData.append('payment_date', paymentDate);
      if (bankName) formData.append('bank_name', bankName);
      if (branchName) formData.append('branch_name', branchName);
      if (trxRef) formData.append('transaction_reference', trxRef);
      if (notes) formData.append('notes', notes);

      const preparedFiles = await Promise.all(receiptFiles.map(compressImageIfNeeded));
      preparedFiles.forEach((file) => formData.append('receipt_files', file));

      await api.applications.recordPayment(String(applicationId), formData);
      setReceiptsByPayment((previous) => {
        const remaining = { ...previous };
        delete remaining[receiptKey];
        return remaining;
      });

      const rowLabel = activeRow
        ? activeRow.is_rest_due || activeRow.row_type === 'rest_due'
          ? restLabel(activeRow)
          : `Installment #${activeRow.installment_no}`
        : CATEGORY_LABELS[category];

      resetEntry(category);
      setRecordedSummary(
        `${formatCurrency(numericAmount)} recorded against ${rowLabel}. It is now waiting for Accounts verification.`
      );
      loadLedger(false);
      if (onRecorded) onRecorded();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to record payment.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="py-16 text-center text-xs text-slate-400">Loading payment schedule...</div>
    );
  }

  if (loadError) {
    return (
      <Alert type="error">
        {loadError}{' '}
        <button type="button" onClick={() => loadLedger()} className="font-bold underline">
          Retry
        </button>
      </Alert>
    );
  }

  return (
    <>
    <form onSubmit={handleSubmit} className="space-y-4">
      {statusMsg && <Alert type={statusMsg.type}>{statusMsg.text}</Alert>}

      {recordedSummary && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 space-y-3">
          <div className="flex items-start gap-2">
            <Icons.CheckCircle className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Payment submitted successfully</p>
              <p className="text-xs text-emerald-800 mt-0.5">{recordedSummary}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href={backHref}
              className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Back to application
            </Link>
            <Button type="button" size="sm" variant="primary" onClick={() => resetEntry(category)}>
              Record another payment
            </Button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_340px] gap-4 items-start">
        <div className="space-y-4 min-w-0">
          {/* Step 1 — category */}
          <Card title="1. What are you collecting?" subtitle="Choose the payment head first.">
            {emiLocked && (
              <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <p>{emiLockReason}</p>
                <p className="mt-1 font-semibold">
                  Booking money still to clear: {formatCurrency(ledger?.booking_money_due ?? 0)}
                  {Boolean(ledger?.booking_money_pending) && (
                    <> · Awaiting Accounts: {formatCurrency(ledger?.booking_money_pending ?? 0)}</>
                  )}
                </p>
                <button type="button" onClick={() => loadLedger(false)} className="mt-1 font-semibold underline">
                  Refresh payment status
                </button>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {CATEGORIES.map((item) => {
                const blocked = item.id === 'installment' && emiLocked;
                const active = category === item.id && !blocked;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={blocked || isSubmitting}
                    aria-pressed={active}
                    onClick={() => resetEntry(item.id)}
                    className={`flex items-start gap-3 rounded-xl border p-3 text-left transition-all active:scale-[0.99] ${
                      blocked
                        ? 'cursor-not-allowed border-slate-200 bg-slate-50'
                        : active
                        ? 'border-[#008751] bg-emerald-50/70 ring-1 ring-[#008751]/30'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                        active ? 'bg-[#008751] text-white' : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {blocked ? <Icons.Lock className="w-4 h-4" /> : item.icon}
                    </span>
                    <span className="min-w-0">
                      <span className={`block text-xs font-bold ${active ? 'text-emerald-950' : 'text-slate-800'}`}>
                        {item.label}
                      </span>
                      <span className="block text-[11px] text-slate-500 mt-0.5">
                        {blocked ? 'Locked until booking money clears' : item.hint}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </Card>

          {/* Step 2 — installment */}
          {usesSchedule && rows.length > 0 ? (
            <Card
              title={category === 'booking_money' ? '2. Which booking payment are you collecting?' : '2. Which installment are you collecting?'}
              subtitle="Select a payment or attach its receipt directly on the row. Files are uploaded when you submit that payment."
            >
                <div className="space-y-2">
                  {rows.map((row) => {
                    const id = String(row.installment_no);
                    const active = selectedRow === id;
                    const isRestDue = Boolean(row.is_rest_due || row.row_type === 'rest_due');
                    const rowLabel = isRestDue ? restLabel(row) : `${category === 'booking_money' ? 'Booking payment' : 'Installment'} #${id}`;
                    const canSplitRow = isRestDue && row === rows[rows.length - 1] && rowBalanceInCents(row) > 0;
                    const attachmentCount = receiptsByPayment[receiptKeyFor(row)]?.length ?? 0;
                    const stillCollectible = Math.max(0, row.due_amount - row.pending_amount);
                    const fullyPaid = stillCollectible <= 0;
                    return (
                      <div
                        key={id}
                        className={`rounded-xl border transition-all ${
                          active
                            ? 'border-[#008751] bg-emerald-50/50 ring-1 ring-[#008751]/20'
                            : isRestDue
                            ? 'border-amber-300 bg-amber-50/60'
                            : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="flex flex-wrap items-center">
                         <button
                           type="button"
                           disabled={isSubmitting || categoryBlocked}
                           onClick={() => selectRow(row)}
                           className="flex flex-1 flex-wrap items-center justify-between gap-2 p-3 text-left"
                        >
                          <span className="flex items-center gap-3 min-w-0">
                            <span
                              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-[11px] font-bold ${
                                active
                                  ? 'border-[#008751] bg-[#008751] text-white'
                                  : 'border-slate-300 bg-white text-slate-600'
                              }`}
                            >
                              {isRestDue ? 'RD' : `#${id}`}
                            </span>
                            <span className="min-w-0">
                              <span className={`block text-xs font-bold ${isRestDue ? 'text-amber-950' : 'text-slate-900'}`}>
                                 {rowLabel}
                              </span>
                              <span className="block text-[11px] text-slate-500">
                                Due {formatScheduleDate(row.date)}
                                {row.status === 'partial' && ' · Partially paid'}
                                {row.status === 'paid' && ' · Fully paid'}
                                {row.pending_amount > 0 && ` · ${formatCurrency(row.pending_amount)} awaiting verification`}
                              </span>
                            </span>
                          </span>
                          <span className="flex items-center gap-4 sm:text-right shrink-0 pl-11 sm:pl-0">
                            <span>
                              <span className="block text-[10px] font-semibold uppercase text-slate-400">
                                Planned
                              </span>
                              <span className="text-[11px] font-semibold text-slate-700">
                                {formatCurrency(row.planned_amount)}
                              </span>
                            </span>
                            <span>
                              <span className="block text-[10px] font-semibold uppercase text-slate-400">
                                Remaining
                              </span>
                              <span
                                className={`text-xs font-bold ${
                                  fullyPaid ? 'text-emerald-700' : 'text-rose-700'
                                }`}
                              >
                                {formatCurrency(stillCollectible)}
                              </span>
                            </span>
                          </span>
                         </button>
                         <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                           <ReceiptPicker target={rowLabel} disabled={isSubmitting || categoryBlocked} onSelect={(files) => attachReceipts(files, row)} />
                           {canSplitRow && (
                             <Button type="button" size="sm" variant="outline" disabled={isSubmitting || row.pending_amount > 0} onClick={() => openSplit(row)}>
                               Split Rest Due
                             </Button>
                           )}
                           {canSplitRow && row.pending_amount > 0 && (
                             <span className="text-[11px] text-amber-800">Available after Accounts reviews the pending payment.</span>
                           )}
                           {attachmentCount > 0 && (
                             <span className="text-[11px] font-semibold text-emerald-700">
                               {attachmentCount} attached
                             </span>
                           )}
                         </div>
                        </div>

                        {active && (
                          <div className="border-t border-emerald-200/70 px-3 pb-3 pt-3 space-y-2.5">
                            <div className="flex flex-col sm:flex-row sm:items-end gap-2.5">
                              <div className="flex-1">
                                <label className="block text-[11px] font-bold text-slate-700 mb-1 uppercase tracking-wider">
                                  Amount received (BDT) <span className="text-rose-500">*</span>
                                </label>
                                <div className="relative">
                                  <span className="absolute left-3 top-2.5 text-slate-400 font-bold text-sm">৳</span>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0.01"
                                    required
                                    autoFocus
                                    value={amount}
                                    onChange={(event) => setAmount(event.target.value)}
                                    placeholder="Enter amount"
                                    className="w-full rounded-xl border border-slate-300 bg-white pl-7 pr-3 py-2.5 text-sm font-bold text-slate-900 focus:border-[#008751] focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                                  />
                                </div>
                              </div>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={stillCollectible <= 0}
                                onClick={() => setAmount(String(stillCollectible))}
                                className="shrink-0"
                              >
                                Pay full remaining
                              </Button>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                              <div className="rounded-lg bg-white border border-slate-200 p-2">
                                <span className="block text-slate-400 font-semibold uppercase text-[10px]">Earlier unpaid</span>
                                <span className="font-bold text-slate-800">{formatCurrency(row.carried_due)}</span>
                              </div>
                              <div className="rounded-lg bg-white border border-slate-200 p-2">
                                <span className="block text-slate-400 font-semibold uppercase text-[10px]">Due through this row</span>
                                <span className="font-bold text-slate-800">{formatCurrency(row.due_amount)}</span>
                              </div>
                              <div className="rounded-lg bg-white border border-slate-200 p-2">
                                <span className="block text-slate-400 font-semibold uppercase text-[10px]">Verified paid</span>
                                <span className="font-bold text-emerald-700">{formatCurrency(row.verified_paid)}</span>
                              </div>
                              <div className="rounded-lg bg-white border border-slate-200 p-2">
                                <span className="block text-slate-400 font-semibold uppercase text-[10px]">Pending clearance</span>
                                <span className="font-bold text-amber-700">{formatCurrency(row.pending_amount)}</span>
                              </div>
                            </div>
                            {receiptList}
                            {isRestDue && (
                              <p className="text-[11px] text-amber-800">
                                Any balance left after the last installment flows here. Partial payments can be
                                recorded against this row as many times as needed.
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
            </Card>
          ) : (
            <Card title="2. How much was received?" subtitle={`Enter the ${CATEGORY_LABELS[category].toLowerCase()} amount.`}>
              <div className="relative max-w-sm">
                <span className="absolute left-3.5 top-3 text-slate-400 font-bold">৳</span>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  placeholder="Enter amount"
                  className="w-full rounded-xl border border-slate-300 bg-white pl-8 pr-3 py-2.5 text-sm font-bold text-slate-900 focus:border-[#008751] focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                />
              </div>
            </Card>
          )}

          {/* Step 3 — details */}
          <Card title="3. Payment details" subtitle="These details are used by Accounts to verify the receipt.">
            <div className="space-y-4">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1.5 uppercase tracking-wider">
                  Payment method
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {METHODS.map((method) => (
                    <button
                      key={method.id}
                      type="button"
                      onClick={() => setPaymentMethod(method.id)}
                      className={`rounded-xl border px-3 py-2.5 text-xs font-semibold transition-all active:scale-[0.99] ${
                        paymentMethod === method.id
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {method.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1 uppercase tracking-wider">
                    Payment date
                  </label>
                  <DateInput
                    required
                    value={paymentDate}
                    onChange={(event) => setPaymentDate(event.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-xs font-medium text-slate-900 focus:border-[#008751] focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1 uppercase tracking-wider">
                    Transaction / cheque no. <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={trxRef}
                    onChange={(event) => setTrxRef(event.target.value)}
                    placeholder="e.g. CHQ-998811 or Trx ID"
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-xs font-medium text-slate-900 focus:border-[#008751] focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                  />
                </div>
              </div>

              {paymentMethod === 'bank_transfer' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">Bank name</label>
                    <input
                      type="text"
                      value={bankName}
                      onChange={(event) => setBankName(event.target.value)}
                      placeholder="e.g. City Bank / DBBL"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium focus:border-[#008751] focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">Branch name</label>
                    <input
                      type="text"
                      value={branchName}
                      onChange={(event) => setBranchName(event.target.value)}
                      placeholder="e.g. Gulshan Branch"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium focus:border-[#008751] focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                    />
                  </div>
                </div>
              )}

              {rows.length === 0 && (
                <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/80 p-3.5 space-y-2.5">
                  <ReceiptPicker target={CATEGORY_LABELS[category]} disabled={isSubmitting || categoryBlocked} onSelect={attachReceipts} />
                  {receiptList}
                  <p className="text-[11px] text-slate-500">
                    Attach a deposit slip or money receipt to send with this payment.
                  </p>
                </div>
              )}

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1 uppercase tracking-wider">
                  Notes <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder="Any note for Accounts verification..."
                  className="w-full resize-none rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-xs text-slate-900 focus:border-[#008751] focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                />
              </div>
            </div>
          </Card>
        </div>

        {/* Sticky summary */}
        <aside className="xl:sticky xl:top-24 space-y-3">
          <Card title="Collection summary">
            <dl className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-slate-500">Category</dt>
                <dd className="font-bold text-slate-900 text-right">{CATEGORY_LABELS[category]}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-slate-500">Applying to</dt>
                <dd className="font-bold text-slate-900 text-right">
                  {activeRow
                    ? activeRow.is_rest_due || activeRow.row_type === 'rest_due'
                       ? restLabel(activeRow)
                      : `Installment #${activeRow.installment_no}`
                    : usesSchedule && rows.length > 0
                    ? 'Select an installment'
                    : '—'}
                </dd>
              </div>
              {activeRow && (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-slate-500">Planned</dt>
                    <dd className="font-semibold text-slate-800">{formatCurrency(activeRow.planned_amount)}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-slate-500">Remaining before</dt>
                    <dd className="font-semibold text-rose-700">{formatCurrency(rowStillCollectible)}</dd>
                  </div>
                </>
              )}
              <div className="my-1 border-t border-slate-100" />
              <div className="flex items-center justify-between gap-3">
                <dt className="text-slate-500">This payment</dt>
                <dd className="text-base font-bold text-[#006B3E]">{formatCurrency(numericAmount)}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-slate-500">Receipts for this payment</dt>
                <dd className="font-semibold text-slate-800">{receiptFiles.length}</dd>
              </div>
              {activeRow && remainingAfter !== null && (
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-500">Remaining after</dt>
                  <dd className={`font-bold ${remainingAfter > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                    {formatCurrency(remainingAfter)}
                  </dd>
                </div>
              )}
            </dl>

            {activeRow && numericAmount > rowStillCollectible && (
              <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-800">
                {activeRow.pending_amount > 0
                  ? `Only ${formatCurrency(rowStillCollectible)} remains to collect on this row. ${formatCurrency(activeRow.pending_amount)} is already awaiting verification.`
                  : `This is more than the row's remaining balance. The excess will roll over to the next row.`}
              </p>
            )}

            <Button
              type="submit"
              variant="primary"
              isLoading={isSubmitting}
               disabled={categoryBlocked || numericAmount <= 0 || (usesSchedule && rows.length > 0 && !activeRow)}
              className="mt-4 w-full bg-[#008751] py-3 font-bold text-white hover:bg-[#006B3E]"
            >
              Submit for Accounts Clearance
            </Button>
          </Card>

          <div className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-[11px] text-sky-900">
            <div className="flex items-start gap-2">
              <Icons.AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
              <p>
                Recording a payment does not clear the balance immediately. The amount stays pending until the
                Accounts team verifies the receipt.
              </p>
            </div>
          </div>
        </aside>
      </div>

      {previewFile && <ReceiptPreview file={previewFile} onClose={() => setPreviewFile(null)} />}
    </form>
    {splitRow && (
      <Modal isOpen onClose={() => { if (!savingSplit) setSplitRow(null); }} title="Split Rest Due"
        description="Set the amounts and dates the customer agreed to. This does not record a payment.">
        <form onSubmit={saveSplit} className="space-y-4">
          <p className="text-sm font-semibold">Rest Due to split: {formatCurrency(rowBalanceInCents(splitRow) / 100)}</p>
          {splitRow.carried_due > 0 && <p className="text-xs text-slate-600">Earlier unpaid installments are not included in this split.</p>}
          {splitError && <Alert type="error">{splitError}</Alert>}
          {splitParts.map((part, index) => (
            <fieldset key={index} disabled={savingSplit} className="rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-xs font-semibold">Payment {index + 1}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {(['due_date', 'amount'] as const).map((field) => (
                  <label key={field} className="space-y-1 text-xs font-semibold text-slate-700">
                    <span>{field === 'due_date' ? 'Due date' : 'Amount (BDT)'}</span>
                    <input required type={field === 'due_date' ? 'date' : 'number'}
                      min={field === 'amount' ? '0.01' : undefined} step={field === 'amount' ? '0.01' : undefined}
                      value={part[field]} onChange={(event) => {
                        const value = event.currentTarget.value;
                        setSplitParts((current) => current.map((item, i) => i === index ? { ...item, [field]: value } : item));
                      }} className="block w-full rounded-lg border border-slate-300 p-2 text-sm" />
                  </label>
                ))}
              </div>
              {splitParts.length > 2 && <button type="button" onClick={() => setSplitParts((current) => current.filter((_, i) => i !== index))} className="mt-2 text-xs font-semibold text-rose-700">Remove payment {index + 1}</button>}
            </fieldset>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" size="sm" variant="outline" disabled={savingSplit || splitParts.length >= 24} onClick={() => setSplitParts((current) => [...current, { due_date: '', amount: '' }])}>Add payment date</Button>
            <span className="text-xs font-semibold">Total scheduled: {formatCurrency(splitTotal / 100)}</span>
          </div>
          <Button type="submit" variant="primary" isLoading={savingSplit}>Save Rest Due schedule</Button>
        </form>
      </Modal>
    )}
    </>
  );
};
