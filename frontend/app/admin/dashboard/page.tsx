'use client';

import React, { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { Application, ApplicationEditRequest, PaymentAuditRecord, Business, DashboardStats, User } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { Alert } from '@/components/ui/Alert';
import { Icons } from '@/components/ui/Icons';
import { openSmsWithCredentials } from '@/lib/sms';
import { NotificationBell } from '@/components/layout/NotificationBell';
import { SuperComboAllocationModal } from '@/components/admin/SuperComboAllocationModal';
import { ShareInventoryTracker } from '@/components/admin/ShareInventoryTracker';

function AdminDashboardContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const currentTab = searchParams ? searchParams.get('tab') : null;
  const isApplicationsTab = currentTab === 'applications';
  const isArchivedTab = currentTab === 'archived';
  const isEditRequestsTab = currentTab === 'edit-requests';
  const isLeadIntegrationsRequested = currentTab === 'lead-integrations';
  const isPaymentAuditTab = currentTab === 'payment-audit';

  const { user, isLoading: authLoading } = useAuth();
  const isLeadIntegrationsTab = isLeadIntegrationsRequested && user?.role === 'admin';

  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [applications, setApplications] = useState<Application[]>([]);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [crEmployees, setCrEmployees] = useState<User[]>([]);
  const [editRequests, setEditRequests] = useState<ApplicationEditRequest[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Filters for Applications view
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearch = useDebouncedValue(searchTerm);
  // Search text used by the last request, and a counter so a slow older response
  // never overwrites the results of a newer search.
  const lastSearchRef = useRef('');
  const loadSeqRef = useRef(0);
  const [statusFilter, setStatusFilter] = useState('');
  const [businessFilter, setBusinessFilter] = useState('');

  // Edit Requests State
  const [editReqStatusFilter, setEditReqStatusFilter] = useState('');
  const [paymentAuditLogs, setPaymentAuditLogs] = useState<PaymentAuditRecord[]>([]);
  const [auditHasMore, setAuditHasMore] = useState(false);
  const [leadIntegrationConfig, setLeadIntegrationConfig] = useState<{ api_key: string } | null>(null);
  const [reviewingReq, setReviewingReq] = useState<ApplicationEditRequest | null>(null);
  const [reviewAction, setReviewAction] = useState<'approve' | 'reject'>('approve');
  const [adminNotes, setAdminNotes] = useState('');
  const [isReviewing, setIsReviewing] = useState(false);

  // Assign CR modal
  const [assigningApp, setAssigningApp] = useState<Application | null>(null);
  const [selectedCrId, setSelectedCrId] = useState('');

  // Super Combo Portfolio Allocation Modal
  const [selectedSuperComboApp, setSelectedSuperComboApp] = useState<Application | null>(null);
  const [isAssigning, setIsAssigning] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Archive / restore (soft delete) state
  const [archiveTarget, setArchiveTarget] = useState<Application | null>(null);
  const [archiveMode, setArchiveMode] = useState<'archive' | 'restore'>('archive');
  const [archiveReason, setArchiveReason] = useState('');
  const [isArchiving, setIsArchiving] = useState(false);

  // Legacy Applications Excel / CSV Import Modal
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [isImportingApps, setIsImportingApps] = useState(false);
  const [importResult, setImportResult] = useState<{ created: number; skipped: number; total: number; errors: string[] } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  // Lead Integrations copy / reveal states
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [showSecretKey, setShowSecretKey] = useState(false);

  const loadData = async () => {
    const seq = ++loadSeqRef.current;
    const isStale = () => seq !== loadSeqRef.current;
    lastSearchRef.current = searchTerm;
    setIsLoading(true);
    try {
      if (isLeadIntegrationsTab) {
        const config = await api.admin.getLeadIntegrationConfig();
        setLeadIntegrationConfig(config);
      } else if (isPaymentAuditTab) {
        const logs = await api.admin.getPaymentAuditRecords();
        setPaymentAuditLogs(logs);
        setAuditHasMore(logs.length === 200);
      } else if (isEditRequestsTab) {
        const reqs = await api.admin.listEditRequests(editReqStatusFilter || undefined).catch(() => []);
        setEditRequests(Array.isArray(reqs) ? reqs : (reqs as any)?.data || []);
      } else if (isApplicationsTab || isArchivedTab) {
        const [appsData, crList, bizList] = await Promise.all([
          api.applications.list({
            search: searchTerm || undefined,
            status: statusFilter || undefined,
            business_id: businessFilter || undefined,
            archived: isArchivedTab,
            limit: 100,
          }).catch(() => ({ items: [], total: 0 })),
          api.admin.crTeam().catch(() => []),
          api.businesses.list().catch(() => []),
        ]);
        if (isStale()) return;
        const apps = Array.isArray(appsData) ? appsData : ((appsData as any)?.items || (appsData as any)?.data || []);
        setApplications(apps);
        setCrEmployees(crList);
        setBusinesses(bizList);
        if (crList.length > 0 && !selectedCrId) {
          setSelectedCrId(crList[0].id);
        }
      } else {
        const [statsData, appsData, crList, bizList] = await Promise.all([
          api.admin.stats().catch(() => null),
          api.applications.list({ limit: 10 }).catch(() => ({ items: [], total: 0 })),
          api.admin.crTeam().catch(() => []),
          api.businesses.list().catch(() => []),
        ]);

        if (statsData) setStats(statsData);
        const apps = Array.isArray(appsData) ? appsData : ((appsData as any)?.items || (appsData as any)?.data || []);
        setApplications(apps);
        setCrEmployees(crList);
        setBusinesses(bizList);
        if (crList.length > 0 && !selectedCrId) {
          setSelectedCrId(crList[0].id);
        }
      }
    } catch (err) {
      console.error('Failed to load admin data', err);
    } finally {
      if (!isStale()) setIsLoading(false);
    }
  };

  // Search as you type: reload the application list once typing pauses.
  useEffect(() => {
    if (!user || !(isApplicationsTab || isArchivedTab)) return;
    if (debouncedSearch === lastSearchRef.current) return;
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  useEffect(() => {
    if (!authLoading && (!user || (user.role !== 'admin' && user.role !== 'subadmin'))) {
      router.push('/login');
      return;
    }
    if (!authLoading && user?.role === 'subadmin' && isLeadIntegrationsRequested) {
      router.replace('/admin/dashboard');
      return;
    }
    if (user) {
      loadData();
    }
  }, [user, authLoading, isLeadIntegrationsRequested, isApplicationsTab, isArchivedTab, isEditRequestsTab, isLeadIntegrationsTab, isPaymentAuditTab, editReqStatusFilter, statusFilter, businessFilter, router]);

  const handleConfirmReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewingReq) return;
    setIsReviewing(true);
    try {
      await api.admin.reviewEditRequest(reviewingReq.id, reviewAction, adminNotes.trim() || undefined);
      setStatusMsg({
        type: 'success',
        text: `Edit request has been ${reviewAction === 'approve' ? 'approved and application unlocked for changes' : 'rejected'}.`,
      });
      setReviewingReq(null);
      setAdminNotes('');
      loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to review edit request.' });
    } finally {
      setIsReviewing(false);
    }
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    loadData();
  };

  const handleAssignCr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assigningApp || !selectedCrId) return;

    setIsAssigning(true);
    try {
      await api.applications.assignCr(assigningApp.id, selectedCrId);
      setAssigningApp(null);
      setStatusMsg({ type: 'success', text: `Assigned officer to ${assigningApp.reference_number}` });
      loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to assign CR officer' });
    } finally {
      setIsAssigning(false);
    }
  };

  const openArchive = (app: Application, mode: 'archive' | 'restore') => {
    setArchiveTarget(app);
    setArchiveMode(mode);
    setArchiveReason('');
    setStatusMsg(null);
  };

  const handleArchiveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!archiveTarget) return;
    if (archiveMode === 'archive' && archiveReason.trim().length < 3) {
      setStatusMsg({ type: 'error', text: 'Enter a short reason before archiving.' });
      return;
    }
    setIsArchiving(true);
    try {
      if (archiveMode === 'archive') {
        await api.applications.archive(archiveTarget.id, archiveReason.trim());
        setStatusMsg({
          type: 'success',
          text: `${archiveTarget.reference_number} was archived. It is hidden from active dashboards and can be restored from the Archived tab.`,
        });
      } else {
        await api.applications.restore(archiveTarget.id, archiveReason.trim() || undefined);
        setStatusMsg({
          type: 'success',
          text: `${archiveTarget.reference_number} was restored to active dashboards.`,
        });
      }
      setArchiveTarget(null);
      setArchiveReason('');
      loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || `Failed to ${archiveMode} application.` });
    } finally {
      setIsArchiving(false);
    }
  };

  const applicationStatusHint = (status: Application['status']) => {
    switch (status) {
      case 'draft':
        return 'CR Form Pending';
      case 'submitted':
        return 'Needs Admin Approval';
      case 'approved':
        return 'Active Investor';
      case 'on_hold':
        return 'Payments paused';
      case 'cancelled':
        return 'Application cancelled';
      case 'rejected':
        return 'Application rejected';
      default:
        return status.replaceAll('_', ' ');
    }
  };

  const renderApplicationQueue = (appsList: Application[], archivedView = false) => {
    return (
      <>
        {/* Mobile View: Rich Audit Cards (No horizontal overflow) */}
        <div className="md:hidden divide-y divide-slate-100">
          {appsList.map((app, index) => {
            const clientName = app.customer_name || app.applicant_info?.full_name_en || 'Registered Customer';
            const clientPhone = app.customer_phone || app.applicant_info?.mobile_number || '-';
            const bizCode = app.business_code || app.business?.code || 'SKH';
            const packageName = app.ownership_detail?.package_type || 'Standard';
            const shares = app.ownership_detail?.number_of_shares || 1;
            const salesName = app.sales_agent_name || 'Online Self / Direct';
            const salesEmpId = app.sales_agent_employee_id;
            const dateAdded = app.created_at
              ? new Date(app.created_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
              : '-';
            const crName = app.assigned_cr_name || (app.status === 'draft' ? 'Unassigned (Open Pool)' : 'Pending Assignment');
            const crEmpId = app.assigned_cr_employee_id;
            const dateSubmitted = (app.submitted_at || app.submission_date)
              ? new Date(app.submitted_at || app.submission_date!).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
              : (app.status === 'draft' ? 'Form Pending' : '-');

            return (
              <div key={app.id} className="py-4 hover:bg-slate-50/80 transition-colors space-y-3">
                {/* Header: Ref Number, Division, Status Badge */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-slate-400 text-xs font-semibold">#{index + 1}</span>
                    <span className="font-mono font-bold text-xs text-slate-900">{app.reference_number || (app as any).application_number}</span>
                    <span className="text-[10px] font-bold text-[#008751] bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                      {bizCode}
                    </span>
                    {bizCode === 'SPC' && (
                      <button
                        type="button"
                        onClick={() => setSelectedSuperComboApp(app)}
                        className="text-[10px] font-bold text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded cursor-pointer transition-colors"
                        title="View 4-in-1 Asset Allocation"
                      >
                        4-in-1 Ratio
                      </button>
                    )}
                  </div>
                  <div className="flex flex-col items-end gap-0.5 shrink-0">
                    <Badge status={app.status} />
                    {(app.status === 'on_hold' || app.status === 'cancelled') && (
                      <span className="text-[10px] text-slate-400">{applicationStatusHint(app.status)}</span>
                    )}
                    {app.is_archived && (
                      <span className="text-[10px] font-bold text-amber-700">Archived</span>
                    )}
                  </div>
                </div>

                {app.is_archived && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                    <span className="font-bold">Archived</span>
                    {app.archived_at ? ` ${new Date(app.archived_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}` : ''}
                    {app.archived_reason ? ` · ${app.archived_reason}` : ''}
                  </div>
                )}

                {/* Customer Information & Official Investor ID */}
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-bold text-slate-900">{clientName}</h4>
                    {app.status === 'approved' || app.customer_id_number ? (
                      <div className="inline-flex items-center gap-1.5 mt-1 bg-emerald-50 border border-emerald-300 text-[#006B3E] px-2 py-0.5 rounded font-mono text-[11px] font-bold shadow-2xs">
                        <Icons.Shield className="w-3.5 h-3.5 text-[#006B3E]" />
                        <span>Cust ID: {app.customer_id_number || 'Approved Investor'}</span>
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                        Customer ID:{' '}
                        <span className="font-semibold text-slate-600">Pending Approval</span>
                      </div>
                    )}
                  </div>
                  <span className="font-mono font-semibold text-xs text-slate-700 bg-slate-100 px-2 py-0.5 rounded shrink-0">
                    {clientPhone}
                  </span>
                </div>

                {/* 2-Column Full Operational Audit (Who added vs Who filled) */}
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  {/* Sales Desk (Who Added the Customer) */}
                  <div className="bg-slate-50 border border-slate-200/80 rounded-lg p-2.5 space-y-1">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block tracking-wider">
                      Added By (Sales)
                    </span>
                    <div className="font-bold text-slate-800 truncate">{salesName}</div>
                    <div className="text-[10px] text-slate-500 font-mono">
                      {salesEmpId ? `ID: ${salesEmpId}` : 'Direct'}
                    </div>
                    <div className="text-[10px] text-slate-400 flex items-center gap-1">
                      <Icons.Clock className="w-3 h-3 text-slate-400 shrink-0" />
                      <span>{dateAdded}</span>
                    </div>
                  </div>

                  {/* CR Desk (Who Filled & Submitted) */}
                  <div className="bg-slate-50 border border-slate-200/80 rounded-lg p-2.5 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                        Handled By (CR)
                      </span>
                      <button
                        onClick={() => setAssigningApp(app)}
                        className="text-[#008751] hover:underline font-bold text-[10px]"
                      >
                        {app.assigned_cr_name ? 'Change' : '+Assign'}
                      </button>
                    </div>
                    <div className="font-bold text-slate-800 truncate">{crName}</div>
                    <div className="text-[10px] text-slate-500 font-mono">
                      {crEmpId ? `ID: ${crEmpId}` : (app.status === 'draft' ? 'Open Pool' : '-')}
                    </div>
                    <div className="text-[10px] text-slate-400 flex items-center gap-1">
                      <Icons.CheckCircle className="w-3 h-3 text-slate-400 shrink-0" />
                      <span className="truncate">{dateSubmitted}</span>
                    </div>
                  </div>
                </div>

                {/* Package & Shares */}
                <div className="text-[11px] text-slate-600 bg-slate-100/70 px-2.5 py-1.5 rounded flex items-center justify-between">
                  <span>
                    Package: <strong>{packageName}</strong> ({shares} {shares > 1 ? 'Shares' : 'Share'})
                  </span>
                  <span className="text-slate-500 font-medium">Project: {bizCode}</span>
                </div>

                {/* Action Buttons */}
                <div className="pt-1 flex items-center gap-2">
                  <Link href={`/cr/applications/${app.id}`} className="flex-1">
                    <Button
                      variant="primary"
                      size="sm"
                      className="w-full bg-[#008751] hover:bg-[#007043] text-xs font-bold justify-center py-2"
                    >
                      Inspect &amp; Review
                    </Button>
                  </Link>
                  {archivedView ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => openArchive(app, 'restore')}
                      className="border-emerald-300 text-[#006B3E] hover:bg-emerald-50 text-xs font-bold"
                    >
                      <Icons.Refresh className="w-3.5 h-3.5 mr-1" />
                      Restore
                    </Button>
                  ) : (
                    <>
                      {clientPhone && clientPhone !== '-' && (
                        <button
                          type="button"
                          onClick={() =>
                            openSmsWithCredentials({
                              phone: clientPhone,
                              customerName: clientName,
                              tempPassword: 'Sunset@123',
                              referenceNumber: app.reference_number,
                              businessCode: bizCode,
                            })
                          }
                          className="p-2 text-[#008751] bg-emerald-50 hover:bg-emerald-100 rounded-lg border border-emerald-200 transition-colors"
                          title="SMS Credentials to Customer"
                        >
                          <Icons.MessageSquare className="w-4 h-4" />
                        </button>
                      )}
                      {user?.role === 'admin' && (
                        <button
                          type="button"
                          onClick={() => openArchive(app, 'archive')}
                          className="p-2 text-amber-700 bg-amber-50 hover:bg-amber-100 rounded-lg border border-amber-200 transition-colors"
                          title="Archive application"
                          aria-label={`Archive application ${app.reference_number}`}
                        >
                          <Icons.Archive className="w-4 h-4" />
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Desktop View: Comprehensive Audit Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 uppercase font-semibold border-y border-slate-200">
              <tr>
                <th className="py-3 px-4">Customer / Ref</th>
                <th className="py-3 px-4">Investment</th>
                <th className="py-3 px-4">Added By (Sales Desk)</th>
                <th className="py-3 px-4">Handled By (CR Desk)</th>
                <th className="py-3 px-4">Status &amp; Timeline</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {appsList.map((app) => {
                const clientName = app.customer_name || app.applicant_info?.full_name_en || 'Registered Customer';
                const clientPhone = app.customer_phone || app.applicant_info?.mobile_number || '-';
                const bizCode = app.business_code || app.business?.code || 'SKH';
                const packageName = app.ownership_detail?.package_type || 'Standard';
                const shares = app.ownership_detail?.number_of_shares || 1;
                const salesName = app.sales_agent_name || 'Online Self / Direct';
                const salesEmpId = app.sales_agent_employee_id;
                const dateAdded = app.created_at
                  ? new Date(app.created_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
                  : '-';
                const crName = app.assigned_cr_name || (app.status === 'draft' ? 'Unassigned (Open Pool)' : 'Pending Assignment');
                const crEmpId = app.assigned_cr_employee_id;
                const dateSubmitted = (app.submitted_at || app.submission_date)
                  ? new Date(app.submitted_at || app.submission_date!).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
                  : (app.status === 'draft' ? 'Form Pending' : '-');

                return (
                  <tr key={app.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-mono font-bold text-slate-900">{app.reference_number || (app as any).application_number}</div>
                      <div className="font-bold text-slate-900">{clientName}</div>
                      <div className="text-[11px] text-slate-500 font-mono">{clientPhone}</div>
                      {app.status === 'approved' || app.customer_id_number ? (
                        <div className="inline-flex items-center gap-1 mt-1 bg-emerald-50 border border-emerald-300 text-[#006B3E] px-2 py-0.5 rounded font-mono text-[11px] font-extrabold shadow-2xs">
                          <Icons.Shield className="w-3 h-3 text-[#006B3E]" />
                          <span>Cust ID: {app.customer_id_number || 'Approved Investor'}</span>
                        </div>
                      ) : null}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-[#008751] bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded text-[11px]">
                          {bizCode}
                        </span>
                        {bizCode === 'SPC' && (
                          <button
                            type="button"
                            onClick={() => setSelectedSuperComboApp(app)}
                            className="text-[10px] font-bold text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded cursor-pointer transition-colors"
                            title="View 4-in-1 Asset Allocation"
                          >
                            4-in-1 Ratio
                          </button>
                        )}
                      </div>
                      <div className="font-semibold text-slate-800 mt-1">{packageName}</div>
                      <div className="text-[11px] text-slate-500">{shares} {shares > 1 ? 'Shares' : 'Share'}</div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-bold text-slate-800">{salesName}</div>
                      {salesEmpId && <div className="text-[11px] text-slate-500 font-mono">ID: {salesEmpId}</div>}
                      <div className="text-[11px] text-slate-400 mt-0.5 flex items-center gap-1">
                        <Icons.Clock className="w-3 h-3 text-slate-400" />
                        <span>{dateAdded}</span>
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-slate-800">{crName}</span>
                        <button
                          onClick={() => setAssigningApp(app)}
                          className="text-slate-400 hover:text-slate-700"
                          title="Change / Assign CR"
                        >
                          <Icons.Users className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      {crEmpId && <div className="text-[11px] text-slate-500 font-mono">ID: {crEmpId}</div>}
                      <div className="text-[11px] text-slate-400 mt-0.5 flex items-center gap-1">
                        <Icons.CheckCircle className="w-3 h-3 text-slate-400" />
                        <span>{dateSubmitted}</span>
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <Badge status={app.status} />
                      {app.is_archived && (
                        <div className="text-[10px] font-bold text-amber-700 mt-1">Archived</div>
                      )}
                      <div className="text-[10px] text-slate-400 mt-1">
                        {applicationStatusHint(app.status)}
                      </div>
                      {app.is_archived && app.archived_reason && (
                        <div className="text-[10px] text-amber-700 mt-1 max-w-[180px] truncate" title={app.archived_reason}>
                          {app.archived_reason}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        {!archivedView && clientPhone && clientPhone !== '-' && (
                          <button
                            type="button"
                            onClick={() =>
                              openSmsWithCredentials({
                                phone: clientPhone,
                                customerName: clientName,
                                tempPassword: 'Sunset@123',
                                referenceNumber: app.reference_number,
                                businessCode: bizCode,
                              })
                            }
                            className="p-1.5 text-slate-500 hover:text-[#008751] hover:bg-emerald-50 rounded border border-transparent hover:border-emerald-200 transition-colors"
                            title="SMS Credentials"
                          >
                            <Icons.MessageSquare className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <Link href={`/cr/applications/${app.id}`}>
                          <Button variant="ghost" size="sm" className="text-[#008751] hover:text-[#007043] font-bold">
                            Inspect
                          </Button>
                        </Link>
                        {archivedView ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => openArchive(app, 'restore')}
                            className="border-emerald-300 text-[#006B3E] hover:bg-emerald-50 text-[11px] font-bold"
                          >
                            <Icons.Refresh className="w-3 h-3 mr-1" />
                            Restore
                          </Button>
                        ) : user?.role === 'admin' ? (
                          <button
                            type="button"
                            onClick={() => openArchive(app, 'archive')}
                            className="p-1.5 text-amber-700 hover:bg-amber-50 rounded border border-transparent hover:border-amber-200 transition-colors"
                            title="Archive application"
                            aria-label={`Archive application ${app.reference_number}`}
                          >
                            <Icons.Archive className="w-3.5 h-3.5" />
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </>
    );
  };

  return (
    <DashboardShell
      title={
        isPaymentAuditTab
          ? "Payment Audit"
          : isLeadIntegrationsTab
          ? "External Lead Inbound Integration"
          : isEditRequestsTab
          ? "Application Edit Requests"
          : isArchivedTab
          ? "Archived Applications"
          : isApplicationsTab
          ? "Applications Master Directory"
          : "Executive Admin Dashboard"
      }
      subtitle={
        isPaymentAuditTab
          ? "Recorded customer payments and Accounts clearance."
          : isLeadIntegrationsTab
          ? "Webhook endpoint configuration and API secret key for syncing onboarded leads from external CRM / Web Apps."
          : isEditRequestsTab
          ? "Review and approve requests from CR Officers and Customers to unlock submitted applications for editing."
          : isArchivedTab
          ? "Applications hidden from active dashboards. Records are preserved and can be restored at any time."
          : isApplicationsTab
          ? "Search, inspect, and manage customer applications across all Sunset Group divisions."
          : "Real-time monitoring and analytics across all Sunset Group business divisions."
      }
      actions={
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {isApplicationsTab || isArchivedTab || isEditRequestsTab || isPaymentAuditTab ? (
            <Link href="/admin/dashboard" className="flex-1 sm:flex-none">
              <Button variant="outline" size="sm" className="w-full flex items-center justify-center gap-1.5">
                <Icons.Building className="w-4 h-4" />
                <span>Overview Dashboard</span>
              </Button>
            </Link>
          ) : (
            <Link href="/admin/dashboard?tab=applications" className="flex-1 sm:flex-none">
              <Button variant="outline" size="sm" className="w-full flex items-center justify-center gap-1.5">
                <Icons.FileText className="w-4 h-4" />
                <span>All Applications</span>
              </Button>
            </Link>
          )}
          <Link href="/admin/dashboard?tab=payment-audit" className="flex-1 sm:flex-none">
            <Button variant={isPaymentAuditTab ? 'primary' : 'outline'} size="sm" className="w-full flex items-center justify-center gap-1.5">
              <Icons.Clock className="w-4 h-4" />
              <span>Payment Audit</span>
            </Button>
          </Link>
          <Link href="/admin/exports" className="flex-1 sm:flex-none">
            <Button variant="outline" size="sm" className="w-full flex items-center justify-center gap-1.5">
              <Icons.Download className="w-4 h-4" />
              <span>Export Center</span>
            </Button>
          </Link>
        </div>
      }
    >
      <div className="space-y-6">
        {statusMsg && <Alert type={statusMsg.type}>{statusMsg.text}</Alert>}

        {/* ---------------- PAYMENT AUDIT LOGS TAB VIEW ---------------- */}
        {isPaymentAuditTab ? (
          <Card
            title="Payment Audit"
            subtitle="One entry per payment. Only verified payments reduce the balance."
          >
            {isLoading ? 'Loading payments…' : !paymentAuditLogs.length ? 'No payments recorded.' : (
              <div className="overflow-x-auto"><table className="w-full text-left text-xs">
                <thead><tr>{['Application / payment', 'Installment', 'Planned', 'Earlier unpaid¹', 'Received', 'Due after clearance¹', 'Payment date', 'Status', 'Recorded / reviewed by'].map(col => <th className="p-2" key={col}>{col}</th>)}</tr></thead>
                <tbody>{paymentAuditLogs.map(tx => {
                  const money = (n: number | null) => n == null ? '—' : `৳ ${Number(n).toLocaleString('en-IN')}`;
                  return <tr key={tx.id} className="border-t">
                    <td className="p-2"><Link href={`/cr/applications/${tx.application_id}`}>{tx.application_number}</Link> · #{tx.id}</td>
                    <td>
                      {tx.category.replaceAll('_', ' ')}{' '}
                      {tx.is_rest_due || tx.row_type === 'rest_due'
                        ? '· Rest Due'
                        : tx.installment_number != null
                        ? `#${tx.installment_number}`
                        : ''}
                    </td>
                    <td>{money(tx.scheduled_amount)}</td><td>{money(tx.carried_due)}</td><td>{money(tx.paid_amount)}</td><td>{money(tx.outstanding_after)}</td>
                    <td>{tx.payment_date}</td><td>{tx.status.replaceAll('_', ' ')}</td><td>{tx.recorded_by_name || '—'} / {tx.verified_by_name || '—'}</td>
                  </tr>;
                })}</tbody></table><p className="p-2 text-xs">¹ Balance through the selected installment. A dash means no snapshot is available.</p>
                {auditHasMore && <Button variant="outline" size="sm" onClick={async () => {
                  try {
                    const more = await api.admin.getPaymentAuditRecords(paymentAuditLogs.length);
                    setPaymentAuditLogs(prev => [...prev, ...more.filter(item => !prev.some(old => old.id === item.id))]);
                    setAuditHasMore(more.length === 200);
                  } catch { setStatusMsg({type: 'error', text: 'Could not load older payments.'}); }
                }}>Load older payments</Button>}</div>
            )}
          </Card>
        ) : isLeadIntegrationsTab ? (
          !leadIntegrationConfig ? (
            <Card>
              <div className="py-12 text-center text-xs text-slate-500">
                {isLoading
                  ? 'Loading lead integration settings...'
                  : 'Unable to load lead integration settings. Please refresh the page.'}
              </div>
            </Card>
          ) : (() => {
            const webhookUrl = typeof window !== 'undefined'
              ? (window.location.origin.includes('localhost')
                  ? `${window.location.origin.replace(':3000', ':8000')}/api/v1/leads/webhook`
                  : `${window.location.origin}/api/v1/leads/webhook`)
              : 'https://portal.sunsetgroupbd.com/api/v1/leads/webhook';
            const secretKey = leadIntegrationConfig.api_key;
            const curlSample = `curl -X POST "${webhookUrl}" \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: ${secretKey}" \\
  -d '{
    "name": "Mohammad Rahim",
    "phone": "01720420331",
    "email": "rahim@example.com",
    "source": "External Sales CRM",
    "notes": "Interested in Sunset Bay Luxury Suite"
  }'`;

            return (
              <div className="space-y-6">
                {/* Active Webhook Status Banner */}
                <div className="p-4 sm:p-5 bg-gradient-to-r from-emerald-50 via-teal-50 to-emerald-50 border border-emerald-200/90 rounded-2xl shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                  <div className="flex items-start sm:items-center gap-3">
                    <span className="relative flex h-3.5 w-3.5 mt-0.5 sm:mt-0">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-emerald-500"></span>
                    </span>
                    <div>
                      <h4 className="font-bold text-xs sm:text-sm text-emerald-950">Webhook Receiver Service is Active &amp; Ready</h4>
                      <p className="text-[11px] text-emerald-700 mt-0.5">Listening for real-time lead onboarding data from external CRMs &amp; web apps</p>
                    </div>
                  </div>
                  <Link href="/cr/leads" className="w-full sm:w-auto">
                    <Button variant="primary" size="sm" className="w-full sm:w-auto justify-center bg-[#008751] hover:bg-[#006B3E] text-white flex items-center gap-1.5 shadow-xs py-2 px-4 text-xs font-semibold">
                      <span>View Onboarded Leads Queue</span>
                      <Icons.ArrowRight className="w-3.5 h-3.5" />
                    </Button>
                  </Link>
                </div>

                {/* Main Webhook Configuration Card */}
                <Card
                  title="Webhook API Integration (External Lead Onboarding)"
                  subtitle="Use this webhook URL and secret key in your external web app or sales CRM to automatically sync onboarded leads into Sunset Customer Platform."
                >
                  <div className="space-y-6 text-xs">
                    {/* Endpoint URL Field */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <label className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                          <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white font-mono text-[10px] font-bold">POST</span>
                          <span>Target Webhook URL (POST Endpoint)</span>
                        </label>
                        <span className="text-[10px] font-semibold text-slate-500">HTTPS Inbound</span>
                      </div>

                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <div className="flex-1 bg-slate-900 rounded-xl p-3 border border-slate-800 text-emerald-400 font-mono text-xs sm:text-sm break-all select-all flex items-center justify-between gap-2">
                          <span className="font-semibold break-all">{webhookUrl}</span>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            navigator.clipboard.writeText(webhookUrl);
                            setCopiedUrl(true);
                            setStatusMsg({ type: 'success', text: 'Webhook URL copied to clipboard!' });
                            setTimeout(() => setCopiedUrl(false), 2000);
                          }}
                          className="w-full sm:w-auto flex items-center justify-center gap-1.5 py-2.5 sm:py-3 px-4 font-semibold text-xs border-slate-300 hover:bg-slate-100 shrink-0"
                        >
                          {copiedUrl ? <Icons.Check className="w-4 h-4 text-emerald-600" /> : <Icons.Copy className="w-4 h-4 text-slate-500" />}
                          <span>{copiedUrl ? 'Copied URL!' : 'Copy Webhook URL'}</span>
                        </Button>
                      </div>

                      <p className="text-[11px] text-slate-500 leading-relaxed">
                        When deploying on live domain, replace host with your live API domain (e.g. <code className="bg-slate-100 text-slate-700 px-1 py-0.5 rounded font-mono break-all font-semibold">https://portal.sunsetgroupbd.com/api/v1/leads/webhook</code>).
                      </p>
                    </div>

                    {/* Secret Key Field */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <label className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                          <Icons.Lock className="w-3.5 h-3.5 text-amber-600" />
                          <span>API Secret Key / Bearer Token</span>
                        </label>
                        <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                          Keep Confidential
                        </span>
                      </div>

                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <div className="flex-1 flex items-center justify-between px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono text-xs sm:text-sm text-slate-900 select-all overflow-hidden">
                          <span className="font-bold text-emerald-800 truncate mr-2">
                            {showSecretKey ? secretKey : '••••••••••••••••••••••••••••'}
                          </span>
                          <button
                            type="button"
                            onClick={() => setShowSecretKey(!showSecretKey)}
                            className="text-xs font-semibold text-slate-500 hover:text-slate-800 hover:underline px-1 py-0.5 shrink-0"
                          >
                            {showSecretKey ? 'Hide' : 'Reveal'}
                          </button>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            navigator.clipboard.writeText(secretKey);
                            setCopiedKey(true);
                            setStatusMsg({ type: 'success', text: 'API Secret Key copied to clipboard!' });
                            setTimeout(() => setCopiedKey(false), 2000);
                          }}
                          className="w-full sm:w-auto flex items-center justify-center gap-1.5 py-2.5 sm:py-3 px-4 font-semibold text-xs border-slate-300 hover:bg-slate-100 shrink-0"
                        >
                          {copiedKey ? <Icons.Check className="w-4 h-4 text-emerald-600" /> : <Icons.Copy className="w-4 h-4 text-slate-500" />}
                          <span>{copiedKey ? 'Copied Key!' : 'Copy Secret Key'}</span>
                        </Button>
                      </div>

                      <div className="text-[11px] text-slate-500 space-y-1">
                        <p className="font-medium text-slate-600">Send in HTTP request headers as either:</p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-1">
                          <div className="p-2.5 bg-slate-100/80 border border-slate-200 rounded-lg font-mono text-[11px] text-slate-700 break-all select-all">
                            <span className="text-slate-500 font-semibold block text-[10px] uppercase font-sans">Option 1: API Key Header</span>
                            <span className="text-emerald-700 font-semibold">X-API-Key:</span> {secretKey}
                          </div>
                          <div className="p-2.5 bg-slate-100/80 border border-slate-200 rounded-lg font-mono text-[11px] text-slate-700 break-all select-all">
                            <span className="text-slate-500 font-semibold block text-[10px] uppercase font-sans">Option 2: Bearer Token</span>
                            <span className="text-emerald-700 font-semibold">Authorization:</span> Bearer {secretKey}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Developer Integration Snippet */}
                    <div className="space-y-2 pt-2 border-t border-slate-100">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <label className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                          Sample cURL &amp; JSON Payload (Quick Integration)
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(curlSample);
                            setCopiedCurl(true);
                            setStatusMsg({ type: 'success', text: 'cURL command copied to clipboard!' });
                            setTimeout(() => setCopiedCurl(false), 2000);
                          }}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#008751] hover:text-[#006B3E] active:scale-95 transition-transform"
                        >
                          {copiedCurl ? <Icons.Check className="w-3.5 h-3.5 text-emerald-600" /> : <Icons.Copy className="w-3.5 h-3.5" />}
                          <span>{copiedCurl ? 'Copied cURL!' : 'Copy cURL Command'}</span>
                        </button>
                      </div>

                      <div className="relative bg-slate-900 rounded-xl p-3.5 sm:p-4 text-slate-200 font-mono text-xs overflow-x-auto border border-slate-800 shadow-inner">
                        <pre className="whitespace-pre overflow-x-auto text-[11px] sm:text-xs leading-relaxed text-emerald-300">
                          {curlSample}
                        </pre>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Required fields: <span className="font-semibold text-slate-600">name</span>, <span className="font-semibold text-slate-600">phone</span>. Optional: <span className="text-slate-500">email, source, notes, owner, onboarded_by</span>.
                      </p>
                    </div>
                  </div>
                </Card>
              </div>
            );
          })()
        ) : isEditRequestsTab ? (
          <div className="space-y-6">
            <Card className="p-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-slate-700">Filter by Status:</span>
                  <select
                    value={editReqStatusFilter}
                    onChange={(e) => setEditReqStatusFilter(e.target.value)}
                    className="px-3 py-1.5 bg-white text-slate-900 border border-slate-300 rounded-lg text-xs font-medium focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                  >
                    <option value="">All Statuses</option>
                    <option value="pending">Pending Review</option>
                    <option value="approved">Approved</option>
                    <option value="rejected">Rejected</option>
                  </select>
                </div>
                <div className="text-xs text-slate-500">
                  Total Requests: <strong>{editRequests.length}</strong>
                </div>
              </div>
            </Card>

            <Card
              title="Application Edit & Information Change Requests"
              subtitle="Review permission requests from CR Officers and Customers to modify submitted applications."
            >
              {isLoading ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  <Icons.Spinner className="w-6 h-6 text-[#008751] mx-auto mb-2" />
                  Loading edit requests...
                </div>
              ) : editRequests.length === 0 ? (
                <div className="text-center py-10 text-xs text-slate-500">
                  No edit requests found matching criteria.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600 uppercase font-semibold border-y border-slate-200">
                      <tr>
                        <th className="py-3 px-4">Application Ref</th>
                        <th className="py-3 px-4">Applicant</th>
                        <th className="py-3 px-4">Requested By</th>
                        <th className="py-3 px-4">Reason for Edit</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Date</th>
                        <th className="py-3 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {editRequests.map((req) => (
                        <tr key={req.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-3 px-4 font-mono font-bold text-slate-900">
                            {req.application_number || `APP-${req.application_id}`}
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900">{req.applicant_name || '-'}</div>
                            <div className="text-[11px] text-slate-500 font-mono">{req.applicant_phone || '-'}</div>
                          </td>
                          <td className="py-3 px-4">
                            <span className="font-medium text-slate-800 block">{req.requester_name}</span>
                            <Badge variant={req.requester_role === 'cr' ? 'info' : 'success'} className="text-[10px] uppercase">
                              {req.requester_role === 'cr' ? 'CR Officer' : 'Customer'}
                            </Badge>
                          </td>
                          <td className="py-3 px-4 max-w-xs text-slate-700">
                            {req.reason.includes('[PROJECT TRANSFER]') ? (
                              <div className="space-y-1">
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-purple-700 bg-purple-50 border border-purple-200 px-1.5 py-0.5 rounded">
                                  Project Transfer
                                </span>
                                <p className="text-xs font-semibold text-slate-900 leading-snug">
                                  {req.reason.replace('[PROJECT TRANSFER]', '').trim()}
                                </p>
                              </div>
                            ) : (
                              <p className="line-clamp-2">{req.reason}</p>
                            )}
                            {req.admin_notes && (
                              <p className="text-[11px] text-slate-400 mt-0.5 italic">Note: {req.admin_notes}</p>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold ${
                                req.status === 'approved'
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : req.status === 'rejected'
                                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                  : 'bg-amber-50 text-amber-700 border border-amber-200'
                              }`}
                            >
                              {req.status.toUpperCase()}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-slate-500 whitespace-nowrap">
                            {req.created_at ? new Date(req.created_at).toLocaleDateString() : '-'}
                          </td>
                          <td className="py-3 px-4 text-right">
                            {req.status === 'pending' ? (
                              <div className="flex items-center justify-end gap-1.5">
                                <Button
                                  variant="primary"
                                  size="sm"
                                  onClick={() => {
                                    setReviewingReq(req);
                                    setReviewAction('approve');
                                    setAdminNotes('');
                                  }}
                                  className="text-xs"
                                >
                                  Approve
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setReviewingReq(req);
                                    setReviewAction('reject');
                                    setAdminNotes('');
                                  }}
                                  className="text-xs text-rose-600 hover:border-rose-300"
                                >
                                  Reject
                                </Button>
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-400">Reviewed</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>
        ) : isApplicationsTab || isArchivedTab ? (
          <div className="space-y-6">
            {/* Filter and Search Bar */}
            <Card>
              <form onSubmit={handleSearch} className="flex flex-col sm:flex-row gap-2 sm:gap-3">
                <div className="flex-1 relative">
                  <input
                    type="text"
                    placeholder="Search by reference number, applicant name, or mobile..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 bg-white text-slate-900 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                  />
                  <Icons.Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                </div>

                <select
                  value={businessFilter}
                  onChange={(e) => setBusinessFilter(e.target.value)}
                  className="px-3 py-2 bg-white text-slate-900 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#008751]/30 font-medium"
                >
                  <option value="">All Projects</option>
                  {businesses.map((b) => (
                    <option key={b.id} value={b.code}>
                      {b.code} &mdash; {b.name}
                    </option>
                  ))}
                </select>

                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="px-3 py-2 bg-white text-slate-900 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#008751]/30 font-medium"
                >
                  <option value="">All Statuses</option>
                  <option value="under_review">Under Review</option>
                  <option value="submitted">Submitted</option>
                  <option value="action_required">Action / Documents Required</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Rejected</option>
                  <option value="on_hold">On Hold</option>
                  <option value="cancelled">Cancelled</option>
                  <option value="draft">Draft</option>
                </select>

                <div className="flex items-center gap-2">
                  <Button type="submit" variant="primary" size="sm" className="bg-[#008751] hover:bg-[#007043]">
                    Search
                  </Button>
                  {!isArchivedTab && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setImportFile(null);
                          setImportResult(null);
                          setImportError(null);
                          setIsImportModalOpen(true);
                        }}
                        className="text-xs border-emerald-300 text-[#008751] hover:bg-emerald-50 flex items-center gap-1"
                      >
                        <Icons.Upload className="w-3.5 h-3.5" />
                        <span>Import Excel/CSV</span>
                      </Button>
                      {user?.role === 'admin' && (
                        <Link href="/admin/legacy-entry">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="text-xs border-emerald-300 text-[#008751] hover:bg-emerald-50 flex items-center gap-1"
                          >
                            <Icons.Plus className="w-3.5 h-3.5" />
                            <span>Manual Entry</span>
                          </Button>
                        </Link>
                      )}
                    </>
                  )}
                  {(searchTerm || statusFilter || businessFilter) && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSearchTerm('');
                        setStatusFilter('');
                        setBusinessFilter('');
                      }}
                      className="text-xs border-slate-300 text-slate-600 hover:bg-slate-50"
                    >
                      Reset
                    </Button>
                  )}
                </div>
              </form>
            </Card>

            {/* Quick Status Filter Pills (Native App Mode) */}
            <div className="w-full overflow-x-auto no-scrollbar py-0.5">
              <div className="flex items-center gap-1.5 p-1 bg-slate-100/90 border border-slate-200/80 rounded-xl min-w-max">
                {[
                  { id: '', label: 'All Statuses' },
                  { id: 'submitted', label: 'Submitted' },
                  { id: 'under_review', label: 'Under Review' },
                  { id: 'action_required', label: 'Action Required' },
                  { id: 'approved', label: 'Approved' },
                  { id: 'on_hold', label: 'On Hold' },
                  { id: 'cancelled', label: 'Cancelled' },
                  { id: 'rejected', label: 'Rejected' },
                ].map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => {
                      setStatusFilter(st.id);
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all active:scale-[0.98] ${
                      statusFilter === st.id
                        ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-300 font-bold'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                    }`}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Applications Table */}
            <Card
              title={isArchivedTab ? "Archived Applications" : "All Registered Applications"}
              subtitle={
                isArchivedTab
                  ? `Showing ${applications.length} archived applications. Restore any record to bring it back to active dashboards.`
                  : `Showing ${applications.length} applications matching current filters`
              }
              action={
                <Button variant="ghost" size="sm" onClick={loadData}>
                  <Icons.Clock className="w-4 h-4 mr-1.5" /> Refresh
                </Button>
              }
            >
              {isLoading ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  <Icons.Spinner className="w-6 h-6 text-[#008751] mx-auto mb-2" />
                  Loading applications...
                </div>
              ) : applications.length === 0 ? (
                <div className="text-center py-12 text-xs text-slate-500">
                  <Icons.Archive className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                  {isArchivedTab
                    ? 'No archived applications yet. Archived records appear here and can be restored.'
                    : 'No applications found matching your criteria.'}
                </div>
              ) : (
                renderApplicationQueue(applications, isArchivedTab)
              )}
            </Card>
          </div>
        ) : (
          /* ---------------- EXECUTIVE OVERVIEW ---------------- */
          <div className="space-y-6">
            {/* Top Metric Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 2xl:grid-cols-9 gap-3 sm:gap-4">
              <Card className="border-slate-200">
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block leading-tight min-h-[2rem]">
                  Total Applications
                </span>
                <span className="text-2xl font-bold text-slate-900 mt-2 block">
                  {stats?.total_applications ?? applications.length}
                </span>
              </Card>

              <Card className="border-slate-200 bg-emerald-50/30">
                <div className="flex items-start justify-between gap-1.5">
                  <span className="text-[11px] font-semibold text-emerald-800 uppercase tracking-wider block leading-tight min-h-[2rem] flex-1 min-w-0">
                    Total Customers
                  </span>
                  <span className="text-[9px] font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded shrink-0">
                    Approved
                  </span>
                </div>
                <span className="text-2xl font-bold text-emerald-900 mt-2 block">
                  {stats?.total_customers ?? 0}
                </span>
              </Card>

              <Card className="border-slate-200">
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block leading-tight min-h-[2rem]" title="Customers who registered an account but do not have an approved application yet">
                  Registered Customers
                </span>
                <span className="text-2xl font-bold text-slate-700 mt-2 block">
                  {stats?.total_registered_users ?? 0}
                </span>
              </Card>

              <Card className="border-slate-200">
                <span className="text-[11px] font-semibold text-blue-600 uppercase tracking-wider block leading-tight min-h-[2rem]">
                  Under Review
                </span>
                <span className="text-2xl font-bold text-blue-600 mt-2 block">
                  {stats?.pending_applications ?? 0}
                </span>
              </Card>

              <Card className="border-slate-200">
                <span className="text-[11px] font-semibold text-emerald-600 uppercase tracking-wider block leading-tight min-h-[2rem]">
                  Approved Apps
                </span>
                <span className="text-2xl font-bold text-emerald-600 mt-2 block">
                  {stats?.approved_applications ?? 0}
                </span>
              </Card>

              <Card className="border-slate-200">
                <span className="text-[11px] font-semibold text-amber-600 uppercase tracking-wider block leading-tight min-h-[2rem]">
                  Action Required
                </span>
                <span className="text-2xl font-bold text-amber-600 mt-2 block">
                  {stats?.returned_applications ?? 0}
                </span>
              </Card>

              <Card className="border-slate-200">
                <span className="text-[11px] font-semibold text-orange-600 uppercase tracking-wider block leading-tight min-h-[2rem]">
                  On Hold
                </span>
                <span className="text-2xl font-bold text-orange-600 mt-2 block">
                  {stats?.on_hold_applications ?? 0}
                </span>
              </Card>

              <Card className="border-slate-200">
                <span className="text-[11px] font-semibold text-rose-600 uppercase tracking-wider block leading-tight min-h-[2rem]">
                  Cancelled
                </span>
                <span className="text-2xl font-bold text-rose-600 mt-2 block">
                  {stats?.cancelled_applications ?? 0}
                </span>
              </Card>

              <Card className="border-slate-200">
                <span className="text-[11px] font-semibold text-rose-600 uppercase tracking-wider block leading-tight min-h-[2rem]">
                  Rejected
                </span>
                <span className="text-2xl font-bold text-rose-600 mt-2 block">
                  {stats?.rejected_applications ?? 0}
                </span>
              </Card>
            </div>

            {/* Business Division Distribution */}
            {stats?.business_distribution && stats.business_distribution.length > 0 && (
              <Card title="Applications by Project">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {stats.business_distribution.map((b) => {
                    const code = (b.business_code || '').toUpperCase().trim();
                    const logoSrc =
                      code === 'SCH'
                        ? '/suncarelogo.png'
                        : code === 'DFI'
                        ? '/dfilogo.png'
                        : code === 'SPC'
                        ? '/sunsetcombologo.png'
                        : code === 'MANGROVE'
                        ? '/mangrovelogo.png'
                        : code === 'DECK'
                        ? '/thedecklogo.png'
                        : '/sunsetlogo.png';

                    return (
                      <div
                        key={b.business_id}
                        className="p-4 bg-white rounded-xl border border-slate-200/80 hover:border-slate-300 hover:shadow-sm transition-all flex flex-col justify-between"
                      >
                        <div className="flex items-start justify-between gap-3 mb-3">
                          <div className="w-12 h-12 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-center p-1.5 shrink-0 overflow-hidden">
                            {logoSrc ? (
                              <img
                                src={logoSrc}
                                alt={b.business_name}
                                className="w-full h-full object-contain"
                              />
                            ) : (
                              <span className="font-mono font-bold text-xs text-[#008751]">{code}</span>
                            )}
                          </div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-[#008751] bg-[#008751]/10 px-2 py-0.5 rounded-full">
                            {b.business_code}
                          </span>
                        </div>

                        <div>
                          <h4 className="text-xs font-bold text-slate-900 truncate" title={b.business_name}>
                            {b.business_name}
                          </h4>
                          <div className="flex items-baseline gap-1.5 mt-1.5 pt-2 border-t border-slate-100">
                            <span className="text-2xl font-extrabold text-slate-900">{b.count}</span>
                            <span className="text-xs font-medium text-slate-500">applications</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Card>
            )}

            {/* Recent Applications Table */}
            <Card
              title="Recent Applications"
              subtitle="Latest submissions across all projects."
              action={
                <Link href="/admin/dashboard?tab=applications">
                  <Button variant="secondary" size="sm" className="flex items-center gap-1.5 text-xs">
                    <span>View All Applications</span>
                    <Icons.ArrowRight className="w-3.5 h-3.5" />
                  </Button>
                </Link>
              }
            >
              {isLoading ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  <Icons.Spinner className="w-6 h-6 text-[#008751] mx-auto mb-2" />
                  Loading records...
                </div>
              ) : applications.length === 0 ? (
                <div className="text-center py-8 text-xs text-slate-500">No applications registered yet.</div>
              ) : (
                renderApplicationQueue(applications)
              )}
            </Card>

            {/* Share Inventory & Sold Allocation Tracker */}
            <ShareInventoryTracker shareInventory={stats?.share_inventory} />
          </div>
        )}
      </div>

      {/* Modal: Assign CR Employee */}
      <Modal
        isOpen={!!assigningApp}
        onClose={() => setAssigningApp(null)}
        title="Assign Application to CR Officer"
        description={`Assign reference ${assigningApp?.reference_number} to a customer relations representative.`}
      >
        <form onSubmit={handleAssignCr} className="space-y-4">
          <Select
            label="Select CR Employee"
            required
            value={selectedCrId}
            onChange={(e) => setSelectedCrId(e.target.value)}
            options={
              crEmployees.length > 0
                ? crEmployees.map((cr) => ({ value: cr.id, label: `${cr.full_name} (${cr.phone_number || (cr as any).mobile})` }))
                : [{ value: '', label: 'No CR officers available' }]
            }
          />

          <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
            <Button variant="ghost" size="sm" type="button" onClick={() => setAssigningApp(null)}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" type="submit" isLoading={isAssigning}>
              Save Assignment
            </Button>
          </div>
        </form>
      </Modal>

      {/* Modal: Review Edit Request */}
      <Modal
        isOpen={!!reviewingReq}
        onClose={() => setReviewingReq(null)}
        title={reviewAction === 'approve' ? 'Approve Application Edit Permission' : 'Reject Edit Request'}
        description={
          reviewAction === 'approve'
            ? `Grant permission to edit application ${reviewingReq?.application_number}. The application form will be unlocked for updates.`
            : `Reject edit permission for application ${reviewingReq?.application_number}.`
        }
      >
        <form onSubmit={handleConfirmReview} className="space-y-4">
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-1">
            <div><strong>Requested By:</strong> {reviewingReq?.requester_name} ({reviewingReq?.requester_role.toUpperCase()})</div>
            <div><strong>Reason:</strong> {reviewingReq?.reason}</div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Admin Notes / Instructions (Optional)
            </label>
            <textarea
              rows={3}
              value={adminNotes}
              onChange={(e) => setAdminNotes(e.target.value)}
              placeholder="e.g. Please update the permanent address and notify when completed."
              className="w-full px-3 py-2 bg-white text-slate-900 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
            />
          </div>

          <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
            <Button variant="ghost" size="sm" type="button" onClick={() => setReviewingReq(null)} disabled={isReviewing}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              type="submit"
              isLoading={isReviewing}
              className={reviewAction === 'reject' ? 'bg-rose-600 hover:bg-rose-700 text-white border-transparent' : ''}
            >
              {reviewAction === 'approve' ? 'Confirm & Unlock Application' : 'Confirm Rejection'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Super Combo 4-in-1 Asset Allocation Breakdown Modal */}
      <SuperComboAllocationModal
        isOpen={!!selectedSuperComboApp}
        onClose={() => setSelectedSuperComboApp(null)}
        application={selectedSuperComboApp}
      />

      {/* Minimal Legacy Applications Excel / CSV Import Modal */}
      <Modal
        isOpen={isImportModalOpen}
        onClose={() => {
          if (!isImportingApps) setIsImportModalOpen(false);
        }}
        title="Import Previous Applications"
        description="Upload an Excel (.xlsx) or CSV file to bulk-import legacy application records."
      >
        <div className="space-y-4 text-xs">
          <div className="rounded-lg border border-sky-200 bg-sky-50 p-2.5 text-[11px] leading-relaxed text-sky-900">
            <p className="font-bold">What the import sets up</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              <li>Booking and installment schedules, including the Rest Due row.</li>
              <li>Already Paid Amount is the total received (including token money) and is applied to the oldest schedule rows as Accounts-verified.</li>
              <li>Phase 2 profession, nominee and identity fields. Upload NID/photographs after import.</li>
              <li>One record that does not fit the spreadsheet? Close this and use <strong>Manual Entry</strong> instead.</li>
            </ul>
          </div>

          {/* Step 1: Sample Template Download */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div>
              <p className="font-bold text-slate-800">1. Download Sample Format</p>
              <p className="text-[11px] text-slate-500">Fill in your previous application data using our official columns.</p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => api.admin.downloadApplicationImportTemplate('xlsx')}
                className="text-xs border-emerald-300 text-[#008751] hover:bg-emerald-50"
              >
                Excel (.xlsx)
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => api.admin.downloadApplicationImportTemplate('csv')}
                className="text-xs"
              >
                CSV (.csv)
              </Button>
            </div>
          </div>

          {/* Step 2: File Upload */}
          <div className="border border-dashed border-slate-300 rounded-xl p-3.5 bg-white space-y-2">
            <label className="block font-bold text-slate-800">2. Upload Filled Excel or CSV File</label>
            <input
              type="file"
              accept=".xlsx,.xlsm,.csv"
              onChange={(e) => {
                setImportFile(e.target.files?.[0] || null);
                setImportError(null);
                setImportResult(null);
              }}
              className="block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-[#008751]/10 file:text-[#008751] hover:file:bg-[#008751]/20 cursor-pointer"
            />
          </div>

          {importError && <Alert type="error">{importError}</Alert>}

          {importResult && (
            <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50/70 space-y-1.5">
              <p className="font-bold text-emerald-900">
                Import Finished: {importResult.created} Created · {importResult.skipped} Skipped (Total {importResult.total})
              </p>
              {importResult.errors && importResult.errors.length > 0 && (
                <div className="max-h-28 overflow-y-auto text-[11px] text-rose-700 space-y-0.5 pt-1 border-t border-emerald-200/70">
                  {importResult.errors.map((err, i) => (
                    <div key={i}>• {err}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setIsImportModalOpen(false)}
              disabled={isImportingApps}
            >
              Close
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={!importFile}
              isLoading={isImportingApps}
              onClick={async () => {
                if (!importFile) return;
                setIsImportingApps(true);
                setImportError(null);
                try {
                  const res = await api.admin.importApplications(importFile);
                  setImportResult(res);
                  if (res.created > 0) loadData();
                } catch (err: any) {
                  setImportError(err.message || 'Failed to import applications.');
                } finally {
                  setIsImportingApps(false);
                }
              }}
              className="bg-[#008751] hover:bg-[#006B3E] text-white font-bold px-4"
            >
              Start Import
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={!!archiveTarget}
        onClose={() => {
          if (!isArchiving) {
            setArchiveTarget(null);
            setArchiveReason('');
          }
        }}
        title={archiveMode === 'archive' ? 'Archive application' : 'Restore application'}
        description={
          archiveMode === 'archive'
            ? 'The application will be hidden from active dashboards and reports. All records are preserved and can be restored at any time.'
            : 'The application will return to active dashboards and reports.'
        }
      >
        <form onSubmit={handleArchiveSubmit} className="space-y-4 text-xs">
          {archiveTarget && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-bold text-slate-900">{archiveTarget.reference_number}</span>
                <Badge status={archiveTarget.status} />
              </div>
              <p className="mt-1 font-semibold text-slate-700">
                {archiveTarget.customer_name || archiveTarget.applicant_info?.full_name_en || 'Customer'}
              </p>
              {archiveMode === 'restore' && archiveTarget.archived_reason && (
                <p className="mt-1 text-[11px] text-amber-800">
                  Archive reason: {archiveTarget.archived_reason}
                </p>
              )}
            </div>
          )}

          <div>
            <label className="block font-bold text-slate-700 mb-1">
              {archiveMode === 'archive' ? 'Reason for archiving' : 'Restore note (optional)'}
              {archiveMode === 'archive' && <span className="text-rose-500"> *</span>}
            </label>
            <textarea
              value={archiveReason}
              onChange={(event) => setArchiveReason(event.target.value)}
              required={archiveMode === 'archive'}
              minLength={archiveMode === 'archive' ? 3 : undefined}
              maxLength={1000}
              rows={3}
              placeholder={
                archiveMode === 'archive'
                  ? 'e.g. Duplicate test entry, withdrawn before submission'
                  : 'Optional note about why this record is being restored'
              }
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-[#008751] focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-slate-100 pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isArchiving}
              onClick={() => {
                setArchiveTarget(null);
                setArchiveReason('');
              }}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              isLoading={isArchiving}
              className={
                archiveMode === 'archive'
                  ? 'bg-amber-600 hover:bg-amber-700 text-white font-bold'
                  : 'bg-[#008751] hover:bg-[#006B3E] text-white font-bold'
              }
            >
              {archiveMode === 'archive' ? 'Archive application' : 'Restore application'}
            </Button>
          </div>
        </form>
      </Modal>
    </DashboardShell>
  );
}

export default function AdminDashboardPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Icons.Spinner className="w-8 h-8 text-[#008751]" />
      </div>
    }>
      <AdminDashboardContent />
    </Suspense>
  );
}
