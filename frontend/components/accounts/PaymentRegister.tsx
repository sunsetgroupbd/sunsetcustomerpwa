'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { Business, PaymentRegisterData, PaymentRegisterStatus, PaymentTransaction } from '@/lib/types';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Icons } from '@/components/ui/Icons';
import { DateInput } from '@/components/ui/DateInput';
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

type Preset = 'today' | 'this_month' | 'last_month' | 'this_year' | 'all' | 'custom';

const PRESETS: Array<{ key: Preset; label: string }> = [
  { key: 'today', label: 'Today' },
  { key: 'this_month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'this_year', label: 'This year' },
  { key: 'all', label: 'All' },
  { key: 'custom', label: 'Custom' },
];

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const presetRange = (key: Preset): { from: string; to: string } => {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const today = iso(now);
  switch (key) {
    case 'today':
      return { from: today, to: today };
    case 'this_month':
      return { from: iso(new Date(y, m, 1)), to: today };
    case 'last_month':
      return { from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) };
    case 'this_year':
      return { from: iso(new Date(y, 0, 1)), to: today };
    default:
      return { from: '', to: '' };
  }
};

const COPY: Record<PaymentRegisterStatus, { empty: string; dateBasis: string; defaultPreset: Preset }> = {
  pending_verification: { empty: 'No payment is waiting. New ones appear here automatically.', dateBasis: 'payment date', defaultPreset: 'all' },
  verified: { empty: 'No approved payments in this period.', dateBasis: 'approval date', defaultPreset: 'this_month' },
  rejected: { empty: 'No rejected payments in this period.', dateBasis: 'payment date', defaultPreset: 'this_month' },
};

interface Props {
  status: PaymentRegisterStatus;
  businesses: Business[];
  /** Changes when a payment was reviewed elsewhere, to reload. */
  reloadKey: number;
  onReview: (tx: PaymentTransaction) => void;
  /** Auto-refresh (pending queue). */
  liveRefresh?: boolean;
  onCount?: (count: number) => void;
}

