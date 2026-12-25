'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { Business, LegacyEntryPayload, LegacyEntryResult } from '@/lib/types';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Icons } from '@/components/ui/Icons';
import { Input } from '@/components/ui/Input';
import { accountNumberOnly, digitsOnly, idNumberOnly, nameOnly, phoneOnly } from '@/lib/input-filters';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { NomineeRelationFields } from '@/components/ui/NomineeRelationFields';
import { Textarea } from '@/components/ui/Textarea';
import { DIVISION_FORM_TYPES } from '@/lib/division-form-types';
import { ScheduleRowsTable } from './ScheduleRowsTable';
import {
  ScheduleRow,
  allocatePaid,
  buildRows,
  intervalMonths,
  orderRows,
  rowAmount,
  rowsTotal,
} from './schedule-rows';

const EMPTY_FORM = {
  full_name: '',
  full_name_bn: '',
  mobile: '',
  email: '',
  ref_id: '',
  business_code: '',
  division_name: '',
  division_name_custom: '',
  package_type: 'Bronze',
  number_of_ownership: '1',
  total_price: '',
  price_per_ownership: '',
  discount_amount: '',
  application_date: '',
  application_status: 'approved',
  phase2_status: 'draft',
  lead_source: 'Legacy Manual Entry',
  dealing_officer_name: '',
  remarks: '',
  father_name: '',
  mother_name: '',
  spouse_name: '',
  date_of_birth: '',
  nationality: 'Bangladeshi',
  religion: '',
  nid_number: '',
  passport_number: '',
  tin_number: '',
  present_address: '',
  permanent_address: '',
  phone_number: '',
  cell_number: '',
  company_name: '',
  designation: '',
  profession: '',
  occupation: '',
  office_address: '',
  bank_name: '',
  branch: '',
  account_name: '',
  account_number: '',
  token_money: '',
  booking_money: '',
  booking_date: '',
  booking_installment_count: '1',
  booking_installment_amount: '',
  booking_rest_due_date: '',
  installment_type: 'monthly',
  number_of_installments: '0',
  installment_amount: '',
  installment_start_date: '',
  installment_rest_due_date: '',
  // Edited rows as JSON; empty means "generate from the fields above".
  booking_rows: '',
  installment_rows: '',
  already_paid_amount: '',
  dues_amount: '',
  nominee_name: '',
  nominee_relationship: '',
  nominee_father_or_husband_name: '',
  nominee_mobile: '',
  nominee_nid: '',
  nominee_date_of_birth: '',
};

type FormState = typeof EMPTY_FORM;

// Optional attachments for a previous application. Same document types the
// Phase 2 uploader accepts, so validation and storage stay consistent.
type DocumentSlot = { type: string; label: string; hint: string };

// Shown under "Money Already Collected" as proof of the paid amount.
// Historical: stored as already verified, no Accounts review.
const RECEIPT_SLOT: DocumentSlot = {
  type: 'money_receipt',
  label: 'Money Receipt (previous) — optional',
  hint: 'Old payment receipt. Stored as already verified — no Accounts review needed.',
};

const DOCUMENT_SLOTS: DocumentSlot[] = [
  {
    type: 'nid_front',
    label: 'Customer NID — Front / Passport Page',
    hint: 'Clear photo or scan of the NID front side, or the passport information page.',
  },
  { type: 'nid_back', label: 'Customer NID — Back Side', hint: 'Back side of the customer NID card.' },
  {
    type: 'applicant_photo',
    label: 'Customer Photograph',
    hint: 'Recent passport-size photograph of the customer.',
  },
  {
    type: 'nominee_nid',
    label: 'Nominee NID — Front / Passport Page',
    hint: 'Identity document of the nominee.',
  },
  {
    type: 'nominee_nid_back',
    label: 'Nominee NID — Back Side',
    hint: 'Back side of the nominee NID card.',
  },
  {
    type: 'nominee_photo',
    label: 'Nominee Photograph',
    hint: 'Passport-size photograph of the nominee.',
  },
  {
    type: 'tin_certificate',
    label: 'e-TIN Certificate',
    hint: 'Official TIN certificate copy, if available.',
  },
  {
    type: 'other',
    label: 'Other Supporting Document',
    hint: 'Any additional deed, utility bill, bank statement or supporting paper.',
  },
];

const money = (value: string): number | null => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
};

const whole = (value: string, fallback: number): number => {
  const parsed = money(value);
  return parsed === null ? fallback : Math.trunc(parsed);
};

const text = (value: string): string | null => (value.trim() ? value.trim() : null);

// Changing any of these regenerates the rows, so earlier row edits are dropped.
const BOOKING_ROW_INPUTS: Array<keyof FormState> = [
  'token_money', 'booking_money', 'booking_date', 'booking_installment_count',
  'booking_installment_amount', 'booking_rest_due_date',
];
const INSTALLMENT_ROW_INPUTS: Array<keyof FormState> = [
  'total_price', 'price_per_ownership', 'number_of_ownership', 'discount_amount',
  'token_money', 'booking_money', 'installment_type', 'number_of_installments',
  'installment_amount', 'installment_start_date', 'installment_rest_due_date',
];

const parseRows = (json: string): ScheduleRow[] | null => {
  if (!json) return null;
  try {
    const rows = JSON.parse(json);
    return Array.isArray(rows) && rows.length ? (rows as ScheduleRow[]) : null;
  } catch {
    return null;
  }
};

/** Amounts the booking and installment rows must cover (same rule as the backend). */
const scheduleTotals = (form: FormState) => {
  const token = money(form.token_money) ?? 0;
  const booking = money(form.booking_money) ?? 0;
  const total = money(form.total_price) ?? 0;
  return {
    booking: Math.max(0, booking - token),
    installment: Math.max(0, total - Math.max(token, booking)),
  };
};

/** The rows shown on the form: the CR's edits, or rows generated from the fields. */
const scheduleRows = (form: FormState) => {
  const totals = scheduleTotals(form);
  const booking =
    parseRows(form.booking_rows) ??
    buildRows(
      totals.booking,
      whole(form.booking_installment_count, 1),
      form.booking_date,
      money(form.booking_installment_amount),
      1,
      form.booking_rest_due_date,
    );
  const count = whole(form.number_of_installments, 0);
  const installment =
    count > 0
      ? parseRows(form.installment_rows) ??
        buildRows(
          totals.installment,
          count,
          form.installment_start_date,
          money(form.installment_amount),
          intervalMonths(form.installment_type),
          form.installment_rest_due_date,
        )
      : [];
  return { totals, booking: totals.booking > 0 ? booking : [], installment };
};

