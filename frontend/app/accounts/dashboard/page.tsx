'use client';

import React, { useEffect, useRef, useState, useMemo, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { Application, Business, PaymentTransaction } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { SerialCell, SerialHeading, SerialNumber } from '@/components/ui/SerialNumber';
import { Modal } from '@/components/ui/Modal';
import { Textarea } from '@/components/ui/Textarea';
import { Alert } from '@/components/ui/Alert';
import { Icons } from '@/components/ui/Icons';
import { PaymentLedgerTracker } from '@/components/application-form/PaymentLedgerTracker';

type AccountsTab = 'pending' | 'verified' | 'correction_required' | 'all';

function AccountsDashboardContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tabParam = searchParams ? searchParams.get('tab') : null;
  const { user, isLoading: authLoading } = useAuth();

  const [applications, setApplications] = useState<Application[]>([]);
  const [pendingPayments, setPendingPayments] = useState<PaymentTransaction[]>([]);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);
  // Search text used by the last request, and a counter so a slow older response
  // never overwrites the results of a newer search.
  const lastSearchRef = useRef('');
  const loadSeqRef = useRef(0);
  const [activeTab, setActiveTab] = useState<AccountsTab>(() => {
    if (tabParam === 'all') return 'all';
    if (tabParam === 'verified') return 'verified';
    if (tabParam === 'correction_required') return 'correction_required';
    return 'pending';
  });
  const [selectedDivision, setSelectedDivision] = useState('');

  // Keep activeTab in sync with URL searchParams (e.g. when clicking top nav "All Applications" / ?tab=all)
  useEffect(() => {
    if (tabParam === 'all') {
      setActiveTab('all');
    } else if (tabParam === 'verified') {
      setActiveTab('verified');
    } else if (tabParam === 'correction_required') {
      setActiveTab('correction_required');
    } else if (!tabParam) {
      setActiveTab('pending');
    }
  }, [tabParam]);

  const handleTabChange = (tab: AccountsTab) => {
    setActiveTab(tab);
    if (tab === 'all') {
      router.push('/accounts/dashboard?tab=all');
    } else if (tab === 'pending') {
      router.push('/accounts/dashboard');
    } else {
      router.push(`/accounts/dashboard?tab=${tab}`);
    }
  };

  // Receipt Verification & Inspection modal
  const [selectedApp, setSelectedApp] = useState<Application | null>(null);
  const [appDocs, setAppDocs] = useState<any[]>([]);
  const [isLoadingDocs, setIsLoadingDocs] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [actionSuccessMsg, setActionSuccessMsg] = useState<string | null>(null);
  const [actionErrorMsg, setActionErrorMsg] = useState<string | null>(null);

  // Reject / payment correction modal
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');

  const refreshPaymentQueue = async () => {
    try {
      const queueRes = await api.applications.getPaymentQueue('pending_verification');
      setPendingPayments(Array.isArray(queueRes) ? queueRes : ((queueRes as any)?.data || []));
    } catch (err) {
      console.error('Failed to refresh payment queue', err);
    }
  };

  const loadData = async (searchTerm = search, division = selectedDivision) => {
    const seq = ++loadSeqRef.current;
    lastSearchRef.current = searchTerm.trim();
    setIsLoading(true);
    try {
      const [appRes, bizRes, queueRes] = await Promise.all([
        api.applications.list({
          search: searchTerm.trim() || undefined,
          business_id: division || undefined,
          limit: 100,
        }),
        api.businesses.list().catch(() => []),
        api.applications.getPaymentQueue('pending_verification').catch(() => []),
      ]);
      if (seq !== loadSeqRef.current) return;
      const apps = Array.isArray(appRes) ? appRes : ((appRes as any)?.items || (appRes as any)?.data || []);
      setApplications(apps);
      setBusinesses(bizRes);
      setPendingPayments(Array.isArray(queueRes) ? queueRes : ((queueRes as any)?.data || []));
    } catch (err) {
      console.error('Failed to load accounts queue', err);
    } finally {
      if (seq === loadSeqRef.current) setIsLoading(false);
    }
  };

  // Search as you type: reload the list once typing pauses.
  useEffect(() => {
    if (!user || debouncedSearch.trim() === lastSearchRef.current) return;
    loadData(debouncedSearch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  useEffect(() => {
    if (!authLoading && (!user || (user.role !== 'accounts' && user.role !== 'admin'))) {
      router.push('/login');
      return;
    }
    if (user) {
      loadData();
    }
  }, [user, authLoading, router]);

  // Keep the Accounts dashboard in sync with newly recorded payment requests
  // even while the page stays open.
  useEffect(() => {
    if (!user || (user.role !== 'accounts' && user.role !== 'admin')) return;
    const interval = setInterval(refreshPaymentQueue, 30000);
    return () => clearInterval(interval);
  }, [user]);

  const handleInspectApp = async (app: Application) => {
    setSelectedApp(app);
    setIsLoadingDocs(true);
    setActionSuccessMsg(null);
    setActionErrorMsg(null);
    try {
      const docsRes = await api.applications.getDocuments(String(app.id));
      const list = Array.isArray(docsRes) ? docsRes : (docsRes as any)?.data || [];
      setAppDocs(list);
    } catch (err: any) {
      setActionErrorMsg(err.message || 'Failed to load application documents.');
    } finally {
      setIsLoadingDocs(false);
    }
  };

  const handleInspectPayment = async (tx: PaymentTransaction) => {
    const existing = applications.find((app) => String(app.id) === String(tx.application_id));
    if (existing) {
      handleInspectApp(existing);
      return;
    }
    setActionSuccessMsg(null);
    setActionErrorMsg(null);
    try {
      const app = await api.applications.get(String(tx.application_id));
      handleInspectApp(app);
    } catch (err: any) {
      setActionErrorMsg(err.message || 'Failed to load the application for this payment.');
    }
  };

  const paymentCategoryLabel = (tx: PaymentTransaction) => {
    const label = (tx.category || 'payment').replaceAll('_', ' ');
    const titled = label.charAt(0).toUpperCase() + label.slice(1);
    return tx.installment_number ? `${titled} #${tx.installment_number}` : titled;
  };

  const moneyReceiptDoc = useMemo(() => {
    return appDocs.find((d) => {
      const t = (d.document_type || d.type || '').toLowerCase();
      return t === 'money_receipt' || t === 'payment_proof';
    });
  }, [appDocs]);

  const handleApproveReceipt = async () => {
    if (!selectedApp) return;
    setIsVerifying(true);
    setActionSuccessMsg(null);
    setActionErrorMsg(null);
    try {
      if (moneyReceiptDoc) {
        await api.applications.verifyDocument(String(selectedApp.id), String(moneyReceiptDoc.id), 'verified');
      } else {
        // Fallback: transition status directly
        await api.applications.updateStatus(String(selectedApp.id), 'under_review', 'Payment Receipt approved and cleared by Accounts.');
      }
      setActionSuccessMsg('Money receipt and payment approved! Application forwarded to Executive Admin / Subadmin review.');
      loadData();
      // refresh inspection doc status
      const docsRes = await api.applications.getDocuments(String(selectedApp.id));
      setAppDocs(Array.isArray(docsRes) ? docsRes : (docsRes as any)?.data || []);
    } catch (err: any) {
      setActionErrorMsg(err.message || 'Failed to approve payment receipt.');
    } finally {
      setIsVerifying(false);
    }
  };

  const handleRejectReceipt = async () => {
    if (!selectedApp || !rejectionReason.trim()) return;
    setIsVerifying(true);
    setActionSuccessMsg(null);
    setActionErrorMsg(null);
    try {
      if (moneyReceiptDoc) {
        await api.applications.verifyDocument(
          String(selectedApp.id),
          String(moneyReceiptDoc.id),
          'rejected',
          rejectionReason.trim()
        );
      } else {
        await api.applications.updateStatus(
          String(selectedApp.id),
          'payment_correction_required',
          rejectionReason.trim()
        );
      }
      setRejectModalOpen(false);
      setRejectionReason('');
      setActionSuccessMsg('Payment receipt rejected. CR notified for payment correction.');
      loadData();
      const docsRes = await api.applications.getDocuments(String(selectedApp.id));
      setAppDocs(Array.isArray(docsRes) ? docsRes : (docsRes as any)?.data || []);
    } catch (err: any) {
      setActionErrorMsg(err.message || 'Failed to reject payment receipt.');
    } finally {
      setIsVerifying(false);
    }
  };

  const getDocUrl = (doc: any) => {
    const rawUrl = doc?.download_url || doc?.file_path || doc?.url || '';
    if (!rawUrl) return '';
    if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) return rawUrl;
    const backendBase = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000/api/v1').replace('/api/v1', '');
    return `${backendBase}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
  };

  const cardTitle = useMemo(() => {
    switch (activeTab) {
      case 'all':
        return 'All Applications Master Directory';
      case 'verified':
        return 'Accounts-Cleared Applications';
      case 'correction_required':
        return 'Payment Correction Required Applications';
      case 'pending':
      default:
        return 'Applications for Payment Verification';
    }
  }, [activeTab]);

  const cardSubtitle = useMemo(() => {
    switch (activeTab) {
      case 'all':
        return 'Browsing all submitted, cleared, and under-review applications across divisions';
      case 'verified':
        return 'Applications with verified money receipts cleared for Admin sign-off';
      case 'correction_required':
        return 'Applications returned to CR officers due to receipt discrepancies';
      case 'pending':
      default:
        return 'Tap on any card to review money receipt & grant clearance';
    }
  }, [activeTab]);

  const filteredApps = useMemo(() => {
    return applications.filter((app) => {
      const st = (app.status || '').toLowerCase();
      if (activeTab === 'pending') {
        return st === 'pending_accounts_verification' || (st === 'submitted' && !app.accounts_verified_at);
      }
      if (activeTab === 'verified') {
        return app.accounts_verified_at !== null && app.accounts_verified_at !== undefined;
      }
      if (activeTab === 'correction_required') {
        return st === 'payment_correction_required';
      }
      return true;
    });
  }, [applications, activeTab]);

  const pendingPaymentTotal = useMemo(
    () => pendingPayments.reduce((sum, tx) => sum + Number(tx.amount || 0), 0),
    [pendingPayments]
  );

  const isRecentPayment = (createdAt?: string | null) => {
    if (!createdAt) return false;
    const created = new Date(createdAt).getTime();
    return Number.isFinite(created) && Date.now() - created < 24 * 60 * 60 * 1000;
  };

  const initials = (name?: string | null) => {
    if (!name) return '?';
    return name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join('');
  };

  return (
    <DashboardShell
      title="Accounts Department Review"
      subtitle="Verify customer money receipts and approve payment clearances before executive sign-off"
      actions={
        <div className="flex items-center gap-3">
          <Button variant="outline" size="sm" onClick={() => loadData()}>
            <Icons.Refresh className="w-4 h-4 mr-1.5" />
            Refresh
          </Button>
        </div>
      }
    >
      <div className="space-y-6">
        {/* KPI Summary Cards - Mobile scroll / Grid */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div
            onClick={() => handleTabChange('pending')}
            className={`p-3.5 sm:p-4 rounded-xl border cursor-pointer transition-all ${
              activeTab === 'pending' ? 'bg-amber-50 border-amber-300 shadow-xs ring-1 ring-amber-300' : 'bg-white border-slate-200 hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-[10px] sm:text-xs text-amber-800 font-bold uppercase tracking-wider">Pending</span>
              <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
            </div>
            <span className="text-xl sm:text-2xl font-bold text-amber-950 mt-1 block">
              {applications.filter((a) => a.status === 'pending_accounts_verification' || (a.status === 'submitted' && !a.accounts_verified_at)).length}
            </span>
            <span className="text-[10px] sm:text-[11px] text-amber-700 font-medium block truncate">Awaiting Receipt Clearance</span>
          </div>

          <div
            onClick={() => handleTabChange('verified')}
            className={`p-3.5 sm:p-4 rounded-xl border cursor-pointer transition-all ${
              activeTab === 'verified' ? 'bg-emerald-50 border-emerald-300 shadow-xs ring-1 ring-emerald-300' : 'bg-white border-slate-200 hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-[10px] sm:text-xs text-emerald-800 font-bold uppercase tracking-wider">Cleared</span>
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
            </div>
            <span className="text-xl sm:text-2xl font-bold text-emerald-950 mt-1 block">
              {applications.filter((a) => a.accounts_verified_at).length}
            </span>
            <span className="text-[10px] sm:text-[11px] text-emerald-700 font-medium block truncate">Cleared for Admin</span>
          </div>

          <div
            onClick={() => handleTabChange('correction_required')}
            className={`p-3.5 sm:p-4 rounded-xl border cursor-pointer transition-all ${
              activeTab === 'correction_required' ? 'bg-rose-50 border-rose-300 shadow-xs ring-1 ring-rose-300' : 'bg-white border-slate-200 hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-[10px] sm:text-xs text-rose-800 font-bold uppercase tracking-wider">Correction</span>
              <span className="w-2 h-2 rounded-full bg-rose-500" />
            </div>
            <span className="text-xl sm:text-2xl font-bold text-rose-950 mt-1 block">
              {applications.filter((a) => a.status === 'payment_correction_required').length}
            </span>
            <span className="text-[10px] sm:text-[11px] text-rose-700 font-medium block truncate">Returned to CR</span>
          </div>

          <div
            onClick={() => handleTabChange('all')}
            className={`p-3.5 sm:p-4 rounded-xl border cursor-pointer transition-all ${
              activeTab === 'all' ? 'bg-blue-50 border-blue-300 shadow-xs ring-1 ring-blue-300' : 'bg-white border-slate-200 hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-[10px] sm:text-xs text-slate-700 font-bold uppercase tracking-wider">All Applications</span>
              <span className="w-2 h-2 rounded-full bg-blue-500" />
            </div>
            <span className="text-xl sm:text-2xl font-bold text-slate-900 mt-1 block">{applications.length}</span>
            <span className="text-[10px] sm:text-[11px] text-slate-500 font-medium block truncate">Total submitted</span>
          </div>
        </div>

        {/* Mobile & Desktop Segmented Tab Switcher */}
        <div className="w-full overflow-x-auto no-scrollbar py-0.5">
          <div className="flex items-center gap-1.5 p-1 bg-slate-100/90 border border-slate-200/80 rounded-xl min-w-max">
            <button
              type="button"
              onClick={() => handleTabChange('pending')}
              className={`flex items-center gap-1.5 px-3.5 py-2 sm:py-1.5 rounded-lg text-xs font-semibold transition-all active:scale-[0.98] ${
                activeTab === 'pending'
                  ? 'bg-white text-amber-950 shadow-xs ring-1 ring-amber-400/30 font-bold'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${activeTab === 'pending' ? 'bg-amber-500 animate-pulse' : 'bg-amber-400'}`} />
              <span>Pending Clearance</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                activeTab === 'pending' ? 'bg-amber-100 text-amber-900' : 'bg-slate-200/80 text-slate-700'
              }`}>
                {applications.filter((a) => a.status === 'pending_accounts_verification' || (a.status === 'submitted' && !a.accounts_verified_at)).length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => handleTabChange('verified')}
              className={`flex items-center gap-1.5 px-3.5 py-2 sm:py-1.5 rounded-lg text-xs font-semibold transition-all active:scale-[0.98] ${
                activeTab === 'verified'
                  ? 'bg-white text-emerald-950 shadow-xs ring-1 ring-emerald-400/30 font-bold'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
              }`}
            >
              <Icons.CheckCircle className={`w-3.5 h-3.5 ${activeTab === 'verified' ? 'text-emerald-600' : 'text-slate-400'}`} />
              <span>Cleared</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                activeTab === 'verified' ? 'bg-emerald-100 text-emerald-900' : 'bg-slate-200/80 text-slate-700'
              }`}>
                {applications.filter((a) => a.accounts_verified_at).length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => handleTabChange('correction_required')}
              className={`flex items-center gap-1.5 px-3.5 py-2 sm:py-1.5 rounded-lg text-xs font-semibold transition-all active:scale-[0.98] ${
                activeTab === 'correction_required'
                  ? 'bg-white text-rose-950 shadow-xs ring-1 ring-rose-400/30 font-bold'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
              }`}
            >
              <Icons.AlertCircle className={`w-3.5 h-3.5 ${activeTab === 'correction_required' ? 'text-rose-600' : 'text-slate-400'}`} />
              <span>Correction</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                activeTab === 'correction_required' ? 'bg-rose-100 text-rose-900' : 'bg-slate-200/80 text-slate-700'
              }`}>
                {applications.filter((a) => a.status === 'payment_correction_required').length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => handleTabChange('all')}
              className={`flex items-center gap-1.5 px-3.5 py-2 sm:py-1.5 rounded-lg text-xs font-semibold transition-all active:scale-[0.98] ${
                activeTab === 'all'
                  ? 'bg-white text-blue-950 shadow-xs ring-1 ring-blue-400/30 font-bold'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
              }`}
            >
              <Icons.FileText className={`w-3.5 h-3.5 ${activeTab === 'all' ? 'text-blue-600' : 'text-slate-400'}`} />
              <span>All Applications</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                activeTab === 'all' ? 'bg-blue-100 text-blue-900' : 'bg-slate-200/80 text-slate-700'
              }`}>
                {applications.length}
              </span>
            </button>
          </div>
        </div>

        {/* Filter bar - Mobile app look */}
        <div className="bg-white p-2.5 sm:p-4 rounded-xl border border-slate-200 shadow-xs space-y-2 sm:space-y-0 sm:flex sm:items-center sm:justify-between sm:gap-3">
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-80">
              <input
                type="text"
                placeholder="Search name, phone, or application #..."
                className="text-xs pl-8 pr-3 py-2 border border-slate-300 rounded-lg w-full focus:outline-none focus:ring-2 focus:ring-[#008751]/30 font-medium"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadData()}
              />
              <Icons.Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
            </div>
            <Button size="sm" variant="secondary" onClick={() => loadData()} className="shrink-0">
              Search
            </Button>
          </div>

          <div className="w-full sm:w-auto">
            <select
              className="w-full sm:w-auto text-xs px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#008751]/30 font-medium bg-white"
              value={selectedDivision}
              onChange={(e) => {
                setSelectedDivision(e.target.value);
                loadData(search, e.target.value);
              }}
            >
              <option value="">All Divisions</option>
              {businesses.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.code})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Individual payment requests awaiting Accounts verification (Pending tab only) */}
        {activeTab === 'pending' && (
        <Card
          className="border-amber-200/70"
          title="Payment Requests Awaiting Verification"
          subtitle="Every newly recorded payment, including additional booking-money payments on active applications"
          action={
            <div className="flex items-center gap-2 sm:gap-3">
              <div className="hidden sm:text-right">
                <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Pending value
                </span>
                <span className="block text-sm font-bold text-slate-900">
                  ৳ {pendingPaymentTotal.toLocaleString('en-BD', { maximumFractionDigits: 0 })}
                </span>
              </div>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-200">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                {pendingPayments.length} pending
              </span>
            </div>
          }
        >
          {pendingPayments.length === 0 ? (
            <div className="py-12 flex flex-col items-center justify-center text-center">
              <div className="w-11 h-11 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center">
                <Icons.CheckCircle className="w-5 h-5" />
              </div>
              <p className="text-xs font-bold text-slate-700 mt-2.5">All payment requests cleared</p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                New requests from CR officers will appear here automatically.
              </p>
            </div>
          ) : (
            <>
              {/* Mobile cards */}
              <div className="md:hidden space-y-3">
                {pendingPayments.map((tx, index) => {
                  const hasReceipt = Boolean(tx.receipt_url || (tx.receipts && tx.receipts.length > 0));
                  return (
                    <div
                      key={tx.id}
                      className="relative overflow-hidden p-3.5 rounded-xl border border-slate-200 bg-white shadow-xs flex flex-col gap-3"
                    >
                      <span className="absolute inset-y-0 left-0 w-1 bg-amber-400" />
                      <div className="flex items-start justify-between gap-2 pl-1">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <SerialNumber number={index + 1} />
                          <div className="w-9 h-9 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100 flex items-center justify-center text-[11px] font-bold shrink-0">
                            {initials(tx.customer_name)}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-bold text-slate-900 text-xs truncate">
                                {tx.customer_name || 'Customer'}
                              </span>
                              {isRecentPayment(tx.created_at) && (
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide bg-sky-50 text-sky-700 border border-sky-200">
                                  New
                                </span>
                              )}
                            </div>
                            <span className="text-[11px] text-slate-500 font-medium block">
                              #{tx.application_number || tx.application_id} · {paymentCategoryLabel(tx)}
                            </span>
                          </div>
                        </div>
                        <span className="text-sm font-bold text-slate-900 shrink-0">
                          ৳ {Number(tx.amount).toLocaleString('en-BD', { maximumFractionDigits: 0 })}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] pl-1">
                        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-50 border border-slate-200 text-slate-600 font-semibold">
                          <Icons.Clock className="w-3 h-3 text-slate-400" />
                          {tx.payment_date ? new Date(tx.payment_date).toLocaleDateString() : 'Date not set'}
                        </span>
                        {hasReceipt ? (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 font-semibold">
                            <Icons.Check className="w-3 h-3" />
                            Receipt attached
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                            <Icons.X className="w-3 h-3" />
                            No receipt
                          </span>
                        )}
                      </div>

                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => handleInspectPayment(tx)}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] py-1.5 h-8 font-bold rounded-lg w-full"
                      >
                        Inspect &amp; Verify
                      </Button>
                    </div>
                  );
                })}
              </div>

              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600 border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-500 uppercase font-bold text-[10px] tracking-wider">
                      <SerialHeading />
                      <th className="px-3 py-2.5">Application</th>
                      <th className="px-3 py-2.5">Customer</th>
                      <th className="px-3 py-2.5">Payment</th>
                      <th className="px-3 py-2.5">Amount</th>
                      <th className="px-3 py-2.5">Payment Date</th>
                      <th className="px-3 py-2.5">Receipt</th>
                      <th className="px-3 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {pendingPayments.map((tx, index) => {
                      const hasReceipt = Boolean(tx.receipt_url || (tx.receipts && tx.receipts.length > 0));
                      return (
                        <tr key={tx.id} className="hover:bg-amber-50/30 transition-colors">
                          <SerialCell number={index + 1} />
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span className="font-bold text-slate-900">
                              #{tx.application_number || tx.application_id}
                            </span>
                            {isRecentPayment(tx.created_at) && (
                              <span className="ml-1.5 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide bg-sky-50 text-sky-700 border border-sky-200">
                                New
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-2">
                              <div className="w-7 h-7 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100 flex items-center justify-center text-[10px] font-bold shrink-0">
                                {initials(tx.customer_name)}
                              </div>
                              <span className="font-semibold text-slate-900">{tx.customer_name || '-'}</span>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 font-medium text-slate-800 whitespace-nowrap">
                            {paymentCategoryLabel(tx)}
                          </td>
                          <td className="px-3 py-2.5 font-bold text-slate-900 whitespace-nowrap">
                            ৳ {Number(tx.amount).toLocaleString('en-BD', { maximumFractionDigits: 0 })}
                          </td>
                          <td className="px-3 py-2.5 text-slate-500 text-[11px] whitespace-nowrap">
                            {tx.payment_date ? new Date(tx.payment_date).toLocaleDateString() : '-'}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            {hasReceipt ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                                <Icons.Check className="w-3 h-3 text-emerald-600" />
                                Attached
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-800 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                                <Icons.X className="w-3 h-3 text-rose-600" />
                                Missing
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() => handleInspectPayment(tx)}
                              className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                            >
                              Inspect &amp; Verify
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
        </Card>
        )}

        {/* Mobile App Cards View (< md) + Desktop Table (>= md) */}
        <Card title={cardTitle} subtitle={cardSubtitle}>
          {isLoading ? (
            <div className="py-12 text-center text-xs text-slate-500">Loading queue...</div>
          ) : filteredApps.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              No applications found in this queue.
            </div>
          ) : (
            <>
              {/* Mobile Card Feed (App Mode) */}
              <div className="md:hidden space-y-3">
                {filteredApps.map((app, index) => (
                  <div
                    key={app.id}
                    onClick={() => handleInspectApp(app)}
                    className="p-3.5 rounded-xl border border-slate-200 bg-white shadow-xs active:bg-slate-50 transition-colors flex flex-col gap-2.5 cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="font-bold text-slate-900 text-xs flex items-center gap-2">
                          <SerialNumber number={index + 1} />
                          {app.application_number || app.reference_number}
                        </span>
                        <span className="text-[11px] text-slate-500 font-medium block">
                          {app.division_display || app.business_name || app.business?.name || app.business_code || app.business?.code || 'Sunset Group'}
                        </span>
                      </div>
                      <Badge status={app.status} className="shrink-0 text-[10px]" />
                    </div>

                    <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-100 flex items-center justify-between">
                      <div>
                        <span className="text-[10px] text-slate-400 font-bold uppercase block">Customer</span>
                        <span className="text-xs font-bold text-slate-900 block truncate max-w-[170px]">
                          {app.customer_name || app.applicant_info?.full_name_en || app.customer?.full_name || '-'}
                        </span>
                        <span className="text-[11px] text-slate-500">{app.customer_phone || app.applicant_info?.mobile_number || app.customer?.mobile || '-'}</span>
                      </div>

                      <div className="text-right">
                        <span className="text-[10px] text-slate-400 font-bold uppercase block">Clearance</span>
                        {app.accounts_verified_at ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                            <Icons.Check className="w-3 h-3 text-emerald-600" />
                            Verified
                          </span>
                        ) : app.status === 'payment_correction_required' ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-rose-800 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                            Correction
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                            Pending
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[10px] text-slate-400">
                        {app.submitted_at ? new Date(app.submitted_at).toLocaleDateString() : 'Draft'}
                      </span>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleInspectApp(app);
                        }}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] py-1 px-3 h-7 font-bold rounded-lg shadow-xs"
                      >
                        Inspect Receipt
                      </Button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600 border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-700 uppercase font-semibold text-[11px]">
                      <SerialHeading />
                      <th className="p-3">Application #</th>
                      <th className="p-3">Customer</th>
                      <th className="p-3">Division</th>
                      <th className="p-3">Status</th>
                      <th className="p-3">Accounts Clearance</th>
                      <th className="p-3">Submitted</th>
                      <th className="p-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredApps.map((app, index) => (
                      <tr key={app.id} className="hover:bg-slate-50/80 transition-colors">
                        <SerialCell number={index + 1} />
                        <td className="p-3 font-bold text-slate-900">
                          {app.application_number || app.reference_number}
                        </td>
                        <td className="p-3">
                          <div className="font-semibold text-slate-900">{app.customer_name || app.applicant_info?.full_name_en || app.customer?.full_name || '-'}</div>
                          <div className="text-[11px] text-slate-500">{app.customer_phone || app.applicant_info?.mobile_number || app.customer?.mobile || '-'}</div>
                        </td>
                        <td className="p-3 font-medium text-slate-800">
                          {app.division_display || app.business_name || app.business?.name || app.business_code || app.business?.code || '-'}
                        </td>
                        <td className="p-3">
                          <Badge status={app.status} />
                        </td>
                        <td className="p-3">
                          {app.accounts_verified_at ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                              <Icons.Check className="w-3 h-3 text-emerald-600" />
                              Verified ({new Date(app.accounts_verified_at).toLocaleDateString()})
                            </span>
                          ) : app.status === 'payment_correction_required' ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-800 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                              <Icons.X className="w-3 h-3 text-rose-600" />
                              Payment Correction
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                              <Icons.AlertCircle className="w-3 h-3 text-amber-600" />
                              Pending Clearance
                            </span>
                          )}
                        </td>
                        <td className="p-3 text-slate-500 text-[11px]">
                          {app.submitted_at ? new Date(app.submitted_at).toLocaleDateString() : '-'}
                        </td>
                        <td className="p-3 text-right">
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => handleInspectApp(app)}
                            className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                          >
                            Inspect Receipt
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      </div>

      {/* Modal: Money Receipt & Application Inspection */}
      <Modal
        isOpen={!!selectedApp}
        onClose={() => setSelectedApp(null)}
        title={`Accounts Review: Application #${selectedApp?.application_number || selectedApp?.reference_number}`}
        description="Inspect uploaded Money Receipt / Payment Proof and verify payment before final approval."
        maxWidth="4xl"
      >
        {selectedApp && (
          <div className="space-y-4 text-xs">
            {actionSuccessMsg && <Alert type="success">{actionSuccessMsg}</Alert>}
            {actionErrorMsg && <Alert type="error">{actionErrorMsg}</Alert>}

            {/* Applicant & Payment summary - Mobile responsive grid */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 bg-slate-50 p-3 rounded-xl border border-slate-200">
              <div className="bg-white p-2.5 rounded-lg border border-slate-100">
                <span className="text-slate-400 block text-[10px] uppercase font-bold tracking-wider">Customer</span>
                <span className="font-bold text-slate-900 block truncate text-xs mt-0.5">
                  {selectedApp.applicant_info?.full_name_en || selectedApp.customer?.full_name || selectedApp.customer_name || 'Customer'}
                </span>
              </div>
              <div className="bg-white p-2.5 rounded-lg border border-slate-100">
                <span className="text-slate-400 block text-[10px] uppercase font-bold tracking-wider">Mobile</span>
                <span className="font-bold text-slate-900 block truncate text-xs mt-0.5">
                  {selectedApp.applicant_info?.mobile_number || selectedApp.customer?.mobile || selectedApp.customer_phone || '-'}
                </span>
              </div>
              <div className="bg-white p-2.5 rounded-lg border border-slate-100">
                <span className="text-slate-400 block text-[10px] uppercase font-bold tracking-wider">Division</span>
                <span className="font-bold text-slate-900 block truncate text-xs mt-0.5">
                  {selectedApp.business?.name || selectedApp.business?.code || 'Sunset Group'}
                </span>
              </div>
              <div className="bg-white p-2.5 rounded-lg border border-slate-100 flex flex-col justify-between">
                <span className="text-slate-400 block text-[10px] uppercase font-bold tracking-wider">Status</span>
                <div className="mt-0.5">
                  <Badge status={selectedApp.status} className="text-[10px] py-0.5 px-2" />
                </div>
              </div>
            </div>

            {/* Desktop 2-Column Split (Mobile Stacked) */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              {/* Left Column: Live Payment & Installment Ledger */}
              <div className="lg:col-span-7 min-w-0">
                <PaymentLedgerTracker
                  applicationId={selectedApp.id}
                  canVerifyPayment={true}
                  onPaymentUpdated={loadData}
                />
              </div>

              {/* Right Column: Money Receipt Visual Preview */}
              <div className="lg:col-span-5 border border-slate-200 rounded-xl p-3.5 sm:p-4 bg-white shadow-xs">
                <div className="flex items-center justify-between mb-2.5">
                  <span className="font-bold text-slate-800 text-xs sm:text-sm flex items-center gap-1.5">
                    <Icons.CreditCard className="w-4 h-4 text-emerald-600" />
                    Money Receipt Document
                  </span>
                  {moneyReceiptDoc ? (
                    <Badge status={moneyReceiptDoc.verification_status || 'pending'} className="text-[10px]" />
                  ) : (
                    <span className="text-rose-600 font-bold text-[10px] bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                      No Receipt Uploaded
                    </span>
                  )}
                </div>

                {isLoadingDocs ? (
                  <div className="py-8 text-center text-slate-400">Loading receipt...</div>
                ) : moneyReceiptDoc ? (
                  <div className="space-y-2.5">
                    <div className="w-full max-h-72 sm:max-h-80 bg-slate-950 rounded-lg overflow-hidden flex items-center justify-center p-2 border border-slate-800">
                      {(moneyReceiptDoc.mime_type || '').includes('pdf') || /\.pdf$/i.test(moneyReceiptDoc.original_filename) ? (
                        <iframe
                          src={getDocUrl(moneyReceiptDoc)}
                          className="w-full h-64 sm:h-72 rounded bg-white"
                          title="Money Receipt PDF"
                        />
                      ) : (
                        <img
                          src={getDocUrl(moneyReceiptDoc)}
                          alt="Money Receipt"
                          className="max-h-64 sm:max-h-72 w-auto object-contain rounded"
                        />
                      )}
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-[11px] text-slate-500 pt-1">
                      <span className="truncate max-w-[220px] font-medium">{moneyReceiptDoc.original_filename || 'receipt.jpg'}</span>
                      <a
                        href={getDocUrl(moneyReceiptDoc)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[#008751] font-bold hover:underline inline-flex items-center gap-1 shrink-0"
                      >
                        <Icons.ExternalLink className="w-3.5 h-3.5" /> Full Size View
                      </a>
                    </div>
                  </div>
                ) : (
                  <div className="p-3.5 bg-amber-50/90 border border-amber-200 rounded-xl text-amber-900 text-xs space-y-1">
                    <div className="flex items-center gap-1.5 font-bold text-amber-950">
                      <Icons.AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>No Money Receipt uploaded yet</span>
                    </div>
                    <p className="text-[11px] text-amber-800 leading-relaxed">
                      CR officer has not uploaded the payment proof or money receipt slip for this application. You can request payment correction to notify the CR desk to attach the slip.
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Actions: Full App-friendly Touch Layout */}
            <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <Link
                href={`/cr/applications/${selectedApp.id}`}
                target="_blank"
                className="text-xs font-bold text-[#008751] hover:underline inline-flex items-center justify-center sm:justify-start gap-1.5 py-2 px-3 rounded-lg bg-emerald-50/60 border border-emerald-200/80 active:bg-emerald-100 transition-colors"
              >
                <span>Full Application Dossier</span>
                <Icons.ExternalLink className="w-3.5 h-3.5 text-[#008751]" />
              </Link>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => setRejectModalOpen(true)}
                  disabled={isVerifying}
                  className="py-2 px-3 text-xs font-bold rounded-lg"
                >
                  Reject &amp; Request Correction
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleApproveReceipt}
                  isLoading={isVerifying}
                  disabled={!moneyReceiptDoc}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2 px-3 text-xs rounded-lg shadow-xs disabled:opacity-50"
                >
                  Approve Money Receipt
                </Button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Modal: Rejection Reason */}
      <Modal
        isOpen={rejectModalOpen}
        onClose={() => setRejectModalOpen(false)}
        title="Reject Money Receipt"
        description="Provide a reason for rejecting this payment receipt so CR officer can correct it."
      >
        <div className="space-y-4 text-xs">
          <Textarea
            label="Rejection / Correction Reason"
            required
            rows={3}
            placeholder="e.g. Cheque amount does not match booking installment, slip is blurry, bank stamp missing..."
            value={rejectionReason}
            onChange={(e) => setRejectionReason(e.target.value)}
          />

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <Button variant="ghost" size="sm" onClick={() => setRejectModalOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={handleRejectReceipt}
              isLoading={isVerifying}
              disabled={!rejectionReason.trim()}
            >
              Confirm Rejection
            </Button>
          </div>
        </div>
      </Modal>
    </DashboardShell>
  );
}

export default function AccountsDashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 flex items-center justify-center">
          <Icons.Spinner className="w-8 h-8 text-[#008751]" />
        </div>
      }
    >
      <AccountsDashboardContent />
    </Suspense>
  );
}
