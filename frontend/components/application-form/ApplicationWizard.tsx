'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { Application, Business, PackagePricing, TermsAndConditions, Nominee, IncomingLeadItem } from '@/lib/types';
import { api } from '@/lib/api';
import { openSmsWithCredentials } from '@/lib/sms';
import { numberToWords } from '@/lib/number-to-words';
import { getDivisionPackages, DivisionPackageSpec } from '@/lib/packages';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { accountNumberOnly, blockNonNumericKeys, digitsOnly, idNumberOnly, nameOnly, phoneOnly } from '@/lib/input-filters';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import { NomineeRelationFields } from '@/components/ui/NomineeRelationFields';
import { Card } from '@/components/ui/Card';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { DateInput } from '@/components/ui/DateInput';
import { Icons } from '@/components/ui/Icons';
import { Modal } from '@/components/ui/Modal';
import { ApplicationReceiptModal } from './ApplicationReceiptModal';
import { DIVISION_FORM_TYPES } from '@/lib/division-form-types';

export const getDivisionLogo = (code?: string): string => {
  const c = (code || '').toUpperCase().trim();
  if (c === 'SCH') return '/suncarelogo.png';
  if (c === 'DFI') return '/dfilogo.png';
  if (c === 'SPC') return '/sunsetcombologo.png';
  if (c === 'MANGROVE') return '/mangrovelogo.png';
  if (c === 'DECK') return '/thedecklogo.png';
  if (c === 'SKH') return '/sunsetlogo.png';
  return '/sunsetlogo.png';
};

// Division Name / Form Type options for Phase 1 (shared with the legacy entry form).
export { DIVISION_FORM_TYPES };

// Phase 1 only collects steps 1, 4, 5, 6, 8, 9.
// Profession (2), Nominees (3) and Documents (7) moved to Phase 2.
export const PHASE1_STEP_ORDER = [1, 4, 5, 6, 8, 9];

export const getPhase1NextStep = (step: number): number => {
  const idx = PHASE1_STEP_ORDER.indexOf(step);
  if (idx === -1) return PHASE1_STEP_ORDER[0];
  return PHASE1_STEP_ORDER[Math.min(idx + 1, PHASE1_STEP_ORDER.length - 1)];
};

export const getPhase1PrevStep = (step: number): number => {
  const idx = PHASE1_STEP_ORDER.indexOf(step);
  if (idx === -1) return PHASE1_STEP_ORDER[0];
  return PHASE1_STEP_ORDER[Math.max(idx - 1, 0)];
};

// Map legacy/hidden step numbers (Profession/Nominees/Documents) onto Phase 1.
export const normalizePhase1Step = (step: number): number => {
  if (PHASE1_STEP_ORDER.includes(step)) return step;
  return PHASE1_STEP_ORDER.find((s) => s >= step) ?? PHASE1_STEP_ORDER[0];
};

export interface UploadedDocItem {
  id: string;
  name: string;
  url: string;
  mimeType?: string;
  size?: number;
}

