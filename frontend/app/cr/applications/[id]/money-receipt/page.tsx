'use client';

import React, { useEffect, useMemo, useState, use } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { Application } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Icons } from '@/components/ui/Icons';
import { SerialNumber } from '@/components/ui/SerialNumber';

interface ReceiptDocument {
  id: number | string;
  document_type: string;
  original_filename?: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
  download_url?: string;
  url?: string;
  verification_status?: string;
  created_at?: string;
}

const formatStatus = (status?: string) =>
  (status || 'draft')
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');

const formatFileSize = (bytes?: number) => {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const isMoneyReceipt = (docType?: string) =>
  ['money_receipt', 'payment_proof'].includes(String(docType || '').toLowerCase());

function FileThumb({ file }: { file: File }) {
  const isImage = file.type.startsWith('image/');
  const objectUrl = useMemo(() => (isImage ? URL.createObjectURL(file) : ''), [file, isImage]);

  useEffect(() => {
    return () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [objectUrl]);

  if (!isImage) {
    return (
      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-100 text-[10px] font-bold text-rose-700">
        PDF
      </span>
    );
  }

  return (
    <a
      href={objectUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-100"
      title="Preview file"
    >
      <img src={objectUrl} alt={file.name} className="h-full w-full object-cover" />
    </a>
  );
}

export default function CrMoneyReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = use(params);
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const [application, setApplication] = useState<Application | null>(null);
  const [documents, setDocuments] = useState<ReceiptDocument[]>([]);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const applicationId = resolvedParams.id;

  const loadData = async () => {
    try {
      const [app, docsRes] = await Promise.all([
        api.applications.get(applicationId),
        api.applications.getDocuments(applicationId).catch(() => []),
      ]);
      setApplication(app);
      setDocuments(
        Array.isArray(docsRes) ? (docsRes as unknown as ReceiptDocument[]) : (docsRes as any)?.data || []
      );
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
    if (user) loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, authLoading, applicationId, router]);

  const moneyReceipts = useMemo(
    () =>
      documents
        .filter((document) => isMoneyReceipt(document.document_type))
        .sort((a, b) => Number(b.id || 0) - Number(a.id || 0)),
    [documents]
  );

  const backHref = `/cr/applications/${applicationId}`;
  const reference =
    application?.reference_number || application?.application_number || `APP-${applicationId}`;
  const customerName =
    application?.applicant_info?.full_name_en || application?.customer?.full_name || 'Customer';
  const status = application?.status;
  const purchaseInactive = status === 'on_hold' || status === 'cancelled';

  const handleUpload = async (event: React.FormEvent) => {
    event.preventDefault();
    if (purchaseInactive) return;
    if (selectedFiles.length === 0) return;
    setIsUploading(true);
    setError(null);
    setSuccess(null);
    setUploadProgress({ done: 0, total: selectedFiles.length });
    try {
      let uploaded = 0;
      for (const file of selectedFiles) {
        await api.applications.uploadDocument(applicationId, 'money_receipt', file);
        uploaded += 1;
        setUploadProgress({ done: uploaded, total: selectedFiles.length });
      }
      setSelectedFiles([]);
      setSuccess(
        `${uploaded} money receipt${uploaded > 1 ? 's' : ''} uploaded and sent to Accounts for verification.`
      );
      await loadData();
    } catch (err: any) {
      setError(err.message || 'Failed to upload the money receipt.');
    } finally {
      setIsUploading(false);
      setUploadProgress(null);
    }
  };

  return (
    <DashboardShell
      title="Upload Money Receipt"
      subtitle={`${reference} • ${customerName}`}
      actions={
        <Link
          href={backHref}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <Icons.ArrowLeft className="w-4 h-4" />
          <span>Back to application</span>
        </Link>
      }
    >
      <div className="space-y-4">
        {error && <Alert type="error">{error}</Alert>}
        {success && <Alert type="success">{success}</Alert>}

        {isLoading ? (
          <Card>
            <div className="py-10 text-center text-xs text-slate-400">Loading application...</div>
          </Card>
        ) : (
          <>
            {application && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <span className="block text-[10px] font-semibold uppercase text-slate-400">Customer</span>
                  <span className="block truncate text-xs font-bold text-slate-900 mt-0.5">{customerName}</span>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <span className="block text-[10px] font-semibold uppercase text-slate-400">Application</span>
                  <span className="block truncate font-mono text-xs font-bold text-slate-900 mt-0.5">{reference}</span>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <span className="block text-[10px] font-semibold uppercase text-slate-400">Current status</span>
                  <span className="block truncate text-xs font-bold text-slate-900 mt-0.5">{formatStatus(status)}</span>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <span className="block text-[10px] font-semibold uppercase text-slate-400">Receipts uploaded</span>
                  <span className="block truncate text-xs font-bold text-slate-900 mt-0.5">
                    {moneyReceipts.length}
                  </span>
                </div>
              </div>
            )}

            {status === 'pending_accounts_verification' && (
              <div className="rounded-xl border border-sky-200 bg-sky-50 p-3.5 text-[11px] text-sky-900">
                <div className="flex items-start gap-2">
                  <Icons.Clock className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
                  <p>
                    This application is already waiting for Accounts verification. You can still upload an
                    additional or corrected receipt below.
                  </p>
                </div>
              </div>
            )}

            {status === 'payment_correction_required' && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-[11px] text-amber-900">
                <div className="flex items-start gap-2">
                  <Icons.AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <p>
                    Accounts requested a correction. Upload the corrected money receipt to send it back for
                    verification.
                  </p>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_320px] gap-4 items-start">
              <div className="space-y-4 min-w-0">
                <Card
                  title="Money receipt / bank deposit slip"
                  subtitle="Attach the proof of payment. Accounts uses this receipt to verify the money received."
                >
                  {purchaseInactive ? (
                    <Alert type="warning">New receipts cannot be uploaded while this application is on hold or cancelled.</Alert>
                  ) : <form onSubmit={handleUpload} className="space-y-4">
                    <label className="block cursor-pointer rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/70 p-6 text-center transition-colors hover:border-[#008751]/50 hover:bg-emerald-50/30">
                      <Icons.Upload className="mx-auto h-8 w-8 text-[#008751]" />
                      <span className="mt-2 block text-sm font-bold text-slate-800">
                        Click to choose receipt files
                      </span>
                      <span className="mt-1 block text-[11px] text-slate-500">
                        JPG, PNG or PDF · You can attach multiple receipts at once
                      </span>
                      <input
                        type="file"
                        multiple
                        accept="image/*,.pdf"
                        onChange={(event) => {
                          const files = Array.from(event.target.files || []);
                          if (files.length > 0) {
                            setSelectedFiles((previous) => [...previous, ...files]);
                          }
                          event.target.value = '';
                        }}
                        className="sr-only"
                      />
                    </label>

                    {selectedFiles.length > 0 ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {selectedFiles.map((file, index) => {
                          return (
                            <div
                              key={`${file.name}-${index}`}
                              className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white p-2 text-xs"
                            >
                              <FileThumb file={file} />
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-semibold text-slate-800">{file.name}</div>
                                <div className="text-[10px] text-slate-400">
                                  {formatFileSize(file.size)} · Ready to upload
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedFiles((previous) => previous.filter((_, i) => i !== index))
                                }
                                className="shrink-0 rounded-lg px-1.5 py-1 font-bold text-rose-500 hover:bg-rose-50 hover:text-rose-700"
                                title="Remove file"
                              >
                                ✕
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-400">
                        No receipt selected yet. Choose a clear photo or PDF of the deposit slip.
                      </p>
                    )}

                    <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2 border-t border-slate-100 pt-3">
                      <p className="text-[11px] text-slate-500">
                        {uploadProgress
                          ? `Uploading ${uploadProgress.done} of ${uploadProgress.total}...`
                          : 'Uploading will move this application to Accounts verification.'}
                      </p>
                      <Button
                        type="submit"
                        variant="primary"
                        isLoading={isUploading}
                        disabled={selectedFiles.length === 0}
                        leftIcon={<Icons.Upload className="w-4 h-4" />}
                        className="bg-[#008751] hover:bg-[#006B3E] font-bold text-white sm:shrink-0"
                      >
                        Upload &amp; Send to Accounts
                      </Button>
                    </div>
                  </form>}
                </Card>

                <Card
                  title={`Uploaded money receipts (${moneyReceipts.length})`}
                  subtitle="Receipts already attached to this application."
                >
                  {moneyReceipts.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-400">
                      No money receipt uploaded yet.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {moneyReceipts.map((document, index) => {
                        const statusValue = String(document.verification_status || '').toLowerCase();
                        const fileUrl = document.download_url || document.url || '';
                        return (
                          <div
                            key={document.id}
                            className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <SerialNumber number={index + 1} />
                              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-600">
                                <Icons.FileText className="h-4 w-4" />
                              </span>
                              <div className="min-w-0">
                                <div className="truncate font-semibold text-slate-800">
                                  {document.original_filename || document.file_name || 'Money receipt'}
                                </div>
                                <div className="text-[10px] text-slate-400">
                                  {document.created_at
                                    ? new Date(document.created_at).toLocaleString()
                                    : formatFileSize(document.file_size)}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-2 sm:shrink-0">
                              <span
                                className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                                  statusValue === 'verified'
                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                    : statusValue === 'rejected'
                                    ? 'border-rose-200 bg-rose-50 text-rose-700'
                                    : 'border-amber-200 bg-amber-50 text-amber-700'
                                }`}
                              >
                                {formatStatus(statusValue || 'pending')}
                              </span>
                              {fileUrl && (
                                <a
                                  href={fileUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                                >
                                  <Icons.Eye className="h-3.5 w-3.5" />
                                  View
                                </a>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Card>
              </div>

              <aside className="space-y-3 xl:sticky xl:top-24">
                <Card title="How this works">
                  <ol className="space-y-3 text-xs text-slate-600">
                    <li className="flex gap-2.5">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#008751] text-[11px] font-bold text-white">
                        1
                      </span>
                      <span>
                        <strong className="block text-slate-900">Upload the receipt</strong>
                        Attach a clear photo or PDF of the money receipt or bank deposit slip.
                      </span>
                    </li>
                    <li className="flex gap-2.5">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-800 text-[11px] font-bold text-white">
                        2
                      </span>
                      <span>
                        <strong className="block text-slate-900">Application goes to Accounts</strong>
                        The application status changes to Pending Accounts Verification.
                      </span>
                    </li>
                    <li className="flex gap-2.5">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-500 text-[11px] font-bold text-white">
                        3
                      </span>
                      <span>
                        <strong className="block text-slate-900">Accounts verifies</strong>
                        Accounts approves the receipt or returns it with a correction note.
                      </span>
                    </li>
                  </ol>
                </Card>

                <div className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-[11px] text-sky-900">
                  <div className="flex items-start gap-2">
                    <Icons.AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
                    <p>
                      Uploading a receipt does not mark the payment as cleared. Only Accounts verification
                      updates the payment ledger.
                    </p>
                  </div>
                </div>
              </aside>
            </div>
          </>
        )}
      </div>
    </DashboardShell>
  );
}
