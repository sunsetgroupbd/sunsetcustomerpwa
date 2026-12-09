'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import type { PaymentAuditRecord } from '@/lib/types';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { SerialNumber } from '@/components/ui/SerialNumber';

const PAGE_SIZE = 50;
const columns = 'md:grid-cols-[2rem_minmax(0,1.5fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_4.5rem]';
const statusOptions = [
  { value: '', label: 'All statuses' },
  { value: 'pending_verification', label: 'Pending verification' },
  { value: 'verified', label: 'Verified' },
  { value: 'rejected', label: 'Rejected' },
];
const currency = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const money = (value?: number | null) => value == null ? '—' : `৳ ${currency.format(value)}`;
const label = (value: string) => value.replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());
const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
const dateTimeFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Dhaka' });

function formatDate(value: string | null, includeTime = false) {
  if (!value) return '—';
  // The API may serialize UTC database timestamps without an offset.
  const date = new Date(includeTime && !/(Z|[+-]\d{2}:\d{2})$/i.test(value) ? `${value}Z` : value);
  return Number.isNaN(date.getTime()) ? '—' : (includeTime ? dateTimeFormat : dateFormat).format(date);
}

function paymentType(tx: PaymentAuditRecord) {
  const category = tx.category === 'one_time_full' ? 'One-time full payment' : label(tx.category);
  if (tx.is_rest_due || tx.row_type === 'rest_due') return `${category} · Rest due`;
  return tx.installment_number == null ? category : `${category} #${tx.installment_number}`;
}

