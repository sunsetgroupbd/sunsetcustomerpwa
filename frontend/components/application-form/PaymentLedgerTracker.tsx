'use client';

import React, { useState, useEffect } from 'react';
import { api, getAvatarUrl } from '@/lib/api';
import { PaymentLedgerSummary, PaymentTransaction } from '@/lib/types';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Icons } from '@/components/ui/Icons';
import { useAuth } from '@/lib/auth-context';

interface PaymentLedgerTrackerProps {
  applicationId: number | string;
  canRecordPayment?: boolean;
  canVerifyPayment?: boolean;
  onPaymentUpdated?: () => void;
  refreshTrigger?: number;
  paymentDetail?: any;
}

export const PaymentLedgerTracker: React.FC<PaymentLedgerTrackerProps> = ({
  applicationId,
  canRecordPayment = false,
  canVerifyPayment = false,
  onPaymentUpdated,
  refreshTrigger,
  paymentDetail,
}) => {
  const { user } = useAuth();
  const [ledger, setLedger] = useState<PaymentLedgerSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Record Payment Modal State
  const [isRecordModalOpen, setIsRecordModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [category, setCategory] = useState<'installment' | 'booking_money' | 'down_payment' | 'one_time_full'>('installment');
  const [installmentNum, setInstallmentNum] = useState<string>('');
  const [amount, setAmount] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<'mfs' | 'bank_transfer' | 'pos' | 'bangla_qr'>('mfs');
  const [paymentDate, setPaymentDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [bankName, setBankName] = useState('');
  const [branchName, setBranchName] = useState('');
  const [trxRef, setTrxRef] = useState('');
  const [receiptFiles, setReceiptFiles] = useState<File[]>([]);
  const [notes, setNotes] = useState('');

  // Editable Schedule Draft inside Record Payment Modal
  const [bookingDraft, setBookingDraft] = useState<Array<{ installment_no: number; date: string; amount: number }>>([]);
  const [installmentDraft, setInstallmentDraft] = useState<Array<{ installment_no: number; date: string; amount: number }>>([]);
  const [selectedScheduleIdx, setSelectedScheduleIdx] = useState<number | null>(null);
  const [scheduleModified, setScheduleModified] = useState(false);

  // Receipt Preview Modal
  const [previewReceiptUrl, setPreviewReceiptUrl] = useState<string | null>(null);

  // Accounts Verify / Reject state
  const [rejectingTx, setRejectingTx] = useState<PaymentTransaction | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [isActioning, setIsActioning] = useState(false);

  const loadLedger = async () => {
    setIsLoading(true);
    try {
      const res = await api.applications.getPaymentLedger(String(applicationId));
      setLedger(res);
    } catch (err: any) {
      console.error('Failed to load payment ledger', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (applicationId) {
      loadLedger();
    }
  }, [applicationId, refreshTrigger]);

  useEffect(() => {
    if (isRecordModalOpen && paymentDetail) {
      const bSched = Array.isArray(paymentDetail.booking_schedule) ? paymentDetail.booking_schedule : [];
      const iSched = Array.isArray(paymentDetail.installment_schedule) ? paymentDetail.installment_schedule : [];
      setBookingDraft(
        bSched.map((r: any, idx: number) => ({
          installment_no: r.installment_no || idx + 1,
          date: r.date || '',
          amount: Number(r.amount) || 0,
        }))
      );
      setInstallmentDraft(
        iSched.map((r: any, idx: number) => ({
          installment_no: r.installment_no || idx + 1,
          date: r.date || '',
          amount: Number(r.amount) || 0,
        }))
      );
      setSelectedScheduleIdx(null);
      setScheduleModified(false);
    }
  }, [isRecordModalOpen, paymentDetail]);

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!amount || Number(amount) <= 0) {
      setStatusMsg({ type: 'error', text: 'Please enter a valid payment amount.' });
      return;
    }

    setIsSubmitting(true);
    setStatusMsg(null);
    try {
      // If CR modified any scheduled date or amount inside the modal, update schedule & log to Admin Audit
      if (scheduleModified) {
        await api.applications.updatePaymentSchedule(String(applicationId), {
          booking_installment_count: bookingDraft.length || 1,
          booking_schedule: bookingDraft,
          number_of_installments: installmentDraft.length,
          installment_schedule: installmentDraft,
        });
      }

      const formData = new FormData();
      formData.append('category', category);
      if (category === 'installment' && installmentNum) {
        formData.append('installment_number', installmentNum);
      }
      formData.append('amount', amount);
      formData.append('payment_method', paymentMethod);
      formData.append('payment_date', paymentDate);
      if (bankName) formData.append('bank_name', bankName);
      if (branchName) formData.append('branch_name', branchName);
      if (trxRef) formData.append('transaction_reference', trxRef);
      if (notes) formData.append('notes', notes);

      // Compress large images (> 800KB) client-side so Nginx/proxy limits never block mobile/HD receipts
      const compressImageIfNeeded = (file: File): Promise<File> => {
        if (!file.type.startsWith('image/') || file.size <= 800 * 1024) {
          return Promise.resolve(file);
        }
        return new Promise((resolve) => {
          const img = new Image();
          const url = URL.createObjectURL(file);
          img.onload = () => {
            URL.revokeObjectURL(url);
            const maxDim = 1600;
            let { width, height } = img;
            if (width > maxDim || height > maxDim) {
              if (width > height) {
                height = Math.round((height * maxDim) / width);
                width = maxDim;
              } else {
                width = Math.round((width * maxDim) / height);
                height = maxDim;
              }
            }
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (!ctx) return resolve(file);
            ctx.drawImage(img, 0, 0, width, height);
            canvas.toBlob(
              (blob) => {
                if (!blob) return resolve(file);
                const compressed = new File([blob], file.name.replace(/\.[^.]+$/, '.jpg'), {
                  type: 'image/jpeg',
                });
                resolve(compressed);
              },
              'image/jpeg',
              0.82
            );
          };
          img.onerror = () => {
            URL.revokeObjectURL(url);
            resolve(file);
          };
          img.src = url;
        });
      };

      const preparedFiles = await Promise.all(receiptFiles.map(compressImageIfNeeded));
      preparedFiles.forEach((file) => {
        formData.append('receipt_files', file);
      });

      await api.applications.recordPayment(String(applicationId), formData);

      setStatusMsg({ type: 'success', text: 'Payment recorded and forwarded to Accounts clearance.' });
      setIsRecordModalOpen(false);
      resetForm();
      loadLedger();
      if (onPaymentUpdated) onPaymentUpdated();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to record payment.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const resetForm = () => {
    setCategory('installment');
    setInstallmentNum('');
    setAmount('');
    setPaymentMethod('mfs');
    setPaymentDate(new Date().toISOString().split('T')[0]);
    setBankName('');
    setBranchName('');
    setTrxRef('');
    setReceiptFiles([]);
    setNotes('');
  };

  const handleVerify = async (txId: number) => {
    setIsActioning(true);
    try {
      await api.applications.verifyPayment(String(applicationId), txId, 'verify');
      setStatusMsg({ type: 'success', text: 'Payment approved & ledger balance updated.' });
      loadLedger();
      if (onPaymentUpdated) onPaymentUpdated();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to verify payment.' });
    } finally {
      setIsActioning(false);
    }
  };

  const handleRejectConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectingTx || !rejectionReason.trim()) return;

    setIsActioning(true);
    try {
      await api.applications.verifyPayment(
        String(applicationId),
        rejectingTx.id,
        'reject',
        rejectionReason.trim()
      );
      setStatusMsg({ type: 'success', text: 'Payment rejected. CR notified to rectify.' });
      setRejectingTx(null);
      setRejectionReason('');
      loadLedger();
      if (onPaymentUpdated) onPaymentUpdated();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to reject payment.' });
    } finally {
      setIsActioning(false);
    }
  };

  const getFullDocUrl = (url?: string | null) => {
    if (!url) return '';
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    const backendBase = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000/api/v1').replace('/api/v1', '');
    return `${backendBase}${url.startsWith('/') ? '' : '/'}${url}`;
  };

  const formatCurrency = (val: number) => `৳ ${Number(val || 0).toLocaleString('en-IN')}`;

  return (
    <div className="space-y-4">
      {statusMsg && <Alert type={statusMsg.type}>{statusMsg.text}</Alert>}

      {/* ─── Compact Financial Balance Overview Card (App / Mobile Native) ─── */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-4 sm:p-5 overflow-hidden">
        <div className="flex items-center justify-between gap-3 mb-3">
          <div>
            <h3 className="font-bold text-sm sm:text-base text-slate-900 flex items-center gap-1.5">
              <span>Payment &amp; EMI Ledger</span>
            </h3>
            <p className="text-[11px] text-slate-500">Live payment balance &amp; installment history</p>
          </div>

          {canRecordPayment && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                resetForm();
                setIsRecordModalOpen(true);
              }}
              className="bg-[#008751] hover:bg-[#006B3E] text-white flex items-center gap-1 text-xs font-bold py-1.5 px-3 rounded-xl shadow-xs shrink-0"
            >
              <Icons.Plus className="w-4 h-4" />
              <span>Record Payment</span>
            </Button>
          )}
        </div>

        {/* Balance Metrics Grid */}
        <div className="grid grid-cols-3 gap-2 sm:gap-3 py-2 border-y border-slate-100">
          <div className="bg-slate-50/80 p-2.5 sm:p-3 rounded-xl border border-slate-100">
            <span className="text-[10px] sm:text-[11px] font-semibold text-slate-500 block uppercase">Agreed Price</span>
            <span className="text-xs sm:text-sm font-bold text-slate-900 block truncate mt-0.5">
              {formatCurrency(ledger?.total_price || 0)}
            </span>
          </div>

          <div className="bg-emerald-50/70 p-2.5 sm:p-3 rounded-xl border border-emerald-100/80">
            <span className="text-[10px] sm:text-[11px] font-semibold text-emerald-800 block uppercase">Cleared Paid</span>
            <span className="text-xs sm:text-sm font-bold text-emerald-950 block truncate mt-0.5">
              {formatCurrency(ledger?.total_paid || 0)}
            </span>
          </div>

          <div className="bg-amber-50/70 p-2.5 sm:p-3 rounded-xl border border-amber-100/80">
            <span className="text-[10px] sm:text-[11px] font-semibold text-amber-800 block uppercase">Remaining Due</span>
            <span className="text-xs sm:text-sm font-bold text-amber-950 block truncate mt-0.5">
              {formatCurrency(ledger?.total_due || 0)}
            </span>
          </div>
        </div>

        {/* Progress Bar & Installments Count */}
        <div className="mt-3 space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-semibold text-slate-600">
              Paid Progress: <strong className="text-emerald-700">{ledger?.paid_percentage || 0}%</strong>
            </span>
            {ledger?.total_installments_count ? (
              <span className="font-semibold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full text-[10px]">
                {ledger.cleared_installments_count} of {ledger.total_installments_count} EMIs Cleared
              </span>
            ) : null}
          </div>

          <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden p-0.5 border border-slate-200/60">
            <div
              className="h-full bg-gradient-to-r from-emerald-500 to-[#008751] rounded-full transition-all duration-500"
              style={{ width: `${Math.min(100, Math.max(0, ledger?.paid_percentage || 0))}%` }}
            />
          </div>

          {ledger && ledger.total_pending_verification > 0 && (
            <div className="flex items-center gap-1.5 pt-1 text-[11px] text-amber-700">
              <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0" />
              <span>
                <strong>{formatCurrency(ledger.total_pending_verification)}</strong> awaiting Accounts clearance
              </span>
            </div>
          )}
        </div>
      </div>

      {/* ─── Transaction History Ledger (Mobile Cards + Desktop Table) ─── */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-4 sm:p-5">
        <h4 className="font-bold text-xs sm:text-sm text-slate-900 mb-3 uppercase tracking-wider flex items-center justify-between">
          <span>Payment History ({ledger?.transactions.length || 0})</span>
        </h4>

        {isLoading ? (
          <div className="py-8 text-center text-xs text-slate-400">Loading payment ledger...</div>
        ) : !ledger || ledger.transactions.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">
            No payment transactions recorded yet.
          </div>
        ) : (
          <div className="space-y-2.5">
            {ledger.transactions.map((tx) => {
              const isVerified = tx.verification_status === 'verified';
              const isRejected = tx.verification_status === 'rejected';
              const isPending = !isVerified && !isRejected;

              return (
                <div
                  key={tx.id}
                  className={`p-3 rounded-xl border transition-all text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
                    isVerified
                      ? 'bg-emerald-50/30 border-emerald-100'
                      : isRejected
                      ? 'bg-rose-50/30 border-rose-100'
                      : 'bg-amber-50/20 border-amber-200/80'
                  }`}
                >
                  {/* Left: Info */}
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm text-slate-900">
                        {formatCurrency(tx.amount)}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-slate-100 text-slate-700 border border-slate-200">
                        {tx.category.replace('_', ' ')}
                        {tx.installment_number ? ` #${tx.installment_number}` : ''}
                      </span>
                      <span className="text-[10px] text-slate-500 font-medium capitalize">
                        • {tx.payment_method.replace('_', ' ')}
                      </span>
                    </div>

                    <div className="flex items-center gap-3 text-[11px] text-slate-500 flex-wrap">
                      <span>Date: <strong className="text-slate-700">{new Date(tx.payment_date).toLocaleDateString()}</strong></span>
                      {tx.recorded_by_name && (
                        <span>Sent by: <strong className="text-slate-800">{tx.recorded_by_name}</strong></span>
                      )}
                      {tx.transaction_reference && (
                        <span>Ref / Trx: <strong className="text-slate-700 font-mono">{tx.transaction_reference}</strong></span>
                      )}
                      {tx.bank_name && (
                        <span>Bank: <strong className="text-slate-700">{tx.bank_name}</strong></span>
                      )}
                    </div>

                    {isRejected && tx.rejection_reason && (
                      <p className="text-[11px] text-rose-700 font-medium">
                        Rejected reason: {tx.rejection_reason}
                      </p>
                    )}
                  </div>

                  {/* Right: Status & Actions */}
                  <div className="flex items-center gap-2 shrink-0 justify-between sm:justify-end pt-1 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                    {/* Status Badge */}
                    {isVerified ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-100/70 px-2 py-0.5 rounded-full">
                        <Icons.Check className="w-3 h-3 text-emerald-600" />
                        Verified
                      </span>
                    ) : isRejected ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-rose-800 bg-rose-100/70 px-2 py-0.5 rounded-full">
                        <Icons.X className="w-3 h-3 text-rose-600" />
                        Rejected
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 bg-amber-100/80 px-2 py-0.5 rounded-full">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                        Pending Clearance
                      </span>
                    )}

                    {/* Receipt Preview Buttons (Supports Multiple Receipts) */}
                    {tx.receipts && tx.receipts.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1">
                        {tx.receipts.map((r, rIdx) => (
                          <button
                            key={r.id || rIdx}
                            type="button"
                            onClick={() => setPreviewReceiptUrl(getFullDocUrl(r.url))}
                            className="text-[11px] font-semibold text-[#008751] bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md px-2 py-0.5 transition-colors"
                          >
                            {tx.receipts!.length > 1 ? `Receipt #${rIdx + 1}` : 'Receipt'}
                          </button>
                        ))}
                      </div>
                    ) : tx.receipt_url ? (
                      <button
                        type="button"
                        onClick={() => setPreviewReceiptUrl(getFullDocUrl(tx.receipt_url))}
                        className="text-[11px] font-semibold text-[#008751] bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md px-2 py-0.5"
                      >
                        Receipt
                      </button>
                    ) : null}

                    {/* Accounts Verify / Reject Actions */}
                    {canVerifyPayment && isPending && (
                      <div className="flex items-center gap-1 ml-1">
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => handleVerify(tx.id)}
                          isLoading={isActioning}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] py-1 px-2.5 h-6 font-bold rounded-lg shadow-xs"
                        >
                          Verify
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => {
                            setRejectingTx(tx);
                            setRejectionReason('');
                          }}
                          className="text-[10px] py-1 px-2 h-6 font-bold rounded-lg"
                        >
                          Reject
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ─── Modal: Record New Payment (CR Officer) ─── */}
      <Modal
        isOpen={isRecordModalOpen}
        onClose={() => !isSubmitting && setIsRecordModalOpen(false)}
        title="Record Customer Payment"
        description="Enter payment details & attach bank receipt for Accounts verification."
        maxWidth="lg"
      >
        <form onSubmit={handleRecordPayment} className="space-y-4 text-xs">
          {/* Category Selector Pills */}
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1.5 uppercase tracking-wider">
              Payment Category
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {[
                { id: 'installment', label: 'EMI / Installment' },
                { id: 'booking_money', label: 'Booking Money' },
                { id: 'down_payment', label: 'Down Payment' },
                { id: 'one_time_full', label: 'Full Settlement' },
              ].map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setCategory(c.id as any);
                    setSelectedScheduleIdx(null);
                  }}
                  className={`py-2.5 px-2.5 text-xs font-semibold rounded-xl border text-center transition-all active:scale-[0.98] ${
                    category === c.id
                      ? 'bg-[#008751] text-white border-[#008751] shadow-sm'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          {/* Date-Wise Editable Schedule Picker (for Booking Money & EMI / Installment) */}
          {((category === 'booking_money' && bookingDraft.length > 0) ||
            (category === 'installment' && installmentDraft.length > 0)) && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                  {category === 'booking_money' ? 'Booking EMI Schedule' : 'Installment Schedule'} (Select &amp; Edit Date/Amount)
                </span>
                <span className="text-[10px] text-slate-500">Click a row to pay</span>
              </div>
              <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
                {(category === 'booking_money' ? bookingDraft : installmentDraft).map((row, idx) => {
                  const isPicked = selectedScheduleIdx === idx;
                  return (
                    <div
                      key={idx}
                      onClick={() => {
                        setSelectedScheduleIdx(idx);
                        if (category === 'installment') {
                          setInstallmentNum(String(row.installment_no || idx + 1));
                        }
                        setAmount(String(row.amount || ''));
                        if (row.date) setPaymentDate(row.date);
                      }}
                      className={`flex flex-wrap sm:flex-nowrap items-center gap-2 p-2 rounded-lg border cursor-pointer transition-all ${
                        isPicked
                          ? 'bg-emerald-50 border-[#008751] ring-1 ring-[#008751]/30'
                          : 'bg-white border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <span className="font-mono font-bold text-slate-500 w-7 shrink-0">#{row.installment_no || idx + 1}</span>
                      <input
                        type="date"
                        value={row.date}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          const newDate = e.target.value;
                          setScheduleModified(true);
                          if (category === 'booking_money') {
                            setBookingDraft((prev) => prev.map((r, i) => (i === idx ? { ...r, date: newDate } : r)));
                          } else {
                            setInstallmentDraft((prev) => prev.map((r, i) => (i === idx ? { ...r, date: newDate } : r)));
                          }
                          if (isPicked) setPaymentDate(newDate);
                        }}
                        className="flex-1 min-w-[120px] px-2 py-1 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:ring-1 focus:ring-[#008751]"
                      />
                      <input
                        type="number"
                        value={row.amount}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          const newAmt = parseFloat(e.target.value) || 0;
                          setScheduleModified(true);
                          if (category === 'booking_money') {
                            setBookingDraft((prev) => prev.map((r, i) => (i === idx ? { ...r, amount: newAmt } : r)));
                          } else {
                            setInstallmentDraft((prev) => prev.map((r, i) => (i === idx ? { ...r, amount: newAmt } : r)));
                          }
                          if (isPicked) setAmount(String(newAmt));
                        }}
                        className="w-24 px-2 py-1 text-xs bg-white border border-slate-300 rounded font-mono focus:outline-none focus:ring-1 focus:ring-[#008751]"
                      />
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${
                        isPicked ? 'bg-[#008751] text-white' : 'bg-slate-100 text-slate-600'
                      }`}>
                        {isPicked ? 'Selected' : 'Select'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Installment # & Amount (BDT) */}
          <div className={`grid grid-cols-1 ${category === 'installment' ? 'sm:grid-cols-2' : ''} gap-3`}>
            {category === 'installment' && (
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1 uppercase tracking-wider">
                  Installment Number
                </label>
                <input
                  type="number"
                  placeholder="e.g. 1, 2, 3..."
                  min="1"
                  value={installmentNum}
                  onChange={(e) => setInstallmentNum(e.target.value)}
                  className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs font-semibold text-slate-900 bg-white focus:ring-2 focus:ring-[#008751]/30 focus:border-[#008751] focus:outline-none"
                />
              </div>
            )}

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1 uppercase tracking-wider">
                Amount Paid (BDT) <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-2.5 text-slate-400 font-bold text-sm">৳</span>
                <input
                  type="number"
                  required
                  min="1"
                  step="any"
                  placeholder="e.g. 25000"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full pl-8 pr-3 py-2.5 border border-slate-300 rounded-xl text-xs font-bold text-slate-900 bg-white focus:ring-2 focus:ring-[#008751]/30 focus:border-[#008751] focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Payment Method Pills */}
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1.5 uppercase tracking-wider">
              Payment Method
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {[
                { id: 'mfs', label: 'MFS (Bkash/Nagad/Rocket)' },
                { id: 'bank_transfer', label: 'Bank Transfer (Debit/Credit Card)' },
                { id: 'pos', label: 'Pos' },
                { id: 'bangla_qr', label: 'Bangla QR' },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPaymentMethod(m.id as any)}
                  className={`py-2.5 px-3 text-xs font-semibold rounded-xl border text-center transition-all active:scale-[0.98] ${
                    paymentMethod === m.id
                      ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Date & Reference */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1 uppercase tracking-wider">
                Payment Date
              </label>
              <input
                type="date"
                required
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs font-medium text-slate-900 focus:ring-2 focus:ring-[#008751]/30 focus:border-[#008751] focus:outline-none bg-white"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1 uppercase tracking-wider">
                Trx ID / Cheque # (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. CHQ-998811 or Trx ID"
                value={trxRef}
                onChange={(e) => setTrxRef(e.target.value)}
                className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs font-medium text-slate-900 bg-white focus:ring-2 focus:ring-[#008751]/30 focus:border-[#008751] focus:outline-none"
              />
            </div>
          </div>

          {/* Bank / Branch (if bank transfer) */}
          {paymentMethod === 'bank_transfer' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200/80">
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">Bank Name</label>
                <input
                  type="text"
                  placeholder="e.g. City Bank / DBBL"
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-medium bg-white focus:ring-2 focus:ring-[#008751]/30 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">Branch Name</label>
                <input
                  type="text"
                  placeholder="e.g. Gulshan Branch"
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-medium bg-white focus:ring-2 focus:ring-[#008751]/30 focus:outline-none"
                />
              </div>
            </div>
          )}

          {/* Receipt / Bank Slip File Upload (Supports Multiple Files) */}
          <div className="bg-slate-50/80 border border-dashed border-slate-300 rounded-xl p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                Upload Money Receipt / Bank Slip(s)
              </label>
              {receiptFiles.length > 0 && (
                <span className="text-[10px] font-bold bg-[#008751]/10 text-[#008751] px-2 py-0.5 rounded-full">
                  {receiptFiles.length} file{receiptFiles.length > 1 ? 's' : ''} attached
                </span>
              )}
            </div>
            <input
              type="file"
              multiple
              accept="image/*,.pdf"
              onChange={(e) => {
                const selected = Array.from(e.target.files || []);
                if (selected.length > 0) {
                  setReceiptFiles((prev) => [...prev, ...selected]);
                }
                e.target.value = '';
              }}
              className="block w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-3.5 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-[#008751]/10 file:text-[#008751] hover:file:bg-[#008751]/20 cursor-pointer"
            />
            {receiptFiles.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                {receiptFiles.map((file, idx) => {
                  const isImage = file.type.startsWith('image/');
                  const objectUrl = URL.createObjectURL(file);
                  return (
                    <div
                      key={`${file.name}-${idx}`}
                      className="flex items-center gap-2.5 bg-white p-2 rounded-xl border border-slate-200 text-xs shadow-2xs"
                    >
                      {isImage ? (
                        <button
                          type="button"
                          onClick={() => setPreviewReceiptUrl(objectUrl)}
                          className="w-12 h-12 rounded-lg overflow-hidden border border-slate-200 shrink-0 bg-slate-100 hover:opacity-90 transition-opacity"
                          title="Click to preview image"
                        >
                          <img src={objectUrl} alt={file.name} className="w-full h-full object-cover" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setPreviewReceiptUrl(objectUrl)}
                          className="w-12 h-12 rounded-lg border border-rose-200 bg-rose-50 text-rose-700 font-bold text-[10px] flex flex-col items-center justify-center shrink-0 hover:bg-rose-100 transition-colors"
                          title="Click to preview PDF"
                        >
                          <span>PDF</span>
                        </button>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-slate-800 font-semibold">{file.name}</div>
                        <div className="text-[10px] text-slate-400">
                          # {idx + 1} · {(file.size / 1024).toFixed(0)} KB · Click thumbnail to view
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setReceiptFiles((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-rose-500 hover:text-rose-700 font-bold px-1.5 py-1 rounded-lg hover:bg-rose-50 shrink-0"
                        title="Remove file"
                      >
                        ✕
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            <p className="text-[11px] text-slate-500">
              You can select one or multiple images/PDFs. Accounts will verify before clearance.
            </p>
          </div>

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-3 border-t border-slate-100">
            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={() => setIsRecordModalOpen(false)}
              className="w-full sm:w-auto py-2.5 sm:py-2"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              isLoading={isSubmitting}
              className="w-full sm:w-auto bg-[#008751] hover:bg-[#006B3E] text-white font-bold px-5 py-2.5 sm:py-2"
            >
              Submit for Accounts Clearance
            </Button>
          </div>
        </form>
      </Modal>

      {/* ─── Modal: Receipt Preview ─── */}
      <Modal
        isOpen={!!previewReceiptUrl}
        onClose={() => setPreviewReceiptUrl(null)}
        title="Money Receipt / Bank Deposit Slip"
      >
        <div className="space-y-3">
          {previewReceiptUrl && (
            <div className="max-h-[70vh] overflow-auto rounded-xl border border-slate-200 bg-slate-900 flex items-center justify-center p-2">
              {previewReceiptUrl.endsWith('.pdf') ? (
                <iframe src={previewReceiptUrl} className="w-full h-[60vh] rounded" title="Receipt PDF" />
              ) : (
                <img src={previewReceiptUrl} alt="Money Receipt" className="max-h-[60vh] max-w-full object-contain" />
              )}
            </div>
          )}
          <div className="flex justify-between items-center pt-2">
            <a
              href={previewReceiptUrl || '#'}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-semibold text-[#008751] hover:underline"
            >
              Open Original in New Tab ↗
            </a>
            <Button variant="outline" size="sm" onClick={() => setPreviewReceiptUrl(null)}>
              Close
            </Button>
          </div>
        </div>
      </Modal>

      {/* ─── Modal: Accounts Rejection ─── */}
      <Modal
        isOpen={!!rejectingTx}
        onClose={() => setRejectingTx(null)}
        title="Reject Payment Transaction"
        description="Provide reason for rejecting this payment entry."
      >
        <form onSubmit={handleRejectConfirm} className="space-y-3 text-xs">
          <div>
            <label className="block text-slate-700 font-semibold mb-1">Reason for Rejection *</label>
            <textarea
              required
              rows={3}
              placeholder="e.g. Deposit slip does not match bank statement, cheque bounced, wrong amount..."
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-medium focus:ring-2 focus:ring-rose-500/30 focus:outline-none"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <Button variant="ghost" size="sm" onClick={() => setRejectingTx(null)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="danger"
              size="sm"
              isLoading={isActioning}
              disabled={!rejectionReason.trim()}
            >
              Confirm Rejection
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
