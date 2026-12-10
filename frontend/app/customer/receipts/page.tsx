'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { CustomerReceipt, CustomerReceiptFile } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { Icons } from '@/components/ui/Icons';

const fileUrl = (url: string) => {
  if (!url) return '';
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  const backendBase = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000/api/v1').replace('/api/v1', '');
  return `${backendBase}${url.startsWith('/') ? '' : '/'}${url}`;
};

const isImage = (file: CustomerReceiptFile) =>
  file.mime_type
    ? file.mime_type.startsWith('image/')
    : /\.(jpe?g|png|webp|gif|heic)$/i.test(file.file_name || file.url);

const formatMoney = (value: number) => `৳ ${Number(value || 0).toLocaleString('en-IN')}`;

const formatDate = (value?: string | null) => {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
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
    case 'other':
      return 'Other Payment';
    default:
      return 'Money Receipt';
  }
};

function ReceiptThumb({ file, extra }: { file?: CustomerReceiptFile; extra: number }) {
  return (
    <div className="relative aspect-[4/3] w-full overflow-hidden bg-slate-100">
      {file && isImage(file) ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={fileUrl(file.url)} alt={file.file_name} loading="lazy" className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-slate-500">
          <Icons.FileText className="h-10 w-10 text-rose-500" />
          <span className="text-[11px] font-semibold">PDF receipt</span>
        </div>
      )}
      {extra > 0 && (
        <span className="absolute right-2 top-2 rounded-full bg-slate-900/75 px-2 py-0.5 text-[10px] font-bold text-white">
          +{extra} more
        </span>
      )}
    </div>
  );
}

export default function CustomerReceiptsPage() {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const [receipts, setReceipts] = useState<CustomerReceipt[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [project, setProject] = useState<string>('all');
  const [viewing, setViewing] = useState<{ receipt: CustomerReceipt; index: number } | null>(null);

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
  const totalApproved = visible.reduce((sum, r) => sum + (r.amount || 0), 0);

  const current = viewing ? viewing.receipt.files[viewing.index] : null;

  return (
    <DashboardShell
      title="My Money Receipts"
      subtitle="Your payment receipts, shown here after our Accounts team approves them."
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
              <strong>{pendingCount}</strong> {pendingCount === 1 ? 'receipt is' : 'receipts are'} waiting for Accounts
              approval. {pendingCount === 1 ? 'It' : 'They'} will appear here once approved.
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
              <h3 className="text-base font-bold text-slate-800">No approved receipts yet</h3>
              <p className="mx-auto mt-1 max-w-sm text-xs text-slate-500">
                When you make a payment and our Accounts team approves it, the money receipt will appear here.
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
                    {visible.length} approved {visible.length === 1 ? 'receipt' : 'receipts'}
                  </p>
                  {totalApproved > 0 && (
                    <p className="text-xs text-slate-500">Total approved: {formatMoney(totalApproved)}</p>
                  )}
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

            {/* Receipt cards */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {visible.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => r.files.length > 0 && setViewing({ receipt: r, index: 0 })}
                  className="group overflow-hidden rounded-2xl border border-slate-200 bg-white text-left shadow-xs transition hover:border-emerald-300 hover:shadow-md"
                >
                  <ReceiptThumb file={r.files[0]} extra={Math.max(0, r.files.length - 1)} />
                  <div className="space-y-2 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-900">{receiptLabel(r)}</p>
                        <p className="truncate text-[11px] text-slate-500">
                          {[r.project_name, r.application_number].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                        <Icons.Check className="h-3 w-3" />
                        Approved
                      </span>
                    </div>
                    <div className="flex items-end justify-between gap-2">
                      <div>
                        {r.amount != null && (
                          <p className="text-lg font-extrabold text-slate-900">{formatMoney(r.amount)}</p>
                        )}
                        <p className="text-[11px] text-slate-500">Paid on {formatDate(r.payment_date)}</p>
                      </div>
                      <span className="flex items-center gap-1 text-[11px] font-semibold text-[#008751] group-hover:underline">
                        <Icons.Eye className="h-3.5 w-3.5" />
                        View
                      </span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <Modal
        isOpen={!!viewing}
        onClose={() => setViewing(null)}
        title={viewing ? receiptLabel(viewing.receipt) : 'Receipt'}
        description={
          viewing
            ? [
                viewing.receipt.amount != null ? formatMoney(viewing.receipt.amount) : null,
                `Paid on ${formatDate(viewing.receipt.payment_date)}`,
                viewing.receipt.verified_at ? `Approved ${formatDate(viewing.receipt.verified_at)}` : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        maxWidth="3xl"
      >
        {viewing && current && (
          <div className="space-y-4">
            <div className="flex max-h-[70vh] w-full items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-100 p-2">
              {isImage(current) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={fileUrl(current.url)} alt={current.file_name} className="max-h-[66vh] w-auto object-contain" />
              ) : (
                <div className="py-10 text-center">
                  <Icons.FileText className="mx-auto mb-3 h-16 w-16 text-rose-500" />
                  <p className="text-sm font-bold text-slate-800">{current.file_name}</p>
                  <p className="text-xs text-slate-500">PDF receipt</p>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              {viewing.receipt.files.length > 1 ? (
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={viewing.index === 0}
                    onClick={() => setViewing({ ...viewing, index: viewing.index - 1 })}
                  >
                    <Icons.ArrowLeft className="h-4 w-4" />
                  </Button>
                  <span className="text-xs font-semibold text-slate-600">
                    {viewing.index + 1} of {viewing.receipt.files.length}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={viewing.index === viewing.receipt.files.length - 1}
                    onClick={() => setViewing({ ...viewing, index: viewing.index + 1 })}
                  >
                    <Icons.ArrowRight className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <span />
              )}
              <a
                href={fileUrl(current.url)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B3E] px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-[#005230]"
              >
                <Icons.Download className="h-4 w-4" />
                <span>Open / Download</span>
              </a>
            </div>
          </div>
        )}
      </Modal>
    </DashboardShell>
  );
}
