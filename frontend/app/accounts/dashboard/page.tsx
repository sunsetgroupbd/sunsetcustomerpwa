'use client';

import React, { useEffect, useMemo, useRef, useState, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { Application, Business, PaymentTransaction } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { Textarea } from '@/components/ui/Textarea';
import { Alert } from '@/components/ui/Alert';
import { Icons } from '@/components/ui/Icons';
import { isPdfFile, PdfPreview } from '@/components/ui/PdfPreview';
import { PaymentLedgerTracker } from '@/components/application-form/PaymentLedgerTracker';
import { PaymentRegister } from '@/components/accounts/PaymentRegister';
import { PaymentReviewModal } from '@/components/accounts/PaymentReviewModal';
import { bdDate, fileUrl } from '@/components/accounts/payment-format';

type Tab = 'pending' | 'approved' | 'rejected' | 'all';
type AppFilter = 'all' | 'waiting' | 'cleared' | 'correction';

const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'pending', label: 'Waiting for approval' },
  { key: 'approved', label: 'Approved payments' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'all', label: 'Applications' },
];

const tabFromParam = (value: string | null): Tab => {
  if (value === 'approved' || value === 'verified') return 'approved';
  if (value === 'rejected') return 'rejected';
  if (value === 'all' || value === 'correction_required') return 'all';
  return 'pending';
};

const isWaitingApp = (a: Application) =>
  a.status === 'pending_accounts_verification' || (a.status === 'submitted' && !a.accounts_verified_at);

type DocItem = {
  id: number | string;
  document_type?: string;
  type?: string;
  verification_status?: string;
  original_filename?: string;
  mime_type?: string;
  download_url?: string;
  file_path?: string;
  url?: string;
};

function AccountsDashboardContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tab = tabFromParam(searchParams ? searchParams.get('tab') : null);
  const { user, isLoading: authLoading } = useAuth();
  const allowed = !!user && (user.role === 'accounts' || user.role === 'admin');

  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [reviewing, setReviewing] = useState<PaymentTransaction | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Applications tab
  const [applications, setApplications] = useState<Application[]>([]);
  const [appsLoading, setAppsLoading] = useState(false);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);
  const [division, setDivision] = useState('');
  const [appFilter, setAppFilter] = useState<AppFilter>('all');
  const loadSeq = useRef(0);

  // Application inspection
  const [selectedApp, setSelectedApp] = useState<Application | null>(null);
  const [appDocs, setAppDocs] = useState<DocItem[]>([]);
  const [appPendingPayments, setAppPendingPayments] = useState<number | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [isClearing, setIsClearing] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  useEffect(() => {
    if (!authLoading && !allowed) router.push('/login');
  }, [authLoading, allowed, router]);

  useEffect(() => {
    if (!allowed) return;
    api.businesses.list().then(setBusinesses).catch(() => setBusinesses([]));
  }, [allowed]);

  // Keep the "waiting" badge up to date on every tab.
  useEffect(() => {
    if (!allowed) return;
    let stale = false;
    api.applications
      .paymentRegister({ status: 'pending_verification', limit: 1 })
      .then((res) => {
        if (!stale) setPendingCount(res.total_count);
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [allowed, reloadKey]);

  useEffect(() => {
    if (!allowed || tab !== 'all') return;
    const seq = ++loadSeq.current;
    let stale = false;
    Promise.resolve()
      .then(() => {
        if (!stale) setAppsLoading(true);
        return api.applications.list({ search: debouncedSearch.trim() || undefined, business_id: division || undefined, limit: 100 });
      })
      .then((res) => {
        if (stale || seq !== loadSeq.current) return;
        const r = res as unknown as { items?: Application[]; data?: Application[] } | Application[];
        setApplications(Array.isArray(r) ? r : r.items || r.data || []);
      })
      .catch(() => {
        if (!stale) setApplications([]);
      })
      .finally(() => {
        if (!stale && seq === loadSeq.current) setAppsLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [allowed, tab, debouncedSearch, division, reloadKey]);

  const goTab = (next: Tab) => router.push(next === 'pending' ? '/accounts/dashboard' : `/accounts/dashboard?tab=${next}`);

  const reviewed = (message: string) => {
    setNotice(message);
    setReloadKey((k) => k + 1);
  };

  const filteredApps = useMemo(
    () =>
      applications.filter((a) => {
        if (appFilter === 'waiting') return isWaitingApp(a);
        if (appFilter === 'cleared') return !!a.accounts_verified_at;
        if (appFilter === 'correction') return a.status === 'payment_correction_required';
        return true;
      }),
    [applications, appFilter]
  );

  // ---------------------------------------------------------- application inspection

  const openApp = async (app: Application) => {
    setSelectedApp(app);
    setAppDocs([]);
    setAppPendingPayments(null);
    setInspectError(null);
    try {
      const [docs, pending] = await Promise.all([
        api.applications.getDocuments(String(app.id)),
        api.applications.paymentRegister({ status: 'pending_verification', search: app.application_number || undefined, limit: 50 }),
      ]);
      const list = (Array.isArray(docs) ? docs : (docs as unknown as { data?: DocItem[] })?.data || []) as DocItem[];
      setAppDocs(list);
      setAppPendingPayments(pending.items.filter((t) => String(t.application_id) === String(app.id)).length);
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'Could not load this application.');
    }
  };

  // A receipt uploaded on the application itself (no payment entry): the old clearance path.
  const receiptDoc = useMemo(
    () =>
      appDocs.find((d) => {
        const t = (d.document_type || d.type || '').toLowerCase();
        return (t === 'money_receipt' || t === 'payment_proof') && d.verification_status !== 'verified';
      }),
    [appDocs]
  );
  const needsDocumentClearance = !!selectedApp && isWaitingApp(selectedApp) && appPendingPayments === 0;

  const clearByDocument = async (approve: boolean) => {
    if (!selectedApp) return;
    if (!approve && !rejectReason.trim()) return;
    setIsClearing(true);
    setInspectError(null);
    try {
      if (receiptDoc) {
        await api.applications.verifyDocument(String(selectedApp.id), String(receiptDoc.id), approve ? 'verified' : 'rejected', approve ? undefined : rejectReason.trim());
      } else {
        await api.applications.updateStatus(
          String(selectedApp.id),
          approve ? 'under_review' : 'payment_correction_required',
          approve ? 'Payment cleared by Accounts.' : rejectReason.trim()
        );
      }
      setRejectOpen(false);
      setRejectReason('');
      setSelectedApp(null);
      reviewed(approve ? 'Application cleared by Accounts.' : 'Sent back to CR for payment correction.');
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setIsClearing(false);
    }
  };

  const docUrl = (d?: DocItem) => fileUrl(d?.download_url || d?.file_path || d?.url || '');

  return (
    <DashboardShell
      title="Accounts"
      subtitle="Check each payment against its EMI / installment and its own slip, then approve or reject."
      actions={
        <Button variant="outline" size="sm" onClick={() => setReloadKey((k) => k + 1)}>
          <Icons.Refresh className="mr-1.5 h-4 w-4" />
          Refresh
        </Button>
      }
    >
      <div className="space-y-4">
        <div className="w-full overflow-x-auto no-scrollbar">
          <div className="flex min-w-max items-center gap-1 rounded-xl border border-slate-200 bg-slate-100/80 p-1">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => goTab(t.key)}
                className={`flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-all sm:py-1.5 ${
                  tab === t.key ? 'bg-white font-bold text-slate-900 shadow-xs' : 'text-slate-600 hover:bg-white/60'
                }`}
              >
                {t.label}
                {t.key === 'pending' && pendingCount != null && pendingCount > 0 && (
                  <span className="rounded-full bg-amber-100 px-1.5 text-[10px] font-bold text-amber-900">{pendingCount}</span>
                )}
              </button>
            ))}
          </div>
        </div>

        {notice && (
          <Alert type="success">
            <div className="flex items-center justify-between gap-2">
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)} className="text-emerald-700">
                <Icons.X className="h-4 w-4" />
              </button>
            </div>
          </Alert>
        )}

        {tab === 'pending' && (
          <PaymentRegister
            key="pending"
            status="pending_verification"
            businesses={businesses}
            reloadKey={reloadKey}
            onReview={setReviewing}
            onCount={setPendingCount}
            liveRefresh
          />
        )}
        {tab === 'approved' && (
          <PaymentRegister key="approved" status="verified" businesses={businesses} reloadKey={reloadKey} onReview={setReviewing} />
        )}
        {tab === 'rejected' && (
          <PaymentRegister key="rejected" status="rejected" businesses={businesses} reloadKey={reloadKey} onReview={setReviewing} />
        )}

        {tab === 'all' && (
          <div className="space-y-3">
            <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3">
              <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
                {(
                  [
                    ['all', 'All'],
                    ['waiting', 'Waiting for Accounts'],
                    ['cleared', 'Cleared'],
                    ['correction', 'Sent back to CR'],
                  ] as Array<[AppFilter, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setAppFilter(key)}
                    className={`whitespace-nowrap rounded-full border px-3 py-1 text-[11px] font-semibold ${
                      appFilter === key ? 'border-[#008751] bg-[#008751] text-white' : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="relative sm:col-span-2">
                  <Icons.Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Name, mobile or application no."
                    className="w-full rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                  />
                </div>
                <select
                  value={division}
                  onChange={(e) => setDivision(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                >
                  <option value="">All projects</option>
                  {businesses.map((b) => (
                    <option key={b.id} value={String(b.id)}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              {appsLoading && applications.length === 0 ? (
                <div className="flex justify-center py-14">
                  <Icons.Spinner className="h-6 w-6 animate-spin text-slate-400" />
                </div>
              ) : filteredApps.length === 0 ? (
                <p className="py-14 text-center text-xs text-slate-500">No applications found.</p>
              ) : (
                <div className={`divide-y divide-slate-100 ${appsLoading ? 'opacity-60' : ''}`}>
                  {filteredApps.map((app) => (
                    <button
                      key={app.id}
                      type="button"
                      onClick={() => openApp(app)}
                      className="flex w-full flex-col gap-1 px-4 py-3 text-left hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-slate-900">
                          {app.customer_name || app.applicant_info?.full_name_en || app.customer?.full_name || '—'}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {app.application_number || app.reference_number} · {app.business_name || app.business?.name || '—'}
                          {(app.customer_phone || app.applicant_info?.mobile_number) && ` · ${app.customer_phone || app.applicant_info?.mobile_number}`}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {app.accounts_verified_at ? (
                          <span className="text-[11px] font-semibold text-emerald-700">✓ Cleared {bdDate(app.accounts_verified_at)}</span>
                        ) : app.status === 'payment_correction_required' ? (
                          <span className="text-[11px] font-semibold text-rose-600">Sent back to CR</span>
                        ) : isWaitingApp(app) ? (
                          <span className="text-[11px] font-semibold text-amber-700">Waiting for Accounts</span>
                        ) : null}
                        <Badge status={app.status} className="text-[10px]" />
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <PaymentReviewModal payment={reviewing} onClose={() => setReviewing(null)} onReviewed={reviewed} />

      {/* Application: every EMI and installment, approved one payment at a time */}
      <Modal
        isOpen={!!selectedApp}
        onClose={() => setSelectedApp(null)}
        title={`${selectedApp?.application_number || selectedApp?.reference_number || ''} · ${
          selectedApp?.customer_name || selectedApp?.applicant_info?.full_name_en || 'Customer'
        }`}
        description="Payments are approved one by one in the list below. Each approval issues its own money receipt."
        maxWidth="4xl"
      >
        {selectedApp && (
          <div className="space-y-4 text-xs">
            {inspectError && <Alert type="error">{inspectError}</Alert>}

            {needsDocumentClearance && (
              <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
                <p className="font-bold text-amber-900">This application is waiting for Accounts but has no payment entry to approve.</p>
                <p className="text-[11px] text-amber-800">
                  {receiptDoc ? 'A receipt was uploaded on the application. Check it and clear the application, or send it back.' : 'No receipt is uploaded. Send it back so CR records the payment.'}
                </p>
                {receiptDoc &&
                  (isPdfFile(docUrl(receiptDoc), receiptDoc.original_filename, receiptDoc.mime_type) ? (
                    <PdfPreview url={docUrl(receiptDoc)} fileName={receiptDoc.original_filename} heightClass="h-72" />
                  ) : (
                    <a href={docUrl(receiptDoc)} target="_blank" rel="noopener noreferrer" className="flex h-64 items-center justify-center rounded-lg bg-slate-950 p-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={docUrl(receiptDoc)} alt="Receipt" className="max-h-full w-auto rounded object-contain" />
                    </a>
                  ))}
                {rejectOpen ? (
                  <div className="space-y-2">
                    <Textarea label="Why is it sent back?" required rows={2} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setRejectOpen(false)} disabled={isClearing}>
                        Back
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => clearByDocument(false)} isLoading={isClearing} disabled={!rejectReason.trim() || isClearing}>
                        Send back to CR
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="outline" className="border-rose-200 text-rose-600" onClick={() => setRejectOpen(true)} disabled={isClearing}>
                      Send back to CR
                    </Button>
                    {receiptDoc && (
                      <Button size="sm" className="bg-[#008751] font-bold hover:bg-[#007043]" onClick={() => clearByDocument(true)} isLoading={isClearing} disabled={isClearing}>
                        Clear application
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}

            <PaymentLedgerTracker applicationId={selectedApp.id} canVerifyPayment onPaymentUpdated={() => setReloadKey((k) => k + 1)} />

            <div className="flex justify-end border-t border-slate-100 pt-3">
              <Link
                href={`/cr/applications/${selectedApp.id}`}
                target="_blank"
                className="inline-flex items-center gap-1 text-xs font-bold text-[#008751] hover:underline"
              >
                Full application <Icons.ExternalLink className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        )}
      </Modal>
    </DashboardShell>
  );
}

export default function AccountsDashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50">
          <Icons.Spinner className="h-8 w-8 text-[#008751]" />
        </div>
      }
    >
      <AccountsDashboardContent />
    </Suspense>
  );
}