export const resolveDocUrl = (rawUrl?: string): string => {
  if (!rawUrl) return '';
  if (
    rawUrl.startsWith('http://') ||
    rawUrl.startsWith('https://') ||
    rawUrl.startsWith('blob:') ||
    rawUrl.startsWith('data:')
  ) {
    return rawUrl;
  }
  const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000/api/v1';
  const serverBase = apiBase.replace(/\/api\/v1\/?$/, '');
  const cleanPath = rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`;
  return `${serverBase}${cleanPath}`;
};

export const isImageDoc = (doc?: { mimeType?: string; name?: string; url?: string } | null): boolean => {
  if (!doc) return false;
  if (doc.mimeType && doc.mimeType.startsWith('image/')) return true;
  const target = (doc.name || doc.url || '').toLowerCase();
  return /\.(jpg|jpeg|png|webp|gif|bmp|svg)($|\?)/i.test(target);
};

export const isPdfDoc = (doc?: { mimeType?: string; name?: string; url?: string } | null): boolean => {
  if (!doc) return false;
  if (doc.mimeType && doc.mimeType.includes('pdf')) return true;
  const target = (doc.name || doc.url || '').toLowerCase();
  return /\.pdf($|\?)/i.test(target);
};

export const formatFileSize = (bytes?: number): string => {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const addMonthsToDate = (dateStr: string, months: number): string => {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length !== 3) return '';
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10) - 1;
  const d = parseInt(parts[2], 10);
  if (isNaN(y) || isNaN(m) || isNaN(d)) return '';
  const date = new Date(y, m, d);
  date.setMonth(date.getMonth() + months);
  const newY = date.getFullYear();
  const newM = String(date.getMonth() + 1).padStart(2, '0');
  const newD = String(date.getDate()).padStart(2, '0');
  return `${newY}-${newM}-${newD}`;
};

export type ScheduleRowType = 'installment' | 'rest_due';

export interface BookingScheduleRow {
  installment_no: number;
  date: string;
  amount: number;
  /** Missing on legacy rows; treated as a normal installment. */
  row_type?: ScheduleRowType;
}

/**
 * Build the installment portion of a schedule.
 *
 * When a per-installment amount is provided, every installment keeps that
 * amount. The excess over the total due becomes the separate Rest Due row.
 * When the per-installment amount would push the total past the amount due,
 * the last installment is reduced so Rest Due stays at zero. If even the
 * earlier installments would exceed the total, the plan is split equally.
 */
export const buildBookingScheduleRows = (
  remainingDue: number,
  count: number,
  startDate: string,
  perEmiAmount?: number | null,
  intervalMonths: number = 1
): { rows: BookingScheduleRow[]; restDue: number; error: string | null } => {
  const safeCount = Math.max(1, Math.floor(count) || 1);
  const safeInterval = Math.max(1, Math.floor(intervalMonths) || 1);
  const total = Math.max(0, Math.round(remainingDue));
  const rows: BookingScheduleRow[] = [];

  const dateFor = (i: number) =>
    startDate ? addMonthsToDate(startDate, i * safeInterval) : '';

  if (safeCount === 1) {
    return {
      rows: [{ installment_no: 1, date: startDate || '', amount: total, row_type: 'installment' }],
      restDue: 0,
      error: null,
    };
  }

  const requested =
    perEmiAmount && perEmiAmount > 0 ? Math.round(perEmiAmount) : null;

  if (requested !== null) {
    const firstCount = safeCount - 1;
    const firstTotal = requested * firstCount;

    // Per-installment amount is so high that the last row would be negative.
    // Fall back to an equal split so the schedule still totals the due and
    // Rest Due stays at zero.
    if (firstTotal > total) {
      const base = Math.floor(total / safeCount);
      const last = total - base * (safeCount - 1);
      for (let i = 0; i < safeCount; i++) {
        rows.push({
          installment_no: i + 1,
          date: dateFor(i),
          amount: i === safeCount - 1 ? last : base,
          row_type: 'installment',
        });
      }
      return { rows, restDue: 0, error: null };
    }

    const last = total - firstTotal;

    // Every installment keeps the requested amount and the remainder becomes
    // the Rest Due row.
    if (last > requested) {
      for (let i = 0; i < safeCount; i++) {
        rows.push({
          installment_no: i + 1,
          date: dateFor(i),
          amount: requested,
          row_type: 'installment',
        });
      }
      return {
        rows,
        restDue: Math.max(0, total - requested * safeCount),
        error: null,
      };
    }

    // per-EMI x count is at least the total: keep the requested amount on the
    // earlier rows and reduce only the last row. Rest Due becomes zero.
    for (let i = 0; i < safeCount; i++) {
      rows.push({
        installment_no: i + 1,
        date: dateFor(i),
        amount: i === safeCount - 1 ? last : requested,
        row_type: 'installment',
      });
    }
    return { rows, restDue: 0, error: null };
  }

  // No per-EMI amount: split equally, last row absorbs the remainder.
  const base = Math.floor(total / safeCount);
  const last = total - base * (safeCount - 1);
  for (let i = 0; i < safeCount; i++) {
    rows.push({
      installment_no: i + 1,
      date: dateFor(i),
      amount: i === safeCount - 1 ? last : base,
      row_type: 'installment',
    });
  }
  return { rows, restDue: 0, error: null };
};

/**
 * Append (or replace) the Rest Due row after the last installment.
 * The row is always kept so its editable date survives even when the amount
 * is currently zero.
 */
export const addRestDueRow = (
  installmentRows: BookingScheduleRow[],
  restDueAmount: number,
  restDueDate: string
): BookingScheduleRow[] => {
  const clean = installmentRows
    .filter((row) => row.row_type !== 'rest_due')
    .map((row, idx) => ({
      ...row,
      installment_no: idx + 1,
      row_type: 'installment' as ScheduleRowType,
    }));

  if (clean.length === 0) return clean;

  return [
    ...clean,
    {
      installment_no: clean.length + 1,
      date: restDueDate || '',
      amount: Math.max(0, Math.round(restDueAmount)),
      row_type: 'rest_due',
    },
  ];
};

/** Sum only real installment rows, ignoring the Rest Due row. */
export const sumInstallmentRows = (rows: BookingScheduleRow[]): number =>
  rows
    .filter((row) => row.row_type !== 'rest_due')
    .reduce((sum, row) => sum + (Number(row.amount) || 0), 0);

/** Find the Rest Due row (if any). */
export const findRestDueRow = (
  rows: BookingScheduleRow[]
): BookingScheduleRow | undefined =>
  rows.find((row) => row.row_type === 'rest_due');

/** Default Rest Due date: one frequency interval after the last installment. */
export const defaultRestDueDate = (
  startDate: string,
  count: number,
  intervalMonths: number
): string => {
  if (!startDate || count <= 0) return '';
  return addMonthsToDate(
    startDate,
    count * Math.max(1, Math.floor(intervalMonths) || 1)
  );
};

/** Unactivated lead drafts kept on this device are dropped after 30 days. */
const LEAD_DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

interface WizardProps {
  business: Business;
  availableBusinesses?: Business[];
  onBusinessChange?: (newBusiness: Business) => void;
  existingApplication?: Application | null;
  incomingLead?: IncomingLeadItem | null;
  onSuccess?: (application: Application) => void;
}

export const ApplicationWizard: React.FC<WizardProps> = ({
  business,
  availableBusinesses,
  onBusinessChange,
  existingApplication,
  incomingLead,
  onSuccess,
}) => {
  const router = useRouter();
  const { user } = useAuth();
  const [currentBusiness, setCurrentBusiness] = useState<Business>(business);
  const [bizList, setBizList] = useState<Business[]>(availableBusinesses || []);
  const [isChangeBizModalOpen, setIsChangeBizModalOpen] = useState(false);
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);
  const [pendingBusiness, setPendingBusiness] = useState<Business | null>(null);
  const [isSwitchingBiz, setIsSwitchingBiz] = useState(false);
  const [bookingPerEmiInput, setBookingPerEmiInput] = useState<string>(() => {
    const schedule = (existingApplication?.payment_detail?.booking_schedule || []).filter(
      (row) => (row as any).row_type !== 'rest_due'
    );
    const firstAmount = schedule[0]?.amount;
    const amount =
      firstAmount ?? existingApplication?.payment_detail?.booking_installment_amount;
    return amount ? String(amount) : '';
  });
  const [bookingScheduleError, setBookingScheduleError] = useState<string | null>(null);
  const [isBookingPerEmiCustom, setIsBookingPerEmiCustom] = useState<boolean>(() => {
    const schedule = (existingApplication?.payment_detail?.booking_schedule || []).filter(
      (row) => (row as any).row_type !== 'rest_due'
    );
    if (!Array.isArray(schedule) || schedule.length < 2) return false;
    const first = Math.round(Number(schedule[0]?.amount) || 0);
    return schedule.some(
      (row) => Math.round(Number(row.amount) || 0) !== first
    );
  });
  const [installmentPerEmiInput, setInstallmentPerEmiInput] = useState<string>(() => {
    const schedule = (
      existingApplication?.payment_detail?.installment_schedule || []
    ).filter((row) => (row as any).row_type !== 'rest_due');
    const firstAmount = schedule[0]?.amount;
    const amount =
      firstAmount ?? existingApplication?.payment_detail?.installment_amount;
    return amount ? String(amount) : '';
  });
  const [installmentScheduleError, setInstallmentScheduleError] = useState<string | null>(null);
  // Row amounts are locked while the CR drives the plan from the per-installment
  // amount field. Clearing that field unlocks the rows again.
  const [bookingAmountsLocked, setBookingAmountsLocked] = useState(false);
  const [installmentAmountsLocked, setInstallmentAmountsLocked] = useState(false);
  const [isInstallmentPerEmiCustom, setIsInstallmentPerEmiCustom] = useState<boolean>(() => {
    const schedule = (
      existingApplication?.payment_detail?.installment_schedule || []
    ).filter((row) => (row as any).row_type !== 'rest_due');
    if (!Array.isArray(schedule) || schedule.length < 2) return false;
    const first = Math.round(Number(schedule[0]?.amount) || 0);
    return schedule.some(
      (row) => Math.round(Number(row.amount) || 0) !== first
    );
  });
  const [currentStep, setCurrentStep] = useState<number>(
    normalizePhase1Step(existingApplication?.current_step || 1)
  );
  const [visitedSteps, setVisitedSteps] = useState<Set<number>>(() => {
    const initial = new Set<number>();
    const initialStep = normalizePhase1Step(existingApplication?.current_step || 1);
    for (let i = 1; i <= initialStep; i++) {
      initial.add(i);
    }
    return initial;
  });
  const [applicationId, setApplicationId] = useState<string | null>(existingApplication?.id || null);
  const [referenceNumber, setReferenceNumber] = useState<string>(existingApplication?.reference_number || '');
  const [packages, setPackages] = useState<PackagePricing[]>([]);
  const [terms, setTerms] = useState<TermsAndConditions | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const leadDraftSaver = useRef<(() => void) | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [pendingFiles, setPendingFiles] = useState<Record<string, File>>({});
  const [leadTempPassword, setLeadTempPassword] = useState('Sunset@123');
  const [activatedCreds, setActivatedCreds] = useState<{
    customerName: string;
    phone: string;
    tempPassword: string;
    referenceNumber: string;
  } | null>(null);

  // Form State
  const [formData, setFormData] = useState({
    // Phase 1: Division Name / Form Type
    division_name: existingApplication?.division_name || '',
    division_name_custom: existingApplication?.division_name_custom || '',

    // Step 1: Applicant Info
    ownership_id: existingApplication?.applicant_info?.ownership_id || '',
    application_date: existingApplication?.applicant_info?.application_date || new Date().toISOString().split('T')[0],
    full_name_en: existingApplication?.applicant_info?.full_name_en || incomingLead?.name || '',
    full_name_bn: existingApplication?.applicant_info?.full_name_bn || '',
    father_name: existingApplication?.applicant_info?.father_name || '',
    mother_name: existingApplication?.applicant_info?.mother_name || '',
    spouse_name: existingApplication?.applicant_info?.spouse_name || '',
    present_address: existingApplication?.applicant_info?.present_address || '',
    permanent_address: existingApplication?.applicant_info?.permanent_address || '',
    mobile_number: existingApplication?.applicant_info?.mobile_number || incomingLead?.phone || '',
    phone_number: existingApplication?.applicant_info?.phone_number || '',
    date_of_birth: existingApplication?.applicant_info?.date_of_birth || '',
    nationality: existingApplication?.applicant_info?.nationality || 'Bangladeshi',
    religion: existingApplication?.applicant_info?.religion || '',
    nid_or_passport: existingApplication?.applicant_info?.nid_or_passport || (existingApplication?.applicant_info as any)?.nid_number || '',
    tin_number: existingApplication?.applicant_info?.tin_number || '',
    personal_email: existingApplication?.applicant_info?.personal_email || incomingLead?.email || '',

    // Step 2: Profession / Occupation
    company_name: existingApplication?.applicant_info?.company_name || '',
    office_address: existingApplication?.applicant_info?.office_address || '',
    designation: existingApplication?.applicant_info?.designation || '',
    office_phone: existingApplication?.applicant_info?.office_phone || '',

    // Step 3: Nominees
    nominees: existingApplication?.nominees?.length
      ? existingApplication.nominees.map((n: any, idx: number) => ({
          nominee_order: n.nominee_number || n.nominee_order || idx + 1,
          full_name: n.full_name || n.name || '',
          relation: n.relation || n.relationship || '',
          father_or_husband_name: n.father_or_husband_name || '',
          nid_or_passport: n.nid_or_passport || n.nid_number || '',
          cell_number: n.cell_number || n.mobile_number || '',
          date_of_birth: n.date_of_birth || '',
        }))
      : [
          {
            nominee_order: 1,
            full_name: '',
            relation: '',
            father_or_husband_name: '',
            nid_or_passport: '',
            cell_number: '',
            date_of_birth: '',
          },
        ],

    // Step 4: Bank Details
    account_name: existingApplication?.bank_detail?.account_name || '',
    account_number: existingApplication?.bank_detail?.account_number || '',
    bank_name: existingApplication?.bank_detail?.bank_name || '',
    branch_name: existingApplication?.bank_detail?.branch_name || (existingApplication?.bank_detail as any)?.branch || '',

    // Step 5: Ownership & Pricing
    package_type: existingApplication?.ownership_detail?.package_type || (existingApplication?.ownership_detail as any)?.package || '',
    number_of_ownership: existingApplication?.ownership_detail?.number_of_ownership || 1,
    price_per_ownership: existingApplication?.ownership_detail?.price_per_ownership || 0,
    discount_amount: existingApplication?.ownership_detail?.discount_amount || (existingApplication?.ownership_detail as any)?.discount || 0,
    total_price: existingApplication?.ownership_detail?.total_price || 0,
    amount_in_words: existingApplication?.ownership_detail?.amount_in_words || '',

    // Step 6: Payment Information
    token_money: existingApplication?.payment_detail?.token_money || 0,
    booking_money: existingApplication?.payment_detail?.booking_money || 0,
    booking_date: existingApplication?.payment_detail?.booking_date || (existingApplication?.payment_detail as any)?.booking_money_date || '',
    booking_installment_count: existingApplication?.payment_detail?.booking_installment_count || 1,
    booking_installment_amount: existingApplication?.payment_detail?.booking_installment_amount || 0,
    booking_schedule: ((existingApplication?.payment_detail as any)?.booking_schedule || []) as Array<{ installment_no: number; date: string; amount: number; row_type?: ScheduleRowType }>,
    installment_type: existingApplication?.payment_detail?.installment_type || 'monthly',
    number_of_installments: existingApplication?.payment_detail?.number_of_installments || 0,
    installment_amount: existingApplication?.payment_detail?.installment_amount || 0,
    installment_start_date: existingApplication?.payment_detail?.installment_start_date || (existingApplication?.payment_detail as any)?.installment_starting_date || '',
    installment_schedule: ((existingApplication?.payment_detail as any)?.installment_schedule || []) as Array<{ installment_no: number; date: string; amount: number; row_type?: ScheduleRowType }>,
    dues_amount: existingApplication?.payment_detail?.dues_amount || 0,

    // Step 8: Declaration
    declaration_accepted: Boolean(existingApplication?.declaration_accepted),
  });

  // Uploaded documents state (initialized with existing documents if any)
  const [uploadedDocs, setUploadedDocs] = useState<Record<string, UploadedDocItem>>(() => {
    const map: Record<string, UploadedDocItem> = {};
    if (existingApplication?.documents && Array.isArray(existingApplication.documents)) {
      existingApplication.documents.forEach((d: any) => {
        const typeKey = d.document_type || d.doc_type;
        if (typeKey) {
          const rawUrl =
            d.download_url ||
            d.file_path ||
            d.file_url ||
            (d.file_key ? `/api/v1/uploads/${d.file_key}` : '');
          map[typeKey] = {
            id: String(d.id),
            name: d.original_filename || d.file_name || 'Uploaded document',
            url: resolveDocUrl(rawUrl),
            mimeType:
              d.mime_type ||
              (rawUrl.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
            size: d.file_size,
          };
        }
      });
    }
    return map;
  });
  const [uploadingDocType, setUploadingDocType] = useState<string | null>(null);
  const [previewModalDoc, setPreviewModalDoc] = useState<{
    title: string;
    name: string;
    url: string;
    mimeType?: string;
  } | null>(null);

  // Discount percentage state (bi-directionally synchronized with discount_amount)
  const [discountPercent, setDiscountPercent] = useState<string>(() => {
    const gross = (Number(existingApplication?.ownership_detail?.number_of_ownership) || 1) *
                  (Number(existingApplication?.ownership_detail?.price_per_ownership) || 0);
    const disc = Number(existingApplication?.ownership_detail?.discount_amount) || 0;
    if (gross > 0 && disc > 0) {
      return String(Number(((disc / gross) * 100).toFixed(2)));
    }
    return '';
  });

  // Robust document lookup matching direct keys and all known backend aliases
  const getUploadedDoc = (type: string): UploadedDocItem | undefined => {
    if (uploadedDocs[type]) return uploadedDocs[type];
    const aliases: Record<string, string[]> = {
      applicant_photo: ['photograph', 'photo', 'profile_photo'],
      photograph: ['applicant_photo', 'photo', 'profile_photo'],
      nominee_photo: ['nominee_photograph', 'nominee_photo_front'],
      nominee_nid: ['nominee_nid_front', 'nominee_passport'],
      nominee_nid_back: ['nominee_nid_back_side', 'nominee_back'],
      nid_front: ['nid', 'national_id', 'passport'],
      nid_back: ['nid_back_side', 'nid_back_page'],
      tin_certificate: ['tin', 'tin_cert', 'e_tin'],
    };
    for (const alt of aliases[type] || []) {
      if (uploadedDocs[alt]) return uploadedDocs[alt];
    }
    return undefined;
  };

  // Sync / refresh documents with signed download URLs from server if applicationId exists
  useEffect(() => {
    if (applicationId) {
      api.applications
        .getDocuments(applicationId)
        .then((docs) => {
          if (Array.isArray(docs) && docs.length > 0) {
            setUploadedDocs((prev) => {
              const next = { ...prev };
              docs.forEach((d: any) => {
                const typeKey = d.document_type || d.doc_type;
                if (typeKey) {
                  const rawUrl =
                    d.download_url ||
                    d.file_path ||
                    d.file_url ||
                    (d.file_key ? `/api/v1/uploads/${d.file_key}` : '');
                  next[typeKey] = {
                    id: String(d.id),
                    name: d.original_filename || d.file_name || 'Uploaded document',
                    url: resolveDocUrl(rawUrl) || prev[typeKey]?.url || '',
                    mimeType:
                      d.mime_type ||
                      prev[typeKey]?.mimeType ||
                      (rawUrl.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
                    size: d.file_size || prev[typeKey]?.size,
                  };
                }
              });
              return next;
            });
          }
        })
        .catch(() => {});
    }
  }, [applicationId]);

  // Re-sync full form state whenever existingApplication is loaded or refreshed
  useEffect(() => {
    if (existingApplication) {
      if (existingApplication.id) {
        setApplicationId(String(existingApplication.id));
      }
      if (existingApplication.reference_number) {
        setReferenceNumber(existingApplication.reference_number);
      }
      if (existingApplication.current_step && existingApplication.current_step > 0) {
        setCurrentStep(normalizePhase1Step(existingApplication.current_step));
      }

      setVisitedSteps((prev) => {
        const next = new Set(prev);
        const maxStep = Math.max(existingApplication.current_step || 1, 8);
        for (let i = 1; i <= maxStep; i++) {
          next.add(i);
        }
        return next;
      });

      const appInfo: any = existingApplication.applicant_info || {};
      const bankInfo: any = existingApplication.bank_detail || {};
      const ownInfo: any = existingApplication.ownership_detail || {};
      const payInfo: any = existingApplication.payment_detail || {};

      const existingBookingSchedule: Array<{ amount?: number; row_type?: string }> =
        Array.isArray(payInfo.booking_schedule)
          ? payInfo.booking_schedule.filter(
              (row: any) => row?.row_type !== 'rest_due'
            )
          : [];
      const existingBookingFirstAmount =
        existingBookingSchedule.length > 0
          ? Number(existingBookingSchedule[0]?.amount) || 0
          : 0;
      const existingBookingPerEmi =
        existingBookingFirstAmount || Number(payInfo.booking_installment_amount) || 0;
      setBookingPerEmiInput(existingBookingPerEmi > 0 ? String(existingBookingPerEmi) : '');
      setBookingScheduleError(null);
      setIsBookingPerEmiCustom(
        existingBookingSchedule.length > 1 &&
          existingBookingSchedule.some(
            (row) =>
              Math.round(Number(row.amount) || 0) !==
              Math.round(Number(existingBookingSchedule[0]?.amount) || 0)
          )
      );

      const existingInstallmentSchedule: Array<{
        amount?: number;
        row_type?: string;
      }> = Array.isArray(payInfo.installment_schedule)
        ? payInfo.installment_schedule.filter(
            (row: any) => row?.row_type !== 'rest_due'
          )
        : [];
      const existingInstallmentFirstAmount =
        existingInstallmentSchedule.length > 0
          ? Number(existingInstallmentSchedule[0]?.amount) || 0
          : 0;
      const existingInstallmentPerEmi =
        existingInstallmentFirstAmount || Number(payInfo.installment_amount) || 0;
      setInstallmentPerEmiInput(
        existingInstallmentPerEmi > 0 ? String(existingInstallmentPerEmi) : ''
      );
      setInstallmentScheduleError(null);
      setIsInstallmentPerEmiCustom(
        existingInstallmentSchedule.length > 1 &&
          existingInstallmentSchedule.some(
            (row) =>
              Math.round(Number(row.amount) || 0) !==
              Math.round(Number(existingInstallmentSchedule[0]?.amount) || 0)
          )
      );

      setFormData((prev) => ({
        ...prev,
        // Phase 1: Division Name / Form Type
        division_name: existingApplication.division_name || prev.division_name || '',
        division_name_custom: existingApplication.division_name_custom || prev.division_name_custom || '',
        // Step 1: Personal Details
        ownership_id: appInfo.ownership_id || prev.ownership_id || '',
        application_date: appInfo.application_date || prev.application_date || new Date().toISOString().split('T')[0],
        full_name_en: appInfo.full_name_en || prev.full_name_en || '',
        full_name_bn: appInfo.full_name_bn || prev.full_name_bn || '',
        father_name: appInfo.father_name || prev.father_name || '',
        mother_name: appInfo.mother_name || prev.mother_name || '',
        spouse_name: appInfo.spouse_name || prev.spouse_name || '',
        present_address: appInfo.present_address || prev.present_address || '',
        permanent_address: appInfo.permanent_address || prev.permanent_address || '',
        mobile_number: appInfo.mobile_number || prev.mobile_number || '',
        phone_number: appInfo.phone_number || prev.phone_number || '',
        date_of_birth: appInfo.date_of_birth || prev.date_of_birth || '',
        nationality: appInfo.nationality || prev.nationality || 'Bangladeshi',
        religion: appInfo.religion || prev.religion || '',
        nid_or_passport: appInfo.nid_or_passport || (appInfo as any).nid_number || prev.nid_or_passport || '',
        tin_number: appInfo.tin_number || prev.tin_number || '',
        personal_email: appInfo.personal_email || prev.personal_email || '',

        // Step 2: Profession
        company_name: appInfo.company_name || prev.company_name || '',
        office_address: appInfo.office_address || prev.office_address || '',
        designation: appInfo.designation || prev.designation || '',
        office_phone: appInfo.office_phone || prev.office_phone || '',

        // Step 3: Nominees
        nominees: existingApplication.nominees && existingApplication.nominees.length > 0
          ? existingApplication.nominees.map((n: any, idx: number) => ({
              nominee_order: n.nominee_number || n.nominee_order || idx + 1,
              full_name: n.full_name || n.name || '',
              relation: n.relation || n.relationship || '',
              father_or_husband_name: n.father_or_husband_name || '',
              nid_or_passport: n.nid_or_passport || n.nid_number || '',
              cell_number: n.cell_number || n.mobile_number || '',
              date_of_birth: n.date_of_birth || '',
            }))
          : prev.nominees,

        // Step 4: Bank Details
        account_name: bankInfo.account_name || prev.account_name || '',
        account_number: bankInfo.account_number || prev.account_number || '',
        bank_name: bankInfo.bank_name || prev.bank_name || '',
        branch_name: bankInfo.branch_name || (bankInfo as any).branch || prev.branch_name || '',

        // Step 5: Ownership
        package_type: ownInfo.package_type || (ownInfo as any).package || prev.package_type || '',
        number_of_ownership: ownInfo.number_of_ownership ?? prev.number_of_ownership ?? 1,
        price_per_ownership: ownInfo.price_per_ownership ?? prev.price_per_ownership ?? 0,
        discount_amount: ownInfo.discount_amount ?? (ownInfo as any).discount ?? prev.discount_amount ?? 0,
        total_price: ownInfo.total_price ?? prev.total_price ?? 0,
        amount_in_words: ownInfo.amount_in_words || prev.amount_in_words || '',

        // Step 6: Payment Info
        token_money: payInfo.token_money ?? prev.token_money ?? 0,
        booking_money: payInfo.booking_money ?? prev.booking_money ?? 0,
        booking_date: payInfo.booking_date || (payInfo as any).booking_money_date || prev.booking_date || '',
        booking_installment_count: payInfo.booking_installment_count ?? prev.booking_installment_count ?? 1,
        booking_installment_amount: payInfo.booking_installment_amount ?? prev.booking_installment_amount ?? 0,
        booking_schedule: (payInfo as any).booking_schedule || prev.booking_schedule || [],
        installment_type: payInfo.installment_type || prev.installment_type || 'monthly',
        number_of_installments: payInfo.number_of_installments ?? prev.number_of_installments ?? 0,
        installment_amount: payInfo.installment_amount ?? prev.installment_amount ?? 0,
        installment_start_date: payInfo.installment_start_date || (payInfo as any).installment_starting_date || prev.installment_start_date || '',
        installment_schedule: (payInfo as any).installment_schedule || prev.installment_schedule || [],
        dues_amount: payInfo.dues_amount ?? prev.dues_amount ?? 0,

        // Step 8: Declaration
        declaration_accepted: Boolean(existingApplication.declaration_accepted),
      }));

      // Initialize documents if attached to existing application
      if (existingApplication.documents && Array.isArray(existingApplication.documents)) {
        setUploadedDocs((prev) => {
          const next = { ...prev };
          existingApplication.documents.forEach((d: any) => {
            const typeKey = d.document_type || d.doc_type;
            if (typeKey) {
              const rawUrl =
                d.download_url ||
                d.file_path ||
                d.file_url ||
                (d.file_key ? `/api/v1/uploads/${d.file_key}` : '');
              next[typeKey] = {
                id: String(d.id),
                name: d.original_filename || d.file_name || 'Uploaded document',
                url: resolveDocUrl(rawUrl) || prev[typeKey]?.url || '',
                mimeType:
                  d.mime_type ||
                  prev[typeKey]?.mimeType ||
                  (rawUrl.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
                size: d.file_size || prev[typeKey]?.size,
              };
            }
          });
          return next;
        });
      }
    }
  }, [existingApplication]);

  // Sync currentBusiness if prop changes
  useEffect(() => {
    if (business && business.id !== currentBusiness.id) {
      setCurrentBusiness(business);
    }
  }, [business]);

  // Load available divisions if not passed via props
  useEffect(() => {
    if (!availableBusinesses || availableBusinesses.length === 0) {
      api.businesses
        .list()
        .then((data) => {
          const list = Array.isArray(data) ? data : ((data as any)?.items || (data as any)?.data || []);
          if (list.length > 0) {
            setBizList(list);
          }
        })
        .catch(() => {
          setBizList([
            { id: '1', code: 'SKH', name: 'Sunset Kuakata Hotel & Resort', slug: 'sunset-kuakata', description: 'Luxury seaside hospitality suites & beachfront ownership at Kuakata Beach.', logo_url: null, is_active: true },
            { id: '5', code: 'DECK', name: "The Deck – Cox's Bazar", slug: 'the-deck-coxs-bazar', description: "5-Star Standard Luxury Hotel and Resort at Inani Beach, Cox's Bazar with Saf-Kabala deed ownership.", logo_url: null, is_active: true },
            { id: '2', code: 'DFI', name: 'Dhaka Fantasy Island', slug: 'dhaka-fantasy-island', description: 'Premier amusement theme park & family entertainment resort in Dhaka.', logo_url: null, is_active: true },
            { id: '3', code: 'SCH', name: 'Suncare Hospital & Diagnostic Centre', slug: 'sun-care-hospital', description: 'State-of-the-art multi-specialty healthcare, pathology, and diagnostic services.', logo_url: null, is_active: true },
            { id: '4', code: 'SPC', name: 'Super Combo', slug: 'super-combo', description: 'Integrated multi-division commercial privileges and shared ownership bundle.', logo_url: null, is_active: true },
          ]);
        });
    } else {
      setBizList(availableBusinesses);
    }
  }, [availableBusinesses]);

  // Fetch package pricing and terms for this business
  useEffect(() => {
    async function loadConfig() {
      try {
        const [pkgData, termsData] = await Promise.all([
          api.businesses.getPackages(currentBusiness.id).catch(() => []),
          api.businesses.getTerms(currentBusiness.id).catch(() => null),
        ]);
        if (pkgData && pkgData.length > 0) {
          setPackages(pkgData);
        }
        if (termsData) {
          setTerms(termsData);
        }
      } catch (e) {
        console.error('Failed to load business packages or terms', e);
      }
    }
    loadConfig();
  }, [currentBusiness.id, existingApplication]);

  // Keep a tab-local checkpoint on reload, separate from an explicit server draft.
  const checkpointKey = user && `ownership:reload:${user.id}:${business.id}:${existingApplication?.id || ''}:${incomingLead?.id || ''}`;
  // A lead is not saved on the server until it is activated, so its draft lives on this device.
  const leadDraftKey = user && incomingLead && !existingApplication
    ? `ownership:lead-draft:${user.id}:${incomingLead.id}:${business.id}`
    : null;
  useEffect(() => {
    if (!checkpointKey) return;
    try {
      const raw = sessionStorage.getItem(checkpointKey);
      sessionStorage.removeItem(checkpointKey);
      const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      let saved = raw && navigation?.type === 'reload' ? JSON.parse(raw) : null;
      if (!saved && leadDraftKey) {
        const draft = localStorage.getItem(leadDraftKey);
        const parsed = draft ? JSON.parse(draft) : null;
        if (parsed && Date.now() - Number(parsed.savedAt || 0) < LEAD_DRAFT_MAX_AGE_MS) {
          saved = parsed;
          setStatusMessage({
            type: 'success',
            text: `Draft restored (saved ${new Date(parsed.savedAt).toLocaleString('en-GB')}). Documents must be attached again.`,
          });
        } else if (parsed) {
          localStorage.removeItem(leadDraftKey);
        }
      }
      if (!saved || !saved.formData || !Array.isArray(saved.visitedSteps)) return;
      setFormData(saved.formData);
      setCurrentStep(normalizePhase1Step(saved.currentStep));
      setVisitedSteps(new Set(saved.visitedSteps));
      setApplicationId(saved.applicationId);
      setReferenceNumber(saved.referenceNumber);
      setDiscountPercent(saved.discountPercent);
      setBookingPerEmiInput(saved.bookingPerEmiInput);
      setIsBookingPerEmiCustom(saved.isBookingPerEmiCustom);
      setBookingScheduleError(saved.bookingScheduleError);
      setBookingAmountsLocked(Boolean(saved.bookingAmountsLocked));
      setInstallmentPerEmiInput(saved.installmentPerEmiInput ?? '');
      setIsInstallmentPerEmiCustom(Boolean(saved.isInstallmentPerEmiCustom));
      setInstallmentScheduleError(saved.installmentScheduleError ?? null);
      setInstallmentAmountsLocked(Boolean(saved.installmentAmountsLocked));
    } catch { /* Storage may be unavailable in private browsing. */ }
  }, [checkpointKey, leadDraftKey]);

  useEffect(() => {
    if (!checkpointKey || currentStep === 9) return;
    const checkpoint = () => {
      try {
        const snapshot = JSON.stringify({ formData, currentStep,
          visitedSteps: [...visitedSteps], applicationId, referenceNumber, discountPercent,
          bookingPerEmiInput, isBookingPerEmiCustom, bookingScheduleError, bookingAmountsLocked,
          installmentPerEmiInput, isInstallmentPerEmiCustom, installmentScheduleError, installmentAmountsLocked,
          savedAt: Date.now() });
        sessionStorage.setItem(checkpointKey, snapshot);
        if (leadDraftKey && !applicationId) localStorage.setItem(leadDraftKey, snapshot);
      } catch { /* The project URL still survives a refresh. */ }
    };
    leadDraftSaver.current = leadDraftKey && !applicationId ? checkpoint : null;
    window.addEventListener('pagehide', checkpoint);
    return () => window.removeEventListener('pagehide', checkpoint);
  }, [checkpointKey, leadDraftKey, formData, currentStep, visitedSteps, applicationId, referenceNumber,
    discountPercent, bookingPerEmiInput, isBookingPerEmiCustom, bookingScheduleError, bookingAmountsLocked,
    installmentPerEmiInput, isInstallmentPerEmiCustom, installmentScheduleError, installmentAmountsLocked]);

  // Handler to switch division from any step/page of the form
  const handleSwitchDivision = async (newBiz: Business, preserveInfo: boolean = true) => {
    if (newBiz.id === currentBusiness.id) {
      setIsChangeBizModalOpen(false);
      setPendingBusiness(null);
      return;
    }

    setIsSwitchingBiz(true);
    try {
      const [pkgData, termsData] = await Promise.all([
        api.businesses.getPackages(newBiz.id).catch(() => []),
        api.businesses.getTerms(newBiz.id).catch(() => null),
      ]);

      const validPackages = Array.isArray(pkgData) ? pkgData : [];
      setPackages(validPackages);
      setTerms(termsData || null);

      const firstPkg = validPackages[0];
      const newPricePerUnit = firstPkg ? firstPkg.base_price : 500000;
      const newPkgType = firstPkg ? firstPkg.package_type : 'Standard';

      if (preserveInfo) {
        // Keep all entered personal information, addresses, occupation, nominees, bank details
        const qty = formData.number_of_ownership || 1;
        const discount = formData.discount_amount || 0;
        const total = Math.max(0, qty * newPricePerUnit - discount);
        const words = numberToWords(total);
        const dues = Math.max(
          0,
          total - Math.max(formData.token_money || 0, formData.booking_money || 0)
        );

        const bookingCount = Math.max(1, Number(formData.booking_installment_count) || 1);
        const remainingBooking = Math.max(0, formData.booking_money - formData.token_money);
        const rebuiltBooking = buildBookingScheduleRows(
          remainingBooking,
          bookingCount,
          formData.booking_date,
          isBookingPerEmiCustom ? parseFloat(bookingPerEmiInput) || undefined : undefined
        );
        const previousBookingRows = Array.isArray(formData.booking_schedule)
          ? formData.booking_schedule
          : [];
        const nextBookingRows = (
          rebuiltBooking.error
            ? buildBookingScheduleRows(remainingBooking, bookingCount, formData.booking_date).rows
            : rebuiltBooking.rows
        ).map((row, idx) => ({
          ...row,
          date: previousBookingRows[idx]?.date || row.date,
        }));

        const instCount = Math.max(0, Number(formData.number_of_installments) || 0);
        const interval =
          formData.installment_type === 'quarterly' ? 3 :
          formData.installment_type === 'half_yearly' ? 6 :
          formData.installment_type === 'yearly' ? 12 : 1;
        const rebuiltInstallments = instCount > 0
          ? buildBookingScheduleRows(
              dues,
              instCount,
              formData.installment_start_date,
              isInstallmentPerEmiCustom ? parseFloat(installmentPerEmiInput) || undefined : undefined,
              interval
            )
          : { rows: [] as BookingScheduleRow[], error: null };
        const previousInstallmentRows = Array.isArray(formData.installment_schedule)
          ? formData.installment_schedule
          : [];
        const nextInstallmentRows = (
          rebuiltInstallments.error
            ? buildBookingScheduleRows(dues, instCount, formData.installment_start_date, undefined, interval).rows
            : rebuiltInstallments.rows
        ).map((row, idx) => ({
          ...row,
          date: previousInstallmentRows[idx]?.date || row.date,
        }));

        setFormData((prev) => ({
          ...prev,
          package_type: newPkgType,
          price_per_ownership: newPricePerUnit,
          total_price: total,
          amount_in_words: words,
          dues_amount: dues,
          booking_installment_count: bookingCount,
          booking_installment_amount: nextBookingRows[0]?.amount || 0,
          booking_schedule: nextBookingRows,
          installment_amount: nextInstallmentRows[0]?.amount || 0,
          installment_schedule: nextInstallmentRows,
          declaration_accepted: false,
        }));
        setBookingPerEmiInput(
          nextBookingRows[0]?.amount ? String(nextBookingRows[0].amount) : ''
        );
        setInstallmentPerEmiInput(
          nextInstallmentRows[0]?.amount ? String(nextInstallmentRows[0].amount) : ''
        );
      } else {
        // Full reset to fresh blank form
        setBookingPerEmiInput('');
        setBookingScheduleError(null);
        setIsBookingPerEmiCustom(false);
        setBookingAmountsLocked(false);
        setInstallmentPerEmiInput('');
        setInstallmentScheduleError(null);
        setIsInstallmentPerEmiCustom(false);
        setInstallmentAmountsLocked(false);
        setFormData({
          division_name: '',
          division_name_custom: '',
          ownership_id: '',
          application_date: new Date().toISOString().split('T')[0],
          full_name_en: '',
          full_name_bn: '',
          father_name: '',
          mother_name: '',
          spouse_name: '',
          present_address: '',
          permanent_address: '',
          mobile_number: '',
          phone_number: '',
          date_of_birth: '',
          nationality: 'Bangladeshi',
          religion: '',
          nid_or_passport: '',
          tin_number: '',
          personal_email: '',
          company_name: '',
          office_address: '',
          designation: '',
          office_phone: '',
          nominees: [
            {
              nominee_order: 1,
              full_name: '',
              relation: '',
              father_or_husband_name: '',
              nid_or_passport: '',
              cell_number: '',
              date_of_birth: '',
            },
          ],
          account_name: '',
          account_number: '',
          bank_name: '',
          branch_name: '',
          package_type: '',
          number_of_ownership: 1,
          price_per_ownership: 0,
          discount_amount: 0,
          total_price: 0,
          amount_in_words: '',
          token_money: 0,
          booking_money: 0,
          booking_date: '',
          booking_installment_count: 1,
          booking_installment_amount: 0,
          booking_schedule: [],
          installment_type: '',
          number_of_installments: 0,
          installment_amount: 0,
          installment_start_date: '',
          installment_schedule: [],
          dues_amount: 0,
          declaration_accepted: false,
        });
      }

      setCurrentBusiness(newBiz);
      if (onBusinessChange) {
        onBusinessChange(newBiz);
      }

      if (applicationId) {
        api.applications
          .updateDraft(applicationId, {
            business_id: Number(newBiz.id),
          } as any)
          .catch((err) => console.warn('Could not update backend business_id immediately', err));
      }

      // Return to Step 1 (Start No. 1 Step) as requested
      setCurrentStep(1);
      setVisitedSteps(new Set([1]));
      setErrors({});
      setStatusMessage({
        type: 'success',
        text: `Division switched to ${newBiz.name}. ${
          preserveInfo
            ? 'Applicant personal information has been preserved! Please review starting from Step 1.'
            : 'Form reset to Step 1 for the new division.'
        }`,
      });
      setIsChangeBizModalOpen(false);
      setPendingBusiness(null);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err.message || 'Failed to switch division packages.',
      });
    } finally {
      setIsSwitchingBiz(false);
    }
  };

  // Recalculate Total Price and Words whenever package/qty/discount changes
  const updatePricing = (
    pkgType: string,
    qty: number,
    discount: number,
    pricePerUnit: number,
    suggestedBookingMoney?: number
  ) => {
    const total = Math.max(0, qty * pricePerUnit - discount);
    const words = numberToWords(total);
    const booking = suggestedBookingMoney !== undefined ? suggestedBookingMoney : formData.booking_money;
    const token = formData.token_money || 0;
    const effectiveBooking = Math.max(booking, token);
    const dues = Math.max(0, total - effectiveBooking);
    const bookingCount = Math.max(1, Number(formData.booking_installment_count) || 1);
    const remainingBooking = Math.max(0, booking - token);
    const bookingEmi = bookingCount > 1 ? Math.round(remainingBooking / bookingCount) : remainingBooking;

    const rebuiltBooking = buildBookingScheduleRows(
      remainingBooking,
      bookingCount,
      formData.booking_date,
      isBookingPerEmiCustom ? parseFloat(bookingPerEmiInput) || undefined : undefined
    );
    const builtBookingRows = rebuiltBooking.error
      ? buildBookingScheduleRows(remainingBooking, bookingCount, formData.booking_date).rows
      : rebuiltBooking.rows;
    const previousBookingRows = Array.isArray(formData.booking_schedule)
      ? formData.booking_schedule
      : [];
    const bookingSchedule = builtBookingRows.map((row, idx) => ({
      ...row,
      date: previousBookingRows[idx]?.date || row.date,
    }));

    const instCount = Math.max(0, Number(formData.number_of_installments) || 0);
    const interval =
      formData.installment_type === 'quarterly' ? 3 :
      formData.installment_type === 'half_yearly' ? 6 :
      formData.installment_type === 'yearly' ? 12 : 1;
    const rebuiltInstallments = instCount > 0
      ? buildBookingScheduleRows(
          dues,
          instCount,
          formData.installment_start_date,
          isInstallmentPerEmiCustom ? parseFloat(installmentPerEmiInput) || undefined : undefined,
          interval
        )
      : { rows: [] as BookingScheduleRow[], error: null };
    const builtInstallmentRows = rebuiltInstallments.error
      ? buildBookingScheduleRows(dues, instCount, formData.installment_start_date, undefined, interval).rows
      : rebuiltInstallments.rows;
    const previousInstallmentRows = Array.isArray(formData.installment_schedule)
      ? formData.installment_schedule
      : [];
    const installmentSchedule = builtInstallmentRows.map((row, idx) => ({
      ...row,
      date: previousInstallmentRows[idx]?.date || row.date,
    }));

    const gross = qty * pricePerUnit;
    const pct = gross > 0 && discount > 0 ? Number(((discount / gross) * 100).toFixed(2)) : 0;
    setDiscountPercent(pct > 0 ? String(pct) : '');

    setFormData((prev) => ({
      ...prev,
      package_type: pkgType,
      number_of_ownership: qty,
      price_per_ownership: pricePerUnit,
      discount_amount: discount,
      booking_money: booking,
      booking_installment_count: bookingCount,
      booking_installment_amount: bookingSchedule[0]?.amount || bookingEmi,
      booking_schedule: bookingSchedule,
      total_price: total,
      amount_in_words: words,
      dues_amount: dues,
      installment_amount: installmentSchedule[0]?.amount || 0,
      installment_schedule: installmentSchedule,
    }));
    setBookingPerEmiInput(
      bookingSchedule[0]?.amount ? String(bookingSchedule[0].amount) : ''
    );
    setInstallmentPerEmiInput(
      installmentSchedule[0]?.amount ? String(installmentSchedule[0].amount) : ''
    );
  };

  // Step names (full catalogue; Phase 1 renders only PHASE1_STEP_ORDER)
  const steps = [
    { number: 1, title: 'Applicant Info', icon: Icons.User },
    { number: 2, title: 'Profession', icon: Icons.Briefcase },
    { number: 3, title: 'Nominees', icon: Icons.Users },
    { number: 4, title: 'Bank Details (Optional)', icon: Icons.CreditCard },
    { number: 5, title: 'Ownership & Price', icon: Icons.Building },
    { number: 6, title: 'Payment Plan', icon: Icons.Clock },
    { number: 7, title: 'Documents', icon: Icons.Upload },
    { number: 8, title: 'Review & Terms', icon: Icons.FileText },
    { number: 9, title: 'Confirmation', icon: Icons.CheckCircle },
  ];

  const phase1Steps = steps.filter((s) => PHASE1_STEP_ORDER.includes(s.number));
  const currentPhase1Index = phase1Steps.findIndex((s) => s.number === currentStep);
  const currentStepTitle =
    steps.find((s) => s.number === currentStep)?.title || `Step ${currentStep}`;

  // Check if a specific step has all required information filled
  const isStepComplete = (stepNum: number): boolean => {
    if (stepNum === 1) {
      return Boolean(
        formData.division_name?.trim() &&
        (formData.division_name !== 'Others' || formData.division_name_custom?.trim()) &&
        formData.full_name_en?.trim() &&
        formData.full_name_bn?.trim() &&
        formData.father_name?.trim() &&
        formData.mother_name?.trim() &&
        formData.mobile_number?.trim() &&
        formData.date_of_birth &&
        formData.religion?.trim() &&
        formData.present_address?.trim() &&
        formData.permanent_address?.trim()
      );
    }
    if (stepNum === 2) {
      return Boolean(formData.designation?.trim());
    }
    if (stepNum === 3) {
      const nom1 = formData.nominees?.[0];
      return Boolean(
        nom1 &&
        nom1.full_name?.trim() &&
        nom1.relation?.trim() &&
        nom1.cell_number?.trim() &&
        nom1.nid_or_passport?.trim()
      );
    }
    if (stepNum === 4) {
      // Bank details are optional in Phase 1, so this step never blocks progress.
      return true;
    }
    if (stepNum === 5) {
      return Boolean(
        formData.package_type &&
        formData.package_type.trim() !== '' &&
        Number(formData.total_price) > 0
      );
    }
    if (stepNum === 6) {
      return Boolean(
        formData.installment_type &&
        formData.installment_type.trim() !== '' &&
        formData.booking_date &&
        formData.booking_date.trim() !== '' &&
        Number(formData.number_of_installments) > 0
      );
    }
    if (stepNum === 7) {
      // Must have uploaded at least one document
      return Boolean(Object.keys(uploadedDocs).length > 0);
    }
    if (stepNum === 8) {
      return Boolean(formData.declaration_accepted);
    }
    if (stepNum === 9) {
      // Confirmation is only complete if application was actually submitted
      return Boolean(
        (currentStep === 9 && referenceNumber) ||
        (existingApplication && existingApplication.status !== 'draft')
      );
    }
    return false;
  };

  // Validation
  const validateStep = (step: number): boolean => {
    const errs: Record<string, string> = {};

    if (step === 1) {
      if (!formData.division_name?.trim()) {
        errs.division_name = 'Division Name / Form Type is required';
      } else if (formData.division_name === 'Others' && !formData.division_name_custom?.trim()) {
        errs.division_name = 'Please specify the custom Division / Form Type';
      }
      if (!formData.full_name_en.trim()) errs.full_name_en = 'Full name (English) is required';
      if (!formData.full_name_bn.trim()) errs.full_name_bn = 'Full name (Bangla) is required';
      if (!formData.father_name.trim()) errs.father_name = "Father's name is required";
      if (!formData.mother_name.trim()) errs.mother_name = "Mother's name is required";
      if (!formData.mobile_number.trim()) errs.mobile_number = 'Mobile number is required';
      if (!formData.date_of_birth) errs.date_of_birth = 'Date of birth is required';
      if (!formData.religion.trim()) errs.religion = 'Religion is required';
      if (!formData.present_address.trim()) errs.present_address = 'Present address is required';
      if (!formData.permanent_address.trim()) errs.permanent_address = 'Permanent address is required';
    } else if (step === 2) {
      if (!formData.designation?.trim()) errs.designation = 'Designation is required';
    } else if (step === 3) {
      const nom1 = formData.nominees[0];
      if (!nom1 || !nom1.full_name.trim()) errs.nominee_1_name = "Primary nominee's name is required";
      if (!nom1 || !nom1.relation.trim()) errs.nominee_1_relation = 'Relation is required';
      if (!nom1 || !nom1.cell_number.trim()) errs.nominee_1_phone = 'Cell number is required';
      if (!nom1 || !nom1.nid_or_passport.trim()) errs.nominee_1_nid = 'NID/Passport is required';
    } else if (step === 4) {
      // Bank details are optional in Phase 1; no blocking validation.
    } else if (step === 5) {
      if (!formData.package_type || !formData.package_type.trim() || formData.total_price <= 0) {
        errs.package_type = 'Please select an ownership package.';
      }
    } else if (step === 6) {
      if (!formData.installment_type || !formData.installment_type.trim()) {
        errs.installment_type = 'Please select an installment frequency.';
      }
      if (!formData.booking_date) {
        errs.booking_date = 'Booking money date is required.';
      }
      if (!formData.number_of_installments || formData.number_of_installments <= 0) {
        errs.number_of_installments = 'Number of installments must be at least 1.';
      }
    } else if (step === 7) {
      if (Object.keys(uploadedDocs).length === 0) {
        errs.documents = 'Please upload at least one required document.';
      }
    } else if (step === 8) {
      if (!formData.declaration_accepted) {
        errs.declaration = 'You must accept the terms and conditions and declaration to submit.';
      }
    }

    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  // Remaining rest due after booking money/token, derived the same way as the
  // payment step so older drafts with a stale dues_amount stay correct.
  const getComputedDues = (): number =>
    Math.max(
      0,
      (Number(formData.total_price) || 0) -
        Math.max(Number(formData.token_money) || 0, Number(formData.booking_money) || 0)
    );

  const getInstallmentInterval = (): number =>
    formData.installment_type === 'quarterly' ? 3 :
    formData.installment_type === 'half_yearly' ? 6 :
    formData.installment_type === 'yearly' ? 12 : 1;

  // Returns a booking schedule that always totals the remaining booking due,
  // including the separate Rest Due row.
  const getNormalizedBookingSchedule = (): BookingScheduleRow[] => {
    const count = Math.max(1, Number(formData.booking_installment_count) || 1);
    const remaining = Math.max(
      0,
      Number(formData.booking_money) - Number(formData.token_money)
    );
    const existingAll = Array.isArray(formData.booking_schedule)
      ? formData.booking_schedule
      : [];
    const existingInstallments = existingAll.filter(
      (row) => row.row_type !== 'rest_due'
    );
    const existingRest = findRestDueRow(existingAll);
    const restDate =
      existingRest?.date ||
      defaultRestDueDate(formData.booking_date, count, 1);

    if (count === 1) {
      return addRestDueRow(
        [
          {
            installment_no: 1,
            date: formData.booking_date || '',
            amount: remaining,
            row_type: 'installment',
          },
        ],
        0,
        restDate
      );
    }

    const existingTotal = sumInstallmentRows(existingAll);
    if (existingInstallments.length === count && existingTotal <= remaining) {
      const normalized = existingInstallments
        .slice()
        .sort((a, b) => a.installment_no - b.installment_no)
        .map((row, idx) => ({
          ...row,
          installment_no: idx + 1,
          row_type: 'installment' as ScheduleRowType,
        }));
      return addRestDueRow(normalized, remaining - existingTotal, restDate);
    }

    const perEmi =
      parseFloat(bookingPerEmiInput) || existingInstallments[0]?.amount || undefined;
    const built = buildBookingScheduleRows(
      remaining,
      count,
      formData.booking_date,
      perEmi
    );
    if (built.error) {
      const fallback = buildBookingScheduleRows(
        remaining,
        count,
        formData.booking_date
      );
      return addRestDueRow(fallback.rows, 0, restDate);
    }
    return addRestDueRow(built.rows, built.restDue, restDate);
  };

  // Returns the regular installment schedule with the Rest Due row included.
  const getNormalizedInstallmentSchedule = (): BookingScheduleRow[] => {
    const count = Math.max(0, Number(formData.number_of_installments) || 0);
    if (count <= 0) return [];

    const totalDue = getComputedDues();
    const interval = getInstallmentInterval();
    const existingAll = Array.isArray(formData.installment_schedule)
      ? formData.installment_schedule
      : [];
    const existingInstallments = existingAll.filter(
      (row) => row.row_type !== 'rest_due'
    );
    const existingRest = findRestDueRow(existingAll);
    const restDate =
      existingRest?.date ||
      defaultRestDueDate(formData.installment_start_date, count, interval);

    const existingTotal = sumInstallmentRows(existingAll);
    if (existingInstallments.length === count && existingTotal <= totalDue) {
      const normalized = existingInstallments
        .slice()
        .sort((a, b) => a.installment_no - b.installment_no)
        .map((row, idx) => ({
          ...row,
          installment_no: idx + 1,
          row_type: 'installment' as ScheduleRowType,
        }));
      return addRestDueRow(normalized, totalDue - existingTotal, restDate);
    }

    const perEmi =
      parseFloat(installmentPerEmiInput) ||
      existingInstallments[0]?.amount ||
      undefined;
    const built = buildBookingScheduleRows(
      totalDue,
      count,
      formData.installment_start_date,
      perEmi,
      interval
    );
    if (built.error) {
      const fallback = buildBookingScheduleRows(
        totalDue,
        count,
        formData.installment_start_date,
        undefined,
        interval
      );
      return addRestDueRow(fallback.rows, 0, restDate);
    }
    return addRestDueRow(built.rows, built.restDue, restDate);
  };

  // Comprehensive completeness check across all steps before final submission
  const validateAllBeforeSubmit = (): boolean => {
    const missing: string[] = [];
    const newErrors: Record<string, string> = {};
    let firstMissingStep: number | null = null;

    // Phase 1: Division Name / Form Type
    if (!formData.division_name.trim()) {
      missing.push('Division Name / Form Type');
      newErrors.division_name = 'Division Name / Form Type is required';
      if (!firstMissingStep) firstMissingStep = 1;
    } else if (formData.division_name === 'Others' && !formData.division_name_custom.trim()) {
      missing.push('Custom Division / Form Type');
      newErrors.division_name = 'Please specify the custom Division / Form Type';
      if (!firstMissingStep) firstMissingStep = 1;
    }

    // Step 1: Personal Details (NID/Passport is optional in Phase 1)
    if (!formData.full_name_en.trim()) {
      missing.push('Full Name (English)');
      newErrors.full_name_en = 'Full Name (English) is required';
      if (!firstMissingStep) firstMissingStep = 1;
    }
    if (!formData.full_name_bn.trim()) {
      missing.push('Full Name (Bangla)');
      newErrors.full_name_bn = 'Full Name (Bangla) is required';
      if (!firstMissingStep) firstMissingStep = 1;
    }
    if (!formData.father_name.trim()) {
      missing.push("Father's Name");
      newErrors.father_name = "Father's Name is required";
      if (!firstMissingStep) firstMissingStep = 1;
    }
    if (!formData.mother_name.trim()) {
      missing.push("Mother's Name");
      newErrors.mother_name = "Mother's Name is required";
      if (!firstMissingStep) firstMissingStep = 1;
    }
    if (!formData.mobile_number.trim()) {
      missing.push('Mobile Number');
      newErrors.mobile_number = 'Mobile Number is required';
      if (!firstMissingStep) firstMissingStep = 1;
    }
    if (!formData.date_of_birth) {
      missing.push('Date of Birth');
      newErrors.date_of_birth = 'Date of Birth is required';
      if (!firstMissingStep) firstMissingStep = 1;
    }
    if (!formData.nationality.trim()) {
      missing.push('Nationality');
      newErrors.nationality = 'Nationality is required';
      if (!firstMissingStep) firstMissingStep = 1;
    }
    if (!formData.religion.trim()) {
      missing.push('Religion');
      newErrors.religion = 'Religion is required';
      if (!firstMissingStep) firstMissingStep = 1;
    }
    if (!formData.present_address.trim()) {
      missing.push('Present Address');
      newErrors.present_address = 'Present Address is required';
      if (!firstMissingStep) firstMissingStep = 1;
    }
    if (!formData.permanent_address.trim()) {
      missing.push('Permanent Address');
      newErrors.permanent_address = 'Permanent Address is required';
      if (!firstMissingStep) firstMissingStep = 1;
    }

    // Steps 2 (Profession) and 3 (Nominees) moved to Phase 2; Step 4 (Bank)
    // remains optional in Phase 1. None of them block Phase 1 submission.

    // Step 5: Ownership
    if (!formData.package_type || !formData.package_type.trim() || formData.total_price <= 0) {
      missing.push('Ownership Package');
      if (!firstMissingStep) firstMissingStep = 5;
    }

    // Step 6: Payment Plan
    if (!formData.installment_type || !formData.installment_type.trim() || !formData.booking_date || formData.number_of_installments <= 0) {
      missing.push('Payment Plan & Installments');
      if (!firstMissingStep) firstMissingStep = 6;
    }

    // Booking EMI schedule must add up to the remaining booking due.
    const bookingScheduleCount = Math.max(
      1,
      Number(formData.booking_installment_count) || 1
    );
    const normalizedBookingRows = getNormalizedBookingSchedule();
    const bookingInstallmentRows = normalizedBookingRows.filter(
      (row) => row.row_type !== 'rest_due'
    );
    if (bookingScheduleCount > 1) {
      const remainingBooking = Math.max(
        0,
        Number(formData.booking_money) - Number(formData.token_money)
      );
      const scheduleTotal = normalizedBookingRows.reduce(
        (sum, row) => sum + (Number(row.amount) || 0),
        0
      );
      if (
        bookingInstallmentRows.length !== bookingScheduleCount ||
        Math.round(scheduleTotal) !== Math.round(remainingBooking)
      ) {
        missing.push('Booking EMI schedule total');
        newErrors.booking_schedule =
          'Booking installments plus Rest Due must add up to the remaining booking due.';
        if (!firstMissingStep) firstMissingStep = 6;
      }
    }

    // Regular installments plus the Rest Due row must add up to the due.
    const regularInstallmentCount = Math.max(
      0,
      Number(formData.number_of_installments) || 0
    );
    if (regularInstallmentCount > 0) {
      const normalizedInstallmentRows = getNormalizedInstallmentSchedule();
      const regularInstallments = normalizedInstallmentRows.filter(
        (row) => row.row_type !== 'rest_due'
      );
      const regularTotal = normalizedInstallmentRows.reduce(
        (sum, row) => sum + (Number(row.amount) || 0),
        0
      );
      const restDue = getComputedDues();
      if (regularInstallments.length !== regularInstallmentCount) {
        missing.push('Regular installment schedule rows');
        newErrors.installment_schedule =
          'The number of installment rows must match the installment count.';
        if (!firstMissingStep) firstMissingStep = 6;
      } else if (Math.round(regularTotal) !== Math.round(restDue)) {
        missing.push('Regular installment schedule total');
        newErrors.installment_schedule =
          'Regular installments plus Rest Due must add up to the remaining due.';
        if (!firstMissingStep) firstMissingStep = 6;
      }
    }

    // Step 7 (Documents) is optional in Phase 1 and completed in Phase 2.

    // Step 8: Declaration
    if (!formData.declaration_accepted) {
      missing.push('Terms & Declaration acceptance');
      newErrors.declaration = 'You must accept the terms declaration before submission.';
      if (!firstMissingStep) firstMissingStep = 8;
    }

    setErrors(newErrors);

    if (missing.length > 0) {
      setStatusMessage({
        type: 'error',
        text: `Cannot submit Phase 1. Missing required fields: ${missing.join(', ')}. NID/Passport, Nominees, Profession/Occupation and Documents can be completed in Phase 2 at the Deed of Agreement. Bank Details are optional.`,
      });
      if (firstMissingStep) {
        setCurrentStep(firstMissingStep);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return false;
    }
    return true;
  };

  // Save draft to backend
  const handleSaveDraft = async (silent = false) => {
    // When filling from an unactivated lead, do NOT create customer account or draft prematurely
    if (incomingLead && !applicationId) {
      leadDraftSaver.current?.();
      if (!silent) {
        setStatusMessage({
          type: 'success',
          text: 'Draft saved on this device (documents are not kept). Customer account & application will be created when you press Activate & Create Credential.',
        });
      }
      return null;
    }
    setIsSavingDraft(true);
    if (!silent) setStatusMessage(null);
    try {
      const cleanDate = (val?: string | null) => (val && val.trim() ? val.trim() : null);

      const payload = {
        business_id: Number(currentBusiness?.id) || 1,
        current_step: currentStep,
        division_name: formData.division_name || null,
        division_name_custom:
          formData.division_name === 'Others' ? formData.division_name_custom || null : null,
        applicant_info: {
          ownership_id: formData.ownership_id || null,
          application_date: formData.application_date || null,
          full_name_en: formData.full_name_en || null,
          full_name_bn: formData.full_name_bn || null,
          father_name: formData.father_name || null,
          mother_name: formData.mother_name || null,
          spouse_name: formData.spouse_name || null,
          present_address: formData.present_address || null,
          permanent_address: formData.permanent_address || null,
          mobile_number: formData.mobile_number || null,
          phone_number: formData.phone_number || null,
          date_of_birth: cleanDate(formData.date_of_birth),
          nationality: formData.nationality || 'Bangladeshi',
          religion: formData.religion || null,
          nid_or_passport: formData.nid_or_passport || null,
          nid_number: formData.nid_or_passport || null,
          tin_number: formData.tin_number || null,
          personal_email: formData.personal_email || null,
          company_name: formData.company_name || null,
          office_address: formData.office_address || null,
          designation: formData.designation || null,
          cell_number: formData.mobile_number || null,
          office_phone: formData.office_phone || null,
        },
        nominees: (formData.nominees || []).map((nom: any, idx: number) => ({
          nominee_number: idx + 1,
          nominee_order: idx + 1,
          name: nom.full_name || nom.name || '',
          full_name: nom.full_name || nom.name || '',
          relationship: nom.relation || nom.relationship || '',
          relation: nom.relation || nom.relationship || '',
          father_or_husband_name: nom.father_or_husband_name || '',
          nid_or_passport: nom.nid_or_passport || '',
          cell_number: nom.cell_number || '',
          date_of_birth: cleanDate(nom.date_of_birth),
        })),
        bank_detail: {
          account_name: formData.account_name || null,
          account_number: formData.account_number || null,
          bank_name: formData.bank_name || null,
          branch: formData.branch_name || null,
          branch_name: formData.branch_name || null,
        },
        ownership_detail: {
          package: formData.package_type || null,
          package_type: formData.package_type || null,
          number_of_ownership: Number(formData.number_of_ownership) || 1,
          price_per_ownership: Number(formData.price_per_ownership) || 0,
          discount: Number(formData.discount_amount) || 0,
          discount_amount: Number(formData.discount_amount) || 0,
          total_price: Number(formData.total_price) || 0,
          amount_in_words: formData.amount_in_words || null,
        },
        payment_detail: {
          token_money: Number(formData.token_money) || 0,
          booking_money: Number(formData.booking_money) || 0,
          booking_date: cleanDate(formData.booking_date),
          booking_money_date: cleanDate(formData.booking_date),
          booking_installment_count: Number(formData.booking_installment_count) || 1,
          booking_installment_amount: Number(formData.booking_installment_amount) || 0,
          booking_schedule: getNormalizedBookingSchedule(),
          installment_type: formData.installment_type || null,
          number_of_installments: Number(formData.number_of_installments) || 0,
          installment_amount: Number(formData.installment_amount) || 0,
          installment_start_date: cleanDate(formData.installment_start_date),
          installment_starting_date: cleanDate(formData.installment_start_date),
          installment_schedule: getNormalizedInstallmentSchedule(),
          dues_amount: getComputedDues(),
        },
        declaration_accepted: Boolean(formData.declaration_accepted),
      };

      let result: Application;
      if (applicationId) {
        result = await api.applications.updateDraft(applicationId, payload as any);
      } else {
        result = await api.applications.createDraft(payload as any);
        if (result && result.id) {
          setApplicationId(String(result.id));
        }
      }
      const refNum = result?.reference_number || (result as any)?.application_number || '';
      if (refNum) {
        setReferenceNumber(refNum);
      }
      if (!silent) {
        setStatusMessage({ type: 'success', text: `Draft saved successfully (Ref: ${refNum || result?.id || 'Saved'})` });
      }
      return result;
    } catch (err: any) {
      if (!silent) {
        setStatusMessage({ type: 'error', text: err.message || 'Failed to save draft' });
      }
      return null;
    } finally {
      setIsSavingDraft(false);
    }
  };

  const handleNext = async () => {
    // Clear errors when navigating so next step is unblocked
    setErrors({});
    setStatusMessage(null);

    // Auto-save draft in the background silently
    handleSaveDraft(true).catch(() => {});

    // Phase 1 navigation skips Profession (2), Nominees (3) and Documents (7)
    const nextStep = getPhase1NextStep(currentStep);
    setVisitedSteps((prev) => {
      const next = new Set(prev);
      next.add(currentStep);
      next.add(nextStep);
      return next;
    });

    setCurrentStep(nextStep);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handlePrev = () => {
    setErrors({});
    setStatusMessage(null);
    setCurrentStep((prev) => getPhase1PrevStep(prev));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const goToStep = (stepNumber: number) => {
    if (!PHASE1_STEP_ORDER.includes(stepNumber)) return;
    setErrors({});
    setStatusMessage(null);
    handleSaveDraft(true).catch(() => {});

    // Mark the Phase 1 steps up to the target step as visited
    setVisitedSteps((prev) => {
      const next = new Set(prev);
      const targetIdx = PHASE1_STEP_ORDER.indexOf(stepNumber);
      PHASE1_STEP_ORDER.slice(0, targetIdx + 1).forEach((s) => next.add(s));
      return next;
    });

    setCurrentStep(stepNumber);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Submit Application
  const handleSubmit = async () => {
    if (!validateAllBeforeSubmit()) return;

    // Lead Activation + Submission flow (creates customer account, credentials & application together)
    if (incomingLead && !applicationId) {
      setIsSubmitting(true);
      setStatusMessage(null);
      try {
        const cleanDate = (val?: string | null) => (val && val.trim() ? val.trim() : null);
        const res = await api.leads.activateAndSubmit({
          lead_id: incomingLead.id,
          business_id: Number(currentBusiness?.id) || 1,
          temp_password: leadTempPassword.trim() || 'Sunset@123',
          declaration_accepted: Boolean(formData.declaration_accepted),
          division_name: formData.division_name || null,
          division_name_custom:
            formData.division_name === 'Others' ? formData.division_name_custom || null : null,
          applicant_info: {
            ownership_id: formData.ownership_id || null,
            application_date: formData.application_date || null,
            full_name_en: formData.full_name_en || null,
            full_name_bn: formData.full_name_bn || null,
            father_name: formData.father_name || null,
            mother_name: formData.mother_name || null,
            spouse_name: formData.spouse_name || null,
            present_address: formData.present_address || null,
            permanent_address: formData.permanent_address || null,
            mobile_number: formData.mobile_number || null,
            phone_number: formData.phone_number || null,
            date_of_birth: cleanDate(formData.date_of_birth),
            nationality: formData.nationality || 'Bangladeshi',
            religion: formData.religion || null,
            nid_or_passport: formData.nid_or_passport || null,
            nid_number: formData.nid_or_passport || null,
            tin_number: formData.tin_number || null,
            personal_email: formData.personal_email || null,
            company_name: formData.company_name || null,
            office_address: formData.office_address || null,
            designation: formData.designation || null,
            cell_number: formData.mobile_number || null,
            office_phone: formData.office_phone || null,
          },
          nominees: (formData.nominees || []).map((nom: any, idx: number) => ({
            nominee_number: idx + 1,
            name: nom.name,
            full_name: nom.name,
            relationship: nom.relationship,
            relation: nom.relationship,
            nid_or_passport: nom.nid_or_passport,
            nid_number: nom.nid_or_passport,
            cell_number: nom.cell_number,
            mobile_number: nom.cell_number,
            date_of_birth: cleanDate(nom.date_of_birth),
            father_or_husband_name: nom.father_or_husband_name || null,
          })),
          bank_detail: {
            account_name: formData.account_name || null,
            account_number: formData.account_number || null,
            bank_name: formData.bank_name || null,
            branch: formData.branch_name || null,
            branch_name: formData.branch_name || null,
          },
          ownership_detail: {
            package: formData.package_type || null,
            package_type: formData.package_type || null,
            number_of_ownership: Number(formData.number_of_ownership) || 1,
            price_per_ownership: Number(formData.price_per_ownership) || 0,
            discount: Number(formData.discount_amount) || 0,
            discount_amount: Number(formData.discount_amount) || 0,
            total_price: Number(formData.total_price) || 0,
            amount_in_words: formData.amount_in_words || null,
          },
          payment_detail: {
            token_money: Number(formData.token_money) || 0,
            booking_money: Number(formData.booking_money) || 0,
            booking_date: cleanDate(formData.booking_date),
            booking_money_date: cleanDate(formData.booking_date),
            booking_installment_count: Number(formData.booking_installment_count) || 1,
            booking_installment_amount: Number(formData.booking_installment_amount) || 0,
            booking_schedule: getNormalizedBookingSchedule(),
            installment_type: formData.installment_type || null,
            number_of_installments: Number(formData.number_of_installments) || 0,
            installment_amount: Number(formData.installment_amount) || 0,
            installment_start_date: cleanDate(formData.installment_start_date),
            installment_starting_date: cleanDate(formData.installment_start_date),
            installment_schedule: getNormalizedInstallmentSchedule(),
            dues_amount: getComputedDues(),
          },
        });

        const newAppId = String(res.application_id);
        if (leadDraftKey) {
          try { localStorage.removeItem(leadDraftKey); } catch { /* storage unavailable */ }
        }
        setApplicationId(newAppId);
        setReferenceNumber(res.reference_number);
        setActivatedCreds({
          customerName: res.customer_name,
          phone: res.phone_number,
          tempPassword: res.temp_password,
          referenceNumber: res.reference_number,
        });

        // Upload any documents queued during Step 7
        const pendingEntries = Object.entries(pendingFiles);
        for (const [docType, file] of pendingEntries) {
          try {
            await api.applications.uploadDocument(newAppId, docType, file);
          } catch (uploadErr) {
            console.error(`Failed to upload queued document ${docType}`, uploadErr);
          }
        }

        setCurrentStep(9);
      } catch (err: any) {
        setStatusMessage({ type: 'error', text: err.message || 'Failed to activate lead and submit application' });
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (!applicationId) {
      setStatusMessage({ type: 'error', text: 'Application draft not found. Please click Save Draft first.' });
      return;
    }

    setIsSubmitting(true);
    setStatusMessage(null);
    try {
      // First, ensure all current form state and declaration acceptance are saved to draft
      await handleSaveDraft(true);
      const submitted = await api.applications.submit(
        applicationId,
        Boolean(formData.declaration_accepted)
      );
      const newRef = submitted?.reference_number || (submitted as any)?.application_number || (submitted as any)?.data?.reference_number;
      if (newRef) {
        setReferenceNumber(newRef);
      }
      setCurrentStep(9);
      if (onSuccess) onSuccess(submitted);
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'Failed to submit application' });
    } finally {
      setIsSubmitting(false);
    }
  };

  // File Upload Handler
  const handleFileUpload = async (docType: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Create immediate local object URL for instant visual preview
    const localBlobUrl = URL.createObjectURL(file);
    const mimeType = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');

    // Optimistically update uploadedDocs so applicant immediately sees preview & filename
    setUploadedDocs((prev) => ({
      ...prev,
      [docType]: {
        id: prev[docType]?.id || 'uploading',
        name: file.name,
        url: localBlobUrl,
        mimeType: mimeType,
        size: file.size,
      },
    }));

    // If filling from an unactivated lead, queue file locally until Activate & Create Credential
    if (incomingLead && !applicationId) {
      setPendingFiles((prev) => ({ ...prev, [docType]: file }));
      return;
    }

    // Ensure application exists
    let targetAppId = applicationId;
    if (!targetAppId) {
      const saved = await handleSaveDraft();
      if (!saved) return;
      targetAppId = saved.id;
    }

    setUploadingDocType(docType);
    try {
      const res = await api.applications.uploadDocument(targetAppId!, docType, file);
      const rawUrl =
        res?.download_url ||
        res?.file_path ||
        (res as any)?.data?.download_url ||
        (res as any)?.data?.file_path;
      const finalUrl = rawUrl ? resolveDocUrl(rawUrl) : localBlobUrl;

      setUploadedDocs((prev) => ({
        ...prev,
        [docType]: {
          id: String(res?.id || (res as any)?.data?.id || 'doc'),
          name: file.name,
          url: finalUrl,
          mimeType: res?.mime_type || mimeType,
          size: res?.file_size || file.size,
        },
      }));
      setStatusMessage({ type: 'success', text: `Uploaded ${file.name} successfully.` });
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'File upload failed' });
    } finally {
      setUploadingDocType(null);
      e.target.value = '';
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Banner - App-like PWA Header with Direct Logo (no cardview border) */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-3.5 sm:p-4 shadow-2xs">
        <div className="flex items-center gap-3 sm:gap-4">
          {/* Direct Brand Logo or Code Badge */}
          {getDivisionLogo(currentBusiness.code) ? (
            <img
              src={getDivisionLogo(currentBusiness.code)}
              alt={currentBusiness.name}
              className="h-11 sm:h-13 w-auto max-w-[85px] sm:max-w-[110px] object-contain shrink-0 select-none"
            />
          ) : (
            <div className="h-10 w-12 rounded-xl bg-emerald-50 border border-emerald-300 flex items-center justify-center shrink-0 font-bold font-mono text-xs text-[#006B3E] shadow-2xs">
              {currentBusiness.code}
            </div>
          )}

          {/* Division Details & Change Action */}
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold tracking-wider uppercase text-[#006B3E] bg-[#006B3E]/10 px-2 py-0.5 rounded-full shrink-0">
                Project: {currentBusiness.code}
              </span>

              {/* Change Division App Action Pill Button */}
              <button
                type="button"
                onClick={() => {
                  setPendingBusiness(null);
                  setIsChangeBizModalOpen(true);
                }}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-[#006B3E] hover:text-[#005632] bg-emerald-50 hover:bg-emerald-100/90 active:scale-95 px-2.5 py-1 rounded-full border border-emerald-200/90 shadow-2xs transition-all cursor-pointer shrink-0"
                title="Change project"
              >
                <Icons.Refresh className="w-3 h-3 text-[#006B3E]" />
                <span>Change</span>
              </button>
            </div>

            <h2 className="text-xs sm:text-base font-bold text-slate-900 truncate mt-1 leading-tight">
              {currentBusiness.name}
            </h2>
            <p className="text-[11px] text-slate-500 font-medium truncate sm:whitespace-normal">
              Official Customer Ownership Registration Form
            </p>
          </div>
        </div>

        {referenceNumber && (
          <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
            <span className="text-[11px] text-slate-400 font-medium">Application Ref:</span>
            <span className="font-mono font-bold text-slate-800 bg-slate-50 px-2 py-0.5 rounded border border-slate-200/70 text-[11px]">
              {referenceNumber}
            </span>
          </div>
        )}
      </div>

      {/* Change Division Modal */}
      <Modal
        isOpen={isChangeBizModalOpen}
        onClose={() => {
          if (!isSwitchingBiz) {
            setIsChangeBizModalOpen(false);
            setPendingBusiness(null);
          }
        }}
        title="Switch Project"
        description="Select a Sunset Group project for this application."
        maxWidth="md"
      >
        <div className="space-y-3 pt-1">
          {!pendingBusiness ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {bizList.map((biz) => {
                  const isCurrent = biz.id === currentBusiness.id;
                  const logoSrc = getDivisionLogo(biz.code);

                  return (
                    <div
                      key={biz.id}
                      onClick={() => {
                        if (!isCurrent) setPendingBusiness(biz);
                      }}
                      className={`p-3 rounded-xl border text-left flex items-center gap-3 transition-all ${
                        isCurrent
                          ? 'border-[#006B3E] bg-emerald-50/50 ring-1 ring-[#006B3E]/20 cursor-default'
                          : 'border-slate-200/80 hover:border-[#006B3E]/60 hover:bg-slate-50 cursor-pointer shadow-2xs'
                      }`}
                    >
                      {/* Direct Logo or Code Badge */}
                      {logoSrc ? (
                        <img
                          src={logoSrc}
                          alt={biz.name}
                          className="h-10 w-10 object-contain shrink-0 select-none"
                        />
                      ) : (
                        <div className="h-10 w-10 rounded-lg bg-emerald-50 border border-emerald-300 flex items-center justify-center shrink-0 font-bold font-mono text-[10px] text-[#006B3E] shadow-2xs">
                          {biz.code}
                        </div>
                      )}

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-[#006B3E] bg-[#006B3E]/10 px-1.5 py-0.5 rounded">
                            {biz.code}
                          </span>
                          {isCurrent && (
                            <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100/90 px-1.5 py-0.5 rounded">
                              Active
                            </span>
                          )}
                        </div>
                        <h4 className="text-xs font-bold text-slate-900 truncate mt-1">{biz.name}</h4>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            /* Confirmation step when another business is clicked - sleek app style with minimal text */
            <div className="space-y-3">
              <div className="bg-slate-50 rounded-xl p-3 flex items-center gap-3">
                {/* Direct Logo or Code Badge */}
                {getDivisionLogo(pendingBusiness.code) ? (
                  <img
                    src={getDivisionLogo(pendingBusiness.code)}
                    alt={pendingBusiness.name}
                    className="h-11 w-11 object-contain shrink-0"
                  />
                ) : (
                  <div className="h-11 w-11 rounded-lg bg-emerald-50 border border-emerald-300 flex items-center justify-center shrink-0 font-bold font-mono text-xs text-[#006B3E] shadow-2xs">
                    {pendingBusiness.code}
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <span className="text-[10px] font-bold uppercase text-[#006B3E] bg-[#006B3E]/10 px-1.5 py-0.5 rounded">
                    Switch to {pendingBusiness.code}
                  </span>
                  <h4 className="text-xs sm:text-sm font-bold text-slate-900 truncate mt-0.5">
                    {pendingBusiness.name}
                  </h4>
                  <p className="text-[11px] text-slate-500">How would you like to handle your form info?</p>
                </div>
              </div>

              <div className="space-y-2 pt-1">
                {/* Option 1: Keep Info */}
                <button
                  type="button"
                  disabled={isSwitchingBiz}
                  onClick={() => handleSwitchDivision(pendingBusiness, true)}
                  className="w-full p-3 rounded-xl border border-emerald-300 bg-emerald-50/80 hover:bg-emerald-100/90 active:scale-[0.99] text-left transition-all flex items-center justify-between group cursor-pointer"
                >
                  <div className="flex items-start gap-2.5">
                    <div className="w-5 h-5 rounded-full bg-[#006B3E] text-white flex items-center justify-center shrink-0 mt-0.5 text-xs font-bold">
                      ✓
                    </div>
                    <div>
                      <div className="text-xs font-bold text-[#006B3E]">
                        Keep Info &amp; Switch (Recommended)
                      </div>
                      <div className="text-[11px] text-slate-600 mt-0.5">
                        Retains your personal info, addresses &amp; updates project pricing.
                      </div>
                    </div>
                  </div>
                  <Icons.ArrowRight className="w-4 h-4 text-[#006B3E] opacity-70 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all shrink-0 ml-2" />
                </button>

                {/* Option 2: Start Fresh */}
                <button
                  type="button"
                  disabled={isSwitchingBiz}
                  onClick={() => handleSwitchDivision(pendingBusiness, false)}
                  className="w-full p-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 active:scale-[0.99] text-left transition-all flex items-center justify-between group cursor-pointer"
                >
                  <div className="flex items-start gap-2.5">
                    <div className="w-5 h-5 rounded-full bg-slate-200 text-slate-600 flex items-center justify-center shrink-0 mt-0.5 text-xs font-bold">
                      ↺
                    </div>
                    <div>
                      <div className="text-xs font-bold text-slate-800">
                        Start Blank Form
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Clears all fields and starts clean from Step 1.
                      </div>
                    </div>
                  </div>
                  <Icons.ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-slate-600 group-hover:translate-x-0.5 transition-all shrink-0 ml-2" />
                </button>
              </div>

              <div className="pt-1 flex justify-end">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isSwitchingBiz}
                  onClick={() => setPendingBusiness(null)}
                >
                  Back
                </Button>
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* Final Review & Confirmation Modal */}
      <Modal
        isOpen={isReviewModalOpen}
        onClose={() => !isSubmitting && setIsReviewModalOpen(false)}
        title="Review & Confirm Application"
        description="Verify all details and uploaded documents before final submission."
        maxWidth="xl"
      >
        <div className="space-y-4 pt-1">
          {/* Active Division Summary */}
          <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3 flex items-center justify-between">
            <div className="flex items-center gap-3">
              {getDivisionLogo(currentBusiness.code) ? (
                <img
                  src={getDivisionLogo(currentBusiness.code)}
                  alt={currentBusiness.name}
                  className="h-10 w-auto max-w-[70px] object-contain shrink-0"
                />
              ) : (
                <div className="h-10 w-12 rounded-lg bg-emerald-50 border border-emerald-300 flex items-center justify-center shrink-0 font-bold font-mono text-xs text-[#006B3E] shadow-2xs">
                  {currentBusiness.code}
                </div>
              )}
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#006B3E] bg-[#006B3E]/10 px-2 py-0.5 rounded-full">
                  Project: {currentBusiness.code}
                </span>
                <h4 className="text-xs sm:text-sm font-bold text-slate-900 mt-0.5">{currentBusiness.name}</h4>
              </div>
            </div>
            {referenceNumber && (
              <span className="text-[11px] font-mono font-bold text-slate-700 bg-white px-2 py-1 rounded border border-slate-200">
                Ref: {referenceNumber}
              </span>
            )}
          </div>

          {/* Section 1: Applicant Information */}
          <div className="border border-slate-200 rounded-xl overflow-hidden text-xs">
            <div className="bg-slate-50/80 px-3.5 py-2 font-bold text-slate-800 flex items-center gap-2 border-b border-slate-200">
              <Icons.User className="w-3.5 h-3.5 text-[#006B3E]" />
              <span>Applicant Personal Details</span>
            </div>
            <div className="p-3.5 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div>
                <span className="text-[11px] text-slate-400 block">Division / Form Type</span>
                <span className="font-semibold text-slate-900">
                  {formData.division_name === 'Others'
                    ? formData.division_name_custom || 'Others'
                    : formData.division_name || '—'}
                </span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 block">Name (English)</span>
                <span className="font-semibold text-slate-900">{formData.full_name_en || '—'}</span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 block">Name (Bangla)</span>
                <span className="font-semibold text-slate-900">{formData.full_name_bn || '—'}</span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 block">Father's Name</span>
                <span className="font-semibold text-slate-900">{formData.father_name || '—'}</span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 block">Mother's Name</span>
                <span className="font-semibold text-slate-900">{formData.mother_name || '—'}</span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 block">Mobile Number</span>
                <span className="font-semibold text-slate-900">{formData.mobile_number || '—'}</span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 block">Date of Birth</span>
                <span className="font-semibold text-slate-900">{formData.date_of_birth || '—'}</span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 block">NID / Passport (Phase 2 if blank)</span>
                <span className="font-semibold text-slate-900">{formData.nid_or_passport || '—'}</span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 block">Religion</span>
                <span className="font-semibold text-slate-900">{formData.religion || '—'}</span>
              </div>
              <div className="col-span-2">
                <span className="text-[11px] text-slate-400 block">Present Address</span>
                <span className="font-semibold text-slate-900">{formData.present_address || '—'}</span>
              </div>
              <div className="col-span-2">
                <span className="text-[11px] text-slate-400 block">Permanent Address</span>
                <span className="font-semibold text-slate-900">{formData.permanent_address || '—'}</span>
              </div>
            </div>
          </div>

          {/* Section 2: Profession, Nominee, Bank */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Profession */}
            <div className="border border-slate-200 rounded-xl overflow-hidden text-xs">
              <div className="bg-slate-50/80 px-3 py-1.5 font-bold text-slate-800 flex items-center gap-1.5 border-b border-slate-200">
                <Icons.Briefcase className="w-3.5 h-3.5 text-[#006B3E]" />
                <span>Profession</span>
              </div>
              <div className="p-3 space-y-1.5">
                <div>
                  <span className="text-[11px] text-slate-400 block">Designation:</span>
                  <span className="font-semibold text-slate-900">{formData.designation || '—'}</span>
                </div>
                {formData.company_name && (
                  <div>
                    <span className="text-[11px] text-slate-400 block">Company:</span>
                    <span className="font-semibold text-slate-900">{formData.company_name}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Nominee */}
            <div className="border border-slate-200 rounded-xl overflow-hidden text-xs">
              <div className="bg-slate-50/80 px-3 py-1.5 font-bold text-slate-800 flex items-center gap-1.5 border-b border-slate-200">
                <Icons.Users className="w-3.5 h-3.5 text-[#006B3E]" />
                <span>Primary Nominee</span>
              </div>
              <div className="p-3 space-y-1.5">
                <div>
                  <span className="text-[11px] text-slate-400 block">Name:</span>
                  <span className="font-semibold text-slate-900">{formData.nominees?.[0]?.full_name || '—'}</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 block">Relation / Phone:</span>
                  <span className="font-semibold text-slate-900">
                    {formData.nominees?.[0]?.relation || '—'} • {formData.nominees?.[0]?.cell_number || '—'}
                  </span>
                </div>
              </div>
            </div>

            {/* Bank Details */}
            <div className="border border-slate-200 rounded-xl overflow-hidden text-xs">
              <div className="bg-slate-50/80 px-3 py-1.5 font-bold text-slate-800 flex items-center gap-1.5 border-b border-slate-200">
                <Icons.CreditCard className="w-3.5 h-3.5 text-[#006B3E]" />
                <span>Bank Details</span>
              </div>
              <div className="p-3 space-y-1.5">
                <div>
                  <span className="text-[11px] text-slate-400 block">Bank &amp; Branch:</span>
                  <span className="font-semibold text-slate-900">{formData.bank_name || '—'} ({formData.branch_name || '—'})</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 block">Account:</span>
                  <span className="font-semibold text-slate-900">{formData.account_name || '—'} • {formData.account_number || '—'}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Section 3: Ownership & Payment Schedule */}
          <div className="border border-slate-200 rounded-xl overflow-hidden text-xs">
            <div className="bg-slate-50/80 px-3.5 py-2 font-bold text-slate-800 flex items-center gap-2 border-b border-slate-200">
              <Icons.Building className="w-3.5 h-3.5 text-[#006B3E]" />
              <span>Ownership &amp; Payment Schedule</span>
            </div>
            <div className="p-3.5 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div>
                <span className="text-[11px] text-slate-400 block">Package Type</span>
                <span className="font-semibold text-slate-900">{formData.package_type} ({formData.number_of_ownership} share)</span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 block">Total Price</span>
                <span className="font-bold text-[#006B3E]">৳ {formData.total_price.toLocaleString('en-IN')}</span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 block">Booking Money</span>
                <span className="font-semibold text-slate-900">৳ {formData.booking_money.toLocaleString('en-IN')}</span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 block">Remaining Dues</span>
                <span className="font-semibold text-slate-900">৳ {formData.dues_amount.toLocaleString('en-IN')}</span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 block">Installments</span>
                <span className="font-semibold text-slate-900">
                  {formData.number_of_installments} x ৳ {formData.installment_amount.toLocaleString('en-IN')} ({formData.installment_type})
                </span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400 block">Booking Date</span>
                <span className="font-semibold text-slate-900">{formData.booking_date || '—'}</span>
              </div>
              <div className="col-span-2">
                <span className="text-[11px] text-slate-400 block">Amount in Words</span>
                <span className="font-semibold text-slate-800">{formData.amount_in_words}</span>
              </div>
            </div>
          </div>

          {/* Section 4: Uploaded Documents Verification */}
          <div className="border border-slate-200 rounded-xl overflow-hidden text-xs">
            <div className="bg-slate-50/80 px-3.5 py-2 font-bold text-slate-800 flex items-center justify-between border-b border-slate-200">
              <div className="flex items-center gap-2">
                <Icons.Upload className="w-3.5 h-3.5 text-[#006B3E]" />
                <span>Uploaded Documents Verification</span>
              </div>
              <span className="text-[11px] font-semibold text-slate-500">
                {Object.keys(uploadedDocs).length} Document(s) Attached
              </span>
            </div>
            <div className="p-3 sm:p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                { type: 'applicant_photo', label: 'Applicant Photograph', required: false },
                { type: 'nid_front', label: 'NID Front / Passport Page', required: false },
                { type: 'nid_back', label: 'NID Back Side', required: false },
                { type: 'nominee_photo', label: 'Nominee Photograph', required: false },
                { type: 'nominee_nid', label: 'Nominee NID / Passport', required: false },
                { type: 'nominee_nid_back', label: 'Nominee NID Back Side', required: false },
                { type: 'tin_certificate', label: 'e-TIN Certificate', required: false },
              ].map((doc) => {
                const uploaded = getUploadedDoc(doc.type);
                const isImage = isImageDoc(uploaded);
                const isPdf = isPdfDoc(uploaded);

                return (
                  <div
                    key={doc.type}
                    className={`p-2.5 sm:p-3 rounded-xl border flex items-center gap-3 transition-colors ${
                      uploaded
                        ? 'border-emerald-200 bg-emerald-50/30'
                        : doc.required
                        ? 'border-amber-200 bg-amber-50/25'
                        : 'border-slate-200/70 bg-slate-50/40'
                    }`}
                  >
                    {/* Visual Thumbnail / Icon Box */}
                    {uploaded ? (
                      isImage && uploaded.url ? (
                        <div
                          onClick={() =>
                            setPreviewModalDoc({
                              title: doc.label,
                              name: uploaded.name,
                              url: uploaded.url,
                              mimeType: uploaded.mimeType,
                            })
                          }
                          className="relative w-16 h-16 rounded-xl overflow-hidden border border-slate-200 shrink-0 bg-slate-100 cursor-pointer shadow-xs group"
                          title="Click to zoom image"
                        >
                          <img
                            src={uploaded.url}
                            alt={doc.label}
                            className="w-full h-full object-cover object-center group-hover:scale-105 transition-transform"
                          />
                          <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                            <Icons.Eye className="w-4 h-4 text-white" />
                          </div>
                        </div>
                      ) : isPdf ? (
                        <div
                          onClick={() =>
                            setPreviewModalDoc({
                              title: doc.label,
                              name: uploaded.name,
                              url: uploaded.url,
                              mimeType: uploaded.mimeType,
                            })
                          }
                          className="w-16 h-16 rounded-xl bg-rose-50 border border-rose-200 flex flex-col items-center justify-center shrink-0 cursor-pointer text-rose-600 hover:bg-rose-100 transition-colors shadow-xs"
                          title="Click to preview PDF"
                        >
                          <Icons.FileText className="w-5 h-5 mb-0.5" />
                          <span className="text-[10px] font-bold">PDF</span>
                        </div>
                      ) : (
                        <div
                          onClick={() =>
                            setPreviewModalDoc({
                              title: doc.label,
                              name: uploaded.name,
                              url: uploaded.url,
                              mimeType: uploaded.mimeType,
                            })
                          }
                          className="w-16 h-16 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0 cursor-pointer text-slate-500 shadow-xs"
                        >
                          <Icons.FileText className="w-5 h-5" />
                        </div>
                      )
                    ) : (
                      <div className="w-16 h-16 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 flex flex-col items-center justify-center shrink-0 text-slate-400">
                        <Icons.Upload className="w-5 h-5 mb-0.5" />
                        <span className="text-[9px] font-medium">Missing</span>
                      </div>
                    )}

                    {/* Details and Actions */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1 mb-0.5">
                        <span className="font-bold text-slate-900 truncate text-xs">{doc.label}</span>
                        {uploaded ? (
                          <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full shrink-0">
                            ✓ Ready
                          </span>
                        ) : (
                          <span className="text-[10px] font-medium text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full shrink-0">
                            {doc.required ? 'Required' : 'Optional'}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 truncate" title={uploaded?.name}>
                        {uploaded ? uploaded.name : 'No document uploaded yet'}
                      </p>

                      {uploaded && (
                        <div className="mt-1.5 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewModalDoc({
                                title: doc.label,
                                name: uploaded.name,
                                url: uploaded.url,
                                mimeType: uploaded.mimeType,
                              })
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-bold text-[#006B3E] hover:text-[#005230] bg-[#006B3E]/10 hover:bg-[#006B3E]/20 px-2 py-0.5 rounded transition-colors"
                          >
                            <Icons.Eye className="w-3 h-3" />
                            <span>Preview</span>
                          </button>
                          {uploaded.size ? (
                            <span className="text-[10px] text-slate-400">{formatFileSize(uploaded.size)}</span>
                          ) : null}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Portal Password input when activating an unactivated lead */}
          {incomingLead && !applicationId && (
            <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3 space-y-1.5">
              <label className="block text-xs font-bold text-emerald-950">
                Customer Portal Password (for New Account)
              </label>
              <input
                type="text"
                value={leadTempPassword}
                onChange={(e) => setLeadTempPassword(e.target.value)}
                placeholder="Sunset@123"
                className="w-full px-3 py-2 bg-white border border-emerald-300 rounded-lg text-xs font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
              />
              <p className="text-[11px] text-emerald-800">
                Customer account and login credentials will be created now upon submission.
              </p>
            </div>
          )}

          {/* Action Buttons */}
          <div className="pt-3 border-t border-slate-100 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 sm:gap-2.5">
            <Button
              variant="outline"
              size="sm"
              disabled={isSubmitting}
              onClick={() => setIsReviewModalOpen(false)}
              className="w-full sm:w-auto justify-center"
            >
              Back to Edit
            </Button>
            <Button
              variant="primary"
              size="md"
              disabled={isSubmitting}
              isLoading={isSubmitting}
              onClick={async () => {
                setIsReviewModalOpen(false);
                await handleSubmit();
              }}
              leftIcon={<Icons.Check className="w-4 h-4" />}
              className="w-full sm:w-auto justify-center font-bold bg-[#006B3E] hover:bg-[#005230]"
            >
              {incomingLead && !applicationId ? 'Activate & Create Credential' : 'Confirm & Final Submit'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Document Preview Lightbox Modal */}
      <Modal
        isOpen={!!previewModalDoc}
        onClose={() => setPreviewModalDoc(null)}
        title={previewModalDoc?.title || 'Document Preview'}
        description={previewModalDoc?.name}
        maxWidth="xl"
      >
        <div className="space-y-4 pt-1">
          <div className="bg-slate-900/5 rounded-xl border border-slate-200/80 p-2 sm:p-3 flex items-center justify-center min-h-[220px] max-h-[70vh] overflow-auto">
            {previewModalDoc && isImageDoc(previewModalDoc) ? (
              <img
                src={previewModalDoc.url}
                alt={previewModalDoc.title}
                className="max-h-[62vh] w-auto max-w-full rounded-lg object-contain shadow-sm mx-auto"
              />
            ) : previewModalDoc && isPdfDoc(previewModalDoc) ? (
              <iframe
                src={previewModalDoc.url}
                title={previewModalDoc.title}
                className="w-full h-[62vh] rounded-lg border border-slate-200 bg-white"
              />
            ) : (
              <div className="text-center py-8">
                <Icons.FileText className="w-12 h-12 text-slate-400 mx-auto mb-2" />
                <p className="text-xs text-slate-700 font-semibold">{previewModalDoc?.name}</p>
                <p className="text-[11px] text-slate-400 mt-1">Preview not directly supported for this format.</p>
              </div>
            )}
          </div>

          {/* Modal Actions */}
          <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-100">
            {previewModalDoc?.url && (
              <a
                href={previewModalDoc.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#006B3E] hover:text-[#005230] px-3 py-1.5 rounded-lg border border-[#006B3E]/20 hover:bg-[#006B3E]/5 transition-colors"
              >
                <Icons.ExternalLink className="w-3.5 h-3.5" />
                <span>Open in New Window</span>
              </a>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPreviewModalDoc(null)}
            >
              Close
            </Button>
          </div>
        </div>
      </Modal>

      {/* Mobile App Stepper */}
      <div className="md:hidden bg-white border border-slate-200 rounded-xl p-3.5 shadow-xs space-y-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-bold text-[#006B3E] uppercase tracking-wider text-[11px] bg-[#006B3E]/10 px-2 py-0.5 rounded">
            Step {currentPhase1Index + 1} of {phase1Steps.length}
          </span>
          <span className="font-bold text-slate-800">{currentStepTitle}</span>
        </div>
        <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
          <div
            className="bg-[#006B3E] h-2 rounded-full transition-all duration-300"
            style={{ width: `${((currentPhase1Index + 1) / phase1Steps.length) * 100}%` }}
          />
        </div>
        {/* Quick Step Buttons for Mobile */}
        <div className="flex items-center justify-between gap-1 overflow-x-auto pt-0.5 pb-1">
          {phase1Steps.filter((s) => s.number !== 9).map((s) => {
            const phaseIdx = PHASE1_STEP_ORDER.indexOf(s.number);
            const isComplete = (visitedSteps.has(s.number) || Boolean(existingApplication)) && isStepComplete(s.number);
            const isCurrent = currentStep === s.number;
            const isVisited = visitedSteps.has(s.number) || phaseIdx < currentPhase1Index;
            const isIncomplete = isVisited && !isComplete && !isCurrent;

            return (
              <button
                key={s.number}
                type="button"
                onClick={() => goToStep(s.number)}
                className={`w-7 h-7 rounded-full text-xs font-bold shrink-0 transition-colors flex items-center justify-center ${
                  isCurrent
                    ? 'border-2 border-[#006B3E] text-[#006B3E] bg-white ring-2 ring-[#006B3E]/20 shadow-xs'
                    : isComplete
                    ? 'bg-[#006B3E] text-white border-2 border-[#006B3E]'
                    : isIncomplete
                    ? 'border-2 border-red-500 text-red-600 bg-red-50 ring-1 ring-red-200'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
                title={
                  isIncomplete
                    ? `${s.title} (Incomplete - Missing required info)`
                    : s.title
                }
              >
                {isComplete ? <Icons.Check className="w-3.5 h-3.5 text-white" /> : phaseIdx + 1}
              </button>
            );
          })}
        </div>
      </div>

      {/* Desktop Stepper */}
      <div className="hidden md:block bg-white border border-slate-200 rounded-xl p-4 overflow-x-auto">
        <div className="flex items-center justify-between min-w-[720px]">
          {phase1Steps.map((s, idx) => {
            const phaseIdx = PHASE1_STEP_ORDER.indexOf(s.number);
            const isComplete = (visitedSteps.has(s.number) || Boolean(existingApplication)) && isStepComplete(s.number);
            const isCurrent = currentStep === s.number;
            const isVisited = visitedSteps.has(s.number) || phaseIdx < currentPhase1Index;
            const isIncomplete = isVisited && !isComplete && !isCurrent;

            return (
              <React.Fragment key={s.number}>
                <button
                  type="button"
                  onClick={() => s.number <= 8 && goToStep(s.number)}
                  className="flex flex-col items-center text-center group cursor-pointer focus:outline-none"
                  title={
                    isIncomplete
                      ? `Step ${phaseIdx + 1}: ${s.title} (Incomplete - missing required info)`
                      : `Jump to ${s.title}`
                  }
                >
                  <div
                    className={`w-9 h-9 rounded-full flex items-center justify-center font-bold text-xs transition-all ${
                      isCurrent
                        ? 'border-2 border-[#006B3E] text-[#006B3E] bg-white ring-4 ring-[#006B3E]/15 group-hover:scale-105'
                        : isComplete
                        ? 'bg-[#006B3E] text-white border-2 border-[#006B3E] group-hover:scale-105'
                        : isIncomplete
                        ? 'border-2 border-red-500 text-red-600 bg-red-50 ring-2 ring-red-100 shadow-2xs group-hover:bg-red-100/70 group-hover:scale-105'
                        : 'bg-slate-100 text-slate-400 border border-slate-200 group-hover:bg-slate-200'
                    }`}
                  >
                    {isComplete ? <Icons.Check className="w-4 h-4 text-white" /> : phaseIdx + 1}
                  </div>
                  <span
                    className={`text-[11px] font-medium mt-1.5 whitespace-nowrap transition-colors ${
                      isCurrent
                        ? 'text-slate-900 font-bold'
                        : isIncomplete
                        ? 'text-red-600 font-semibold'
                        : isComplete
                        ? 'text-[#006B3E] font-medium'
                        : 'text-slate-500 group-hover:text-slate-800'
                    }`}
                  >
                    {s.title}
                  </span>
                </button>
                {idx < phase1Steps.length - 1 && (
                  <div
                    className={`flex-1 h-0.5 mx-2 ${
                      isComplete ? 'bg-[#006B3E]' : 'bg-slate-200'
                    }`}
                  />
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {/* Status Alert */}
      {statusMessage && (
        <Alert type={statusMessage.type} className="animate-in fade-in duration-200">
          {statusMessage.text}
        </Alert>
      )}

      {/* Wizard Form Content */}
      <Card>
        {/* STEP 1: Applicant Information */}
        {currentStep === 1 && (
          <div className="space-y-6">
            <div className="border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">Step 1: Applicant Personal Details</h3>
              <p className="text-xs text-slate-500">Enter personal details as shown on your National ID or Passport.</p>
            </div>

            {/* Division Name / Form Type */}
            <div className="p-4 bg-emerald-50/50 border border-emerald-200 rounded-xl space-y-3">
              <div>
                <h4 className="text-sm font-bold text-emerald-950">
                  Division Name / Form Type <span className="text-rose-500">*</span>
                </h4>
                <p className="text-[11px] text-emerald-800">
                  Select the applicable form type for this application.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Select
                  label="Division Name / Form Type"
                  required
                  value={formData.division_name}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      division_name: e.target.value,
                      division_name_custom:
                        e.target.value === 'Others' ? formData.division_name_custom : '',
                    })
                  }
                  options={[
                    { value: '', label: 'Select Form Type...' },
                    ...DIVISION_FORM_TYPES.map((d) => ({ value: d, label: d })),
                  ]}
                  error={errors.division_name}
                />
                {formData.division_name === 'Others' && (
                  <Input
                    label="Specify Division / Form Type"
                    required
                    value={formData.division_name_custom}
                    onChange={(e) =>
                      setFormData({ ...formData, division_name_custom: e.target.value })
                    }
                    error={errors.division_name}
                    placeholder="Enter custom division / form type"
                  />
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <Input sanitize={nameOnly}
                label="Full Name (English Block Letters)"
                required
                value={formData.full_name_en}
                onChange={(e) => setFormData({ ...formData, full_name_en: e.target.value.toUpperCase() })}
                error={errors.full_name_en}
                placeholder="MD. RAHIM AHMED"
              />
              <Input sanitize={nameOnly}
                label="Full Name (In Bangla)"
                value={formData.full_name_bn}
                onChange={(e) => setFormData({ ...formData, full_name_bn: e.target.value })}
                placeholder="মোঃ রহিম আহমেদ"
              />
              <Input
                label="Application Date"
                type="date"
                value={formData.application_date}
                onChange={(e) => setFormData({ ...formData, application_date: e.target.value })}
              />
              <Input sanitize={nameOnly}
                label="Father's Name"
                required
                value={formData.father_name}
                onChange={(e) => setFormData({ ...formData, father_name: e.target.value })}
                error={errors.father_name}
                placeholder="Father's Full Name"
              />
              <Input sanitize={nameOnly}
                label="Mother's Name"
                required
                value={formData.mother_name}
                onChange={(e) => setFormData({ ...formData, mother_name: e.target.value })}
                error={errors.mother_name}
                placeholder="Mother's Full Name"
              />
              <Input sanitize={nameOnly}
                label="Spouse's Name (Optional)"
                value={formData.spouse_name}
                onChange={(e) => setFormData({ ...formData, spouse_name: e.target.value })}
                placeholder="Spouse Name if applicable"
              />
              <Input sanitize={phoneOnly}
                label="Mobile Number (Primary)"
                required
                value={formData.mobile_number}
                onChange={(e) => setFormData({ ...formData, mobile_number: e.target.value })}
                error={errors.mobile_number}
                placeholder="017XXXXXXXX"
              />
              <Input sanitize={phoneOnly}
                label="Alternative Phone Number"
                value={formData.phone_number}
                onChange={(e) => setFormData({ ...formData, phone_number: e.target.value })}
                placeholder="02XXXXXXXX or Mobile"
              />
              <Input
                label="Personal Email Address"
                type="email"
                value={formData.personal_email}
                onChange={(e) => setFormData({ ...formData, personal_email: e.target.value })}
                placeholder="applicant@example.com"
              />
              <Input
                label="Date of Birth"
                type="date"
                required
                value={formData.date_of_birth}
                onChange={(e) => setFormData({ ...formData, date_of_birth: e.target.value })}
                error={errors.date_of_birth}
              />
              <Input sanitize={nameOnly}
                label="Nationality"
                required
                value={formData.nationality}
                onChange={(e) => setFormData({ ...formData, nationality: e.target.value })}
              />
              <Input sanitize={nameOnly}
                label="Religion"
                required
                value={formData.religion}
                onChange={(e) => setFormData({ ...formData, religion: e.target.value })}
                placeholder="Islam / Hinduism / etc."
              />
              <Input sanitize={idNumberOnly}
                label="NID / Passport Number (Optional — can be provided in Phase 2)"
                value={formData.nid_or_passport}
                onChange={(e) => setFormData({ ...formData, nid_or_passport: e.target.value })}
                error={errors.nid_or_passport}
                placeholder="NID or Passport number"
              />
              <Input sanitize={digitsOnly}
                label="e-TIN Number (Optional)"
                value={formData.tin_number}
                onChange={(e) => setFormData({ ...formData, tin_number: e.target.value })}
                placeholder="12-digit TIN"
              />
              <Input
                label="Assigned Ownership ID (If any)"
                value={formData.ownership_id}
                onChange={(e) => setFormData({ ...formData, ownership_id: e.target.value })}
                placeholder="Leave blank if new"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              <Textarea
                label="Present / Mailing Address"
                required
                rows={3}
                value={formData.present_address}
                onChange={(e) => setFormData({ ...formData, present_address: e.target.value })}
                error={errors.present_address}
                placeholder="House, Road, Area, Thana, District, Postal Code"
              />
              <Textarea
                label="Permanent Address"
                required
                rows={3}
                value={formData.permanent_address}
                onChange={(e) => setFormData({ ...formData, permanent_address: e.target.value })}
                error={errors.permanent_address}
                placeholder="Village / Road, Post Office, Thana, District"
              />
            </div>
          </div>
        )}

        {/* STEP 2: Profession / Occupation */}
        {currentStep === 2 && (
          <div className="space-y-6">
            <div className="border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">Step 2: Profession &amp; Occupation</h3>
              <p className="text-xs text-slate-500">Provide professional and employment details.</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Company / Organization Name (Optional)"
                value={formData.company_name}
                onChange={(e) => setFormData({ ...formData, company_name: e.target.value })}
                error={errors.company_name}
                placeholder="e.g. Grameenphone Ltd / Business Owner (Optional)"
              />
              <Input
                label="Designation"
                required
                value={formData.designation}
                onChange={(e) => setFormData({ ...formData, designation: e.target.value })}
                error={errors.designation}
                placeholder="e.g. Senior Manager / Managing Director"
              />
              <Input sanitize={phoneOnly}
                label="Office Contact / Cell Number (Optional)"
                value={formData.office_phone}
                onChange={(e) => setFormData({ ...formData, office_phone: e.target.value })}
                placeholder="Office Phone or extension"
              />
              <div className="sm:col-span-2">
                <Textarea
                  label="Office / Workplace Address (Optional)"
                  rows={2}
                  value={formData.office_address}
                  onChange={(e) => setFormData({ ...formData, office_address: e.target.value })}
                  placeholder="Plot/Road, Commercial Area, City (Optional)"
                />
              </div>
            </div>
          </div>
        )}

        {/* STEP 3: Nominee Information */}
        {currentStep === 3 && (
          <div className="space-y-6">
            <div className="border-b border-slate-100 pb-3 flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Step 3: Nominee Information</h3>
                <p className="text-xs text-slate-500">Provide nominee details. A primary nominee is required.</p>
              </div>
              {formData.nominees.length === 1 && (
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<Icons.Plus className="w-4 h-4" />}
                  onClick={() =>
                    setFormData({
                      ...formData,
                      nominees: [
                        ...formData.nominees,
                        {
                          nominee_order: 2,
                          full_name: '',
                          relation: '',
                          father_or_husband_name: '',
                          nid_or_passport: '',
                          cell_number: '',
                          date_of_birth: '',
                        },
                      ],
                    })
                  }
                >
                  Add Second Nominee
                </Button>
              )}
            </div>

            {formData.nominees.map((nom, idx) => (
              <div key={idx} className="p-4 border border-slate-200 rounded-xl bg-slate-50/50 space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#006B3E]">
                    Nominee {idx + 1} {idx === 0 ? '(Primary - Required)' : '(Secondary - Optional)'}
                  </span>
                  {idx > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-rose-600 hover:text-rose-700"
                      leftIcon={<Icons.Trash className="w-3.5 h-3.5" />}
                      onClick={() =>
                        setFormData({
                          ...formData,
                          nominees: formData.nominees.filter((_, i) => i !== idx),
                        })
                      }
                    >
                      Remove
                    </Button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <Input sanitize={nameOnly}
                    label="Full Name"
                    required={idx === 0}
                    value={nom.full_name}
                    onChange={(e) => {
                      const updated = [...formData.nominees];
                      updated[idx].full_name = e.target.value;
                      setFormData({ ...formData, nominees: updated });
                    }}
                    error={idx === 0 ? errors.nominee_1_name : undefined}
                    placeholder="Nominee's full name"
                  />
                  <NomineeRelationFields
                    label="Relation with Applicant"
                    required={idx === 0}
                    value={nom.relation}
                    onChange={(relation) => {
                      const updated = [...formData.nominees];
                      updated[idx].relation = relation;
                      setFormData({ ...formData, nominees: updated });
                    }}
                    error={idx === 0 ? errors.nominee_1_relation : undefined}
                  />
                  <Input sanitize={nameOnly}
                    label="Father's / Husband's Name"
                    value={nom.father_or_husband_name}
                    onChange={(e) => {
                      const updated = [...formData.nominees];
                      updated[idx].father_or_husband_name = e.target.value;
                      setFormData({ ...formData, nominees: updated });
                    }}
                    placeholder="Father/Husband Name"
                  />
                  <Input sanitize={idNumberOnly}
                    label="NID / Passport Number"
                    required={idx === 0}
                    value={nom.nid_or_passport}
                    onChange={(e) => {
                      const updated = [...formData.nominees];
                      updated[idx].nid_or_passport = e.target.value;
                      setFormData({ ...formData, nominees: updated });
                    }}
                    error={idx === 0 ? errors.nominee_1_nid : undefined}
                    placeholder="NID or Passport"
                  />
                  <Input sanitize={phoneOnly}
                    label="Cell Number"
                    required={idx === 0}
                    value={nom.cell_number}
                    onChange={(e) => {
                      const updated = [...formData.nominees];
                      updated[idx].cell_number = e.target.value;
                      setFormData({ ...formData, nominees: updated });
                    }}
                    error={idx === 0 ? errors.nominee_1_phone : undefined}
                    placeholder="017XXXXXXXX"
                  />
                  <Input
                    label="Date of Birth (Optional)"
                    type="date"
                    value={nom.date_of_birth || ''}
                    onChange={(e) => {
                      const updated = [...formData.nominees];
                      updated[idx].date_of_birth = e.target.value;
                      setFormData({ ...formData, nominees: updated });
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* STEP 4: Bank Details */}
        {currentStep === 4 && (
          <div className="space-y-6">
            <div className="border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">Step 2: Bank Account Details (Optional)</h3>
              <p className="text-xs text-slate-500">
                Bank account for dividend, profit distribution, and official transactions. You may
                skip this step and provide it later.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input sanitize={nameOnly}
                label="Account Holder Name"
                value={formData.account_name}
                onChange={(e) => setFormData({ ...formData, account_name: e.target.value })}
                error={errors.account_name}
                placeholder="Account name as registered in bank"
              />
              <Input sanitize={accountNumberOnly}
                label="Account Number"
                value={formData.account_number}
                onChange={(e) => setFormData({ ...formData, account_number: e.target.value })}
                error={errors.account_number}
                placeholder="Bank Account Number"
              />
              <Input
                label="Bank Name"
                value={formData.bank_name}
                onChange={(e) => setFormData({ ...formData, bank_name: e.target.value })}
                error={errors.bank_name}
                placeholder="e.g. Dutch-Bangla Bank PLC, BRAC Bank"
              />
              <Input
                label="Branch Name"
                value={formData.branch_name}
                onChange={(e) => setFormData({ ...formData, branch_name: e.target.value })}
                error={errors.branch_name}
                placeholder="e.g. Gulshan Branch"
              />
            </div>
          </div>
        )}

        {/* STEP 5: Ownership & Pricing */}
        {currentStep === 5 && (
          <div className="space-y-6">
            <div className="border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">Step 3: Ownership Package &amp; Pricing</h3>
              <p className="text-xs text-slate-500">
                Select your desired ownership package for {currentBusiness.name}.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {['Bronze', 'Silver', 'Gold', 'Platinum'].map((pkg) => {
                const isSelected = Boolean(formData.package_type && formData.package_type.toLowerCase() === pkg.toLowerCase());
                const bizPackages = getDivisionPackages(currentBusiness.code);
                const spec = bizPackages.find((s) => s.name.toLowerCase() === pkg.toLowerCase());
                const matchedPkg = packages.find((p) => p.package_type.toLowerCase() === pkg.toLowerCase());
                const price = matchedPkg ? matchedPkg.base_price : (spec ? spec.price : 350000);
                const booking = spec ? spec.bookingMoney : Math.round(price * 0.25);
                const units = spec ? spec.units : 1;

                return (
                  <div
                    key={pkg}
                    onClick={() => updatePricing(pkg, 1, formData.discount_amount, price, booking)}
                    className={`cursor-pointer p-4 rounded-xl border text-center transition-all flex flex-col justify-between ${
                      isSelected
                        ? 'border-[#006B3E] bg-[#006B3E]/5 ring-2 ring-[#006B3E]'
                        : 'border-slate-200 hover:border-slate-300 bg-white shadow-sm'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Package</span>
                        <span className="text-[10px] font-semibold text-[#006B3E] bg-[#006B3E]/10 px-1.5 py-0.5 rounded">
                          {spec?.sharesText || `${units}x Unit`}
                        </span>
                      </div>
                      <h4 className="text-lg font-bold text-slate-900 mt-1">{pkg}</h4>
                      <p className="text-base font-extrabold text-[#006B3E] mt-2">
                        ৳ {price.toLocaleString('en-IN')}
                      </p>
                      <p className="text-[11px] font-medium text-slate-500 mt-0.5">
                        Booking: <span className="text-slate-800 font-semibold">৳ {booking.toLocaleString('en-IN')}</span>
                      </p>
                    </div>

                    {spec && (
                      <div className="mt-3 pt-2.5 border-t border-slate-100 text-left">
                        {spec.space && (
                          <p className="text-[10px] text-slate-500 mb-0.5">
                            <span className="font-semibold text-slate-700">Space:</span> {spec.space}
                          </p>
                        )}
                        <p className="text-[10px] text-emerald-700 font-medium leading-tight">
                          {spec.perks}
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-slate-100">
              <Input
                label="Number of Ownerships"
                type="number" step="1"
                min={1}
                max={20}
                value={formData.number_of_ownership}
                onChange={(e) => {
                  const qty = parseInt(e.target.value) || 1;
                  const newGross = qty * (formData.price_per_ownership || 0);
                  const pct = newGross > 0 && formData.discount_amount > 0
                    ? Number(((formData.discount_amount / newGross) * 100).toFixed(2))
                    : 0;
                  setDiscountPercent(pct > 0 ? String(pct) : '');
                  updatePricing(formData.package_type, qty, formData.discount_amount, formData.price_per_ownership);
                }}
              />
              <Input
                label="Price Per Ownership (BDT)"
                type="number"
                value={formData.price_per_ownership}
                onChange={(e) => {
                  const p = parseFloat(e.target.value) || 0;
                  const newGross = (formData.number_of_ownership || 1) * p;
                  const pct = newGross > 0 && formData.discount_amount > 0
                    ? Number(((formData.discount_amount / newGross) * 100).toFixed(2))
                    : 0;
                  setDiscountPercent(pct > 0 ? String(pct) : '');
                  updatePricing(formData.package_type, formData.number_of_ownership, formData.discount_amount, p);
                }}
              />
              <Input
                label="Special Discount (BDT)"
                type="number"
                value={formData.discount_amount || ''}
                placeholder="0"
                helperText={discountPercent ? `Equals ${discountPercent}% of package` : 'Type amount or choose %'}
                onChange={(e) => {
                  const d = parseFloat(e.target.value) || 0;
                  const gross = (formData.number_of_ownership || 1) * (formData.price_per_ownership || 0);
                  const pct = gross > 0 && d > 0 ? Number(((d / gross) * 100).toFixed(2)) : 0;
                  setDiscountPercent(pct > 0 ? String(pct) : '');
                  updatePricing(formData.package_type, formData.number_of_ownership, d, formData.price_per_ownership);
                }}
              />
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Discount (%)
                </label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <input
                      onKeyDown={(e) => blockNonNumericKeys(e)}
                      type="number"
                      step="0.1"
                      min={0}
                      max={100}
                      value={discountPercent}
                      placeholder="0.0"
                      onChange={(e) => {
                        const valStr = e.target.value;
                        setDiscountPercent(valStr);
                        const val = parseFloat(valStr) || 0;
                        const gross = (formData.number_of_ownership || 1) * (formData.price_per_ownership || 0);
                        const d = Math.round((val / 100) * gross);
                        updatePricing(formData.package_type, formData.number_of_ownership, d, formData.price_per_ownership);
                      }}
                      className="w-full h-10 px-3 pr-7 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#006B3E]/20 focus:border-[#006B3E]"
                    />
                    <span className="absolute right-2.5 top-2.5 text-xs font-semibold text-slate-400 pointer-events-none">
                      %
                    </span>
                  </div>
                  <select
                    aria-label="Discount percentage presets"
                    value={['0', '2', '3', '5', '7.5', '10', '12', '15', '20', '25', '30'].includes(discountPercent) ? discountPercent : ''}
                    onChange={(e) => {
                      const valStr = e.target.value;
                      if (!valStr) return;
                      setDiscountPercent(valStr);
                      const val = parseFloat(valStr) || 0;
                      const gross = (formData.number_of_ownership || 1) * (formData.price_per_ownership || 0);
                      const d = Math.round((val / 100) * gross);
                      updatePricing(formData.package_type, formData.number_of_ownership, d, formData.price_per_ownership);
                    }}
                    className="h-10 px-2 text-xs border border-slate-200 rounded-lg bg-slate-50 text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#006B3E]/20 focus:border-[#006B3E]"
                  >
                    <option value="">Preset</option>
                    <option value="0">0%</option>
                    <option value="2">2%</option>
                    <option value="3">3%</option>
                    <option value="5">5%</option>
                    <option value="7.5">7.5%</option>
                    <option value="10">10%</option>
                    <option value="12">12%</option>
                    <option value="15">15%</option>
                    <option value="20">20%</option>
                    <option value="25">25%</option>
                    <option value="30">30%</option>
                  </select>
                </div>
                <span className="text-[10px] text-slate-400 mt-1 block">
                  Select preset or type custom %
                </span>
              </div>
            </div>

            {/* Calculated Total Box */}
            <div className="bg-[#006B3E]/5 border border-[#006B3E]/20 rounded-xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div>
                <span className="text-xs font-semibold text-slate-600 block">Total Ownership Price</span>
                <span className="text-2xl font-bold text-[#006B3E]">
                  ৳ {formData.total_price.toLocaleString('en-IN')}
                </span>
              </div>
              <div className="text-right sm:max-w-md">
                <span className="text-xs text-slate-500 block">Amount in Words</span>
                <span className="text-xs font-semibold text-slate-800">{formData.amount_in_words || 'Please select an ownership package'}</span>
              </div>
            </div>
          </div>
        )}

        {/* STEP 6: Payment Information */}
        {currentStep === 6 && (() => {
          const bizCode = (currentBusiness?.code || '').toUpperCase().trim();
          const isHospitalOrDfi = bizCode === 'SCH' || bizCode === 'DFI';
          const suggestedMaxEmis = isHospitalOrDfi ? 24 : 36;
          const bookingTotal = Number(formData.booking_money) || 0;
          const tokenPaid = Number(formData.token_money) || 0;
          const bookingRemainingDue = Math.max(0, bookingTotal - tokenPaid);
          const bookingEmiCount = Math.max(1, Number(formData.booking_installment_count) || 1);
          const bookingAllRows: BookingScheduleRow[] = Array.isArray(formData.booking_schedule)
            ? formData.booking_schedule
            : [];
          const bookingRows = bookingAllRows.filter(
            (row) => row.row_type !== 'rest_due'
          );
          const bookingRestRow = findRestDueRow(bookingAllRows);
          const bookingRestDueDate =
            bookingRestRow?.date ||
            defaultRestDueDate(formData.booking_date, bookingEmiCount, 1);
          const bookingInstallmentTotal = sumInstallmentRows(bookingAllRows);
          const bookingRestDueAmount = Math.max(
            0,
            bookingRemainingDue - bookingInstallmentTotal
          );
          const bookingScheduleTotal =
            bookingInstallmentTotal + bookingRestDueAmount;
          const firstBookingEmiAmount = bookingRows[0]?.amount || 0;
          const lastBookingEmiAmount =
            bookingRows[bookingRows.length - 1]?.amount || firstBookingEmiAmount;
          const bookingEmiAmount =
            firstBookingEmiAmount ||
            (bookingEmiCount > 1
              ? Math.floor(bookingRemainingDue / bookingEmiCount)
              : bookingRemainingDue);
          const hasUnevenBookingEmis =
            bookingEmiCount > 1 &&
            bookingRows.length === bookingEmiCount &&
            bookingRows.some(
              (row) => Math.round(Number(row.amount) || 0) !== Math.round(firstBookingEmiAmount)
            );
          const totalRemainingPayable = Math.max(0, formData.total_price - tokenPaid);

          // Regular installment plan mirrors the booking EMI behaviour.
          const installmentIntervalMonths =
            formData.installment_type === 'quarterly' ? 3 :
            formData.installment_type === 'half_yearly' ? 6 :
            formData.installment_type === 'yearly' ? 12 : 1;
          // Derive the rest due from the raw amounts, exactly like the booking
          // section. This also handles older drafts where dues_amount was not stored.
          const restDue = Math.max(
            0,
            (Number(formData.total_price) || 0) -
              Math.max(tokenPaid, bookingTotal)
          );
          const installmentCount = Math.max(0, Number(formData.number_of_installments) || 0);
          const installmentAllRows: BookingScheduleRow[] = Array.isArray(formData.installment_schedule)
            ? formData.installment_schedule
            : [];
          const installmentRows = installmentAllRows.filter(
            (row) => row.row_type !== 'rest_due'
          );
          const installmentRestRow = findRestDueRow(installmentAllRows);
          const installmentRestDueDate =
            installmentRestRow?.date ||
            defaultRestDueDate(
              formData.installment_start_date,
              installmentCount,
              installmentIntervalMonths
            );
          const installmentScheduleTotal = sumInstallmentRows(installmentAllRows);
          const installmentRestDueAmount = Math.max(
            0,
            restDue - installmentScheduleTotal
          );
          const installmentTotalWithRest =
            installmentScheduleTotal + installmentRestDueAmount;
          const firstInstallmentAmount = installmentRows[0]?.amount || 0;
          const lastInstallmentAmount =
            installmentRows[installmentRows.length - 1]?.amount || firstInstallmentAmount;
          const installmentEmiAmount =
            firstInstallmentAmount ||
            (installmentCount > 0 ? Math.floor(restDue / installmentCount) : 0);
          const hasUnevenInstallments =
            installmentCount > 1 &&
            installmentRows.length === installmentCount &&
            installmentRows.some(
              (row) =>
                Math.round(Number(row.amount) || 0) !==
                Math.round(firstInstallmentAmount)
            );

          const bookingRestDateFor = (
            rows: BookingScheduleRow[],
            startDate: string,
            count: number
          ): string =>
            findRestDueRow(rows)?.date ||
            defaultRestDueDate(startDate, count, 1);

          const installmentRestDateFor = (
            rows: BookingScheduleRow[],
            startDate: string,
            count: number,
            interval: number = installmentIntervalMonths
          ): string =>
            findRestDueRow(rows)?.date ||
            defaultRestDueDate(startDate, count, interval);

          const mergeRestDue = (
            rows: BookingScheduleRow[],
            totalDue: number,
            restDate: string
          ): BookingScheduleRow[] => {
            const clean = rows.filter((row) => row.row_type !== 'rest_due');
            return addRestDueRow(
              clean,
              Math.max(0, totalDue - sumInstallmentRows(clean)),
              restDate
            );
          };

          // Update both schedules in one state write so the rest-due rows and
          // any related extras never clobber each other.
          const applySchedules = (
            nextBookingRows: BookingScheduleRow[],
            nextInstallmentRows: BookingScheduleRow[],
            extras: Record<string, unknown> = {}
          ) => {
            const bookingBase =
              nextBookingRows.find((row) => row.row_type !== 'rest_due')?.amount || 0;
            const installmentBase =
              nextInstallmentRows.find((row) => row.row_type !== 'rest_due')?.amount || 0;
            setBookingPerEmiInput(bookingBase > 0 ? String(bookingBase) : '');
            setInstallmentPerEmiInput(
              installmentBase > 0 ? String(installmentBase) : ''
            );
            setFormData({
              ...formData,
              ...extras,
              booking_installment_amount: bookingBase,
              booking_schedule: nextBookingRows,
              installment_amount: installmentBase,
              installment_schedule: nextInstallmentRows,
            });
          };

          const applyBookingRows = (
            rows: BookingScheduleRow[],
            extras: Record<string, unknown> = {},
            totalDue: number = bookingRemainingDue,
            restDate: string = bookingRestDueDate
          ) => {
            applySchedules(
              mergeRestDue(rows, totalDue, restDate),
              installmentAllRows,
              extras
            );
          };

          const applyInstallmentRows = (
            rows: BookingScheduleRow[],
            extras: Record<string, unknown> = {},
            totalDue: number = restDue,
            restDate: string = installmentRestDueDate
          ) => {
            applySchedules(
              bookingAllRows,
              mergeRestDue(rows, totalDue, restDate),
              extras
            );
          };

          const rebuildInstallmentSchedule = (
            remainingDue: number,
            count: number,
            startDate: string,
            desiredPerEmi?: number | null,
            intervalMonths: number = installmentIntervalMonths
          ) => {
            if (count <= 0) {
              return {
                rows: [] as BookingScheduleRow[],
                restDue: 0,
                error: null,
              };
            }
            return buildBookingScheduleRows(
              remainingDue,
              count,
              startDate,
              desiredPerEmi,
              intervalMonths
            );
          };

          const rebuildBookingSchedule = (
            remainingDue: number,
            count: number,
            startDate: string,
            desiredPerEmi?: number | null
          ) =>
            buildBookingScheduleRows(
              remainingDue,
              count,
              startDate,
              desiredPerEmi
            );

          const rebuildAfterPhase1Change = (
            bm: number,
            tm: number,
            extras: Record<string, unknown>
          ) => {
            const effectiveBooking = Math.max(bm, tm);
            const dues = Math.max(0, formData.total_price - effectiveBooking);
            const remainingBk = Math.max(0, bm - tm);

            const bookingBuilt = rebuildBookingSchedule(
              remainingBk,
              bookingEmiCount,
              formData.booking_date,
              isBookingPerEmiCustom
                ? parseFloat(bookingPerEmiInput) || firstBookingEmiAmount || undefined
                : undefined
            );
            const nextBooking = mergeRestDue(
              bookingBuilt.rows,
              remainingBk,
              bookingRestDateFor(bookingAllRows, formData.booking_date, bookingEmiCount)
            );

            const instCount = Math.max(0, Number(formData.number_of_installments) || 0);
            const instBuilt =
              instCount > 0
                ? rebuildInstallmentSchedule(
                    dues,
                    instCount,
                    formData.installment_start_date,
                    isInstallmentPerEmiCustom
                      ? parseFloat(installmentPerEmiInput) ||
                        firstInstallmentAmount ||
                        undefined
                      : undefined
                  )
                : { rows: [] as BookingScheduleRow[], restDue: 0, error: null };
            const datedInstRows = instBuilt.rows.map((row, i) => ({
              ...row,
              date: installmentRows[i]?.date || row.date,
            }));
            const nextInstallments =
              instCount > 0
                ? mergeRestDue(
                    datedInstRows,
                    dues,
                    installmentRestDateFor(
                      installmentAllRows,
                      formData.installment_start_date,
                      instCount
                    )
                  )
                : [];

            setBookingScheduleError(null);
            setInstallmentScheduleError(null);
            applySchedules(nextBooking, nextInstallments, {
              dues_amount: dues,
              ...extras,
            });
          };

          // Handler when Token Money changes
          const handleTokenChange = (tm: number) => {
            rebuildAfterPhase1Change(bookingTotal, tm, { token_money: tm });
          };

          // Handler when Total Booking Money changes
          const handleBookingMoneyChange = (bm: number) => {
            rebuildAfterPhase1Change(bm, tokenPaid, { booking_money: bm });
          };

          // Handler when Booking EMIs count changes
          const handleBookingEmiCountChange = (count: number) => {
            const validCount = Math.max(1, Math.floor(count) || 1);
            const desiredPerEmi = isBookingPerEmiCustom
              ? parseFloat(bookingPerEmiInput) || firstBookingEmiAmount || undefined
              : undefined;
            const built = rebuildBookingSchedule(
              bookingRemainingDue,
              validCount,
              formData.booking_date,
              desiredPerEmi
            );
            const nextBooking = mergeRestDue(
              built.rows,
              bookingRemainingDue,
              defaultRestDueDate(formData.booking_date, validCount, 1)
            );

            // Auto-advance installment start date to start after booking EMIs finish
            const autoInstallmentStartDate = formData.booking_date
              ? addMonthsToDate(formData.booking_date, validCount)
              : formData.installment_start_date;
            const baseInstRows =
              installmentRows.length === installmentCount
                ? installmentRows
                : Array.from({ length: installmentCount }, (_, i) => ({
                    installment_no: i + 1,
                    date: '',
                    amount: installmentEmiAmount,
                  }));
            const datedInstRows =
              autoInstallmentStartDate && installmentCount > 0
                ? baseInstRows.map((row, idx) => ({
                    ...row,
                    installment_no: idx + 1,
                    date: addMonthsToDate(
                      autoInstallmentStartDate,
                      idx * installmentIntervalMonths
                    ),
                  }))
                : installmentRows;
            const nextInstallments =
              installmentCount > 0
                ? mergeRestDue(
                    datedInstRows,
                    restDue,
                    defaultRestDueDate(
                      autoInstallmentStartDate,
                      installmentCount,
                      installmentIntervalMonths
                    )
                  )
                : [];

            setBookingScheduleError(null);
            applySchedules(nextBooking, nextInstallments, {
              booking_installment_count: validCount,
              installment_start_date:
                autoInstallmentStartDate || formData.installment_start_date,
            });
          };

          // Handler when the CR types a per-installment amount. Every
          // installment keeps this value; the remainder goes to Rest Due.
          const handlePerEmiAmountChange = (value: string) => {
            setBookingPerEmiInput(value);
            setIsBookingPerEmiCustom(true);
            const perEmi = parseFloat(value) || 0;
            if (perEmi <= 0) {
              setBookingAmountsLocked(false);
              setBookingScheduleError(null);
              return;
            }
            setBookingAmountsLocked(true);
            const built = buildBookingScheduleRows(
              bookingRemainingDue,
              bookingEmiCount,
              formData.booking_date,
              perEmi
            );
            setBookingScheduleError(null);
            applySchedules(
              mergeRestDue(
                built.rows,
                bookingRemainingDue,
                bookingRestDueDate
              ),
              installmentAllRows
            );
          };

          // Handler when Booking Date changes
          const handleBookingDateChange = (date: string) => {
            const autoInstallmentStartDate = date
              ? addMonthsToDate(date, bookingEmiCount)
              : formData.installment_start_date;

            const baseRows =
              bookingRows.length === bookingEmiCount
                ? bookingRows
                : buildBookingScheduleRows(
                    bookingRemainingDue,
                    bookingEmiCount,
                    date
                  ).rows;
            const datedRows = baseRows.map((row, idx) => ({
              ...row,
              installment_no: idx + 1,
              date: date ? addMonthsToDate(date, idx) : '',
            }));
            const nextBooking = mergeRestDue(
              datedRows,
              bookingRemainingDue,
              date ? defaultRestDueDate(date, bookingEmiCount, 1) : ''
            );

            const baseInstRows =
              installmentRows.length === installmentCount
                ? installmentRows
                : Array.from({ length: installmentCount }, (_, i) => ({
                    installment_no: i + 1,
                    date: '',
                    amount: installmentEmiAmount,
                  }));
            const datedInstRows =
              autoInstallmentStartDate && installmentCount > 0
                ? baseInstRows.map((row, idx) => ({
                    ...row,
                    installment_no: idx + 1,
                    date: addMonthsToDate(
                      autoInstallmentStartDate,
                      idx * installmentIntervalMonths
                    ),
                  }))
                : installmentRows;
            const nextInstallments =
              installmentCount > 0
                ? mergeRestDue(
                    datedInstRows,
                    restDue,
                    autoInstallmentStartDate
                      ? defaultRestDueDate(
                          autoInstallmentStartDate,
                          installmentCount,
                          installmentIntervalMonths
                        )
                      : ''
                  )
                : [];

            applySchedules(nextBooking, nextInstallments, {
              booking_date: date,
              installment_start_date:
                autoInstallmentStartDate || formData.installment_start_date,
            });
          };

          // Handler for editing one row. If a non-last row is edited, the last
          // row is recalculated so the schedule still totals the remaining due.
          const handleBookingRowAmountChange = (idx: number, amount: number) => {
            const rows: BookingScheduleRow[] = Array.from(
              { length: bookingEmiCount },
              (_, i) => {
                const existing = bookingRows[i];
                return {
                  installment_no: i + 1,
                  date:
                    existing?.date ||
                    (formData.booking_date
                      ? addMonthsToDate(formData.booking_date, i)
                      : ''),
                  amount: Number(existing?.amount) || 0,
                };
              }
            );
            rows[idx] = { ...rows[idx], amount };
            const lastIdx = bookingEmiCount - 1;
            const total = rows.reduce(
              (sum, row) => sum + (Number(row.amount) || 0),
              0
            );

            if (total > bookingRemainingDue) {
              if (idx !== lastIdx) {
                const sumBeforeLast = rows
                  .slice(0, lastIdx)
                  .reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
                const lastAmount = bookingRemainingDue - sumBeforeLast;
                rows[lastIdx] = {
                  ...rows[lastIdx],
                  amount: Math.max(0, lastAmount),
                };
                setBookingScheduleError(
                  lastAmount < 0
                    ? `Installments exceed the remaining booking due by ৳ ${Math.abs(
                        lastAmount
                      ).toLocaleString('en-IN')}. Reduce an installment amount.`
                    : null
                );
              } else {
                setBookingScheduleError(
                  `Schedule total ৳ ${total.toLocaleString(
                    'en-IN'
                  )} exceeds the remaining booking due ৳ ${bookingRemainingDue.toLocaleString(
                    'en-IN'
                  )}. Reduce an installment amount.`
                );
              }
            } else {
              setBookingScheduleError(null);
            }

            setIsBookingPerEmiCustom(true);
            applyBookingRows(rows, {}, bookingRemainingDue, bookingRestDueDate);
          };

          // Regular installment count changes rebuild the whole schedule.
          const handleInstallmentCountChange = (count: number) => {
            const validCount = Math.max(0, Math.floor(count) || 0);
            const desiredPerEmi = isInstallmentPerEmiCustom
              ? parseFloat(installmentPerEmiInput) || firstInstallmentAmount || undefined
              : undefined;
            const built = rebuildInstallmentSchedule(
              restDue,
              validCount,
              formData.installment_start_date,
              desiredPerEmi
            );
            const nextInstallments =
              validCount > 0
                ? mergeRestDue(
                    built.rows,
                    restDue,
                    defaultRestDueDate(
                      formData.installment_start_date,
                      validCount,
                      installmentIntervalMonths
                    )
                  )
                : [];
            setInstallmentScheduleError(null);
            applySchedules(bookingAllRows, nextInstallments, {
              number_of_installments: validCount,
            });
          };

          // Frequency changes keep the amounts and regenerate the dates.
          const handleInstallmentFrequencyChange = (type: string) => {
            const interval =
              type === 'quarterly' ? 3 :
              type === 'half_yearly' ? 6 :
              type === 'yearly' ? 12 : 1;
            const desiredPerEmi = isInstallmentPerEmiCustom
              ? parseFloat(installmentPerEmiInput) || firstInstallmentAmount || undefined
              : undefined;
            const built = rebuildInstallmentSchedule(
              restDue,
              installmentCount,
              formData.installment_start_date,
              desiredPerEmi,
              interval
            );
            const nextInstallments =
              installmentCount > 0
                ? mergeRestDue(
                    built.rows,
                    restDue,
                    defaultRestDueDate(
                      formData.installment_start_date,
                      installmentCount,
                      interval
                    )
                  )
                : [];
            setInstallmentScheduleError(null);
            applySchedules(bookingAllRows, nextInstallments, {
              installment_type: type,
            });
          };

          // Start date changes regenerate every row date from the frequency.
          const handleInstallmentStartDateChange = (date: string) => {
            const baseRows: BookingScheduleRow[] =
              installmentRows.length === installmentCount
                ? installmentRows
                : Array.from({ length: installmentCount }, (_, i) => ({
                    installment_no: i + 1,
                    date: '',
                    amount: installmentEmiAmount,
                  }));
            const datedRows = baseRows.map((row, idx) => ({
              ...row,
              installment_no: idx + 1,
              date: date
                ? addMonthsToDate(date, idx * installmentIntervalMonths)
                : '',
            }));
            const nextInstallments =
              installmentCount > 0
                ? mergeRestDue(
                    datedRows,
                    restDue,
                    date
                      ? defaultRestDueDate(
                          date,
                          installmentCount,
                          installmentIntervalMonths
                        )
                      : ''
                  )
                : [];
            applySchedules(bookingAllRows, nextInstallments, {
              installment_start_date: date,
            });
          };

          // Typing a per-installment amount fills all rows; the remainder
          // becomes the Rest Due row.
          const handleInstallmentPerEmiAmountChange = (value: string) => {
            setInstallmentPerEmiInput(value);
            setIsInstallmentPerEmiCustom(true);
            const perEmi = parseFloat(value) || 0;
            if (perEmi <= 0) {
              setInstallmentAmountsLocked(false);
              setInstallmentScheduleError(null);
              return;
            }
            if (installmentCount <= 0) return;
            setInstallmentAmountsLocked(true);
            const built = buildBookingScheduleRows(
              restDue,
              installmentCount,
              formData.installment_start_date,
              perEmi,
              installmentIntervalMonths
            );
            setInstallmentScheduleError(null);
            applySchedules(
              bookingAllRows,
              mergeRestDue(
                built.rows,
                restDue,
                installmentRestDueDate
              )
            );
          };

          // Editing an installment keeps the Rest Due row in sync. If the
          // installments exceed the due, the last row is reduced.
          const handleInstallmentRowAmountChange = (idx: number, amount: number) => {
            if (installmentCount <= 0) return;
            const rows: BookingScheduleRow[] = Array.from(
              { length: installmentCount },
              (_, i) => {
                const existing = installmentRows[i];
                return {
                  installment_no: i + 1,
                  date:
                    existing?.date ||
                    (formData.installment_start_date
                      ? addMonthsToDate(
                          formData.installment_start_date,
                          i * installmentIntervalMonths
                        )
                      : ''),
                  amount: Number(existing?.amount) || 0,
                  row_type: 'installment' as ScheduleRowType,
                };
              }
            );
            rows[idx] = { ...rows[idx], amount };
            const lastIdx = installmentCount - 1;
            const total = rows.reduce(
              (sum, row) => sum + (Number(row.amount) || 0),
              0
            );

            if (total > restDue) {
              if (idx !== lastIdx) {
                const sumBeforeLast = rows
                  .slice(0, lastIdx)
                  .reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
                const lastAmount = restDue - sumBeforeLast;
                rows[lastIdx] = {
                  ...rows[lastIdx],
                  amount: Math.max(0, lastAmount),
                };
                setInstallmentScheduleError(
                  lastAmount < 0
                    ? `Installments exceed the remaining rest due by ৳ ${Math.abs(
                        lastAmount
                      ).toLocaleString('en-IN')}. Reduce an installment amount.`
                    : null
                );
              } else {
                setInstallmentScheduleError(
                  `Schedule total ৳ ${total.toLocaleString(
                    'en-IN'
                  )} exceeds the remaining rest due ৳ ${restDue.toLocaleString(
                    'en-IN'
                  )}. Reduce an installment amount.`
                );
              }
            } else {
              setInstallmentScheduleError(null);
            }

            setIsInstallmentPerEmiCustom(true);
            applyInstallmentRows(rows, {}, restDue, installmentRestDueDate);
          };

          // Rest Due date is editable for both schedules.
          const handleBookingRestDueDateChange = (date: string) => {
            applySchedules(
              mergeRestDue(bookingRows, bookingRemainingDue, date),
              installmentAllRows
            );
          };

          const handleInstallmentRestDueDateChange = (date: string) => {
            applySchedules(
              bookingAllRows,
              mergeRestDue(installmentRows, restDue, date)
            );
          };

          return (
            <div className="space-y-6">
              <div className="border-b border-slate-100 pb-3">
                <h3 className="text-base font-semibold text-slate-900">Step 4: Payment Schedule &amp; Installments</h3>
                <p className="text-xs text-slate-500">
                  Configure token payment, booking money (single or EMIs), and regular installment plan.
                </p>
              </div>

              {/* Part 1: Booking & Token Money (Phase 1) */}
              <div className="p-4 bg-slate-50/70 border border-slate-200 rounded-xl space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      1. Booking &amp; Token Money (Phase 1)
                    </span>
                    <span className="text-[10px] font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                      {bookingEmiCount > 1 ? `${bookingEmiCount} Booking EMIs` : 'Single Booking Payment'}
                    </span>
                  </div>
                  <span className="text-xs font-medium text-slate-500">
                    Total Package: <strong className="text-slate-800">৳ {formData.total_price.toLocaleString('en-IN')}</strong>
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <Input
                    label="Token Money Paid (BDT)"
                    type="number"
                    value={formData.token_money || ''}
                    placeholder="Paid right now"
                    helperText="Deducted from Booking Money"
                    onChange={(e) => handleTokenChange(parseFloat(e.target.value) || 0)}
                  />
                  <Input
                    label="Total Booking Money (BDT)"
                    type="number"
                    value={formData.booking_money || ''}
                    helperText="Official booking commitment"
                    onChange={(e) => handleBookingMoneyChange(parseFloat(e.target.value) || 0)}
                  />
                  <Input
                    label="Number of Booking EMIs"
                    type="number" step="1"
                    min={1}
                    value={formData.booking_installment_count || 1}
                    helperText="1 = Single Payment · 2+ = Monthly EMIs"
                    onChange={(e) => handleBookingEmiCountChange(parseInt(e.target.value) || 1)}
                  />
                  <Input
                    label="Booking Starting Date"
                    type="date"
                    value={formData.booking_date}
                    helperText="Date booking payments start"
                    onChange={(e) => handleBookingDateChange(e.target.value)}
                  />
                </div>

                {/* Phase 1 Live Breakdown Box */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs bg-white p-3 rounded-lg border border-slate-200">
                  <div>
                    <span className="text-slate-500 block text-[11px]">Token Money Paid Today</span>
                    <span className="font-bold text-slate-800 text-sm">
                      ৳ {tokenPaid.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[11px]">Remaining Booking Due</span>
                    <span className="font-bold text-amber-700 text-sm">
                      ৳ {bookingRemainingDue.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[11px]">Booking Payment Schedule</span>
                    <span className="font-bold text-[#006B3E] text-sm">
                      {bookingEmiCount > 1
                        ? hasUnevenBookingEmis
                          ? `${bookingEmiCount} EMIs · ৳ ${firstBookingEmiAmount.toLocaleString(
                              'en-IN'
                            )}/mo, last ৳ ${lastBookingEmiAmount.toLocaleString('en-IN')}`
                          : `${bookingEmiCount} EMIs of ৳ ${bookingEmiAmount.toLocaleString(
                              'en-IN'
                            )}/mo`
                        : `1 Payment on ${formData.booking_date || 'Booking Date'}`}
                    </span>
                  </div>
                </div>

                {/* Dynamic Booking EMI Date & Amount Rows */}
                {bookingEmiCount >= 1 && (
                  <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                        Booking EMI Dates &amp; Amounts ({bookingEmiCount})
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {bookingAmountsLocked
                          ? 'Amounts locked by Per Installment Amount'
                          : 'Editable per installment'}
                      </span>
                    </div>

                    {bookingEmiCount > 1 && (
                      <div className="sm:max-w-xs">
                        <Input
                          label="Per Installment Amount (BDT)"
                          type="number"
                          value={bookingPerEmiInput}
                          onChange={(e) => handlePerEmiAmountChange(e.target.value)}
                          helperText="Each installment keeps this amount. The remainder goes to the Rest Due row."
                          error={bookingScheduleError || undefined}
                        />
                      </div>
                    )}

                    {bookingEmiCount <= 1 && bookingScheduleError && (
                      <p className="text-[11px] font-semibold text-rose-600">
                        {bookingScheduleError}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="text-slate-500">
                        Schedule total:{' '}
                        <strong
                          className={
                            Math.round(bookingScheduleTotal) ===
                            Math.round(bookingRemainingDue)
                              ? 'text-emerald-700'
                              : 'text-rose-600'
                          }
                        >
                          ৳ {bookingScheduleTotal.toLocaleString('en-IN')}
                        </strong>{' '}
                        / Remaining: ৳ {bookingRemainingDue.toLocaleString('en-IN')}
                      </span>
                      {hasUnevenBookingEmis && (
                        <span className="text-[10px] text-amber-700 font-semibold">
                          Last installment adjusted by ৳{' '}
                          {Math.abs(
                            lastBookingEmiAmount - firstBookingEmiAmount
                          ).toLocaleString('en-IN')}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-60 overflow-y-auto pr-1">
                      {Array.from({ length: bookingEmiCount }, (_, idx) => {
                        const row = bookingRows[idx] || {
                          installment_no: idx + 1,
                          date: formData.booking_date ? addMonthsToDate(formData.booking_date, idx) : '',
                          amount: bookingEmiAmount,
                        };
                        return (
                          <div key={idx} className="flex items-center gap-2 bg-slate-50 p-2 rounded-lg border border-slate-200/80">
                            <span className="text-[11px] font-mono font-bold text-slate-500 w-6 shrink-0">#{idx + 1}</span>
                            <DateInput
                              wrapperClassName="flex-1 min-w-0"
                              value={row.date || ''}
                              onChange={(e) => {
                                const updated = Array.from({ length: bookingEmiCount }, (_, i) => {
                                  const existing = bookingRows[i] || {
                                    installment_no: i + 1,
                                    date: formData.booking_date ? addMonthsToDate(formData.booking_date, i) : '',
                                    amount: bookingEmiAmount,
                                  };
                                  return i === idx ? { ...existing, date: e.target.value } : existing;
                                });
                                applyBookingRows(updated, {}, bookingRemainingDue, bookingRestDueDate);
                              }}
                              className="flex-1 min-w-0 px-2 py-1 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:ring-1 focus:ring-[#006B3E]"
                            />
                            <input
                              onKeyDown={(e) => blockNonNumericKeys(e)}
                              type="number"
                              value={row.amount ?? ''}
                              placeholder="Amount"
                              readOnly={bookingAmountsLocked}
                              title={bookingAmountsLocked ? 'Set by the per-installment amount field' : undefined}
                              onChange={(e) =>
                                handleBookingRowAmountChange(
                                  idx,
                                  parseFloat(e.target.value) || 0
                                )
                              }
                              className={`w-24 px-2 py-1 text-xs border rounded font-mono focus:outline-none focus:ring-1 focus:ring-[#006B3E] ${
                                bookingAmountsLocked
                                  ? 'bg-slate-100 text-slate-500 cursor-not-allowed'
                                  : 'bg-white'
                              } ${
                                idx === bookingEmiCount - 1 &&
                                Math.round(row.amount || 0) !==
                                  Math.round(firstBookingEmiAmount)
                                  ? 'border-amber-400'
                                  : 'border-slate-300'
                              }`}
                            />
                          </div>
                        );
                      })}
                    </div>

                    {/* Rest Due row sits after the last booking EMI */}
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-amber-50/70 border border-amber-200 rounded-lg p-2">
                      <span className="text-[11px] font-bold text-amber-900 uppercase tracking-wider shrink-0">
                        Rest Due (After Last EMI)
                      </span>
                      <DateInput
                        wrapperClassName="w-40"
                        aria-label="Booking Rest Due date"
                        value={bookingRestDueDate}
                        onChange={(e) => handleBookingRestDueDateChange(e.target.value)}
                        className="px-2 py-1 text-xs bg-white border border-amber-300 rounded focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                      <span className="text-[11px] text-amber-900 sm:ml-auto">
                        Amount:{' '}
                        <strong className="font-mono text-sm">
                          ৳ {bookingRestDueAmount.toLocaleString('en-IN')}
                        </strong>
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Part 2: Regular Installment Plan on Remaining Rest Amount (Phase 2) */}
              <div className="p-4 bg-slate-50/70 border border-slate-200 rounded-xl space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                        2. Regular Installment Plan (Phase 2 - Remaining Rest Amount)
                      </span>
                      <span className="text-[10px] font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-200">
                        Starts After Booking Money
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-500 block mt-0.5">
                      Standard guideline: ~{suggestedMaxEmis} EMIs for {currentBusiness?.name || 'this division'} (flexible, not locked)
                    </span>
                  </div>
                  <span className="text-xs font-semibold text-amber-700 bg-amber-50 px-2.5 py-1 rounded border border-amber-200 self-start sm:self-auto">
                    Rest Dues: ৳ {restDue.toLocaleString('en-IN')}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <Select
                    label="Installment Frequency"
                    value={formData.installment_type}
                    onChange={(e) => handleInstallmentFrequencyChange(e.target.value)}
                    options={[
                      { value: 'monthly', label: 'Monthly' },
                      { value: 'quarterly', label: 'Quarterly' },
                      { value: 'half_yearly', label: 'Half-Yearly' },
                      { value: 'yearly', label: 'Yearly' },
                    ]}
                  />
                  <Input
                    label="Number of Installments (EMIs)"
                    type="number" step="1"
                    min={0}
                    value={formData.number_of_installments || ''}
                    placeholder="e.g. 12, 24, 36"
                    helperText={`Flexible count (guideline ~${suggestedMaxEmis} EMIs)`}
                    onChange={(e) =>
                      handleInstallmentCountChange(parseInt(e.target.value) || 0)
                    }
                  />
                  {installmentCount > 1 && (
                    <Input
                      label="Per Installment Amount (BDT)"
                      type="number"
                      value={installmentPerEmiInput}
                      onChange={(e) => handleInstallmentPerEmiAmountChange(e.target.value)}
                      helperText="Each installment keeps this amount. The remainder goes to the Rest Due row."
                      error={installmentScheduleError || undefined}
                    />
                  )}
                  <Input
                    label="Installment Starting Date"
                    type="date"
                    value={formData.installment_start_date}
                    helperText="Starts after booking payments complete"
                    onChange={(e) => handleInstallmentStartDateChange(e.target.value)}
                  />
                </div>

                {installmentCount <= 1 && installmentScheduleError && (
                  <p className="text-[11px] font-semibold text-rose-600">
                    {installmentScheduleError}
                  </p>
                )}

                {/* Dynamic Regular Installment Date & Amount Rows */}
                {installmentCount > 0 && (
                  <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                        Installment Dates &amp; Amounts ({installmentCount})
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {installmentAmountsLocked
                          ? 'Amounts locked by Per Installment Amount'
                          : 'Editable per installment'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="text-slate-500">
                        Schedule total:{' '}
                        <strong
                          className={
                            Math.round(installmentTotalWithRest) ===
                            Math.round(restDue)
                              ? 'text-emerald-700'
                              : 'text-rose-600'
                          }
                        >
                          ৳ {installmentTotalWithRest.toLocaleString('en-IN')}
                        </strong>{' '}
                        / Remaining: ৳ {restDue.toLocaleString('en-IN')}
                      </span>
                      {hasUnevenInstallments && (
                        <span className="text-[10px] text-amber-700 font-semibold">
                          Last installment adjusted by ৳{' '}
                          {Math.abs(
                            lastInstallmentAmount - firstInstallmentAmount
                          ).toLocaleString('en-IN')}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-72 overflow-y-auto pr-1">
                      {Array.from({ length: installmentCount }, (_, idx) => {
                        const row = installmentRows[idx] || {
                          installment_no: idx + 1,
                          date: formData.installment_start_date
                            ? addMonthsToDate(
                                formData.installment_start_date,
                                idx * installmentIntervalMonths
                              )
                            : '',
                          amount: installmentEmiAmount,
                        };
                        return (
                          <div key={idx} className="flex items-center gap-2 bg-slate-50 p-2 rounded-lg border border-slate-200/80">
                            <span className="text-[11px] font-mono font-bold text-slate-500 w-7 shrink-0">#{idx + 1}</span>
                            <DateInput
                              wrapperClassName="flex-1 min-w-0"
                              value={row.date || ''}
                              onChange={(e) => {
                                const updated = Array.from({ length: installmentCount }, (_, i) => {
                                  const existing = installmentRows[i] || {
                                    installment_no: i + 1,
                                    date: formData.installment_start_date
                                      ? addMonthsToDate(
                                          formData.installment_start_date,
                                          i * installmentIntervalMonths
                                        )
                                      : '',
                                    amount: installmentEmiAmount,
                                  };
                                  return i === idx ? { ...existing, date: e.target.value } : existing;
                                });
                                applyInstallmentRows(updated, {}, restDue, installmentRestDueDate);
                              }}
                              className="flex-1 min-w-0 px-2 py-1 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:ring-1 focus:ring-[#006B3E]"
                            />
                            <input
                              onKeyDown={(e) => blockNonNumericKeys(e)}
                              type="number"
                              value={row.amount ?? ''}
                              placeholder="Amount"
                              readOnly={installmentAmountsLocked}
                              title={installmentAmountsLocked ? 'Set by the per-installment amount field' : undefined}
                              onChange={(e) =>
                                handleInstallmentRowAmountChange(
                                  idx,
                                  parseFloat(e.target.value) || 0
                                )
                              }
                              className={`w-24 px-2 py-1 text-xs border rounded font-mono focus:outline-none focus:ring-1 focus:ring-[#006B3E] ${
                                installmentAmountsLocked
                                  ? 'bg-slate-100 text-slate-500 cursor-not-allowed'
                                  : 'bg-white'
                              } ${
                                idx === installmentCount - 1 &&
                                Math.round(row.amount || 0) !==
                                  Math.round(firstInstallmentAmount)
                                  ? 'border-amber-400'
                                  : 'border-slate-300'
                              }`}
                            />
                          </div>
                        );
                      })}
                    </div>

                    {/* Rest Due row sits after the last regular installment */}
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-amber-50/70 border border-amber-200 rounded-lg p-2">
                      <span className="text-[11px] font-bold text-amber-900 uppercase tracking-wider shrink-0">
                        Rest Due (After Last EMI)
                      </span>
                      <DateInput
                        wrapperClassName="w-40"
                        aria-label="Regular Rest Due date"
                        value={installmentRestDueDate}
                        onChange={(e) => handleInstallmentRestDueDateChange(e.target.value)}
                        className="px-2 py-1 text-xs bg-white border border-amber-300 rounded focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                      <span className="text-[11px] text-amber-900 sm:ml-auto">
                        Amount:{' '}
                        <strong className="font-mono text-sm">
                          ৳ {installmentRestDueAmount.toLocaleString('en-IN')}
                        </strong>
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Summary Balance Card */}
              <div className="bg-[#006B3E]/5 border border-[#006B3E]/20 rounded-xl p-4 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                <div className="space-y-1">
                  <span className="text-xs text-slate-500 block">Total Remaining Outstanding (Payable)</span>
                  <span className="text-2xl font-bold text-[#006B3E]">
                    ৳ {totalRemainingPayable.toLocaleString('en-IN')}
                  </span>
                  <div className="text-[11px] text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5">
                    <span>Total Package: <strong>৳ {formData.total_price.toLocaleString('en-IN')}</strong></span>
                    <span>·</span>
                    <span>Paid Token Today: <strong className="text-emerald-700">৳ {tokenPaid.toLocaleString('en-IN')}</strong></span>
                  </div>
                </div>

                <div className="text-left md:text-right border-t md:border-t-0 pt-2 md:pt-0 border-slate-200/60 w-full md:w-auto">
                  <span className="text-xs text-slate-500 block">Two-Phase Schedule Summary</span>
                  <div className="text-xs font-semibold text-slate-800 space-y-0.5">
                    <div>
                      <span className="text-slate-500 font-normal">Phase 1 (Booking): </span>
                      {bookingEmiCount > 1
                        ? hasUnevenBookingEmis
                          ? `${bookingEmiCount} EMIs · ৳ ${firstBookingEmiAmount.toLocaleString(
                              'en-IN'
                            )}/mo, last ৳ ${lastBookingEmiAmount.toLocaleString(
                              'en-IN'
                            )} (৳ ${bookingRemainingDue.toLocaleString('en-IN')} due)`
                          : `${bookingEmiCount} EMIs of ৳ ${bookingEmiAmount.toLocaleString(
                              'en-IN'
                            )} (৳ ${bookingRemainingDue.toLocaleString('en-IN')} due)`
                        : `৳ ${bookingRemainingDue.toLocaleString('en-IN')} on ${formData.booking_date || 'Booking Date'}`}
                    </div>
                    <div>
                      <span className="text-slate-500 font-normal">Phase 2 (Rest Dues): </span>
                      {installmentCount > 0
                        ? `${
                            hasUnevenInstallments
                              ? `${installmentCount} EMIs · ৳ ${firstInstallmentAmount.toLocaleString(
                                  'en-IN'
                                )}, last ৳ ${lastInstallmentAmount.toLocaleString(
                                  'en-IN'
                                )}`
                              : `${installmentCount} EMIs of ৳ ${installmentEmiAmount.toLocaleString(
                                  'en-IN'
                                )}`
                          }${
                            installmentRestDueAmount > 0
                              ? ` + Rest Due ৳ ${installmentRestDueAmount.toLocaleString(
                                  'en-IN'
                                )}`
                              : ''
                          } (৳ ${restDue.toLocaleString('en-IN')} due)`
                        : 'Lump sum / Not scheduled'}
                    </div>
                    {formData.installment_start_date && (
                      <div className="text-[10px] text-emerald-700 font-medium">
                        Phase 2 starts on {formData.installment_start_date} (after Phase 1 finishes)
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        {/* STEP 7: Documents & Attachments */}
        {currentStep === 7 && (
          <div className="space-y-6">
            <div className="border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">Step 7: Document Uploads &amp; Attachments</h3>
              <p className="text-xs text-slate-500">
                Upload clear scanned copies or photographs (JPG, PNG, PDF up to 10MB). Uploaded items can be previewed immediately.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {[
                { type: 'applicant_photo', label: 'Applicant Photograph', required: true, hint: 'Passport size clear photo' },
                { type: 'nid_front', label: 'NID Front / Passport Page', required: true, hint: 'Clear photo or scan' },
                { type: 'nid_back', label: 'NID Back Side', required: false, hint: 'Back side of NID card' },
                { type: 'nominee_photo', label: 'Nominee Photograph', required: true, hint: 'Nominee passport size photo' },
                { type: 'nominee_nid', label: 'Nominee NID Front / Passport', required: true, hint: 'Nominee identity document' },
                { type: 'nominee_nid_back', label: 'Nominee NID Back Side', required: false, hint: 'Back side of nominee NID card' },
                { type: 'tin_certificate', label: 'e-TIN Certificate', required: false, hint: 'Official TIN certificate copy' },
              ].map((doc) => {
                const uploaded = uploadedDocs[doc.type];
                const isCurrentUploading = uploadingDocType === doc.type;
                const isImage = isImageDoc(uploaded);
                const isPdf = isPdfDoc(uploaded);

                return (
                  <div
                    key={doc.type}
                    className={`p-3.5 sm:p-4 border rounded-2xl bg-white flex flex-col justify-between transition-all duration-200 ${
                      uploaded
                        ? 'border-emerald-200 shadow-2xs ring-1 ring-emerald-500/10'
                        : doc.required
                        ? 'border-slate-200 hover:border-slate-300 shadow-2xs'
                        : 'border-slate-200/80 bg-slate-50/30'
                    }`}
                  >
                    <div>
                      {/* Card Header */}
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-bold text-slate-800 flex items-center gap-1">
                          {doc.label} {doc.required && <span className="text-rose-500">*</span>}
                        </span>
                        {uploaded ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                            <Icons.Check className="w-2.5 h-2.5 text-emerald-600" />
                            Uploaded
                          </span>
                        ) : (
                          doc.required ? (
                            <span className="text-[10px] font-medium text-slate-400">Required</span>
                          ) : (doc.type === 'nid_back' || doc.type === 'nominee_nid_back') ? null : (
                            <span className="text-[10px] font-medium text-slate-400">Optional</span>
                          )
                        )}
                      </div>

                      {/* Document Preview Box (When Uploaded) */}
                      {uploaded ? (
                        <div className="mb-3 space-y-2">
                          {isImage && uploaded.url ? (
                            /* Image Preview Thumbnail with quick action overlay */
                            <div className="relative h-36 w-full rounded-xl overflow-hidden bg-slate-100 border border-slate-200 group">
                              <img
                                src={uploaded.url}
                                alt={doc.label}
                                className="w-full h-full object-cover object-center transition-transform duration-300 group-hover:scale-105"
                              />
                              <div className="absolute inset-0 bg-slate-900/40 opacity-0 group-hover:opacity-100 sm:transition-opacity flex items-center justify-center gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPreviewModalDoc({
                                      title: doc.label,
                                      name: uploaded.name,
                                      url: uploaded.url,
                                      mimeType: uploaded.mimeType,
                                    })
                                  }
                                  className="px-2.5 py-1.5 bg-white/95 text-slate-800 rounded-lg text-xs font-semibold shadow-md flex items-center gap-1 hover:bg-white transition-colors"
                                >
                                  <Icons.Eye className="w-3.5 h-3.5 text-[#006B3E]" />
                                  <span>Preview</span>
                                </button>
                              </div>
                            </div>
                          ) : isPdf ? (
                            /* PDF Preview Card */
                            <div
                              onClick={() =>
                                setPreviewModalDoc({
                                  title: doc.label,
                                  name: uploaded.name,
                                  url: uploaded.url,
                                  mimeType: uploaded.mimeType,
                                })
                              }
                              className="h-36 w-full rounded-xl border border-rose-200 bg-rose-50/40 p-3 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-rose-50 transition-colors group"
                            >
                              <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center mb-1.5 group-hover:scale-110 transition-transform">
                                <Icons.FileText className="w-5 h-5" />
                              </div>
                              <span className="text-[11px] font-bold text-rose-800 uppercase tracking-wide">
                                PDF Document
                              </span>
                              <span className="text-[10px] text-slate-600 line-clamp-1 max-w-[90%] mt-0.5 font-medium">
                                {uploaded.name}
                              </span>
                              <span className="mt-2 text-[10px] font-bold text-rose-700 bg-white px-2 py-0.5 rounded border border-rose-200 inline-flex items-center gap-1">
                                <Icons.Eye className="w-3 h-3" /> Click to Preview
                              </span>
                            </div>
                          ) : (
                            /* Other Format */
                            <div
                              onClick={() =>
                                setPreviewModalDoc({
                                  title: doc.label,
                                  name: uploaded.name,
                                  url: uploaded.url,
                                  mimeType: uploaded.mimeType,
                                })
                              }
                              className="h-36 w-full rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-slate-100 transition-colors"
                            >
                              <Icons.FileText className="w-8 h-8 text-slate-400 mb-1" />
                              <span className="text-[11px] font-semibold text-slate-700 line-clamp-1">
                                {uploaded.name}
                              </span>
                              <span className="text-[10px] text-slate-400 mt-1">Tap to preview</span>
                            </div>
                          )}

                          {/* File Details Strip */}
                          <div className="flex items-center justify-between text-[11px] text-slate-500 px-0.5">
                            <span className="truncate max-w-[170px] font-medium text-slate-700" title={uploaded.name}>
                              {uploaded.name}
                            </span>
                            {uploaded.size ? (
                              <span className="shrink-0 text-slate-400 text-[10px]">
                                {formatFileSize(uploaded.size)}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      ) : (
                        /* Empty State Upload Dropzone */
                        <div className="mb-3 border-2 border-dashed border-slate-200 rounded-xl p-4 text-center bg-slate-50/50 hover:bg-slate-50 transition-colors">
                          <Icons.Upload className="w-6 h-6 text-slate-400 mx-auto mb-1.5" />
                          <p className="text-[11px] font-semibold text-slate-700">Tap to upload file</p>
                          <p className="text-[10px] text-slate-400 mt-0.5">JPG, PNG, PDF up to 10MB</p>
                        </div>
                      )}
                    </div>

                    {/* Card Actions */}
                    <div className="pt-2 border-t border-slate-100 flex items-center gap-2">
                      {uploaded && (
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewModalDoc({
                              title: doc.label,
                              name: uploaded.name,
                              url: uploaded.url,
                              mimeType: uploaded.mimeType,
                            })
                          }
                          className="flex-1 py-1.5 px-2 border border-slate-200 hover:border-slate-300 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center justify-center gap-1.5"
                        >
                          <Icons.Eye className="w-3.5 h-3.5 text-[#006B3E]" />
                          <span>Preview</span>
                        </button>
                      )}

                      <label
                        className={`cursor-pointer inline-flex items-center justify-center px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                          uploaded
                            ? 'flex-1 border border-slate-300 text-slate-700 bg-white hover:bg-slate-50'
                            : 'w-full bg-[#006B3E] hover:bg-[#005230] text-white shadow-2xs'
                        }`}
                      >
                        {isCurrentUploading ? (
                          <span className="inline-flex items-center gap-1.5">
                            <Icons.Spinner className="w-3.5 h-3.5 text-current animate-spin" />
                            <span>Uploading...</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5">
                            <Icons.Upload className="w-3.5 h-3.5" />
                            <span>{uploaded ? 'Replace' : 'Upload File'}</span>
                          </span>
                        )}
                        <input
                          type="file"
                          accept="image/*,application/pdf"
                          className="hidden"
                          disabled={isCurrentUploading}
                          onChange={(e) => handleFileUpload(doc.type, e)}
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* STEP 8: Declaration & Review */}
        {currentStep === 8 && (
          <div className="space-y-6">
            <div className="border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">Step 5: Declaration &amp; Final Review</h3>
              <p className="text-xs text-slate-500">
                Review your application thoroughly and agree to Sunset Group terms.
              </p>
            </div>

            {/* Terms Viewer */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 max-h-56 overflow-y-auto text-xs text-slate-700 space-y-2">
              <h4 className="font-bold text-slate-900">
                Terms and Conditions — {currentBusiness.name} (Version {terms?.version || '1.0'})
              </h4>
              <p>
                {terms?.content ||
                  '1. The applicant hereby declares that all information given in this application is true, accurate, and complete. 2. Allocation of ownership shares is subject to timely payments of booking money and installments. 3. Ownership rights, certificates, and dividends will be issued strictly in accordance with company bylaws. 4. In case of cancellation or default, refund guidelines of Sunset Group will strictly apply.'}
              </p>
            </div>

            {/* Declaration Checkbox */}
            <div className="p-4 bg-emerald-50/50 border border-emerald-200 rounded-xl">
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formData.declaration_accepted}
                  onChange={(e) => setFormData({ ...formData, declaration_accepted: e.target.checked })}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#006B3E] focus:ring-[#006B3E]"
                />
                <span className="text-xs text-slate-800 leading-relaxed">
                  I solemnly declare that the particulars furnished above are true and correct to the best of my knowledge and belief. I agree to abide by the rules and regulations of Sunset Group and {currentBusiness.name}.
                </span>
              </label>
              {errors.declaration && (
                <p className="text-xs text-rose-600 font-semibold mt-2">{errors.declaration}</p>
              )}
            </div>

            {/* Structured Summary Review */}
            <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 text-xs">
              <div className="p-3 bg-slate-50 font-bold text-slate-800 flex items-center justify-between">
                <span>Application Overview &amp; Verification</span>
                <span className="text-[11px] text-slate-500 font-normal">Click review below to confirm submission</span>
              </div>
              <div className="p-3 grid grid-cols-2 sm:grid-cols-4 gap-2">
                <span className="text-slate-500">Applicant:</span>
                <span className="font-semibold text-slate-900">{formData.full_name_en}</span>
                <span className="text-slate-500">Mobile:</span>
                <span className="font-semibold text-slate-900">{formData.mobile_number}</span>
                <span className="text-slate-500">NID / Passport:</span>
                <span className="font-semibold text-slate-900">{formData.nid_or_passport}</span>
                <span className="text-slate-500">DOB:</span>
                <span className="font-semibold text-slate-900">{formData.date_of_birth}</span>
                <span className="text-slate-500">Division / Form Type:</span>
                <span className="font-semibold text-slate-900">
                  {formData.division_name === 'Others'
                    ? formData.division_name_custom || 'Others'
                    : formData.division_name || '—'}
                </span>
              </div>
              <div className="p-3 grid grid-cols-2 sm:grid-cols-4 gap-2">
                <span className="text-slate-500">Package:</span>
                <span className="font-semibold text-slate-900">{formData.package_type} ({formData.number_of_ownership} Share)</span>
                <span className="text-slate-500">Total Price:</span>
                <span className="font-bold text-[#006B3E]">৳ {formData.total_price.toLocaleString('en-IN')}</span>
                <span className="text-slate-500">Booking Money (Phase 1):</span>
                <span className="font-semibold text-slate-900">
                  ৳ {formData.booking_money.toLocaleString('en-IN')}
                  {formData.booking_installment_count > 1
                    ? (() => {
                        const allRows = Array.isArray(formData.booking_schedule)
                          ? formData.booking_schedule
                          : [];
                        const rows = allRows.filter(
                          (row) => row.row_type !== 'rest_due'
                        );
                        const restDueAmount = Number(
                          allRows.find((row) => row.row_type === 'rest_due')?.amount
                        ) || 0;
                        const first =
                          Number(rows[0]?.amount) ||
                          Number(formData.booking_installment_amount) ||
                          0;
                        const last =
                          Number(rows[rows.length - 1]?.amount) || first;
                        const uneven = rows.some(
                          (row) =>
                            Math.round(Number(row.amount) || 0) !==
                            Math.round(first)
                        );
                        const base = uneven
                          ? ` (${formData.booking_installment_count} EMIs · ৳ ${first.toLocaleString(
                              'en-IN'
                            )}/mo, last ৳ ${last.toLocaleString('en-IN')})`
                          : ` (${formData.booking_installment_count} EMIs @ ৳ ${first.toLocaleString(
                              'en-IN'
                            )})`;
                        return `${base}${
                          restDueAmount > 0
                            ? ` + Rest Due ৳ ${restDueAmount.toLocaleString('en-IN')}`
                            : ''
                        }`;
                      })()
                    : formData.token_money > 0
                    ? ` (Token: ৳ ${formData.token_money.toLocaleString('en-IN')})`
                    : ''}
                </span>
                <span className="text-slate-500">Rest Dues (Phase 2):</span>
                <span className="font-semibold text-slate-900">
                  ৳ {formData.dues_amount.toLocaleString('en-IN')}
                  {formData.number_of_installments > 0
                    ? ` (${formData.number_of_installments} EMIs ${formData.installment_start_date ? `from ${formData.installment_start_date}` : ''})`
                    : ''}
                </span>
              </div>
              <div className="p-3 grid grid-cols-2 sm:grid-cols-4 gap-2">
                <span className="text-slate-500">Primary Nominee (Phase 2):</span>
                <span className="font-semibold text-slate-900">{formData.nominees?.[0]?.full_name || '—'}</span>
                <span className="text-slate-500">Relation:</span>
                <span className="font-semibold text-slate-900">{formData.nominees?.[0]?.relation || '—'}</span>
                <span className="text-slate-500">Bank Account (Optional):</span>
                <span className="font-semibold text-slate-900">{formData.bank_name || '—'}</span>
                <span className="text-slate-500">Branch:</span>
                <span className="font-semibold text-slate-900">{formData.branch_name || '—'}</span>
              </div>
              {/* Uploaded Documents List in Step 8 */}
              <div className="p-3">
                <span className="text-slate-500 font-semibold block mb-2">Uploaded Attachments (Phase 2, optional):</span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {[
                    { type: 'applicant_photo', label: 'Applicant Photo' },
                    { type: 'nid_front', label: 'NID Front' },
                    { type: 'nid_back', label: 'NID Back' },
                    { type: 'nominee_photo', label: 'Nominee Photo' },
                    { type: 'nominee_nid', label: 'Nominee NID Front' },
                    { type: 'nominee_nid_back', label: 'Nominee NID Back' },
                    { type: 'tin_certificate', label: 'e-TIN' },
                  ].map((doc) => {
                    const uploaded = getUploadedDoc(doc.type);
                    const isImage = isImageDoc(uploaded);
                    const isPdf = isPdfDoc(uploaded);

                    return (
                      <div
                        key={doc.type}
                        className="flex items-center justify-between p-2 rounded-xl bg-slate-50 border border-slate-200/80 gap-2"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {uploaded ? (
                            isImage && uploaded.url ? (
                              <img
                                src={uploaded.url}
                                alt={doc.label}
                                className="w-8 h-8 rounded-lg object-cover border border-slate-200 shrink-0"
                              />
                            ) : isPdf ? (
                              <div className="w-8 h-8 rounded-lg bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
                                <Icons.FileText className="w-4 h-4" />
                              </div>
                            ) : (
                              <div className="w-8 h-8 rounded-lg bg-slate-200 text-slate-600 flex items-center justify-center shrink-0">
                                <Icons.FileText className="w-4 h-4" />
                              </div>
                            )
                          ) : (
                            <div className="w-8 h-8 rounded-lg border border-dashed border-slate-300 flex items-center justify-center shrink-0 text-slate-400">
                              <Icons.Upload className="w-3.5 h-3.5" />
                            </div>
                          )}
                          <span className="text-slate-700 font-medium truncate">{doc.label}:</span>
                        </div>
                        {uploaded ? (
                          <span className="text-emerald-700 font-semibold truncate text-[11px] shrink-0">
                            ✓ {uploaded.name}
                          </span>
                        ) : (
                          <span className="text-slate-400 italic text-[11px] shrink-0">Not uploaded</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Quick Action Banner on Step 8 */}
            <div className="p-3.5 sm:p-4 bg-emerald-50/80 border border-emerald-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h4 className="text-xs font-bold text-emerald-950">Ready to complete and confirm?</h4>
                <p className="text-[11px] text-emerald-700 mt-0.5">
                  Make sure you have accepted the declaration above, then click below to review your full application before submission.
                </p>
              </div>
              <Button
                variant="primary"
                size="md"
                onClick={() => {
                  if (validateAllBeforeSubmit()) {
                    setIsReviewModalOpen(true);
                  }
                }}
                isLoading={isSubmitting}
                leftIcon={<Icons.Check className="w-4 h-4" />}
                className="w-full sm:w-auto shrink-0 justify-center font-bold bg-[#006B3E] hover:bg-[#005230] shadow-sm text-xs sm:text-sm min-h-[42px]"
              >
                Review &amp; Submit Application
              </Button>
            </div>
          </div>
        )}

        {/* STEP 9: Confirmation */}
        {currentStep === 9 && (
          <div className="text-center py-8 space-y-4 max-w-md mx-auto">
            <div className="w-16 h-16 bg-emerald-100 text-[#006B3E] rounded-full flex items-center justify-center mx-auto">
              <Icons.CheckCircle className="w-10 h-10" />
            </div>
            <h3 className="text-xl font-bold text-slate-900">Application Submitted Successfully</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Your application has been received and forwarded to our Customer Relations team for document verification.
            </p>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 my-4">
              <span className="text-xs text-slate-500 block">Application Reference Number</span>
              <span className="text-lg font-mono font-bold text-[#006B3E] mt-1 block">
                {referenceNumber || existingApplication?.reference_number || (existingApplication as any)?.application_number || 'SKH-2026-00003'}
              </span>
              <div className="mt-3 flex items-center justify-center gap-2">
                <Badge status="submitted">Submitted</Badge>
                <span className="text-xs text-slate-400">&bull;</span>
                <span className="text-xs text-slate-500">{new Date().toLocaleDateString()}</span>
              </div>
            </div>

            {activatedCreds && (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 text-left text-xs space-y-2">
                <div className="font-bold text-emerald-950 flex items-center justify-between">
                  <span>Customer Account &amp; Credentials Created</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={() =>
                      openSmsWithCredentials({
                        phone: activatedCreds.phone,
                        customerName: activatedCreds.customerName,
                        tempPassword: activatedCreds.tempPassword,
                        referenceNumber: activatedCreds.referenceNumber,
                        businessCode: currentBusiness?.code,
                      })
                    }
                    className="bg-[#008751] hover:bg-[#006B3E] text-white font-bold text-xs px-3 py-1 h-7"
                  >
                    Send SMS
                  </Button>
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono bg-white/80 p-2.5 rounded-lg border border-emerald-100">
                  <div>
                    <span className="text-slate-500 block text-[10px]">Login Mobile:</span>
                    <span className="font-bold text-[#008751]">{activatedCreds.phone}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[10px]">Password:</span>
                    <span className="font-bold text-slate-900">{activatedCreds.tempPassword}</span>
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-3 pt-2">
              <Button
                variant="outline"
                className="flex-1 font-bold text-slate-800 border-slate-300 hover:bg-slate-50"
                onClick={() => setIsReceiptModalOpen(true)}
                leftIcon={<Icons.Printer className="w-4 h-4 text-[#006B3E]" />}
              >
                Print / Save Receipt
              </Button>
              <Button
                variant="primary"
                className="flex-1"
                onClick={() => {
                  const role = user?.role;
                  if (role === 'cr') router.push('/cr/dashboard');
                  else if (role === 'admin' || role === 'subadmin') router.push('/admin/dashboard');
                  else if (role === 'sales') router.push('/sales/dashboard');
                  else if (role === 'accounts') router.push('/accounts/dashboard');
                  else router.push('/customer/dashboard');
                }}
                rightIcon={<Icons.ArrowRight className="w-4 h-4" />}
              >
                Go to Dashboard
              </Button>
            </div>
          </div>
        )}

        {/* Navigation Buttons */}
        {currentStep < 9 && (
          <div className="mt-8 pt-5 border-t border-slate-200 w-full">
            {/* Mobile Layout (< sm): App-like full width primary button & balanced secondary controls */}
            <div className="sm:hidden flex flex-col gap-2.5 w-full">
              {/* Primary Action Button */}
              <div>
                {currentStep < 8 ? (
                  <Button
                    variant="primary"
                    size="md"
                    onClick={handleNext}
                    rightIcon={<Icons.ArrowRight className="w-4 h-4" />}
                    className="w-full justify-center text-sm font-bold shadow-md bg-[#006B3E] hover:bg-[#005230] min-h-[44px]"
                  >
                    Next Step
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    size="md"
                    onClick={() => {
                      if (validateAllBeforeSubmit()) {
                        setIsReviewModalOpen(true);
                      }
                    }}
                    isLoading={isSubmitting}
                    leftIcon={<Icons.Check className="w-4 h-4" />}
                    className="w-full justify-center text-sm font-bold shadow-md bg-[#006B3E] hover:bg-[#005230] min-h-[46px]"
                  >
                    Review &amp; Submit Application
                  </Button>
                )}
              </div>

              {/* Secondary Controls: Previous and Save Draft */}
              <div className="flex items-center gap-2">
                {currentStep > 1 && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handlePrev}
                    leftIcon={<Icons.ArrowLeft className="w-3.5 h-3.5" />}
                    className="flex-1 justify-center text-xs text-slate-700 border-slate-200 min-h-[38px]"
                  >
                    Previous
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleSaveDraft(false)}
                  isLoading={isSavingDraft}
                  leftIcon={<Icons.FileText className="w-3.5 h-3.5" />}
                  className="flex-1 justify-center text-xs text-slate-600 hover:text-slate-900 border border-slate-200/80 bg-slate-50/50 min-h-[38px]"
                >
                  Save Draft
                </Button>
              </div>
            </div>

            {/* Desktop Layout (>= sm): Horizontal flex */}
            <div className="hidden sm:flex items-center justify-between gap-3 w-full">
              <div>
                {currentStep > 1 && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handlePrev}
                    leftIcon={<Icons.ArrowLeft className="w-4 h-4" />}
                  >
                    Previous
                  </Button>
                )}
              </div>

              <div className="flex items-center gap-3">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleSaveDraft(false)}
                  isLoading={isSavingDraft}
                  leftIcon={<Icons.FileText className="w-4 h-4" />}
                >
                  Save Draft
                </Button>

                {currentStep < 8 ? (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={handleNext}
                    rightIcon={<Icons.ArrowRight className="w-4 h-4" />}
                  >
                    Next Step
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    size="md"
                    onClick={() => {
                      if (validateAllBeforeSubmit()) {
                        setIsReviewModalOpen(true);
                      }
                    }}
                    isLoading={isSubmitting}
                    leftIcon={<Icons.Check className="w-4 h-4" />}
                    className="font-bold bg-[#006B3E] hover:bg-[#005230]"
                  >
                    Review &amp; Submit Application
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* Official Receipt Modal */}
      <ApplicationReceiptModal
        isOpen={isReceiptModalOpen}
        onClose={() => setIsReceiptModalOpen(false)}
        data={{
          referenceNumber: referenceNumber || existingApplication?.reference_number || 'SKH-2026-00001',
          submissionDate: existingApplication?.submission_date || new Date().toISOString(),
          status: 'submitted',
          businessName: currentBusiness.name,
          businessCode: currentBusiness.code,
          applicantInfo: {
            full_name_en: formData.full_name_en,
            full_name_bn: formData.full_name_bn,
            father_name: formData.father_name,
            mother_name: formData.mother_name,
            spouse_name: formData.spouse_name,
            mobile_number: formData.mobile_number,
            phone_number: formData.phone_number,
            personal_email: formData.personal_email,
            nid_or_passport: formData.nid_or_passport,
            date_of_birth: formData.date_of_birth,
            nationality: formData.nationality,
            religion: formData.religion,
            present_address: formData.present_address,
            permanent_address: formData.permanent_address,
            company_name: formData.company_name,
            designation: formData.designation,
            office_address: formData.office_address,
          },
          ownershipDetail: {
            package: formData.package_type,
            package_type: formData.package_type,
            number_of_ownership: Number(formData.number_of_ownership),
            price_per_ownership: Number(formData.price_per_ownership),
            discount: Number(formData.discount_amount),
            discount_amount: Number(formData.discount_amount),
            total_price: Number(formData.total_price),
            amount_in_words: formData.amount_in_words,
          },
          paymentDetail: {
            token_money: Number(formData.token_money),
            booking_money: Number(formData.booking_money),
            booking_date: formData.booking_date,
            booking_installment_count: Number(formData.booking_installment_count) || 1,
            booking_installment_amount: Number(formData.booking_installment_amount) || 0,
            booking_schedule: getNormalizedBookingSchedule(),
            installment_type: formData.installment_type,
            number_of_installments: Number(formData.number_of_installments),
            installment_amount: Number(formData.installment_amount),
            installment_start_date: formData.installment_start_date,
            installment_schedule: getNormalizedInstallmentSchedule(),
            dues_amount: getComputedDues(),
          },
          bankDetail: {
            account_name: formData.account_name,
            account_number: formData.account_number,
            bank_name: formData.bank_name,
            branch_name: formData.branch_name,
          },
          nominees: formData.nominees,
          declarationAccepted: Boolean(formData.declaration_accepted),
        }}
      />
    </div>
  );
};
