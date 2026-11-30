'use client';

import React, { useEffect, useState, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { Application, Business } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { Textarea } from '@/components/ui/Textarea';
import { Alert } from '@/components/ui/Alert';
import { Icons } from '@/components/ui/Icons';
import { NotificationBell } from '@/components/layout/NotificationBell';

type AccountsTab = 'pending' | 'verified' | 'correction_required' | 'all';

export default function AccountsDashboardPage() {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const [applications, setApplications] = useState<Application[]>([]);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState<AccountsTab>('pending');
  const [selectedDivision, setSelectedDivision] = useState('');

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

  const loadData = async (searchTerm = search, division = selectedDivision) => {
    setIsLoading(true);
    try {
      const [appRes, bizRes] = await Promise.all([
        api.applications.list({
          search: searchTerm.trim() || undefined,
          business_id: division || undefined,
          limit: 100,
        }),
        api.businesses.list().catch(() => []),
      ]);
      const apps = Array.isArray(appRes) ? appRes : ((appRes as any)?.items || (appRes as any)?.data || []);
      setApplications(apps);
      setBusinesses(bizRes);
    } catch (err) {
      console.error('Failed to load accounts queue', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!authLoading && (!user || (user.role !== 'accounts' && user.role !== 'admin'))) {
      router.push('/login');
      return;
    }
    if (user) {
      loadData();
    }
  }, [user, authLoading, router]);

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

  return (
    <DashboardShell
      title="Accounts Department Review"
      subtitle="Verify customer money receipts and approve payment clearances before executive sign-off"
      actions={
        <div className="flex items-center gap-3">
          <NotificationBell />
          <Button variant="outline" size="sm" onClick={() => loadData()}>
            <Icons.Refresh className="w-4 h-4 mr-1.5" />
            Refresh
          </Button>
        </div>
      }
    >
      <div className="space-y-6">
        {/* KPI Summary Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          <div
            onClick={() => setActiveTab('pending')}
            className={`p-4 rounded-xl border cursor-pointer transition-all ${
              activeTab === 'pending' ? 'bg-amber-50 border-amber-300 shadow-sm' : 'bg-white border-slate-200 hover:border-slate-300'
            }`}
          >
            <span className="text-xs text-amber-800 font-semibold block uppercase">Pending Verification</span>
            <span className="text-2xl font-bold text-amber-900 mt-1 block">
              {applications.filter((a) => a.status === 'pending_accounts_verification' || (a.status === 'submitted' && !a.accounts_verified_at)).length}
            </span>
            <span className="text-[11px] text-amber-700">Requires Money Receipt review</span>
          </div>

          <div
            onClick={() => setActiveTab('verified')}
            className={`p-4 rounded-xl border cursor-pointer transition-all ${
              activeTab === 'verified' ? 'bg-emerald-50 border-emerald-300 shadow-sm' : 'bg-white border-slate-200 hover:border-slate-300'
            }`}
          >
            <span className="text-xs text-emerald-800 font-semibold block uppercase">Accounts Cleared</span>
            <span className="text-2xl font-bold text-emerald-900 mt-1 block">
              {applications.filter((a) => a.accounts_verified_at).length}
            </span>
            <span className="text-[11px] text-emerald-700">Cleared for Admin approval</span>
          </div>

          <div
            onClick={() => setActiveTab('correction_required')}
            className={`p-4 rounded-xl border cursor-pointer transition-all ${
              activeTab === 'correction_required' ? 'bg-rose-50 border-rose-300 shadow-sm' : 'bg-white border-slate-200 hover:border-slate-300'
            }`}
          >
            <span className="text-xs text-rose-800 font-semibold block uppercase">Payment Corrections</span>
            <span className="text-2xl font-bold text-rose-900 mt-1 block">
              {applications.filter((a) => a.status === 'payment_correction_required').length}
            </span>
            <span className="text-[11px] text-rose-700">Returned to CR for fix</span>
          </div>

          <div
            onClick={() => setActiveTab('all')}
            className={`p-4 rounded-xl border cursor-pointer transition-all ${
              activeTab === 'all' ? 'bg-blue-50 border-blue-300 shadow-sm' : 'bg-white border-slate-200 hover:border-slate-300'
            }`}
          >
            <span className="text-xs text-slate-600 font-semibold block uppercase">Total Inflow</span>
            <span className="text-2xl font-bold text-slate-900 mt-1 block">{applications.length}</span>
            <span className="text-[11px] text-slate-500">All submitted applications</span>
          </div>
        </div>

        {/* Filter bar */}
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <input
              type="text"
              placeholder="Search by customer name, phone, or application #..."
              className="text-xs px-3 py-2 border border-slate-300 rounded-lg w-full sm:w-80 focus:outline-none focus:ring-1 focus:ring-emerald-600"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && loadData()}
            />
            <Button size="sm" variant="secondary" onClick={() => loadData()}>
              Search
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <select
              className="text-xs px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-emerald-600"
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

        {/* Applications Table */}
        <Card title="Applications for Payment Verification" subtitle="Click Inspect to review money receipt and grant accounts clearance">
          {isLoading ? (
            <div className="py-12 text-center text-xs text-slate-500">Loading queue...</div>
          ) : filteredApps.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              No applications found in this queue.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600 border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-700 uppercase font-semibold text-[11px]">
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
                  {filteredApps.map((app) => (
                    <tr key={app.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="p-3 font-bold text-slate-900">
                        {app.application_number || app.reference_number}
                      </td>
                      <td className="p-3">
                        <div className="font-semibold text-slate-900">{app.customer?.full_name || '-'}</div>
                        <div className="text-[11px] text-slate-500">{app.customer?.mobile || '-'}</div>
                      </td>
                      <td className="p-3 font-medium text-slate-800">
                        {app.business?.name || app.business?.code || '-'}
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
          )}
        </Card>
      </div>

      {/* Modal: Money Receipt & Application Inspection */}
      <Modal
        isOpen={!!selectedApp}
        onClose={() => setSelectedApp(null)}
        title={`Accounts Review: Application #${selectedApp?.application_number || selectedApp?.reference_number}`}
        description="Inspect uploaded Money Receipt / Payment Proof and verify payment before final approval."
      >
        {selectedApp && (
          <div className="space-y-4 text-xs">
            {actionSuccessMsg && <Alert type="success">{actionSuccessMsg}</Alert>}
            {actionErrorMsg && <Alert type="error">{actionErrorMsg}</Alert>}

            {/* Applicant & Payment summary */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 p-3 rounded-lg border border-slate-200">
              <div>
                <span className="text-slate-400 block text-[10px] uppercase font-bold">Customer</span>
                <span className="font-semibold text-slate-900">{selectedApp.customer?.full_name || '-'}</span>
              </div>
              <div>
                <span className="text-slate-400 block text-[10px] uppercase font-bold">Mobile</span>
                <span className="font-semibold text-slate-900">{selectedApp.customer?.mobile || '-'}</span>
              </div>
              <div>
                <span className="text-slate-400 block text-[10px] uppercase font-bold">Division</span>
                <span className="font-semibold text-slate-900">{selectedApp.business?.name || '-'}</span>
              </div>
              <div>
                <span className="text-slate-400 block text-[10px] uppercase font-bold">Workflow Status</span>
                <Badge status={selectedApp.status} />
              </div>
            </div>

            {/* Money Receipt Visual Preview */}
            <div className="border border-slate-200 rounded-xl p-4 bg-white">
              <div className="flex items-center justify-between mb-2">
                <span className="font-bold text-slate-800 text-sm flex items-center gap-1.5">
                  <Icons.CreditCard className="w-4 h-4 text-emerald-600" />
                  Money Receipt Document
                </span>
                {moneyReceiptDoc ? (
                  <Badge status={moneyReceiptDoc.verification_status || 'pending'} />
                ) : (
                  <span className="text-rose-600 font-semibold text-[11px]">No Money Receipt Uploaded</span>
                )}
              </div>

              {isLoadingDocs ? (
                <div className="py-8 text-center text-slate-400">Loading receipt...</div>
              ) : moneyReceiptDoc ? (
                <div className="space-y-3">
                  <div className="w-full max-h-80 bg-slate-950 rounded-lg overflow-hidden flex items-center justify-center p-2">
                    {(moneyReceiptDoc.mime_type || '').includes('pdf') || /\.pdf$/i.test(moneyReceiptDoc.original_filename) ? (
                      <iframe
                        src={getDocUrl(moneyReceiptDoc)}
                        className="w-full h-72 rounded bg-white"
                        title="Money Receipt PDF"
                      />
                    ) : (
                      <img
                        src={getDocUrl(moneyReceiptDoc)}
                        alt="Money Receipt"
                        className="max-h-72 w-auto object-contain rounded"
                      />
                    )}
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>{moneyReceiptDoc.original_filename || 'receipt.jpg'}</span>
                    <a
                      href={getDocUrl(moneyReceiptDoc)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[#008751] font-bold hover:underline flex items-center gap-1"
                    >
                      <Icons.ExternalLink className="w-3.5 h-3.5" /> Open in New Tab
                    </a>
                  </div>
                </div>
              ) : (
                <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg text-amber-800 text-xs">
                  CR officer has not uploaded a Money Receipt yet. You can request payment correction to notify the CR officer.
                </div>
              )}
            </div>

            {/* Actions */}
            <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
              <Link
                href={`/cr/applications/${selectedApp.id}`}
                target="_blank"
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 underline flex items-center gap-1"
              >
                <span>Full Application Dossier</span>
                <Icons.ExternalLink className="w-3 h-3" />
              </Link>

              <div className="flex items-center gap-2">
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => setRejectModalOpen(true)}
                  disabled={isVerifying}
                >
                  Reject &amp; Request Correction
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleApproveReceipt}
                  isLoading={isVerifying}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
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
