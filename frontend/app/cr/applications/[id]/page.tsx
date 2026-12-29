'use client';

import React, { useEffect, useState, use } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { Application, ApplicationEditRequest, ApplicationStatus } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { SerialNumber } from '@/components/ui/SerialNumber';
import { Button } from '@/components/ui/Button';
import { Textarea } from '@/components/ui/Textarea';
import { Select } from '@/components/ui/Select';
import { Modal } from '@/components/ui/Modal';
import { Alert } from '@/components/ui/Alert';
import { DateInput } from '@/components/ui/DateInput';
import { Icons } from '@/components/ui/Icons';
import { openSmsWithCredentials } from '@/lib/sms';
import { ApplicationReceiptModal } from '@/components/application-form/ApplicationReceiptModal';
import { PaymentLedgerTracker } from '@/components/application-form/PaymentLedgerTracker';
import { Phase2Panel } from '@/components/application-form/Phase2Panel';
import { ApplicationTransferPanel } from '@/components/transfers/ApplicationTransferPanel';
import { ShareUnitsPanel } from '@/components/share-units/ShareUnitsPanel';

// ---- Display helpers (the API sends money as text, e.g. "350000.00") ----
const toNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const formatMoney = (value: unknown): string | null => {
  const amount = toNumber(value);
  return amount === null ? null : `৳ ${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
};

const formatDate = (value?: string | null): string | null => {
  if (!value) return null;
  // Plain dates (YYYY-MM-DD) are read as local dates so they never shift a day.
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

const humanize = (value?: string | null): string | null =>
  value ? value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : null;

const isEmpty = (value: React.ReactNode) =>
  value === null || value === undefined || value === false || (typeof value === 'string' && !value.trim());

/** Label + value. Optional items are hidden when empty instead of showing a dash. */
function InfoItem({
  label,
  value,
  optional = false,
  wide = false,
  emphasis = false,
}: {
  label: string;
  value: React.ReactNode;
  optional?: boolean;
  wide?: boolean;
  emphasis?: boolean;
}) {
  if (optional && isEmpty(value)) return null;
  return (
    <div className={wide ? 'sm:col-span-2 lg:col-span-3' : undefined}>
      <span className="block text-[11px] text-slate-500">{label}</span>
      <span className={`block mt-0.5 ${emphasis ? 'font-bold text-slate-900 text-sm' : 'font-medium text-slate-800'}`}>
        {isEmpty(value) ? <span className="text-slate-400">—</span> : value}
      </span>
    </div>
  );
}

/** One label/value line in the payment terms list. */
function TermRow({ label, value, strong = false }: { label: string; value: React.ReactNode; strong?: boolean }) {
  if (isEmpty(value)) return null;
  return (
    <div className={`flex justify-between gap-3 py-1.5 border-b ${strong ? 'border-slate-200' : 'border-slate-100'}`}>
      <span className={strong ? 'font-bold text-slate-900' : 'text-slate-500'}>{label}</span>
      <span className={`text-right ${strong ? 'font-bold text-base text-[#006B3E]' : 'font-semibold text-slate-900'}`}>{value}</span>
    </div>
  );
}

interface PreviewDocState {
  id: string | number;
  title: string;
  url: string;
  mimeType: string;
  verificationStatus: string;
  fileName: string;
}

export default function CrApplicationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const resolvedParams = use(params);
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const [application, setApplication] = useState<Application | null>(null);
  const [documents, setDocuments] = useState<any[]>([]);

  // Deduplicate documents by slot so re-uploaded items show only the latest version
  const displayDocuments = React.useMemo(() => {
    if (!documents || !Array.isArray(documents)) return [];
    const map = new Map<string, any>();
    // Sort ascending by ID so latest uploaded entry overwrites older ones
    const sorted = [...documents].sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0));
    for (const doc of sorted) {
      const rawType = (doc.document_type || doc.type || 'other').toLowerCase();
      let slot = rawType;
      if (slot === 'photograph' || slot === 'photo' || slot === 'profile_photo') {
        slot = 'applicant_photo';
      }
      map.set(slot, doc);
    }
    return Array.from(map.values());
  }, [documents]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Status transition modal
  const [isStatusModalOpen, setIsStatusModalOpen] = useState(false);
  const [newStatus, setNewStatus] = useState<ApplicationStatus>('under_review');
  const [statusNotes, setStatusNotes] = useState('');
  const [correctionDetails, setCorrectionDetails] = useState('');
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);

  // Payment Schedule Edit Modal (Booking EMI & Regular Installments)
  const [isScheduleModalOpen, setIsScheduleModalOpen] = useState(false);
  const [bookingScheduleDraft, setBookingScheduleDraft] = useState<
    Array<{
      installment_no: number;
      date: string;
      amount: number;
      row_type?: 'installment' | 'rest_due';
      recordPayment?: boolean;
      paymentMethod?: 'mfs' | 'bank_transfer' | 'pos' | 'bangla_qr';
      trxRef?: string;
      receiptFiles?: File[];
    }>
  >([]);
  const [installmentScheduleDraft, setInstallmentScheduleDraft] = useState<
    Array<{
      installment_no: number;
      date: string;
      amount: number;
      row_type?: 'installment' | 'rest_due';
      recordPayment?: boolean;
      paymentMethod?: 'mfs' | 'bank_transfer' | 'pos' | 'bangla_qr';
      trxRef?: string;
      receiptFiles?: File[];
    }>
  >([]);
  const [isSavingSchedule, setIsSavingSchedule] = useState(false);

  // Payment Ledger Refresh
  const [ledgerRefreshKey, setLedgerRefreshKey] = useState(0);

  // Receipt modal
  const [isReceiptOpen, setIsReceiptOpen] = useState(false);

  // Document preview lightbox modal
  const [previewDoc, setPreviewDoc] = useState<PreviewDocState | null>(null);

  // Document rejection modal
  const [rejectingDocId, setRejectingDocId] = useState<string | null>(null);
  const [docRejectionReason, setDocRejectionReason] = useState('');
  const [isRejectingDoc, setIsRejectingDoc] = useState(false);

  // Add Remark
  const [remarkText, setRemarkText] = useState('');
  const [isInternalRemark, setIsInternalRemark] = useState(false);
  const [isPostingRemark, setIsPostingRemark] = useState(false);

  // Edit Request Modal
  const [editRequests, setEditRequests] = useState<ApplicationEditRequest[]>([]);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editReason, setEditReason] = useState('');
  const [isSubmittingEditReq, setIsSubmittingEditReq] = useState(false);

  // Money Receipt Upload state
  const [isUploadingReceipt, setIsUploadingReceipt] = useState(false);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);

  const handleUploadMoneyReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!application || !receiptFile) return;

    setIsUploadingReceipt(true);
    setStatusMsg(null);
    try {
      await api.applications.uploadDocument(String(application.id), 'money_receipt', receiptFile);
      setReceiptFile(null);
      setStatusMsg({
        type: 'success',
        text: 'Money receipt uploaded successfully! Application transitioned to Pending Accounts Verification.',
      });
      loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to upload money receipt.' });
    } finally {
      setIsUploadingReceipt(false);
    }
  };

  const getDocumentUrl = (doc: any) => {
    const rawUrl = doc?.download_url || doc?.file_path || doc?.url || '';
    if (!rawUrl) return '';
    if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
      return rawUrl;
    }
    const backendBase = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000/api/v1').replace('/api/v1', '');
    return `${backendBase}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
  };

  const isImageFile = (doc: any) => {
    const mime = (doc?.mime_type || '').toLowerCase();
    const name = (doc?.original_filename || doc?.file_name || '').toLowerCase();
    return mime.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif|svg)$/i.test(name);
  };

  const isPdfFile = (doc: any) => {
    const mime = (doc?.mime_type || '').toLowerCase();
    const name = (doc?.original_filename || doc?.file_name || '').toLowerCase();
    return mime.includes('pdf') || /\.pdf$/i.test(name);
  };

  const formatFileSize = (bytes?: number) => {
    if (!bytes) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const loadData = async () => {
    try {
      const [app, reqs, docsRes] = await Promise.all([
        api.applications.get(resolvedParams.id),
        api.applications.getEditRequests(resolvedParams.id).catch(() => []),
        api.applications.getDocuments(resolvedParams.id).catch(() => []),
      ]);
      setApplication(app);
      setNewStatus(app.status);
      setEditRequests(Array.isArray(reqs) ? reqs : (reqs as any)?.data || []);

      const docList = Array.isArray(docsRes) ? docsRes : (docsRes as any)?.data || app.documents || [];
      setDocuments(docList);
    } catch (err: any) {
      setError(err.message || 'Failed to load application.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!authLoading && (!user || (user.role !== 'cr' && user.role !== 'admin' && user.role !== 'subadmin'))) {
      router.push('/login');
      return;
    }
    if (user) {
      loadData();
    }
  }, [user, authLoading, resolvedParams.id, router]);

  const handleVerifyDocument = async (docId: string | number) => {
    if (!application) return;
    try {
      await api.applications.verifyDocument(String(application.id), String(docId), 'verified');
      setStatusMsg({ type: 'success', text: 'Document verified successfully.' });
      if (previewDoc && String(previewDoc.id) === String(docId)) {
        setPreviewDoc({ ...previewDoc, verificationStatus: 'verified' });
      }
      loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to verify document.' });
    }
  };

  const handleRejectDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!application || !rejectingDocId || !docRejectionReason.trim()) return;

    setIsRejectingDoc(true);
    try {
      await api.applications.verifyDocument(String(application.id), String(rejectingDocId), 'rejected', docRejectionReason.trim());
      if (previewDoc && String(previewDoc.id) === String(rejectingDocId)) {
        setPreviewDoc({ ...previewDoc, verificationStatus: 'rejected' });
      }
      setRejectingDocId(null);
      setDocRejectionReason('');
      setStatusMsg({ type: 'success', text: 'Document rejected with reason recorded.' });
      loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to reject document.' });
    } finally {
      setIsRejectingDoc(false);
    }
  };

  const handleUpdateStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!application) return;

    setIsUpdatingStatus(true);
    try {
      await api.applications.updateStatus(
        String(application.id),
        newStatus,
        statusNotes.trim() || undefined,
        newStatus === 'correction_required' || (newStatus as any) === 'action_required'
          ? correctionDetails.trim()
          : undefined
      );
      setIsStatusModalOpen(false);
      setStatusMsg({ type: 'success', text: `Application status updated to ${newStatus.toUpperCase()}.` });
      loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to update status.' });
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleAddRemark = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!application || !remarkText.trim()) return;

    setIsPostingRemark(true);
    try {
      await api.applications.addRemark(String(application.id), remarkText.trim(), isInternalRemark);
      setRemarkText('');
      setStatusMsg({ type: 'success', text: 'Remark logged successfully.' });
      loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to post remark.' });
    } finally {
      setIsPostingRemark(false);
    }
  };

  const handleRequestEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!application || !editReason.trim()) return;

    setIsSubmittingEditReq(true);
    try {
      await api.applications.requestEdit(String(application.id), editReason.trim());
      setIsEditModalOpen(false);
      setEditReason('');
      setStatusMsg({
        type: 'success',
        text: 'Edit permission request submitted to Administrator. Form will unlock once approved.',
      });
      loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to submit edit request.' });
    } finally {
      setIsSubmittingEditReq(false);
    }
  };

  if (isLoading) {
    return (
      <DashboardShell title="Application Inspection" subtitle="Loading application details...">
        <div className="py-16 text-center text-xs text-slate-500">
          <Icons.Spinner className="w-8 h-8 text-[#006B3E] mx-auto mb-3 animate-spin" />
          Loading full application particulars and documents...
        </div>
      </DashboardShell>
    );
  }

  if (error || !application) {
    return (
      <DashboardShell title="Application Review" subtitle="Error">
        <Alert type="error" title="Not Found">
          {error || 'Unable to locate application.'}
        </Alert>
        <div className="mt-4">
          <Link href={user?.role === 'admin' ? '/admin/dashboard' : '/cr/dashboard'}>
            <Button variant="outline" size="sm" leftIcon={<Icons.ArrowLeft className="w-4 h-4" />}>
              Back to Dashboard
            </Button>
          </Link>
        </div>
      </DashboardShell>
    );
  }

  const purchaseInactive = application.status === 'on_hold' || application.status === 'cancelled';
  const isEditable = !purchaseInactive && (
    application.status === 'draft' ||
    application.is_edit_unlocked ||
    application.status === 'action_required' ||
    (application.status as any) === 'correction_required');
  const pendingEditReq = editRequests.find((r) => r.status === 'pending');

  const backLink = user?.role === 'admin' ? '/admin/dashboard?tab=applications' : '/cr/dashboard';

  return (
    <DashboardShell
      title={`Inspect Application: ${application.reference_number || application.application_number || `APP-${application.id}`}`}
      subtitle={`${application.business_name || application.business?.name || 'Sunset Group'} • Application date: ${
        formatDate(application.application_date || application.submitted_at || application.submission_date) || 'Not submitted'
      }`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {/* Official Printable Receipt */}
          <Button
            variant="outline"
            size="sm"
            onClick={() => setIsReceiptOpen(true)}
            className="flex items-center gap-1.5 text-slate-700 bg-white hover:bg-slate-50"
            title="Inspect corporate receipt and print PDF"
          >
            <Icons.FileText className="w-4 h-4 text-emerald-600" />
            <span>Official Receipt / PDF</span>
          </Button>

          {isEditable ? (
            <Link href={`/customer/apply?application_id=${application.id}`}>
              <Button variant="primary" size="sm" className="bg-[#008751] hover:bg-[#007043] flex items-center gap-1.5">
                <Icons.CheckCircle className="w-4 h-4" />
                <span>Activate</span>
              </Button>
            </Link>
          ) : pendingEditReq ? (
            <span className="text-xs bg-amber-50 text-amber-800 border border-amber-200 px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5">
              <Icons.Clock className="w-4 h-4 text-amber-600" />
              <span>Edit Pending Admin Approval</span>
            </span>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setEditReason('');
                setIsEditModalOpen(true);
              }}
              className="flex items-center gap-1.5 text-slate-700"
            >
              <Icons.Lock className="w-4 h-4" />
              <span>Request Edit Permission</span>
            </Button>
          )}

          {application.applicant_info?.mobile_number && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                openSmsWithCredentials({
                  phone: application.applicant_info?.mobile_number || '',
                  customerName: application.applicant_info?.full_name_en,
                  tempPassword: 'Sunset@123',
                  referenceNumber: application.reference_number || application.application_number || '',
                  businessCode: application.business?.code,
                })
              }
              className="flex items-center gap-1.5 text-[#008751] bg-emerald-50 hover:bg-emerald-100 border-emerald-200 font-semibold"
              title="Send login credentials to customer via mobile SMS"
            >
              <Icons.MessageSquare className="w-4 h-4 text-[#008751]" />
              <span>SMS Credentials</span>
            </Button>
          )}

          <Button
            variant="outline"
            size="sm"
            onClick={() => setIsStatusModalOpen(true)}
            leftIcon={<Icons.Shield className="w-4 h-4" />}
            className="font-bold text-slate-800"
          >
            Workflow Status
          </Button>

          <Link href={backLink}>
            <Button variant="ghost" size="sm" leftIcon={<Icons.ArrowLeft className="w-4 h-4" />}>
              Back
            </Button>
          </Link>
        </div>
      }
    >
      <div className="space-y-6">
        {statusMsg && (
          <Alert type={statusMsg.type} className="animate-in fade-in">
            {statusMsg.text}
          </Alert>
        )}

        {application.is_edit_unlocked && (
          <Alert type="success" title="Application Unlocked for Editing">
            Admin has granted permission to update this application. You can click <strong>&quot;Fill / Edit Form&quot;</strong> to modify customer information. Once submitted, it will be locked again.
          </Alert>
        )}

        {pendingEditReq && (
          <Alert type="warning" title="Edit Permission Pending Review">
            An edit permission request is currently pending Administrator review: &quot;{pendingEditReq.reason}&quot;.
          </Alert>
        )}

        {/* Accounts Verification & Payment Correction Notice */}
        {application.status === 'payment_correction_required' && (
          <Alert type="error" title="Accounts Department Rejected Money Receipt">
            The Accounts Department requires payment correction: <strong>{application.accounts_rejection_reason || 'Please upload a valid money receipt/payment slip.'}</strong>
          </Alert>
        )}

        {application.status === 'pending_accounts_verification' && (
          <Alert type="warning" title="Awaiting Accounts Department Clearance">
            Money receipt has been uploaded and is currently pending clearance by the Accounts Department. Final Admin/Subadmin approval will be unlocked once Accounts verifies the payment.
          </Alert>
        )}

        {/* At-a-glance summary */}
        {(() => {
          const own = application.ownership_detail;
          const units = toNumber(own?.number_of_ownership);
          const packageLabel = own?.package_type || own?.package;
          const officer =
            application.dealing_officer_name ||
            (application.sales_agent_name
              ? `${application.sales_agent_name}${application.sales_agent_employee_id ? ` (${application.sales_agent_employee_id})` : ''}`
              : null);
          const tiles: Array<{ label: string; value: string | null }> = [
            {
              label: 'Project',
              value: application.business_name
                ? `${application.business_name}${application.business_code ? ` · ${application.business_code}` : ''}`
                : application.business_code || null,
            },
            { label: 'Package', value: packageLabel ? `${packageLabel}${units ? ` × ${units}` : ''}` : null },
            { label: 'Total price', value: formatMoney(own?.total_price) },
            { label: 'Application date', value: formatDate(application.application_date || application.submitted_at) },
            { label: 'Dealing officer', value: officer },
            { label: 'Lead source', value: application.lead_source || null },
          ];
          return (
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-px overflow-hidden rounded-xl border border-slate-200 bg-slate-200">
              {tiles.map((tile) => (
                <div key={tile.label} className="bg-white px-3.5 py-2.5 min-w-0">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">{tile.label}</span>
                  <span className="block truncate text-sm font-semibold text-slate-900" title={tile.value || undefined}>
                    {tile.value || <span className="text-slate-300">—</span>}
                  </span>
                </div>
              ))}
            </div>
          );
        })()}

        {/* Status & Review Header */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
          <div>
            <span className="text-xs text-slate-500 font-semibold uppercase tracking-wider block">
              Current Application Status
            </span>
            <div className="flex flex-wrap items-center gap-3 mt-1.5">
              <Badge status={application.status} className="text-sm px-3 py-1 font-bold" />
              {application.assigned_cr_name && (
                <span className="text-xs text-slate-600 bg-slate-100 px-2.5 py-1 rounded-md">
                  CR Officer: <strong>{application.assigned_cr_name}</strong>
                </span>
              )}
              {application.customer?.customer_id_number && (
                <span className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-md font-bold">
                  Customer ID: {application.customer.customer_id_number}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {user?.role === 'admin' && application.status !== 'approved' && (
              <Button
                variant="primary"
                size="sm"
                disabled={!application.accounts_verified_at}
                onClick={() => {
                  setNewStatus('approved');
                  setIsStatusModalOpen(true);
                }}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-sm disabled:opacity-50"
                title={!application.accounts_verified_at ? 'Requires Accounts Department clearance of Money Receipt first' : 'Approve application'}
              >
                1-Click Master Approval (Admin)
              </Button>
            )}

            {user?.role === 'subadmin' && application.status !== 'approved' && (
              <Button
                variant="primary"
                size="sm"
                disabled={
                  !application.accounts_verified_at ||
                  application.approval_progress?.approvals?.some((a: any) => String(a.approved_by_id) === String(user.id))
                }
                onClick={() => {
                  setNewStatus('approved');
                  setIsStatusModalOpen(true);
                }}
                className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold shadow-sm disabled:opacity-50"
                title={!application.accounts_verified_at ? 'Requires Accounts Department clearance of Money Receipt first' : 'Approve application'}
              >
                {application.approval_progress?.approvals?.some((a: any) => String(a.approved_by_id) === String(user.id))
                  ? 'Already Approved by You'
                  : 'Approve Application (Subadmin)'}
              </Button>
            )}

            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setNewStatus('correction_required');
                setIsStatusModalOpen(true);
              }}
              className="text-purple-700 hover:bg-purple-50 border-purple-300 font-semibold"
            >
              Request Correction
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setNewStatus('documents_required');
                setIsStatusModalOpen(true);
              }}
              className="text-amber-700 hover:bg-amber-50 border-amber-300 font-semibold"
            >
              Require Documents
            </Button>
          </div>
        </div>

        {/* Main 2-Column Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            {/* 1. Applicant Full Particulars */}
            <Card
              title="Applicant Details"
              subtitle="Identity, contact and address as recorded on the application."
            >
              {(() => {
                const info = application.applicant_info;
                const division =
                  application.division_display ||
                  (application.division_name === 'Others'
                    ? application.division_name_custom || 'Others'
                    : application.division_name);
                const groups: Array<{ title: string; items: React.ReactNode }> = [
                  {
                    title: 'Identity',
                    items: (
                      <>
                        <InfoItem label="Full name (English)" value={info?.full_name_en} emphasis />
                        <InfoItem label="Full name (Bangla)" value={info?.full_name_bn} emphasis />
                        <InfoItem label="Division / form type" value={division} />
                        <InfoItem label="Father's name" value={info?.father_name} />
                        <InfoItem label="Mother's name" value={info?.mother_name} />
                        <InfoItem label="Spouse name" value={info?.spouse_name} optional />
                        <InfoItem label="Date of birth" value={formatDate(info?.date_of_birth)} />
                        <InfoItem label="NID / Passport no." value={info?.nid_or_passport || info?.nid_number || info?.passport_number} emphasis />
                        <InfoItem label="Nationality" value={info?.nationality} />
                        <InfoItem label="Religion" value={info?.religion} />
                        <InfoItem label="TIN no." value={info?.tin_number} optional />
                      </>
                    ),
                  },
                  {
                    title: 'Contact',
                    items: (
                      <>
                        <InfoItem
                          label="Mobile"
                          value={info?.mobile_number ? <span className="font-bold text-[#008751]">{info.mobile_number}</span> : null}
                        />
                        <InfoItem
                          label="Cell no."
                          value={info?.cell_number && info.cell_number !== info?.mobile_number ? info.cell_number : null}
                          optional
                        />
                        <InfoItem label="Emergency / phone" value={info?.phone_number} optional />
                        <InfoItem label="Email" value={info?.personal_email} optional />
                      </>
                    ),
                  },
                  {
                    title: 'Work',
                    items: (
                      <>
                        <InfoItem label="Profession" value={info?.profession} optional />
                        <InfoItem label="Occupation" value={info?.occupation} optional />
                        <InfoItem label="Designation" value={info?.designation} optional />
                        <InfoItem label="Company" value={info?.company_name} optional />
                        <InfoItem label="Office address" value={info?.office_address} optional wide />
                      </>
                    ),
                  },
                  {
                    title: 'Address',
                    items: (
                      <>
                        <InfoItem label="Present address" value={info?.present_address} wide />
                        <InfoItem label="Permanent address" value={info?.permanent_address} wide />
                      </>
                    ),
                  },
                ];
                const hasWork = Boolean(
                  info?.profession || info?.occupation || info?.designation || info?.company_name || info?.office_address
                );
                return (
                  <div className="divide-y divide-slate-100 text-xs">
                    {groups
                      .filter((group) => group.title !== 'Work' || hasWork)
                      .map((group) => (
                        <section key={group.title} className="py-3 first:pt-0 last:pb-0">
                          <h4 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">{group.title}</h4>
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-3">{group.items}</div>
                        </section>
                      ))}
                  </div>
                );
              })()}
            </Card>

            {/* Phase 2 — Deed of Agreement Details */}
            <Phase2Panel
              application={application}
              userRole={user?.role}
              onRefresh={loadData}
              documents={documents}
            />

            {/* 2. Document Verification & Visual Previews */}
            <Card
              title="Uploaded Documents &amp; Visual Previews"
              subtitle="Inspect uploaded attachments, preview high-res scans, and verify authenticity."
            >
              {displayDocuments.length === 0 ? (
                <div className="py-8 text-center text-slate-400">
                  <Icons.FileText className="w-10 h-10 mx-auto mb-2 opacity-30" />
                  <p className="text-xs font-medium">No documents uploaded for this application yet.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {displayDocuments.map((doc, index) => {
                    const docUrl = getDocumentUrl(doc);
                    const isImg = isImageFile(doc);
                    const isPdf = isPdfFile(doc);
                    const formattedType = (doc.document_type || 'document').replace(/_/g, ' ').toUpperCase();

                    return (
                      <div
                        key={doc.id}
                        className="p-3.5 border border-slate-200 rounded-xl bg-slate-50/60 hover:bg-white hover:shadow-sm transition-all flex flex-col justify-between text-xs"
                      >
                        {/* Header info */}
                        <div>
                          <div className="flex items-center justify-between gap-2 mb-2">
                            <SerialNumber number={index + 1} />
                            <span className="flex-1 font-bold text-slate-900 text-xs truncate" title={formattedType}>
                              {formattedType}
                            </span>
                            <Badge status={doc.verification_status || 'pending'} />
                          </div>

                          {/* Image or PDF Preview Box */}
                          <div className="relative w-full h-36 bg-slate-100 rounded-lg overflow-hidden border border-slate-200 flex items-center justify-center group mb-2.5">
                            {isImg && docUrl ? (
                              <>
                                <img
                                  src={docUrl}
                                  alt={doc.original_filename || formattedType}
                                  className="w-full h-full object-contain cursor-pointer transition-transform duration-200 group-hover:scale-105"
                                  onClick={() =>
                                    setPreviewDoc({
                                      id: doc.id,
                                      title: formattedType,
                                      url: docUrl,
                                      mimeType: doc.mime_type || 'image/jpeg',
                                      verificationStatus: doc.verification_status || 'pending',
                                      fileName: doc.original_filename || doc.file_name || 'document.jpg',
                                    })
                                  }
                                />
                                <div
                                  onClick={() =>
                                    setPreviewDoc({
                                      id: doc.id,
                                      title: formattedType,
                                      url: docUrl,
                                      mimeType: doc.mime_type || 'image/jpeg',
                                      verificationStatus: doc.verification_status || 'pending',
                                      fileName: doc.original_filename || doc.file_name || 'document.jpg',
                                    })
                                  }
                                  className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center cursor-pointer text-white font-semibold text-xs gap-1.5"
                                >
                                  <Icons.Eye className="w-4 h-4" />
                                  <span>Preview Full Size</span>
                                </div>
                              </>
                            ) : isPdf ? (
                              <div className="text-center p-3">
                                <Icons.FileText className="w-10 h-10 text-rose-500 mx-auto mb-1" />
                                <span className="text-[11px] font-bold text-slate-700 block truncate max-w-[200px]">
                                  {doc.original_filename || 'PDF Document'}
                                </span>
                                <span className="text-[10px] text-slate-400">PDF File</span>
                              </div>
                            ) : (
                              <div className="text-center p-3">
                                <Icons.FileText className="w-10 h-10 text-slate-400 mx-auto mb-1" />
                                <span className="text-[11px] font-medium text-slate-600 block truncate max-w-[200px]">
                                  {doc.original_filename || 'Document'}
                                </span>
                              </div>
                            )}
                          </div>

                          <div className="flex items-center justify-between text-[11px] text-slate-500 mb-2">
                            <span className="truncate max-w-[180px]" title={doc.original_filename || doc.file_name}>
                              {doc.original_filename || doc.file_name || 'file'}
                            </span>
                            <span>{formatFileSize(doc.file_size)}</span>
                          </div>

                          {doc.rejection_reason && (
                            <div className="p-2 mb-2 bg-rose-50 border border-rose-200 rounded text-[11px] text-rose-700 font-medium">
                              Rejection: {doc.rejection_reason}
                            </div>
                          )}
                        </div>

                        {/* Action buttons */}
                        <div className="pt-2 border-t border-slate-200/80 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            {docUrl && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() =>
                                  setPreviewDoc({
                                    id: doc.id,
                                    title: formattedType,
                                    url: docUrl,
                                    mimeType: doc.mime_type || (isPdf ? 'application/pdf' : 'image/jpeg'),
                                    verificationStatus: doc.verification_status || 'pending',
                                    fileName: doc.original_filename || doc.file_name || 'document',
                                  })
                                }
                                className="p-1.5 text-slate-600 hover:text-slate-900"
                                title="Inspect document"
                              >
                                <Icons.Eye className="w-3.5 h-3.5" />
                              </Button>
                            )}

                            {docUrl && (
                              <a
                                href={docUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="p-1.5 text-slate-500 hover:text-[#008751] hover:bg-slate-100 rounded border border-slate-200"
                                title="Open original in new tab / download"
                              >
                                <Icons.ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            {doc.verification_status !== 'verified' && (
                              <Button
                                variant="primary"
                                size="sm"
                                onClick={() => handleVerifyDocument(doc.id)}
                                className="bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] py-1 px-2.5 h-auto font-semibold"
                                leftIcon={<Icons.Check className="w-3 h-3" />}
                              >
                                Verify
                              </Button>
                            )}
                            {doc.verification_status !== 'rejected' && (
                              <Button
                                variant="danger"
                                size="sm"
                                onClick={() => {
                                  setRejectingDocId(String(doc.id));
                                  setDocRejectionReason('');
                                }}
                                className="text-[11px] py-1 px-2.5 h-auto font-semibold"
                                leftIcon={<Icons.X className="w-3 h-3" />}
                              >
                                Reject
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            {/* 3. Remarks & Communications Thread */}
            <Card title="Remarks &amp; Audit Timeline" subtitle="Communication history between customer and CR officers.">
              <div className="space-y-4 mb-6">
                {application.remarks?.length === 0 ? (
                  <p className="text-xs text-slate-400">No remarks logged yet.</p>
                ) : (
                  <div className="space-y-3">
                    {application.remarks?.map((rmk, index) => (
                      <div
                        key={rmk.id}
                        className={`p-3 rounded-lg border text-xs ${
                          rmk.is_internal ? 'bg-amber-50/60 border-amber-200' : 'bg-slate-50 border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="flex flex-wrap items-center gap-2 font-bold text-slate-900">
                            <SerialNumber number={index + 1} />
                            {rmk.author_name || 'CR Officer'}
                            {rmk.is_internal && <span className="ml-2 text-[10px] text-amber-700 font-normal uppercase">(Internal Note)</span>}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            {new Date(rmk.created_at).toLocaleString()}
                          </span>
                        </div>
                        <p className="text-slate-700 leading-relaxed">{rmk.remark_text}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Add Remark Form */}
              <form onSubmit={handleAddRemark} className="space-y-3 pt-3 border-t border-slate-100">
                <Textarea
                  placeholder="Enter remarks, notes, or follow-up comments..."
                  rows={2}
                  value={remarkText}
                  onChange={(e) => setRemarkText(e.target.value)}
                />
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-600">
                    <input
                      type="checkbox"
                      checked={isInternalRemark}
                      onChange={(e) => setIsInternalRemark(e.target.checked)}
                      className="rounded border-slate-300 text-[#006B3E] focus:ring-[#006B3E]"
                    />
                    Internal note only (invisible to customer)
                  </label>
                  <Button type="submit" variant="secondary" size="sm" isLoading={isPostingRemark}>
                    Post Remark
                  </Button>
                </div>
              </form>
            </Card>
          </div>

          {/* Right Column: Financial, Bank, Nominees, Ownership */}
          <div className="space-y-6">
            {/* Accounts Clearance & Money Receipt Section */}
            <Card
              title="Accounts Clearance & Money Receipt"
              subtitle="CR must submit customer money receipt for Accounts Department clearance."
            >
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <span className="text-slate-500 font-medium">Clearance Status</span>
                  {application.accounts_verified_at ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                      <Icons.Check className="w-3.5 h-3.5 text-emerald-600" />
                      Approved by Accounts
                    </span>
                  ) : application.status === 'payment_correction_required' ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-rose-800 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                      <Icons.X className="w-3.5 h-3.5 text-rose-600" />
                      Payment Correction Required
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                      <Icons.AlertCircle className="w-3.5 h-3.5 text-amber-600" />
                      Pending Accounts Verification
                    </span>
                  )}
                </div>

                {application.accounts_verified_by_name && (
                  <div className="flex items-center justify-between text-slate-600">
                    <span>Verified By:</span>
                    <strong className="text-slate-900">{application.accounts_verified_by_name}</strong>
                  </div>
                )}

                {application.accounts_rejection_reason && (
                  <div className="p-2.5 rounded bg-rose-50 border border-rose-200 text-rose-800 text-[11px]">
                    <strong>Accounts Note:</strong> {application.accounts_rejection_reason}
                  </div>
                )}

                {/* Upload Money Receipt Form for CR */}
                <form onSubmit={handleUploadMoneyReceipt} className="pt-2 border-t border-slate-100 space-y-2">
                  <label className="block text-slate-700 font-semibold text-[11px]">
                    Upload Money Receipt / Bank Slip
                  </label>
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    required
                    onChange={(e) => setReceiptFile(e.target.files?.[0] || null)}
                    className="block w-full text-xs text-slate-500 file:mr-2 file:py-1 file:px-2.5 file:rounded file:border-0 file:text-xs file:font-semibold file:bg-emerald-50 file:text-emerald-700 hover:file:bg-emerald-100"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    variant="primary"
                    disabled={!receiptFile}
                    isLoading={isUploadingReceipt}
                    className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                  >
                    Submit Money Receipt to Accounts
                  </Button>
                </form>
              </div>
            </Card>

            {user && (
              <ApplicationTransferPanel
                applicationId={Number(application.id)}
                applicationNumber={application.application_number || application.reference_number}
                applicationStatus={application.status}
                currentOwner={application.customer_name ?? application.applicant_info?.full_name_en ?? null}
                viewer={{ id: user.id, role: user.role }}
                onTransferred={loadData}
              />
            )}

            {user && ['cr', 'admin', 'subadmin'].includes(user.role) && (
              <ShareUnitsPanel applicationId={Number(application.id)} refreshKey={application.status} />
            )}

            {/* 4. Payment & EMI Installment Ledger Tracker */}
            <PaymentLedgerTracker
              applicationId={application.id}
              canRecordPayment={!purchaseInactive}
              onPaymentUpdated={loadData}
              refreshTrigger={ledgerRefreshKey}
              paymentDetail={application.payment_detail}
              recordPaymentHref={`/cr/applications/${application.id}/record-payment`}
            />

            {/* 5. Financial & Payment Terms */}
            <Card
              title="Contract Payment Terms"
              subtitle="Initial pricing agreement and installment plan"
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setBookingScheduleDraft(application.payment_detail?.booking_schedule || []);
                    setInstallmentScheduleDraft(application.payment_detail?.installment_schedule || []);
                    setIsScheduleModalOpen(true);
                  }}
                  className="text-xs font-semibold text-[#008751] border-[#008751]/30 hover:bg-emerald-50"
                >
                  Edit due dates
                </Button>
              }
            >
              <div className="space-y-3 text-xs">
                {(() => {
                  const own = application.ownership_detail;
                  const pay = application.payment_detail as (typeof application.payment_detail & Record<string, unknown>) | undefined;
                  const discount = toNumber(own?.discount_amount);
                  const installments = toNumber(pay?.number_of_installments) || 0;
                  const bookingCount = toNumber(pay?.booking_installment_count) || 0;
                  const dues = toNumber(pay?.dues_amount);
                  return (
                    <div>
                      <TermRow label="Package" value={own?.package_type || own?.package || null} />
                      <TermRow label="Number of ownership" value={own?.number_of_ownership ? String(own.number_of_ownership) : null} />
                      <TermRow label="Price per ownership" value={formatMoney(own?.price_per_ownership)} />
                      <TermRow label="Discount" value={discount ? formatMoney(discount) : null} />
                      <TermRow label="Total agreed price" value={formatMoney(own?.total_price) || '৳ 0'} strong />
                      {own?.amount_in_words && (
                        <p className="py-1.5 text-[11px] italic text-slate-500 border-b border-slate-100">{own.amount_in_words}</p>
                      )}
                      <TermRow label="Token money" value={toNumber(pay?.token_money) ? formatMoney(pay?.token_money) : null} />
                      <TermRow label="Booking money" value={formatMoney(pay?.booking_money) || '৳ 0'} />
                      <TermRow
                        label="Booking date"
                        value={formatDate((pay?.booking_date as string | undefined) || (pay?.booking_money_date as string | undefined))}
                      />
                      <TermRow
                        label="Booking installments"
                        value={bookingCount > 1 ? `${bookingCount} × ${formatMoney(pay?.booking_installment_amount) || '—'}` : null}
                      />
                      <TermRow
                        label="Installment plan"
                        value={
                          installments > 0
                            ? `${installments} × ${formatMoney(pay?.installment_amount) || '—'}${
                                pay?.installment_type ? ` · ${humanize(String(pay.installment_type))}` : ''
                              }`
                            : 'One-time payment'
                        }
                      />
                      <TermRow
                        label="First installment"
                        value={
                          installments > 0
                            ? formatDate(
                                (pay?.installment_start_date as string | undefined) ||
                                  (pay?.installment_starting_date as string | undefined)
                              )
                            : null
                        }
                      />
                      <TermRow label="Dues at entry" value={dues ? formatMoney(dues) : null} />
                    </div>
                  );
                })()}

                {/* Booking EMI Schedule Preview */}
                {Array.isArray((application.payment_detail as any)?.booking_schedule) &&
                  (application.payment_detail as any).booking_schedule.length > 0 && (
                    <div className="pt-2 space-y-1.5">
                      <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider block">
                        Booking EMI Schedule
                      </span>
                      <div className="max-h-40 overflow-y-auto space-y-1 pr-1">
                        {(application.payment_detail as any).booking_schedule.map((item: any, idx: number) => {
                          const isRestDue = item.row_type === 'rest_due';
                          return (
                            <div key={idx} className={`flex justify-between items-center px-2.5 py-1.5 rounded-lg border text-[11px] ${isRestDue ? 'bg-amber-50 border-amber-200' : 'bg-slate-50 border-slate-100'}`}>
                              <span className={`font-mono ${isRestDue ? 'text-amber-900 font-semibold' : 'text-slate-600'}`}>
                                {isRestDue ? 'Rest Due · ' : `#${item.installment_no || idx + 1} · `}{formatDate(item.date) || 'No date'}
                              </span>
                              <span className={`font-bold ${isRestDue ? 'text-amber-900' : 'text-slate-800'}`}>৳ {(Number(item.amount) || 0).toLocaleString('en-IN')}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                {/* Regular Installment Schedule Preview */}
                {Array.isArray((application.payment_detail as any)?.installment_schedule) &&
                  (application.payment_detail as any).installment_schedule.length > 0 && (
                    <div className="pt-2 space-y-1.5">
                      <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider block">
                        Installment Schedule ({((application.payment_detail as any).installment_schedule || []).filter((r: any) => r.row_type !== 'rest_due').length})
                      </span>
                      <div className="max-h-48 overflow-y-auto space-y-1 pr-1">
                        {(application.payment_detail as any).installment_schedule.map((item: any, idx: number) => {
                          const isRestDue = item.row_type === 'rest_due';
                          return (
                            <div key={idx} className={`flex justify-between items-center px-2.5 py-1.5 rounded-lg border text-[11px] ${isRestDue ? 'bg-amber-50 border-amber-200' : 'bg-slate-50 border-slate-100'}`}>
                              <span className={`font-mono ${isRestDue ? 'text-amber-900 font-semibold' : 'text-slate-600'}`}>
                                {isRestDue ? 'Rest Due · ' : `#${item.installment_no || idx + 1} · `}{formatDate(item.date) || 'No date'}
                              </span>
                              <span className={`font-bold ${isRestDue ? 'text-amber-900' : 'text-slate-800'}`}>৳ {(Number(item.amount) || 0).toLocaleString('en-IN')}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
              </div>
            </Card>

            {/* 5. Bank Account Details */}
            <Card title="Bank Account Details" subtitle="Customer banking information for verification & disbursements">
              {application.bank_detail ? (
                <div className="space-y-2.5 text-xs">
                  <div>
                    <span className="text-slate-500 block">Bank Name</span>
                    <span className="font-bold text-slate-900">{application.bank_detail.bank_name || '-'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Branch Name</span>
                    <span className="font-semibold text-slate-800">{application.bank_detail.branch || '-'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Account Name</span>
                    <span className="font-semibold text-slate-800">{application.bank_detail.account_name || '-'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Account Number</span>
                    <span className="font-mono font-bold text-slate-900 bg-slate-100 px-2 py-1 rounded inline-block mt-0.5">
                      {application.bank_detail.account_number || '-'}
                    </span>
                  </div>
                  {application.bank_detail.routing_number && (
                    <div>
                      <span className="text-slate-500 block">Routing Number</span>
                      <span className="font-mono text-slate-800">{application.bank_detail.routing_number}</span>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-slate-400 py-2">No bank details recorded.</p>
              )}
            </Card>

            {/* 6. Nominees Summary */}
            <Card title="Nominees Particulars" subtitle="Designated nominees and emergency successors">
              <div className="space-y-3 text-xs">
                {application.nominees && application.nominees.length > 0 ? (
                  application.nominees.map((n, i) => (
                    <div key={i} className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-900 text-sm">
                          {n.full_name || n.name}
                        </span>
                        <span className="text-[10px] bg-slate-200 text-slate-700 px-2 py-0.5 rounded font-semibold uppercase">
                          {n.relation || n.relationship || `Nominee ${i + 1}`}
                        </span>
                      </div>
                      {n.father_or_husband_name && (
                        <span className="text-slate-600 block text-[11px]">
                          Father/Spouse: {n.father_or_husband_name}
                        </span>
                      )}
                      {n.date_of_birth && (
                        <span className="text-slate-600 block text-[11px]">
                          DoB: {formatDate(n.date_of_birth)}
                        </span>
                      )}
                      <span className="text-slate-600 block text-[11px]">
                        Cell: <strong>{n.cell_number || '-'}</strong>
                      </span>
                      <span className="text-slate-600 block text-[11px]">
                        NID/Passport: <strong>{n.nid_or_passport || '-'}</strong>
                      </span>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-slate-400 py-2">No nominees recorded.</p>
                )}
              </div>
            </Card>
          </div>
        </div>
      </div>

      {/* Modal: Full Document Preview Lightbox */}
      <Modal
        isOpen={!!previewDoc}
        onClose={() => setPreviewDoc(null)}
        title={previewDoc?.title || 'Document Inspection'}
        description={previewDoc?.fileName || 'High-resolution scan preview'}
      >
        {previewDoc && (
          <div className="space-y-4">
            <div className="w-full max-h-[70vh] bg-slate-950 rounded-xl overflow-hidden flex items-center justify-center p-2 border border-slate-800">
              {previewDoc.mimeType.includes('pdf') || /\.pdf$/i.test(previewDoc.fileName) ? (
                <iframe
                  src={previewDoc.url}
                  className="w-full h-[60vh] rounded bg-white"
                  title={previewDoc.title}
                />
              ) : (
                <img
                  src={previewDoc.url}
                  alt={previewDoc.title}
                  className="max-h-[65vh] w-auto max-w-full object-contain rounded"
                />
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <div className="flex items-center gap-2">
                <Badge status={previewDoc.verificationStatus} />
                <a
                  href={previewDoc.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  download
                  className="text-xs font-semibold text-[#008751] hover:underline flex items-center gap-1"
                >
                  <Icons.Download className="w-3.5 h-3.5" />
                  <span>Download Original</span>
                </a>
              </div>

              <div className="flex items-center gap-2">
                {previewDoc.verificationStatus !== 'verified' && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => handleVerifyDocument(previewDoc.id)}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white"
                    leftIcon={<Icons.Check className="w-3.5 h-3.5" />}
                  >
                    Verify Document
                  </Button>
                )}
                {previewDoc.verificationStatus !== 'rejected' && (
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      setRejectingDocId(String(previewDoc.id));
                      setDocRejectionReason('');
                    }}
                    leftIcon={<Icons.X className="w-3.5 h-3.5" />}
                  >
                    Reject
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Modal: Status Transition */}
      <Modal
        isOpen={isStatusModalOpen}
        onClose={() => setIsStatusModalOpen(false)}
        title="Update Application Status"
        description="Transition application to the next workflow stage."
      >
        <form onSubmit={handleUpdateStatus} className="space-y-4">
          <Select
            label="Select New Status"
            required
            value={newStatus}
            onChange={(e) => setNewStatus(e.target.value as ApplicationStatus)}
            options={[
              { value: 'under_review', label: 'Under Review' },
              ...(user?.role === 'admin'
                ? [{ value: 'approved', label: 'Approve Immediately (1-Click Super Admin Override)' }]
                : user?.role === 'subadmin'
                ? [{ value: 'approved', label: 'Sign-off & Approve (Subadmin Quorum)' }]
                : []),
              { value: 'correction_required', label: 'Correction Required (Action Needed)' },
              { value: 'documents_required', label: 'Documents Required' },
              { value: 'rejected', label: 'Rejected' },
            ]}
          />

          {(newStatus === 'correction_required' || (newStatus as any) === 'action_required') && (
            <Textarea
              label="Correction Instructions for Customer"
              required
              rows={3}
              placeholder="Specify exactly which documents or fields need correction..."
              value={correctionDetails}
              onChange={(e) => setCorrectionDetails(e.target.value)}
            />
          )}

          <Textarea
            label="Internal Review Notes (Optional)"
            rows={2}
            placeholder="Notes for audit record..."
            value={statusNotes}
            onChange={(e) => setStatusNotes(e.target.value)}
          />

          <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
            <Button variant="ghost" size="sm" type="button" onClick={() => setIsStatusModalOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" type="submit" isLoading={isUpdatingStatus}>
              Save Status
            </Button>
          </div>
        </form>
      </Modal>

      {/* Modal: Document Rejection Reason */}
      <Modal
        isOpen={!!rejectingDocId}
        onClose={() => setRejectingDocId(null)}
        title="Reject Document"
        description="Provide a clear reason why this document does not meet validation standards."
      >
        <form onSubmit={handleRejectDocument} className="space-y-4">
          <Textarea
            label="Rejection Reason"
            required
            rows={3}
            placeholder="e.g. Photograph is blurred; NID back side is cut off..."
            value={docRejectionReason}
            onChange={(e) => setDocRejectionReason(e.target.value)}
          />

          <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
            <Button variant="ghost" size="sm" type="button" onClick={() => setRejectingDocId(null)}>
              Cancel
            </Button>
            <Button variant="danger" size="sm" type="submit" isLoading={isRejectingDoc}>
              Confirm Rejection
            </Button>
          </div>
        </form>
      </Modal>

      {/* Modal: Request Edit Permission from Admin */}
      <Modal
        isOpen={isEditModalOpen}
        onClose={() => setIsEditModalOpen(false)}
        title="Request Edit Permission from Admin"
        description={`Application ${application.reference_number || application.application_number} is currently locked after submission. Explain why changes are needed.`}
      >
        <form onSubmit={handleRequestEdit} className="space-y-4">
          <Textarea
            label="Reason for Modification / Edit Request"
            required
            rows={4}
            placeholder="e.g. Customer provided revised passport number and updated permanent address..."
            value={editReason}
            onChange={(e) => setEditReason(e.target.value)}
          />

          <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-900 text-xs">
            Once submitted, an Administrator will review your request. When approved, the application form will unlock so you can update customer details.
          </div>

          <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
            <Button variant="ghost" size="sm" type="button" onClick={() => setIsEditModalOpen(false)} disabled={isSubmittingEditReq}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" type="submit" isLoading={isSubmittingEditReq}>
              Submit Request to Admin
            </Button>
          </div>
        </form>
      </Modal>

      {/* Corporate Printable Receipt Modal */}
      <ApplicationReceiptModal
        isOpen={isReceiptOpen}
        onClose={() => setIsReceiptOpen(false)}
        data={{
          referenceNumber: application.reference_number || application.application_number || `APP-${application.id}`,
          submissionDate: application.submission_date || application.submitted_at || application.application_date || new Date().toISOString(),
          status: application.status,
          businessName: application.business?.name || application.business_name || 'Sunset Group',
          businessCode: application.business?.code || application.business_code || 'SG',
          applicantInfo: {
            full_name_en: application.applicant_info?.full_name_en,
            full_name_bn: application.applicant_info?.full_name_bn,
            father_name: application.applicant_info?.father_name,
            mother_name: application.applicant_info?.mother_name,
            spouse_name: application.applicant_info?.spouse_name,
            mobile_number: application.applicant_info?.mobile_number,
            present_address: application.applicant_info?.present_address,
            permanent_address: application.applicant_info?.permanent_address,
            nid_or_passport: application.applicant_info?.nid_or_passport,
            date_of_birth: application.applicant_info?.date_of_birth,
            personal_email: application.applicant_info?.personal_email,
            company_name: application.applicant_info?.company_name,
            designation: application.applicant_info?.designation,
          },
          ownershipDetail: {
            package: application.ownership_detail?.package_type || (application.ownership_detail as any)?.package || 'Standard',
            package_type: application.ownership_detail?.package_type || (application.ownership_detail as any)?.package || 'Standard',
            number_of_ownership: application.ownership_detail?.number_of_ownership || 1,
            price_per_ownership: application.ownership_detail?.price_per_ownership || 0,
            discount: application.ownership_detail?.discount_amount || 0,
            discount_amount: application.ownership_detail?.discount_amount || 0,
            total_price: application.ownership_detail?.total_price || 0,
            amount_in_words: application.ownership_detail?.amount_in_words,
          },
          paymentDetail: {
            token_money: application.payment_detail?.token_money || 0,
            booking_money: application.payment_detail?.booking_money || 0,
            booking_date: application.payment_detail?.booking_date || (application.payment_detail as any)?.booking_money_date,
            booking_installment_count: application.payment_detail?.booking_installment_count || 1,
            booking_installment_amount: application.payment_detail?.booking_installment_amount || 0,
            booking_schedule: application.payment_detail?.booking_schedule || [],
            installment_type: application.payment_detail?.installment_type,
            number_of_installments: application.payment_detail?.number_of_installments || 0,
            installment_amount: application.payment_detail?.installment_amount || 0,
            installment_start_date: application.payment_detail?.installment_start_date || (application.payment_detail as any)?.installment_starting_date,
            dues_amount: application.payment_detail?.dues_amount || 0,
          },
          bankDetail: application.bank_detail
            ? {
                bank_name: application.bank_detail.bank_name,
                branch_name: application.bank_detail.branch || (application.bank_detail as any).branch_name,
                account_name: application.bank_detail.account_name,
                account_number: application.bank_detail.account_number,
              }
            : undefined,
          nominees: (application.nominees || []).map((n) => ({
            name: n.full_name || n.name || '',
            full_name: n.full_name || n.name || '',
            relationship: n.relation || n.relationship || '',
            relation: n.relation || n.relationship || '',
            cell_number: n.cell_number || (n as any).mobile_number,
            nid_or_passport: n.nid_or_passport || (n as any).nid_number,
            share_percentage: (n as any).share_percentage || (n as any).percentage,
          })),
        }}
      />

      {/* Modal: Edit Booking EMI & Installment Dates & Amounts (CR / Admin) */}
      <Modal
        isOpen={isScheduleModalOpen}
        onClose={() => !isSavingSchedule && setIsScheduleModalOpen(false)}
        title="Edit Booking EMI & Installment Schedule"
        description="Change due dates here. To record money received, use Record Payment."
        maxWidth="lg"
      >
        <div className="space-y-5 text-xs">
          {([{title: 'Booking EMIs', rows: bookingScheduleDraft, update: setBookingScheduleDraft}, {title: 'Regular installments', rows: installmentScheduleDraft, update: setInstallmentScheduleDraft}]).map(group => (
            <fieldset key={group.title} className="space-y-2"><legend className="font-bold">{group.title}</legend>
              {!group.rows.length && <p>No saved schedule rows.</p>}
              {group.rows.map((row, i) => <label key={row.installment_no} className={`flex gap-3 items-center ${row.row_type === 'rest_due' ? 'text-amber-900 font-semibold' : ''}`}>
                {row.row_type === 'rest_due' ? 'Rest Due' : `#${row.installment_no}`} · Planned ৳ {Number(row.amount).toLocaleString('en-IN')}
                <DateInput wrapperClassName="w-36" aria-label={`${group.title} ${row.row_type === 'rest_due' ? 'rest due' : row.installment_no} due date`} className="border rounded p-1" value={row.date || ''} onChange={e => { const date = e.target.value; group.update(prev => prev.map((r, j) => j === i ? {...r, date} : r)); }} />
              </label>)}
            </fieldset>
          ))}
          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-3 border-t border-slate-100">
            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={() => setIsScheduleModalOpen(false)}
              disabled={isSavingSchedule}
              className="w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              type="button"
              isLoading={isSavingSchedule}
              onClick={async () => {
                setIsSavingSchedule(true);
                try {
                  await api.applications.updatePaymentSchedule(String(application.id), {
                    booking_schedule: bookingScheduleDraft,
                    installment_schedule: installmentScheduleDraft,
                  });
                  setStatusMsg({ type: 'success', text: 'Due dates saved.' });
                  setIsScheduleModalOpen(false);
                  setLedgerRefreshKey((k) => k + 1);
                  loadData();
                } catch (err: any) {
                  setStatusMsg({ type: 'error', text: err.message || 'Failed to update payment schedule.' });
                } finally {
                  setIsSavingSchedule(false);
                }
              }}
              className="w-full sm:w-auto bg-[#008751] hover:bg-[#006B3E] text-white font-bold px-5"
            >
              Save Schedule Changes
            </Button>
          </div>
        </div>
      </Modal>
    </DashboardShell>
  );
}
