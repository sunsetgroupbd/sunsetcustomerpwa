'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { CustomerReceipt } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Icons } from '@/components/ui/Icons';
import { OfficialMoneyReceipt } from '@/components/application-form/OfficialMoneyReceipt';

const formatMoney = (value: number) => `৳ ${Number(value || 0).toLocaleString('en-IN')}`;

const formatDate = (value?: string | null) => {
  if (!value) return '—';
  const d = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(d.getTime())) return value;
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
};

const receiptLabel = (r: CustomerReceipt) => {
  switch (r.category) {
    case 'booking_money':
      return 'Booking Money';
    case 'down_payment':
      return 'Down Payment';
    case 'installment':
      return r.installment_number ? `Installment #${r.installment_number}` : 'Installment';
    case 'one_time_full':
      return 'Full Payment';
    default:
      return 'Payment';
  }
};

export default function CustomerReceiptsPage() {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const [receipts, setReceipts] = useState<CustomerReceipt[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [project, setProject] = useState<string>('all');
  const [open, setOpen] = useState<CustomerReceipt | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.push('/login');
      return;
    }
    if (user.role !== 'customer') {
      router.push('/');
      return;
    }
    api.profile
      .receipts()
      .then((data) => {
        setReceipts(data?.receipts || []);
        setPendingCount(data?.pending_count || 0);
      })
      .catch((err: Error) => setError(err.message || 'Could not load your receipts.'))
      .finally(() => setIsLoading(false));
  }, [user, authLoading, router]);

  const projects = useMemo(() => {
    const seen = new Map<string, string>();
    receipts.forEach((r) => {
      const key = String(r.application_id);
      if (!seen.has(key)) {
        seen.set(key, [r.project_name, r.application_number].filter(Boolean).join(' · ') || `Application ${key}`);
      }
    });
    return Array.from(seen, ([key, label]) => ({ key, label }));
  }, [receipts]);

  const visible = useMemo(
    () => (project === 'all' ? receipts : receipts.filter((r) => String(r.application_id) === project)),
    [receipts, project]
  );
  const totalPaid = visible.reduce((sum, r) => sum + (r.amount || 0), 0);

  return (
    <DashboardShell
      title="My Money Receipts"
      subtitle="An official money receipt for every payment our Accounts team has approved."
      actions={
        <Link href="/customer/dashboard">
          <Button variant="outline" size="sm" className="flex items-center gap-1.5">
            <Icons.ArrowLeft className="w-4 h-4" />
            <span>Dashboard</span>
          </Button>
        </Link>
      }
    >
      <div className="space-y-5">
        {error && <Alert type="error">{error}</Alert>}

        {pendingCount > 0 && (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-800">
            <Icons.Clock className="mt-0.5 h-4 w-4 shrink-0" />
            <p className="text-xs sm:text-sm">
              <strong>{pendingCount}</strong> {pendingCount === 1 ? 'payment is' : 'payments are'} waiting for Accounts
              approval. {pendingCount === 1 ? 'Its' : 'Their'} money receipt will appear here once approved.
            </p>
          </div>
        )}

        {isLoading ? (
          <div className="flex items-center justify-center py-20 text-slate-500">
            <Icons.Spinner className="h-6 w-6 animate-spin" />
          </div>
        ) : receipts.length === 0 ? (
          !error && (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-14 text-center">
              <Icons.FileText className="mx-auto mb-3 h-10 w-10 text-slate-300" />
              <h3 className="text-base font-bold text-slate-800">No money receipts yet</h3>
              <p className="mx-auto mt-1 max-w-sm text-xs text-slate-500">
                When you make a payment and our Accounts team approves it, its money receipt will appear here.
              </p>
            </div>
          )
        ) : (
          <>
            {/* Summary */}
            <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-[#008751]">
                  <Icons.CheckCircle className="h-5 w-5" />
                </span>
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    {visible.length} money {visible.length === 1 ? 'receipt' : 'receipts'}
                  </p>
                  <p className="text-xs text-slate-500">Total approved: {formatMoney(totalPaid)}</p>
                </div>
              </div>

              {projects.length > 1 && (
                <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
                  {[{ key: 'all', label: 'All projects' }, ...projects].map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => setProject(p.key)}
                      className={`whitespace-nowrap rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                        project === p.key
                          ? 'border-[#008751] bg-[#008751] text-white'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Receipt list */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {visible.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => setOpen(r)}
                  className="group flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-xs transition hover:border-emerald-300 hover:shadow-md"
                >
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-[#008751]">
                    <Icons.FileText className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-start justify-between gap-2">
                      <span className="text-sm font-bold text-slate-900">{receiptLabel(r)}</span>
                      {r.amount != null && (
                        <span className="text-sm font-extrabold text-slate-900">{formatMoney(r.amount)}</span>
                      )}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-slate-500">
                      {[r.project_name, r.application_number].filter(Boolean).join(' · ')}
                    </span>
                    <span className="mt-2 flex items-center justify-between gap-2 text-[11px]">
                      <span className="text-slate-500">
                        {r.receipt_number && <span className="font-semibold text-slate-700">{r.receipt_number}</span>}
                        {r.receipt_number && ' · '}Paid {formatDate(r.payment_date)}
                      </span>
                      <span className="flex items-center gap-1 font-semibold text-[#008751] group-hover:underline">
                        <Icons.Eye className="h-3.5 w-3.5" />
                        View
                      </span>
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <OfficialMoneyReceipt
        applicationId={open?.application_id ?? null}
        transactionId={open?.transaction_id ?? null}
        onClose={() => setOpen(null)}
      />
    </DashboardShell>
  );
}