export function PaymentRegister({ status, businesses, reloadKey, onReview, liveRefresh = false, onCount }: Props) {
  const copy = COPY[status];
  const [preset, setPreset] = useState<Preset>(copy.defaultPreset);
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [businessId, setBusinessId] = useState('');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);
  const [data, setData] = useState<PaymentRegisterData | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [receiptFor, setReceiptFor] = useState<PaymentTransaction | null>(null);

  const range = preset === 'custom' ? { from: customFrom, to: customTo } : presetRange(preset);
  const invalidRange = preset === 'custom' && !!customFrom && !!customTo && customFrom > customTo;
  const params = useMemo(
    () => ({
      status,
      search: debouncedSearch.trim() || undefined,
      business_id: businessId || undefined,
      date_from: range.from || undefined,
      date_to: range.to || undefined,
      limit: 500,
    }),
    [status, debouncedSearch, businessId, range.from, range.to]
  );
  const key = JSON.stringify(params);
  const isLoading = !invalidRange && loadedKey !== `${key}|${reloadKey}|${tick}`;

  useEffect(() => {
    if (invalidRange) return;
    const controller = new AbortController();
    const loadKey = `${key}|${reloadKey}|${tick}`;
    api.applications
      .paymentRegister(params, controller.signal)
      .then((res) => {
        setData(res);
        setError(null);
        onCount?.(res.total_count);
      })
      .catch((err: Error) => {
        if (err?.name !== 'AbortError') setError(err?.message || 'Could not load payments.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadedKey(loadKey);
      });
    return () => controller.abort();
    // onCount is a parent callback; key captures params.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, reloadKey, tick, invalidRange]);

  useEffect(() => {
    if (!liveRefresh) return;
    const timer = setInterval(() => setTick((t) => t + 1), 30000);
    return () => clearInterval(timer);
  }, [liveRefresh]);

  const items = data?.items || [];

  const downloadCsv = () => {
    if (!data) return;
    const head = [
      'Application', 'Customer', 'Mobile', 'Project', 'Payment for', 'Due date', 'Planned (BDT)', 'Paid (BDT)',
      'Left after (BDT)', 'Method', 'Bank', 'Trx / reference', 'Payment date', 'Recorded by',
      ...(status === 'verified' ? ['Receipt no.', 'Approved by', 'Approved at'] : []),
      ...(status === 'rejected' ? ['Rejected by', 'Reason'] : []),
    ];
    const lines = items.map((tx) => [
      tx.application_number || tx.application_id, tx.customer_name || '', tx.customer_phone || '', tx.project_name || '',
      paymentLabel(tx), tx.schedule_due_date ? bdDate(tx.schedule_due_date) : '', tx.scheduled_amount ?? '', tx.amount,
      tx.outstanding_after ?? '', methodLabel(tx.payment_method), [tx.bank_name, tx.branch_name].filter(Boolean).join(', '),
      tx.transaction_reference || '', bdDate(tx.payment_date), tx.recorded_by_name || '',
      ...(status === 'verified' ? [tx.receipt_number || '', tx.verified_by_name || '', bdDateTime(tx.accounts_verified_at)] : []),
      ...(status === 'rejected' ? [tx.verified_by_name || '', tx.rejection_reason || ''] : []),
    ]);
    const csv = [head, ...lines].map((cols) => cols.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `payments_${status}_${range.from || 'all'}_${range.to || 'all'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const inputClass =
    'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#008751]/30';

  return (
    <div className="space-y-3">
      {/* Filters */}
      <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
          {PRESETS.map((p) => (
            <button
              key={p.key}
              type="button"
              onClick={() => setPreset(p.key)}
              className={`whitespace-nowrap rounded-full border px-3 py-1 text-[11px] font-semibold transition-colors ${
                preset === p.key ? 'border-[#008751] bg-[#008751] text-white' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative lg:col-span-2">
            <Icons.Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Name, mobile, app no, Trx ID or receipt no."
              className={`${inputClass} pl-8`}
            />
          </div>
          <select value={businessId} onChange={(e) => setBusinessId(e.target.value)} className={inputClass}>
            <option value="">All projects</option>
            {businesses.map((b) => (
              <option key={b.id} value={String(b.id)}>
                {b.name}
              </option>
            ))}
          </select>
          {preset === 'custom' ? (
            <div className="grid grid-cols-2 gap-2">
              <DateInput value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} className={inputClass} />
              <DateInput value={customTo} onChange={(e) => setCustomTo(e.target.value)} className={inputClass} />
            </div>
          ) : (
            <p className="self-center text-[11px] text-slate-500">
              {range.from ? `${bdDate(range.from)} – ${bdDate(range.to)}` : 'All dates'} · by {copy.dateBasis}
            </p>
          )}
        </div>
        {invalidRange && <Alert type="warning">The start date must be on or before the end date.</Alert>}
      </div>

      {/* Totals */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-slate-200 bg-white px-4 py-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Payments</p>
          <p className="text-lg font-extrabold text-slate-900">{data ? data.total_count.toLocaleString('en-IN') : '…'}</p>
        </div>
        <div>
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total</p>
          <p className="text-lg font-extrabold text-slate-900">{data ? money(data.total_amount) : '…'}</p>
        </div>
        {data && data.by_method.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {data.by_method.map((m) => (
              <span key={m.method} className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600">
                {methodLabel(m.method)} {money(m.amount)}
              </span>
            ))}
          </div>
        )}
        <Button variant="outline" size="sm" onClick={downloadCsv} disabled={!data || items.length === 0} className="ml-auto flex items-center gap-1.5">
          <Icons.Download className="h-4 w-4" /> CSV
        </Button>
      </div>

      {error && <Alert type="error">{error}</Alert>}

      {/* List */}
      <div className={`overflow-hidden rounded-xl border border-slate-200 bg-white ${isLoading && data ? 'opacity-60' : ''}`}>
        {!data && isLoading ? (
          <div className="flex justify-center py-14">
            <Icons.Spinner className="h-6 w-6 animate-spin text-slate-400" />
          </div>
        ) : items.length === 0 ? (
          <p className="py-14 text-center text-xs text-slate-500">{copy.empty}</p>
        ) : (
          <>
            {/* Mobile cards */}
            <div className="divide-y divide-slate-100 md:hidden">
              {items.map((tx) => {
                const diff = planDifference(tx);
                return (
                  <button key={tx.id} type="button" onClick={() => onReview(tx)} className="block w-full p-3.5 text-left active:bg-slate-50">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-slate-900">{tx.customer_name || 'Customer'}</p>
                        <p className="text-[11px] text-slate-500">
                          {tx.application_number} · {paymentLabel(tx)}
                          {tx.schedule_due_date ? ` · due ${bdDate(tx.schedule_due_date)}` : ''}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="text-sm font-extrabold text-slate-900">{money(tx.amount)}</p>
                        {diff && <p className={`text-[10px] font-semibold ${diff.kind === 'short' ? 'text-rose-600' : 'text-sky-700'}`}>{diff.text}</p>}
                      </div>
                    </div>
                    <p className="mt-1.5 text-[11px] text-slate-500">
                      {methodLabel(tx.payment_method)}
                      {tx.transaction_reference ? ` · ${tx.transaction_reference}` : ''} · paid {bdDate(tx.payment_date)}
                      {status === 'verified' && tx.receipt_number ? ` · ${tx.receipt_number}` : ''}
                      {status === 'pending_verification' && paymentReceipts(tx).length === 0 ? ' · ⚠ no receipt' : ''}
                    </p>
                    {status === 'rejected' && tx.rejection_reason && (
                      <p className="mt-1 text-[11px] text-rose-600">Reason: {tx.rejection_reason}</p>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Desktop table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[980px] text-left text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5 font-bold">Customer / application</th>
                    <th className="px-3 py-2.5 font-bold">Payment for</th>
                    <th className="px-3 py-2.5 text-right font-bold">Planned</th>
                    <th className="px-3 py-2.5 text-right font-bold">Paid</th>
                    <th className="px-3 py-2.5 font-bold">Method / reference</th>
                    <th className="px-3 py-2.5 font-bold">Paid on</th>
                    <th className="px-3 py-2.5 font-bold">
                      {status === 'verified' ? 'Receipt' : status === 'rejected' ? 'Reason' : 'Slip'}
                    </th>
                    <th className="px-3 py-2.5 text-right font-bold" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((tx) => {
                    const diff = planDifference(tx);
                    const files = paymentReceipts(tx).length;
                    return (
                      <tr key={tx.id} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2.5">
                          <p className="font-bold text-slate-900">{tx.customer_name || '—'}</p>
                          <p className="text-[11px] text-slate-500">
                            {tx.application_number}
                            {tx.project_name ? ` · ${tx.project_name}` : ''}
                            {tx.customer_phone ? ` · ${tx.customer_phone}` : ''}
                          </p>
                        </td>
                        <td className="px-3 py-2.5">
                          <p className="font-semibold text-slate-800">
                            {paymentLabel(tx)}
                            {isPreviousRecord(tx) && <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold text-slate-500">PREVIOUS</span>}
                          </p>
                          <p className="text-[11px] text-slate-500">{tx.schedule_due_date ? `Due ${bdDate(tx.schedule_due_date)}` : '—'}</p>
                        </td>
                        <td className="px-3 py-2.5 text-right text-slate-600">{tx.scheduled_amount != null ? money(tx.scheduled_amount) : '—'}</td>
                        <td className="px-3 py-2.5 text-right">
                          <p className="font-extrabold text-slate-900">{money(tx.amount)}</p>
                          {diff && <p className={`text-[10px] font-semibold ${diff.kind === 'short' ? 'text-rose-600' : 'text-sky-700'}`}>{diff.text}</p>}
                        </td>
                        <td className="px-3 py-2.5">
                          <p className="font-medium text-slate-800">
                            {methodLabel(tx.payment_method)}
                            {tx.bank_name ? ` · ${tx.bank_name}` : ''}
                          </p>
                          <p className="font-mono text-[11px] text-slate-500">{tx.transaction_reference || '—'}</p>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-slate-600">
                          {bdDate(tx.payment_date)}
                          {status === 'verified' && (
                            <p className="text-[10px] text-slate-400">
                              approved {bdDate(tx.accounts_verified_at)}
                              {tx.verified_by_name ? ` · ${tx.verified_by_name}` : ''}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          {status === 'verified' ? (
                            tx.receipt_number ? (
                              <button
                                type="button"
                                onClick={() => setReceiptFor(tx)}
                                className="rounded-md bg-emerald-50 px-2 py-1 font-mono text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
                              >
                                {tx.receipt_number}
                              </button>
                            ) : (
                              '—'
                            )
                          ) : status === 'rejected' ? (
                            <p className="max-w-[220px] text-[11px] text-rose-600">{tx.rejection_reason || '—'}</p>
                          ) : files > 0 ? (
                            <span className="text-[11px] font-semibold text-emerald-700">✓ {files > 1 ? `${files} files` : 'Attached'}</span>
                          ) : (
                            <span className="text-[11px] font-semibold text-rose-600">Missing</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <Button
                            size="sm"
                            variant={status === 'pending_verification' ? 'primary' : 'outline'}
                            className={status === 'pending_verification' ? 'bg-[#008751] font-bold hover:bg-[#007043]' : ''}
                            onClick={() => onReview(tx)}
                          >
                            {status === 'pending_verification' ? 'Review' : 'View'}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
        {data && data.total_count > data.shown && (
          <p className="border-t border-slate-100 px-4 py-2 text-[11px] text-slate-400">
            Showing the latest {data.shown} of {data.total_count}. Totals above include all of them. Narrow the dates to see the rest.
          </p>
        )}
      </div>

      {receiptFor && (
        <OfficialMoneyReceipt applicationId={receiptFor.application_id} transactionId={receiptFor.id} onClose={() => setReceiptFor(null)} />
      )}
    </div>
  );
}