const taka = (value: number) =>
  `৳${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

const PACKAGE_OPTIONS = ['Bronze', 'Silver', 'Gold', 'Platinum'];

// DOM id of a form field, used to scroll to the first missing required field.
const fieldId = (field: string) => `legacy-${field}`;

type SaveWarning = { field: keyof FormState | null; text: string };

/** Turn the server's long warning sentences into short notes tied to a field. */
const toShortWarning = (warning: string): SaveWarning => {
  const quoted = Array.from(warning.matchAll(/"([^"]*)"/g), (m) => m[1]);
  if (warning.startsWith('This phone number already belongs to')) {
    return { field: 'mobile', text: `Number saved under "${quoted[0] ?? 'another name'}".` };
  }
  const ownership = warning.match(/^Ownership ID "[^"]*" is already used \(([^)]+)\)/);
  if (ownership) {
    return { field: 'ref_id', text: `Already used: ${ownership[1]}.` };
  }
  if (warning.startsWith('Customer ID')) {
    return { field: null, text: `Customer ID "${quoted[0] ?? ''}" is already used. It will not be saved.` };
  }
  const similar = warning.match(/^A similar application already exists \(([^)]+)\)/);
  if (similar) {
    return { field: 'package_type', text: `Similar application exists: ${similar[1]}.` };
  }
  return { field: null, text: warning };
};

/** Fields whose edit clears each field note. */
const WARNING_CLEARED_BY: Partial<Record<keyof FormState, Array<keyof FormState>>> = {
  mobile: ['mobile', 'full_name'],
  ref_id: ['ref_id'],
  package_type: ['business_code', 'package_type', 'total_price', 'application_date', 'mobile'],
};

/** Required fields for a manual previous entry, in on-screen order (mirrors the backend). */
const missingRequiredFields = (form: FormState): Array<{ field: keyof FormState; label: string }> => {
  const filled = (field: keyof FormState) => Boolean(form[field].trim());
  const positive = (field: keyof FormState) => (money(form[field]) ?? 0) > 0;
  const hasInstallments = whole(form.number_of_installments, 0) > 0;
  const checks: Array<[boolean, keyof FormState, string]> = [
    [filled('full_name'), 'full_name', 'Applicant name (English)'],
    [filled('full_name_bn'), 'full_name_bn', 'Applicant name (Bangla)'],
    [filled('mobile'), 'mobile', 'Mobile number'],
    [/[A-Za-z0-9]/.test(form.ref_id), 'ref_id', 'Ownership ID No.'],
    [filled('business_code'), 'business_code', 'Project'],
    [filled('division_name'), 'division_name', 'Division name / form type'],
    [
      form.division_name !== 'Others' || filled('division_name_custom'),
      'division_name_custom',
      'Custom division name',
    ],
    [filled('package_type'), 'package_type', 'Package'],
    [filled('dealing_officer_name'), 'dealing_officer_name', 'Dealing officer (Sales)'],
    [filled('application_date'), 'application_date', 'Application date'],
    [positive('total_price'), 'total_price', 'Total price'],
    [whole(form.number_of_ownership, 0) >= 1, 'number_of_ownership', 'Number of ownership'],
    [positive('booking_money'), 'booking_money', 'Booking money'],
    [filled('booking_date'), 'booking_date', 'Booking date'],
    [filled('installment_type'), 'installment_type', 'Installment type'],
    [!hasInstallments || filled('installment_start_date'), 'installment_start_date', 'First installment date'],
    [filled('nid_number'), 'nid_number', 'NID / Passport no.'],
    [filled('date_of_birth'), 'date_of_birth', 'Date of birth'],
    [filled('nationality'), 'nationality', 'Nationality'],
    [filled('religion'), 'religion', 'Religion'],
    [filled('father_name'), 'father_name', "Father's name"],
    [filled('mother_name'), 'mother_name', "Mother's name"],
    [filled('present_address'), 'present_address', 'Present address'],
    [filled('permanent_address'), 'permanent_address', 'Permanent address'],
    [filled('nominee_name'), 'nominee_name', 'Nominee name'],
    [filled('nominee_relationship'), 'nominee_relationship', 'Nominee relationship'],
    [filled('nominee_father_or_husband_name'), 'nominee_father_or_husband_name', 'Nominee father/husband name'],
    [filled('nominee_mobile'), 'nominee_mobile', 'Nominee mobile'],
    [filled('nominee_nid'), 'nominee_nid', 'Nominee NID / Passport no.'],
    [filled('nominee_date_of_birth'), 'nominee_date_of_birth', 'Nominee date of birth'],
    [filled('remarks'), 'remarks', 'Remarks'],
  ];
  return checks.filter(([ok]) => !ok).map(([, field, label]) => ({ field, label }));
};

// HTML date inputs need YYYY-MM-DD even when the API returns a full timestamp.
const dateInputValue = (value?: string | null): string => {
  if (!value) return '';
  const match = String(value).match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : '';
};

function Section({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <Card title={title} subtitle={subtitle}>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">{children}</div>
    </Card>
  );
}

export function LegacyEntryForm() {
  const { user } = useAuth();
  const searchParams = useSearchParams();
  const draftParam = searchParams?.get('draft') || null;
  const fromApplicationParam = searchParams?.get('from_application') || null;
  const loadedDraftRef = useRef<number | null>(null);
  const loadedPrefillRef = useRef<number | null>(null);
  const [form, setForm] = useState<FormState>({ ...EMPTY_FORM });
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LegacyEntryResult | null>(null);
  const [showSuccess, setShowSuccess] = useState(false);
  const [successNote, setSuccessNote] = useState<string | null>(null);
  const [pendingWarnings, setPendingWarnings] = useState<{
    warnings: SaveWarning[];
    addAnother: boolean;
  } | null>(null);
  const [fieldWarnings, setFieldWarnings] = useState<Partial<Record<keyof FormState, string>>>({});
  const [files, setFiles] = useState<Record<string, File | null>>({});
  const [fileResetKey, setFileResetKey] = useState(0);
  const [uploadIssues, setUploadIssues] = useState<string[]>([]);
  const [attachedCount, setAttachedCount] = useState(0);
  const [dealingOfficers, setDealingOfficers] = useState<string[]>([]);
  const [draftId, setDraftId] = useState<number | null>(null);
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const [prefillNote, setPrefillNote] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.businesses
      .list()
      .then((list) => {
        if (cancelled) return;
        setBusinesses(list);
        if (list.length && !fromApplicationParam && !draftParam) {
          setForm((current) =>
            current.business_code ? current : { ...current, business_code: list[0].code }
          );
        }
      })
      .catch(() => {
        // The backend still accepts a business code typed manually.
      });
    api.legacyEntry
      .dealingOfficers()
      .then((names) => {
        if (!cancelled && Array.isArray(names)) setDealingOfficers(names);
      })
      .catch(() => {
        // Suggestions are optional; free-text entry still works.
      });
    return () => {
      cancelled = true;
    };
  }, [fromApplicationParam, draftParam]);

  // Resume a draft opened from the drafts list: /cr/legacy-entry?draft=<id>
  // Reacts to query changes too, so clicking another draft on this same page works.
  useEffect(() => {
    if (!draftParam) return;
    const id = Number(draftParam);
    if (!Number.isInteger(id) || id <= 0) return;
    if (loadedDraftRef.current === id) return;

    let cancelled = false;
    api.legacyEntry
      .getDraft(id)
      .then((draft) => {
        if (cancelled) return;
        const merged: FormState = { ...EMPTY_FORM };
        (Object.keys(EMPTY_FORM) as Array<keyof FormState>).forEach((key) => {
          const value = draft.data?.[key as string];
          if (typeof value === 'string') merged[key] = value;
        });
        // Drafts saved before NID / Passport became one field may only hold a passport.
        if (!merged.nid_number.trim() && merged.passport_number.trim()) {
          merged.nid_number = merged.passport_number;
        }
        merged.passport_number = '';
        setForm(merged);
        setDraftId(draft.id);
        loadedDraftRef.current = draft.id;
        setPrefillNote(null);
        setDraftNote(`Editing saved draft #${draft.id}. Save it again or finish the application.`);
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.message || 'Could not load the saved draft.');
      });
    return () => {
      cancelled = true;
    };
  }, [draftParam]);

  // Start another previous project for the same customer:
  // /cr/legacy-entry?from_application=<application_id>
  // A draft link takes precedence when both query parameters are present.
  useEffect(() => {
    if (!fromApplicationParam || draftParam) return;
    const id = Number(fromApplicationParam);
    if (!Number.isInteger(id) || id <= 0) return;
    if (loadedPrefillRef.current === id) return;

    let cancelled = false;
    api.applications
      .get(String(id))
      .then((app) => {
        if (cancelled) return;
        const info = app.applicant_info;
        const nominee = app.nominees?.[0];
        const bank = app.bank_detail;
        const customer = app.customer as
          | { email?: string | null; full_name?: string | null }
          | undefined;

        const prefill: FormState = {
          ...EMPTY_FORM,
          // Customer identity and contact details come from the existing record.
          full_name: info?.full_name_en || app.customer_name || customer?.full_name || '',
          full_name_bn: info?.full_name_bn || '',
          mobile: info?.mobile_number || app.customer_phone || '',
          email: info?.personal_email || customer?.email || '',
          father_name: info?.father_name || '',
          mother_name: info?.mother_name || '',
          spouse_name: info?.spouse_name || '',
          date_of_birth: dateInputValue(info?.date_of_birth),
          nationality: info?.nationality || 'Bangladeshi',
          religion: info?.religion || '',
          // Single NID / Passport field, like the application wizard.
          nid_number: info?.nid_number || info?.passport_number || '',
          passport_number: '',
          tin_number: info?.tin_number || '',
          present_address: info?.present_address || '',
          permanent_address: info?.permanent_address || '',
          phone_number: info?.phone_number || '',
          cell_number: info?.cell_number || '',
          company_name: info?.company_name || '',
          designation: info?.designation || '',
          profession: info?.profession || '',
          occupation: info?.occupation || '',
          office_address: info?.office_address || '',
          bank_name: bank?.bank_name || '',
          branch: bank?.branch_name || bank?.branch || '',
          account_name: bank?.account_name || '',
          account_number: bank?.account_number || '',
          nominee_name: nominee?.full_name || nominee?.name || '',
          nominee_relationship: nominee?.relationship || nominee?.relation || '',
          nominee_father_or_husband_name: nominee?.father_or_husband_name || '',
          nominee_mobile: nominee?.cell_number || '',
          nominee_nid: nominee?.nid_or_passport || '',
          nominee_date_of_birth: dateInputValue(nominee?.date_of_birth),
          // The new project's own details stay empty for the user to fill in.
          ref_id: '',
          business_code: '',
          package_type: '',
          application_date: '',
          dealing_officer_name: '',
          total_price: '',
          token_money: '',
          booking_money: '',
          booking_date: '',
          booking_installment_amount: '',
          booking_rest_due_date: '',
          installment_amount: '',
          installment_start_date: '',
          installment_rest_due_date: '',
          booking_rows: '',
          installment_rows: '',
          already_paid_amount: '',
          dues_amount: '',
        };

        setForm(prefill);
        setDraftId(null);
        setDraftNote(null);
        setFiles({});
        setFileResetKey((key) => key + 1);
        setUploadIssues([]);
        setAttachedCount(0);
        setError(null);
        loadedDraftRef.current = null;
        loadedPrefillRef.current = Number(app.id) || id;
        setPrefillNote(
          `Customer details for ${prefill.full_name || 'this customer'} were copied from ${
            app.application_number || 'the selected application'
          }. Choose the project, package and previous application date for the new entry.`
        );
      })
      .catch((err: any) => {
        if (!cancelled) {
          setError(err?.message || 'Could not load the customer details from the selected application.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [fromApplicationParam, draftParam]);

  const businessOptions = useMemo(
    () => [
      { value: '', label: 'Select project / business' },
      ...businesses.map((business) => ({
        value: business.code,
        label: `${business.code} — ${business.name}`,
      })),
    ],
    [businesses]
  );

  // The customer ID is always generated: SG-<last 4 mobile>-<DOB DDMM>-<Ownership ID No.>.
  const customerIdPreview = useMemo(() => {
    const phone = form.mobile.replace(/\D/g, '').slice(-4) || '0000';
    const dob = form.date_of_birth
      ? `${form.date_of_birth.slice(8, 10)}${form.date_of_birth.slice(5, 7)}`
      : '0000';
    const ref = form.ref_id.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    return `SG-${phone}-${dob}-${ref || '<Ownership ID>'}`;
  }, [form.mobile, form.date_of_birth, form.ref_id]);

  const update = (field: keyof FormState, value: string) => {
    setForm((current) => {
      const next = { ...current, [field]: value };
      if (BOOKING_ROW_INPUTS.includes(field)) next.booking_rows = '';
      if (INSTALLMENT_ROW_INPUTS.includes(field)) next.installment_rows = '';
      // With a package price, Total price = package price × ownership − discount (still editable).
      if (field === 'price_per_ownership' || field === 'number_of_ownership' || field === 'discount_amount') {
        const packagePrice = money(next.price_per_ownership);
        if (packagePrice !== null && packagePrice > 0) {
          const units = Math.max(1, whole(next.number_of_ownership, 1));
          const discount = money(next.discount_amount) ?? 0;
          next.total_price = String(Math.max(0, Math.round((packagePrice * units - discount) * 100) / 100));
        }
      }
      return next;
    });
    if (field === 'application_status' && (value === 'on_hold' || value === 'cancelled')) {
      setFiles({});
      setFileResetKey((key) => key + 1);
    }
    setFieldWarnings((current) => {
      const cleared = (Object.keys(current) as Array<keyof FormState>).filter((key) =>
        WARNING_CLEARED_BY[key]?.includes(field),
      );
      if (cleared.length === 0) return current;
      const next = { ...current };
      cleared.forEach((key) => delete next[key]);
      return next;
    });
    setError(null);
  };

  const schedule = useMemo(() => scheduleRows(form), [form]);
  const paidPreview = useMemo(() => {
    const totalPrice = money(form.total_price) ?? 0;
    const duesEntered = money(form.dues_amount);
    // Same rule as the backend: with paid blank, paid = total − dues.
    const paid = money(form.already_paid_amount) ?? (duesEntered !== null ? Math.max(0, totalPrice - duesEntered) : 0);
    return { paid, ...allocatePaid(paid, money(form.token_money) ?? 0, schedule.booking, schedule.installment) };
  }, [form.total_price, form.dues_amount, form.already_paid_amount, form.token_money, schedule]);

  /** Save edited rows; null goes back to the generated rows. */
  const editRows = (key: 'booking_rows' | 'installment_rows', rows: ScheduleRow[] | null) => {
    setForm((current) => ({ ...current, [key]: rows ? JSON.stringify(rows) : '' }));
    setError(null);
  };

  // Documents cannot be uploaded while an application is on hold or cancelled.
  const documentsDisabled =
    form.application_status === 'on_hold' || form.application_status === 'cancelled';

  const renderDocumentSlot = (slot: DocumentSlot) => {
    const selected = files[slot.type] || null;
    return (
      <div
        key={slot.type}
        className={`rounded-xl border p-3 space-y-2 ${
          selected ? 'border-emerald-200 bg-emerald-50/30' : 'border-slate-200 bg-white'
        }`}
      >
        <div>
          <span className="text-xs font-bold text-slate-800 block">{slot.label}</span>
          <p className="text-[11px] text-slate-500 mt-0.5">{slot.hint}</p>
        </div>
        <input
          key={`${slot.type}-${fileResetKey}`}
          type="file"
          accept="image/*,.pdf"
          disabled={documentsDisabled || isSaving}
          onChange={(event) => {
            const file = event.target.files?.[0] || null;
            setFiles((current) => ({ ...current, [slot.type]: file }));
          }}
          className="block w-full min-w-0 text-[11px] text-slate-500 file:mr-2 file:py-1 file:px-2.5 file:rounded file:border-0 file:text-[11px] file:font-semibold file:bg-emerald-50 file:text-emerald-700 hover:file:bg-emerald-100 disabled:opacity-50"
        />
        {selected && (
          <p className="truncate text-[11px] font-semibold text-emerald-700">
            Ready: {selected.name}
          </p>
        )}
      </div>
    );
  };


  const resetDocuments = () => {
    setFiles({});
    setFileResetKey((key) => key + 1);
    setUploadIssues([]);
    setAttachedCount(0);
  };

  const clearDraftReference = () => {
    loadedDraftRef.current = null;
    loadedPrefillRef.current = null;
    setDraftId(null);
    setDraftNote(null);
    setPrefillNote(null);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (url.searchParams.has('draft') || url.searchParams.has('from_application')) {
        url.searchParams.delete('draft');
        url.searchParams.delete('from_application');
        window.history.replaceState({}, '', url.toString());
      }
    }
  };

  const handleSaveDraft = async () => {
    if (isSaving || isSavingDraft) return;
    if (!form.full_name.trim() && !form.mobile.trim()) {
      setError('Enter at least a customer name or mobile number before saving a draft.');
      return;
    }
    setIsSavingDraft(true);
    setError(null);
    setDraftNote(null);
    try {
      const saved = draftId
        ? await api.legacyEntry.updateDraft(draftId, { ...form })
        : await api.legacyEntry.createDraft({ ...form });
      setDraftId(saved.id);
      loadedDraftRef.current = saved.id;
      setDraftNote(
        `Draft saved. You can leave this page and continue draft #${saved.id} any time from the drafts list.`
      );
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('legacy-entry-drafts-changed'));
        const url = new URL(window.location.href);
        url.searchParams.set('draft', String(saved.id));
        window.history.replaceState({}, '', url.toString());
      }
    } catch (err: any) {
      setError(err?.message || 'Could not save the draft.');
    } finally {
      setIsSavingDraft(false);
    }
  };

  const buildPayload = (): LegacyEntryPayload | null => {
    const fullName = form.full_name.trim();
    const mobile = form.mobile.trim();
    const totalPrice = money(form.total_price);

    const missing = missingRequiredFields(form);
    if (missing.length > 0 || totalPrice === null) {
      setError(`Fill in the required fields: ${missing.map((item) => item.label).join(', ')}.`);
      // Bring the first missing field into view so it is easy to find on this long form.
      if (typeof document !== 'undefined' && missing[0]) {
        const target = document.getElementById(fieldId(missing[0].field));
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          target.focus({ preventScroll: true });
        }
      }
      return null;
    }

    const rows = scheduleRows(form);
    const rowProblem = (
      [
        ['Booking', rows.booking, rows.totals.booking],
        ['Installment', rows.installment, rows.totals.installment],
      ] as const
    )
      .map(([label, list, expected]) => {
        if (list.length === 0) return null;
        if (list.some((row) => !row.date || rowAmount(row) <= 0)) {
          return `Every ${label.toLowerCase()} row needs a date and an amount.`;
        }
        const total = rowsTotal(list);
        return Math.abs(total - expected) > 0.009
          ? `${label} rows add up to ${total.toLocaleString('en-IN')} but should be ${expected.toLocaleString('en-IN')}.`
          : null;
      })
      .find(Boolean);
    if (rowProblem) {
      setError(rowProblem);
      return null;
    }
    const sendRows = (list: ScheduleRow[]) =>
      list.length
        ? orderRows(list).map((row) => ({ date: row.date, amount: rowAmount(row), row_type: row.row_type }))
        : null;

    return {
      full_name: fullName,
      full_name_bn: text(form.full_name_bn),
      mobile,
      email: text(form.email),
      ref_id: text(form.ref_id),
      business_code: text(form.business_code),
      division_name: text(form.division_name),
      division_name_custom: form.division_name === 'Others' ? text(form.division_name_custom) : null,
      package_type: text(form.package_type),
      number_of_ownership: whole(form.number_of_ownership, 1),
      total_price: totalPrice,
      price_per_ownership: money(form.price_per_ownership),
      discount_amount: money(form.discount_amount) ?? 0,
      application_date: text(form.application_date),
      application_status: text(form.application_status),
      phase2_status: text(form.phase2_status),
      lead_source: text(form.lead_source),
      dealing_officer_name: text(form.dealing_officer_name),
      remarks: text(form.remarks),
      father_name: text(form.father_name),
      mother_name: text(form.mother_name),
      spouse_name: text(form.spouse_name),
      date_of_birth: text(form.date_of_birth),
      nationality: text(form.nationality),
      religion: text(form.religion),
      nid_number: text(form.nid_number),
      passport_number: text(form.passport_number),
      tin_number: text(form.tin_number),
      present_address: text(form.present_address),
      permanent_address: text(form.permanent_address),
      phone_number: text(form.phone_number),
      cell_number: text(form.cell_number),
      company_name: text(form.company_name),
      designation: text(form.designation),
      profession: text(form.profession),
      occupation: text(form.occupation),
      office_address: text(form.office_address),
      bank_name: text(form.bank_name),
      branch: text(form.branch),
      account_name: text(form.account_name),
      account_number: text(form.account_number),
      token_money: money(form.token_money) ?? 0,
      booking_money: money(form.booking_money) ?? 0,
      booking_date: text(form.booking_date),
      booking_installment_count: whole(form.booking_installment_count, 1),
      booking_installment_amount: money(form.booking_installment_amount),
      booking_rest_due_date: text(form.booking_rest_due_date),
      installment_type: text(form.installment_type) || 'monthly',
      number_of_installments: whole(form.number_of_installments, 0),
      installment_amount: money(form.installment_amount),
      installment_start_date: text(form.installment_start_date),
      installment_rest_due_date: text(form.installment_rest_due_date),
      booking_schedule: sendRows(rows.booking),
      installment_schedule: sendRows(rows.installment),
      already_paid_amount: money(form.already_paid_amount),
      dues_amount: money(form.dues_amount),
      nominee_name: text(form.nominee_name),
      nominee_relationship: text(form.nominee_relationship),
      nominee_father_or_husband_name: text(form.nominee_father_or_husband_name),
      nominee_mobile: text(form.nominee_mobile),
      nominee_nid: text(form.nominee_nid),
      nominee_date_of_birth: text(form.nominee_date_of_birth),
    };
  };

  const handleSubmit = async (addAnother: boolean, confirmWarnings = false) => {
    if (isSaving) return;
    const payload = buildPayload();
    if (!payload) return;
    if (confirmWarnings) payload.confirm_warnings = true;

    setIsSaving(true);
    setError(null);
    setFieldWarnings({});
    setSuccessNote(null);
    try {
      const created = await api.legacyEntry.create(payload);

      // Attachments are optional and are uploaded after the application exists.
      // A failed upload must never discard the submitted application.
      const pendingUploads = Object.entries(files).filter(
        (entry): entry is [string, File] => Boolean(entry[1])
      );
      const issues: string[] = [];
      let attached = 0;
      if (!documentsDisabled) {
        for (const [docType, file] of pendingUploads) {
          try {
            // Previous money receipts are historical: stored as verified, no Accounts review.
            await api.applications.uploadDocument(
              String(created.application_id),
              docType,
              file,
              docType === 'money_receipt'
            );
            attached += 1;
          } catch (uploadError: any) {
            const slot = [RECEIPT_SLOT, ...DOCUMENT_SLOTS].find((item) => item.type === docType);
            issues.push(`${slot?.label || docType}: ${uploadError?.message || 'upload failed'}`);
          }
        }
      }
      setUploadIssues(issues);
      setAttachedCount(attached);

      // The real application now exists, so the saved draft is no longer needed.
      if (draftId) {
        try {
          await api.legacyEntry.deleteDraft(draftId);
        } catch {
          // A leftover draft is harmless; the application was already created.
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('legacy-entry-drafts-changed'));
        }
      }
      // The entry is submitted, so remove any draft/prefill query parameters.
      clearDraftReference();

      if (addAnother) {
        const keepBusiness = form.business_code;
        const uploadNote = issues.length
          ? ` ${attached} document(s) attached; ${issues.length} failed — open ${created.application_number} to retry.`
          : attached
            ? ` ${attached} document(s) attached.`
            : '';
        setSuccessNote(`${created.application_number} submitted.${uploadNote} You can continue with the next record.`);
        setForm({ ...EMPTY_FORM, business_code: keepBusiness });
        resetDocuments();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        setResult(created);
        setShowSuccess(true);
      }
    } catch (err: any) {
      // The server sends the warning list in `message` (older builds used `detail`).
      const detail = [err?.data?.message, err?.data?.detail].find(
        (value) => value && typeof value === 'object' && value.code === 'manual_entry_warnings',
      );
      if (err?.status === 409 && detail && Array.isArray(detail.warnings)) {
        const warnings = (detail.warnings as unknown[])
          .filter((w): w is string => typeof w === 'string')
          .map(toShortWarning);
        const notes: Partial<Record<keyof FormState, string>> = {};
        warnings.forEach((w) => {
          if (w.field) notes[w.field] = w.text;
        });
        setFieldWarnings(notes);
        setPendingWarnings({ warnings, addAnother });
        const first = warnings.find((w) => w.field)?.field;
        if (first) {
          document.getElementById(fieldId(first))?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }
      setError(err?.message || 'Could not submit the previous application.');
    } finally {
      setIsSaving(false);
    }
  };

  if (showSuccess && result && !isSaving) {
    return (
      <div className="space-y-4">
        <Card>
          <div className="flex flex-col sm:flex-row sm:items-start gap-3">
            <div className="p-2.5 rounded-full bg-emerald-50 text-[#008751] shrink-0">
              <Icons.CheckCircle className="w-6 h-6" />
            </div>
            <div className="flex-1">
              <h3 className="text-base font-bold text-slate-900">Previous application submitted</h3>
              <p className="text-sm text-slate-600 mt-1">
                {result.customer_name || 'Customer'} was submitted as{' '}
                <span className="font-mono font-bold text-slate-900">{result.application_number}</span>.
                Booking and installment schedules, collected money and Phase 2 fields were created.
              </p>
              <p className="text-xs text-slate-500 mt-2">
                Documents are optional for previous entries. Attach them here or add them later from the application page.
              </p>
              {attachedCount > 0 && (
                <Alert type="success" className="mt-3">
                  {attachedCount} document{attachedCount === 1 ? '' : 's'} attached to this application.
                </Alert>
              )}
              {uploadIssues.length > 0 && (
                <Alert type="warning" title="Some documents were not uploaded" className="mt-3">
                  <ul className="list-disc pl-4 space-y-1">
                    {uploadIssues.map((issue, index) => (
                      <li key={index}>{issue}</li>
                    ))}
                  </ul>
                  The application itself was submitted. Retry the failed files from its page.
                </Alert>
              )}
              <div className="flex flex-wrap items-center gap-2 mt-4">
                <Link href={`/cr/applications/${result.application_id}`}>
                  <Button size="sm" variant="primary" className="bg-[#008751] hover:bg-[#007043]">
                    <Icons.ExternalLink className="w-4 h-4 mr-1" />
                    Open application
                  </Button>
                </Link>
                {user?.role === 'cr' && (
                  <Link href="/cr/previous-applications">
                    <Button size="sm" variant="outline">
                      <Icons.FileText className="w-4 h-4 mr-1" />
                      My previous entries
                    </Button>
                  </Link>
                )}
                <Link
                  href={`/cr/legacy-entry?from_application=${result.application_id}`}
                  onClick={() => {
                    setShowSuccess(false);
                    setResult(null);
                    setSuccessNote(null);
                    resetDocuments();
                    clearDraftReference();
                  }}
                >
                  <Button size="sm" variant="outline" className="border-emerald-200 bg-emerald-50 text-[#008751]">
                    <Icons.Plus className="w-4 h-4 mr-1" />
                    Add previous project
                  </Button>
                </Link>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setShowSuccess(false);
                    setResult(null);
                    setSuccessNote(null);
                    setForm({ ...EMPTY_FORM, business_code: form.business_code });
                    resetDocuments();
                    clearDraftReference();
                  }}
                >
                  <Icons.Plus className="w-4 h-4 mr-1" />
                  Add another
                </Button>
              </div>
            </div>
          </div>
        </Card>
        {error && <Alert type="error">{error}</Alert>}
      </div>
    );
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void handleSubmit(false);
      }}
      onKeyDown={(event) => {
        // Enter must not submit the form from a field; use the Submit button.
        const target = event.target as HTMLElement;
        if (event.key === 'Enter' && (target.tagName === 'INPUT' || target.tagName === 'SELECT')) {
          event.preventDefault();
        }
      }}
      onWheel={(event) => {
        // Scrolling over a number/amount field must never change its value.
        const target = event.target as HTMLElement;
        if (target instanceof HTMLInputElement && target.type === 'number') {
          target.blur();
        }
      }}
    >
      <Modal
        isOpen={pendingWarnings !== null}
        onClose={() => setPendingWarnings(null)}
        title="Please check before saving"
        description="This may be a mistake:"
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2">
            {pendingWarnings?.warnings.map((warning, index) => (
              <p key={index} className="flex items-start gap-2 text-sm text-amber-900">
                <Icons.AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-600" />
                <span>{warning.text}</span>
              </p>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPendingWarnings(null)}
              disabled={isSaving}
            >
              Go back and edit
            </Button>
            <Button
              type="button"
              variant="primary"
              className="bg-[#008751] hover:bg-[#007043]"
              isLoading={isSaving}
              disabled={isSaving}
              onClick={() => {
                const pending = pendingWarnings;
                setPendingWarnings(null);
                if (pending) void handleSubmit(pending.addAnother, true);
              }}
            >
              Save anyway
            </Button>
          </div>
        </div>
      </Modal>

      {successNote && <Alert type="success">{successNote}</Alert>}
      {draftNote && <Alert type="info">{draftNote}</Alert>}
      {prefillNote && <Alert type="info">{prefillNote}</Alert>}
      {error && <Alert type="error">{error}</Alert>}

      <Section
        title="Customer & Application"
        subtitle="Fields marked * are required. The Customer ID is generated from mobile + date of birth + Ownership ID No."
      >
        <Input sanitize={nameOnly} id={fieldId('full_name')} label="Applicant name (English)" required value={form.full_name} onChange={(e) => update('full_name', e.target.value)} />
        <Input sanitize={nameOnly} id={fieldId('full_name_bn')} label="Applicant name (Bangla)" required lang="bn" value={form.full_name_bn} onChange={(e) => update('full_name_bn', e.target.value)} placeholder="আবেদনকারীর নাম" />
        <Input sanitize={phoneOnly} id={fieldId('mobile')} label="Mobile" required error={fieldWarnings.mobile ? `⚠ ${fieldWarnings.mobile}` : undefined} value={form.mobile} onChange={(e) => update('mobile', e.target.value)} placeholder="01XXXXXXXXX" />
        <Input label="Email" type="email" value={form.email} onChange={(e) => update('email', e.target.value)} />
        <Input
          id={fieldId('ref_id')}
          label="Ownership ID No."
          required
          maxLength={37}
          error={fieldWarnings.ref_id ? `⚠ ${fieldWarnings.ref_id}` : undefined}
          value={form.ref_id}
          onChange={(e) => update('ref_id', e.target.value)}
          placeholder="00001"
          helperText={`New customer ID: ${customerIdPreview}. A customer already on file keeps their existing ID.`}
        />
        {businesses.length > 0 ? (
          <Select
            id={fieldId('business_code')}
            label="Project / business"
            required
            options={businessOptions}
            value={form.business_code}
            onChange={(e) => update('business_code', e.target.value)}
          />
        ) : (
          <Input id={fieldId('business_code')} label="Business code" required value={form.business_code} onChange={(e) => update('business_code', e.target.value)} placeholder="SCH" />
        )}
        <Select
          id={fieldId('division_name')}
          label="Division name / form type"
          required
          options={[
            { value: '', label: 'Select division / form type' },
            ...DIVISION_FORM_TYPES.map((name) => ({ value: name, label: name })),
            // Older drafts may hold a free-text division; keep it selectable instead of losing it.
            ...(form.division_name && !(DIVISION_FORM_TYPES as readonly string[]).includes(form.division_name)
              ? [{ value: form.division_name, label: form.division_name }]
              : []),
          ]}
          value={form.division_name}
          onChange={(e) => update('division_name', e.target.value)}
        />
        {form.division_name === 'Others' && (
          <Input
            id={fieldId('division_name_custom')}
            label="Custom division name"
            required
            maxLength={150}
            value={form.division_name_custom}
            onChange={(e) => update('division_name_custom', e.target.value)}
          />
        )}
        <Select
          id={fieldId('package_type')}
          label="Package"
          required
          options={[
            { value: '', label: 'Select package' },
            ...PACKAGE_OPTIONS.map((name) => ({ value: name, label: name })),
            // Keep an older typed-in package (from a draft) selectable instead of losing it.
            ...(form.package_type && !PACKAGE_OPTIONS.includes(form.package_type)
              ? [{ value: form.package_type, label: form.package_type }]
              : []),
          ]}
          error={fieldWarnings.package_type ? `⚠ ${fieldWarnings.package_type}` : undefined}
          value={form.package_type}
          onChange={(e) => update('package_type', e.target.value)}
        />
        <Input label="Lead source" value={form.lead_source} onChange={(e) => update('lead_source', e.target.value)} />
        <Input
          id={fieldId('dealing_officer_name')}
          label="Dealing Officer (Sales)"
          required
          value={form.dealing_officer_name}
          onChange={(e) => update('dealing_officer_name', e.target.value)}
          list="dealing-officer-options"
          placeholder="Who sourced or handled this lead"
          helperText="Free text — type any name or pick a current sales officer."
        />
        <datalist id="dealing-officer-options">
          {dealingOfficers.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <Input id={fieldId('application_date')} label="Application date" required type="date" value={form.application_date} onChange={(e) => update('application_date', e.target.value)} helperText="Used in the application ID (previous date, not today)." />
        <Select
          label="Application status"
          options={[
            { value: 'approved', label: 'Approved / Active' },
            { value: 'under_review', label: 'Under review' },
            { value: 'submitted', label: 'Submitted' },
            { value: 'draft', label: 'Draft' },
            { value: 'on_hold', label: 'On hold' },
            { value: 'cancelled', label: 'Cancelled' },
            { value: 'rejected', label: 'Rejected' },
          ]}
          value={form.application_status}
          onChange={(e) => update('application_status', e.target.value)}
        />
        <Select
          label="Phase 2 status"
          options={[
            { value: 'draft', label: 'Draft' },
            { value: 'submitted', label: 'Submitted' },
            { value: 'under_review', label: 'Under review' },
            { value: 'correction_required', label: 'Correction required' },
            { value: 'approved', label: 'Approved' },
            { value: 'rejected', label: 'Rejected' },
          ]}
          value={form.phase2_status}
          onChange={(e) => update('phase2_status', e.target.value)}
        />
      </Section>

      <Section title="Ownership & Pricing">
        <Input
          id={fieldId('price_per_ownership')}
          label="Project Package Price (BDT)"
          type="number"
          min="0"
          step="0.01"
          value={form.price_per_ownership}
          onChange={(e) => update('price_per_ownership', e.target.value)}
          helperText="Price of one package at the time of the original application. Fills Total price automatically."
        />
        <Input id={fieldId('total_price')} label="Total price (BDT)" required type="number" min="0" step="0.01" value={form.total_price} onChange={(e) => update('total_price', e.target.value)} />
        <Input label="Discount (BDT)" type="number" min="0" step="0.01" value={form.discount_amount} onChange={(e) => update('discount_amount', e.target.value)} />
        <Input id={fieldId('number_of_ownership')} label="Number of ownership" required type="number" min="1" step="1" value={form.number_of_ownership} onChange={(e) => update('number_of_ownership', e.target.value)} />
      </Section>

      <Section
        title="Booking & Installment Schedule"
        subtitle="Rows are filled in automatically (blank per-EMI amount = equal parts; a shortfall becomes Rest Due). Edit any row to match the file."
      >
        <Input label="Token money (BDT)" type="number" min="0" step="0.01" value={form.token_money} onChange={(e) => update('token_money', e.target.value)} />
        <Input id={fieldId('booking_money')} label="Booking money (BDT)" required type="number" min="0" step="0.01" value={form.booking_money} onChange={(e) => update('booking_money', e.target.value)} />
        <Input id={fieldId('booking_date')} label="First booking date" required type="date" value={form.booking_date} onChange={(e) => update('booking_date', e.target.value)} />
        <Input label="Booking installments" type="number" min="1" step="1" value={form.booking_installment_count} onChange={(e) => update('booking_installment_count', e.target.value)} />
        <Input label="Booking amount per EMI" type="number" min="0" step="0.01" value={form.booking_installment_amount} onChange={(e) => update('booking_installment_amount', e.target.value)} />
        <Input label="Booking Rest Due date" type="date" value={form.booking_rest_due_date} onChange={(e) => update('booking_rest_due_date', e.target.value)} />
        <ScheduleRowsTable
          title="Booking EMIs"
          rowLabel="EMI"
          rows={schedule.booking}
          statuses={paidPreview.booking}
          expected={schedule.totals.booking}
          edited={Boolean(form.booking_rows)}
          disabled={isSaving}
          onChange={(rows) => editRows('booking_rows', rows)}
          onReset={() => editRows('booking_rows', null)}
        />
        <Select
          id={fieldId('installment_type')}
          label="Installment type"
          required
          options={[
            { value: 'monthly', label: 'Monthly' },
            { value: 'quarterly', label: 'Quarterly' },
            { value: 'half_yearly', label: 'Half yearly' },
            { value: 'yearly', label: 'Yearly' },
          ]}
          value={form.installment_type}
          onChange={(e) => update('installment_type', e.target.value)}
        />
        <Input label="Number of installments" type="number" min="0" step="1" value={form.number_of_installments} onChange={(e) => update('number_of_installments', e.target.value)} helperText="Use 0 for a one-time full payment." />
        <Input id={fieldId('installment_amount')} label="Amount per installment" required={whole(form.number_of_installments, 0) > 0} type="number" min="0" step="0.01" value={form.installment_amount} onChange={(e) => update('installment_amount', e.target.value)} />
        <Input id={fieldId('installment_start_date')} label="First installment date" required={whole(form.number_of_installments, 0) > 0} type="date" value={form.installment_start_date} onChange={(e) => update('installment_start_date', e.target.value)} />
        <Input label="Installment Rest Due date" type="date" value={form.installment_rest_due_date} onChange={(e) => update('installment_rest_due_date', e.target.value)} />
        <ScheduleRowsTable
          title="Installments"
          rowLabel="Installment"
          rows={schedule.installment}
          statuses={paidPreview.installment}
          expected={schedule.totals.installment}
          edited={Boolean(form.installment_rows)}
          disabled={isSaving}
          onChange={(rows) => editRows('installment_rows', rows)}
          onReset={() => editRows('installment_rows', null)}
        />
      </Section>

      <Section
        title="Money Already Collected"
        subtitle="Paid money covers the token first, then the oldest rows, saved as verified payments."
      >
        <Input label="Already paid (BDT)" type="number" min="0" step="0.01" value={form.already_paid_amount} onChange={(e) => update('already_paid_amount', e.target.value)} />
        <Input
          label="Outstanding dues (BDT)"
          type="number"
          min="0"
          step="0.01"
          value={form.dues_amount}
          onChange={(e) => update('dues_amount', e.target.value)}
          helperText="Optional. If paid is blank, dues is used to calculate the collected amount."
        />
        {paidPreview.paid > 0 && (
          <p className="sm:col-span-2 lg:col-span-3 text-[11px] text-slate-600">
            <span className="font-semibold text-slate-800">After saving:</span>{' '}
            {paidPreview.tokenPaid > 0 && <>token {taka(paidPreview.tokenPaid)} paid · </>}
            {paidPreview.booking.filter((s) => s === 'paid').length + paidPreview.installment.filter((s) => s === 'paid').length} rows paid
            {[...paidPreview.booking, ...paidPreview.installment].includes('partial') && <> · 1 part paid</>}
            {' '}· due <span className="font-semibold">{taka(paidPreview.due)}</span>
            {paidPreview.extra > 0 && <> · {taka(paidPreview.extra)} extra saved as an advance receipt</>}
            . See the Paid / Due tags on each row above.
          </p>
        )}
        <div className="sm:col-span-2 lg:col-span-3 space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{renderDocumentSlot(RECEIPT_SLOT)}</div>
          {files[RECEIPT_SLOT.type] && !form.already_paid_amount && !form.dues_amount && (
            <p className="text-[11px] font-semibold text-amber-700">
              Receipt attached — enter the amount shown on it in &quot;Already paid&quot;.
            </p>
          )}
          {documentsDisabled && (
            <p className="text-[11px] text-slate-500">
              Uploads are paused while this entry is cancelled or on hold.
            </p>
          )}
        </div>
      </Section>

      <Section title="Applicant Details" subtitle="Identity and profile details of the applicant. Everything for this previous entry is entered on this one page.">
        <Input sanitize={idNumberOnly}
          id={fieldId('nid_number')}
          label="NID / Passport no."
          required
          value={form.nid_number}
          onChange={(e) => update('nid_number', e.target.value)}
          placeholder="NID or passport number"
        />
        <Input sanitize={digitsOnly} label="TIN number" value={form.tin_number} onChange={(e) => update('tin_number', e.target.value)} />
        <Input id={fieldId('date_of_birth')} label="Date of birth" required type="date" value={form.date_of_birth} onChange={(e) => update('date_of_birth', e.target.value)} />
        <Input sanitize={nameOnly} id={fieldId('nationality')} label="Nationality" required value={form.nationality} onChange={(e) => update('nationality', e.target.value)} />
        <Input sanitize={nameOnly} id={fieldId('religion')} label="Religion" required value={form.religion} onChange={(e) => update('religion', e.target.value)} />
        <Input sanitize={nameOnly} id={fieldId('father_name')} label="Father's name" required value={form.father_name} onChange={(e) => update('father_name', e.target.value)} />
        <Input sanitize={nameOnly} id={fieldId('mother_name')} label="Mother's name" required value={form.mother_name} onChange={(e) => update('mother_name', e.target.value)} />
        <Input sanitize={nameOnly} label="Spouse name" value={form.spouse_name} onChange={(e) => update('spouse_name', e.target.value)} />
        <Input label="Profession" value={form.profession} onChange={(e) => update('profession', e.target.value)} />
        <Input label="Occupation" value={form.occupation} onChange={(e) => update('occupation', e.target.value)} />
        <Input label="Designation" value={form.designation} onChange={(e) => update('designation', e.target.value)} />
        <Input label="Company name" value={form.company_name} onChange={(e) => update('company_name', e.target.value)} />
        <Input sanitize={phoneOnly} label="Phone number" value={form.phone_number} onChange={(e) => update('phone_number', e.target.value)} />
        <Input sanitize={phoneOnly} label="Cell number" value={form.cell_number} onChange={(e) => update('cell_number', e.target.value)} />
        <div className="sm:col-span-2 lg:col-span-3 grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
          <Textarea id={fieldId('present_address')} label="Present address" required value={form.present_address} onChange={(e) => update('present_address', e.target.value)} />
          <Textarea id={fieldId('permanent_address')} label="Permanent address" required value={form.permanent_address} onChange={(e) => update('permanent_address', e.target.value)} />
          <Textarea label="Office address" value={form.office_address} onChange={(e) => update('office_address', e.target.value)} />
        </div>
      </Section>

      <Section title="Bank Details" subtitle="Optional. Used on the deed and money receipts.">
        <Input label="Bank name" value={form.bank_name} onChange={(e) => update('bank_name', e.target.value)} />
        <Input label="Branch" value={form.branch} onChange={(e) => update('branch', e.target.value)} />
        <Input sanitize={nameOnly} label="Account name" value={form.account_name} onChange={(e) => update('account_name', e.target.value)} />
        <Input sanitize={accountNumberOnly} label="Account number" value={form.account_number} onChange={(e) => update('account_number', e.target.value)} />
      </Section>

      <Section title="Nominee" subtitle="One nominee is required. Additional nominees and their documents can be added after saving.">
        <Input sanitize={nameOnly} id={fieldId('nominee_name')} label="Nominee name" required value={form.nominee_name} onChange={(e) => update('nominee_name', e.target.value)} />
        <NomineeRelationFields
          label="Relationship"
          required
          value={form.nominee_relationship}
          onChange={(value) => update('nominee_relationship', value)}
        />
        <Input sanitize={nameOnly} id={fieldId('nominee_father_or_husband_name')} label="Father / husband name" required value={form.nominee_father_or_husband_name} onChange={(e) => update('nominee_father_or_husband_name', e.target.value)} />
        <Input sanitize={phoneOnly} id={fieldId('nominee_mobile')} label="Nominee mobile" required value={form.nominee_mobile} onChange={(e) => update('nominee_mobile', e.target.value)} />
        <Input sanitize={idNumberOnly} id={fieldId('nominee_nid')} label="Nominee NID / Passport no." required value={form.nominee_nid} onChange={(e) => update('nominee_nid', e.target.value)} />
        <Input id={fieldId('nominee_date_of_birth')} label="Nominee date of birth" required type="date" value={form.nominee_date_of_birth} onChange={(e) => update('nominee_date_of_birth', e.target.value)} />
      </Section>

      <Section title="Remarks" subtitle="Saved as an internal remark on the application (not shown to the customer).">
        <div className="sm:col-span-2 lg:col-span-3">
          <Textarea
            id={fieldId('remarks')}
            label="Remarks"
            required
            maxLength={5000}
            value={form.remarks}
            onChange={(e) => update('remarks', e.target.value)}
            placeholder="Where this record came from, special terms, notes for Accounts…"
          />
        </div>
      </Section>

      <Section
        title="Documents (optional)"
        subtitle="Attach scans or photos now, or add them later from the application. Uploads happen after the application is submitted."
      >
        <div className="sm:col-span-2 lg:col-span-3 space-y-3">
          {documentsDisabled && (
            <Alert type="warning">
              This entry is set to {form.application_status === 'cancelled' ? 'Cancelled' : 'On hold'}, so
              documents cannot be uploaded now. You can attach them after the application is reactivated.
            </Alert>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {DOCUMENT_SLOTS.map(renderDocumentSlot)}
          </div>
          <p className="text-[11px] text-slate-400">
            If an upload fails, the application is kept and the failed files can be retried from its page.
          </p>
        </div>
      </Section>

      <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:justify-end pt-1">
        <Button type="button" variant="outline" onClick={() => { setForm({ ...EMPTY_FORM, business_code: form.business_code }); setSuccessNote(null); setDraftNote(null); setError(null); setFieldWarnings({}); resetDocuments(); clearDraftReference(); }} disabled={isSaving}>
          Reset form
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void handleSaveDraft()}
          isLoading={isSavingDraft}
          disabled={isSaving || isSavingDraft}
        >
          <Icons.FileText className="w-4 h-4 mr-1" />
          {draftId ? 'Update draft' : 'Save draft'}
        </Button>
        <Button type="button" variant="outline" onClick={() => void handleSubmit(true)} isLoading={isSaving} disabled={isSaving}>
          Submit &amp; add another
        </Button>
        <Button type="submit" variant="primary" className="bg-[#008751] hover:bg-[#007043]" isLoading={isSaving} disabled={isSaving}>
          Submit application
        </Button>
      </div>
    </form>
  );
}