function DetailGroup({ title, fields }: { title: string; fields: [string, ReactNode][] }) {
  return (
    <section className="min-w-0 space-y-2">
      <h3 className="font-semibold text-slate-900">{title}</h3>
      <dl className="space-y-2">
        {fields.map(([name, value]) => (
          <div key={name} className="flex justify-between gap-3">
            <dt className="text-slate-600">{name}</dt>
            <dd className="min-w-0 text-right break-words font-medium text-slate-900">{value ?? '—'}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function PaymentRow({ tx, serial }: { tx: PaymentAuditRecord; serial: number }) {
  const isVerified = tx.status === 'verified';
  const statusColor = isVerified ? 'bg-emerald-50 text-emerald-800'
    : tx.status === 'rejected' ? 'bg-rose-50 text-rose-800'
    : tx.status === 'pending_verification' ? 'bg-amber-50 text-amber-900'
    : 'bg-slate-100 text-slate-700';

  return (
    <details className="group border-b border-slate-200 last:border-0">
      <summary className={`grid list-none cursor-pointer grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)] items-start gap-x-3 gap-y-2 px-3 py-3 text-xs hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-emerald-700 sm:px-4 md:items-center [&::-webkit-details-marker]:hidden ${columns}`}>
        <span className="row-span-3 md:row-span-1"><SerialNumber number={serial} /></span>
        <span className="min-w-0 break-words">
          <span className="block font-semibold text-slate-900">{tx.customer_name || 'Customer name unavailable'}</span>
          <span className="mt-0.5 block text-slate-600">{tx.customer_phone || 'No mobile on file'}</span>
          {tx.customer_id_number && <span className="mt-0.5 block text-slate-500">{tx.customer_id_number}</span>}
        </span>
        <span className="min-w-0 break-words">
          <span className="block font-medium text-slate-900">{tx.application_number}</span>
          <span className="mt-0.5 block text-slate-600">{paymentType(tx)} · #{tx.id}</span>
        </span>
        <span>
          <span className="block font-semibold tabular-nums text-slate-900"><span className="sr-only">Received: </span>{money(tx.paid_amount)}</span>
          <span className="mt-0.5 block text-slate-600"><span className="sr-only">Payment date: </span>{formatDate(tx.payment_date)}</span>
        </span>
        <span><span className={`inline-block rounded-full px-2 py-0.5 font-medium ${statusColor}`}>{label(tx.status)}</span></span>
        <span className="col-span-2 text-left font-semibold text-emerald-800 md:col-span-1 md:text-right">
          <span className="group-open:hidden">Details <span aria-hidden="true">▾</span></span>
          <span className="hidden group-open:inline">Hide <span aria-hidden="true">▴</span></span>
        </span>
      </summary>
      <div className="space-y-4 border-t border-slate-100 bg-slate-50 px-3 py-4 text-xs sm:px-4">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <DetailGroup title="Payment information" fields={[
            ['Project', tx.business_name || tx.business_code || '—'],
            ['Method', tx.payment_method ? label(tx.payment_method) : '—'],
            ['Transaction reference', tx.transaction_reference],
            ['Bank / branch', [tx.bank_name, tx.branch_name].filter(Boolean).join(' / ') || '—'],
            ['Company bank account', tx.company_bank_account],
            ['Receipts attached', tx.receipt_count],
          ]} />
          <div className="space-y-2">
            <DetailGroup title="Installment snapshot" fields={[
              ['Planned amount', money(tx.scheduled_amount)],
              ['Earlier unpaid', money(tx.carried_due)],
              ['Due after clearance', isVerified ? money(tx.outstanding_after) : 'Not cleared'],
            ]} />
            <p className="text-slate-500">Balance through this installment at clearance, not the current project balance. A dash means no snapshot was recorded.</p>
          </div>
          <DetailGroup title="Accounts review" fields={[
            ['Recorded by', tx.recorded_by_name],
            ['Recorded at (BD time)', formatDate(tx.created_at, true)],
            ['Reviewed by', tx.verified_by_name],
            ['Reviewed at (BD time)', formatDate(tx.reviewed_at, true)],
          ]} />
        </div>
        {tx.notes && <p className="whitespace-pre-wrap break-words text-slate-700"><strong>Notes:</strong> {tx.notes}</p>}
        {tx.rejection_reason && <p className="whitespace-pre-wrap break-words text-rose-800"><strong>Rejection reason:</strong> {tx.rejection_reason}</p>}
        <Link className="inline-block font-semibold text-emerald-800 underline" href={`/cr/applications/${tx.application_id}`} prefetch={false}>
          Open application
        </Link>
      </div>
    </details>
  );
}

function PaymentResults({ search, status }: { search: string; status: string }) {
  const [rows, setRows] = useState<PaymentAuditRecord[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [request, setRequest] = useState<{ beforeId?: number }>({});

  useEffect(() => {
    const controller = new AbortController();
    api.admin.getPaymentAuditRecords({ limit: PAGE_SIZE + 1, search, status, beforeId: request.beforeId }, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        setHasMore(page.length > PAGE_SIZE);
        setRows((previous) => [...previous, ...page.slice(0, PAGE_SIZE)]);
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [request, search, status]);

  const requestPage = (beforeId?: number) => {
    setError(false);
    setLoading(true);
    setRequest({ beforeId });
  };

  return (
    <div className="space-y-3">
      {rows.length > 0 && (
        <div className="rounded-xl border border-slate-200">
          <div aria-hidden="true" className={`hidden gap-3 rounded-t-xl border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-600 md:grid ${columns}`}>
            <span>#</span><span>Customer</span><span>Application / payment</span><span>Received / date</span><span>Status</span><span />
          </div>
          {rows.map((tx, index) => <PaymentRow key={tx.id} tx={tx} serial={index + 1} />)}
        </div>
      )}
      {loading && <p role="status" className="py-2 text-sm text-slate-600">Loading {rows.length ? 'older ' : ''}payments…</p>}
      {error && <Alert type="error">{rows.length ? 'Could not load older payments.' : 'Could not load payments.'}</Alert>}
      {!loading && !error && !rows.length && (
        <p role="status" className="rounded-xl border border-slate-200 py-8 text-center text-sm text-slate-600">
          {search || status ? 'No payments match these filters.' : 'No payments recorded.'}
        </p>
      )}
      {!loading && (error || hasMore) && (
        <Button type="button" variant="outline" size="sm" onClick={() => requestPage(error ? request.beforeId : rows[rows.length - 1]?.id)}>
          {error ? 'Retry' : 'Load older payments'}
        </Button>
      )}
    </div>
  );
}

export function PaymentAuditPanel() {
  const [searchInput, setSearchInput] = useState('');
  const [status, setStatus] = useState('');
  const search = useDebouncedValue(searchInput.trim());

  return (
    <Card>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
          <Input label="Search payments" type="search" maxLength={100} value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="Customer name, mobile, ID, application or reference" />
          <Select label="Verification status" value={status} options={statusOptions} onChange={(event) => setStatus(event.target.value)} />
        </div>
        <p className="text-xs text-slate-600">Newest records first. Only verified payments reduce the balance.</p>
        <PaymentResults key={JSON.stringify([search, status])} search={search} status={status} />
      </div>
    </Card>
  );
}
