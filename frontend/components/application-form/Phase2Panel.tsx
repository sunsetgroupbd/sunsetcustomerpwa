'use client';

import React, { useState } from 'react';
import { api } from '@/lib/api';
import { ApplicantInfo, Application, Nominee, Phase2Status } from '@/lib/types';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { idNumberOnly, nameOnly, phoneOnly } from '@/lib/input-filters';
import { NomineeRelationFields } from '@/components/ui/NomineeRelationFields';
import { Textarea } from '@/components/ui/Textarea';
import { Icons } from '@/components/ui/Icons';

interface Phase2PanelProps {
  application: Application;
  userRole?: string;
  onRefresh: () => void;
  documents?: Phase2Document[];
  startInEditMode?: boolean;
}

interface Phase2Document {
  id?: number | string;
  document_type?: string;
  type?: string;
  original_filename?: string;
  file_name?: string;
  verification_status?: string;
  download_url?: string;
  url?: string;
}

interface NomineeDraft {
  full_name: string;
  relation: string;
  father_or_husband_name: string;
  nid_or_passport: string;
  cell_number: string;
  date_of_birth: string;
}

// Some legacy records may still expose these raw DB column names.
type Phase2Applicant = ApplicantInfo & {
  nid_number?: string | null;
  passport_number?: string | null;
};

type Phase2Nominee = Nominee & {
  nid_number?: string | null;
  mobile_number?: string | null;
};

const emptyNominee = (): NomineeDraft => ({
  full_name: '',
  relation: '',
  father_or_husband_name: '',
  nid_or_passport: '',
  cell_number: '',
  date_of_birth: '',
});

const nomineeDraftsFromList = (list?: Nominee[] | null): NomineeDraft[] => {
  const source: Phase2Nominee[] = Array.isArray(list) ? list : [];
  if (!source.length) return [emptyNominee()];
  return source.map((n) => ({
    full_name: n.full_name || n.name || '',
    relation: n.relation || n.relationship || '',
    father_or_husband_name: n.father_or_husband_name || '',
    nid_or_passport: n.nid_or_passport || n.nid_number || '',
    cell_number: n.cell_number || n.mobile_number || '',
    date_of_birth: n.date_of_birth || '',
  }));
};

const STATUS_STYLES: Record<Phase2Status, string> = {
  draft: 'bg-slate-100 text-slate-700 border-slate-200',
  submitted: 'bg-amber-50 text-amber-800 border-amber-200',
  under_review: 'bg-blue-50 text-blue-800 border-blue-200',
  correction_required: 'bg-rose-50 text-rose-800 border-rose-200',
  approved: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  rejected: 'bg-rose-50 text-rose-800 border-rose-200',
};

const errorMessage = (err: unknown): string | undefined =>
  err instanceof Error ? err.message : undefined;

const STATUS_LABELS: Record<Phase2Status, string> = {
  draft: 'Draft',
  submitted: 'Submitted for Approval',
  under_review: 'Under Review',
  correction_required: 'Correction Required',
  approved: 'Approved',
  rejected: 'Rejected',
};

export const Phase2Panel: React.FC<Phase2PanelProps> = ({
  application,
  userRole,
  onRefresh,
  documents = [],
  startInEditMode = false,
}) => {
  const info = (application.applicant_info || {}) as Phase2Applicant;
  const phase2Status: Phase2Status = application.phase2_status || 'draft';

  const isApproved = phase2Status === 'approved';
  const purchaseInactive = application.status === 'on_hold' || application.status === 'cancelled';
  const canEdit = !purchaseInactive && !isApproved && ['cr', 'admin', 'subadmin'].includes(userRole || '');
  const canSubmit =
    canEdit && ['draft', 'correction_required', 'rejected'].includes(phase2Status);
  const canReview =
    !purchaseInactive &&
    ['admin', 'subadmin'].includes(userRole || '') &&
    ['submitted', 'under_review'].includes(phase2Status);

  const hasPhase1Nid = Boolean(
    info.nid_or_passport || info.nid_number || info.passport_number
  );

  // Open straight into the form when the CR officer arrives from the leads list.
  const [isEditing, setIsEditing] = useState<boolean>(() => Boolean(startInEditMode && canEdit));
  const [profession, setProfession] = useState(info.profession || '');
  const [occupation, setOccupation] = useState(info.occupation || '');
  const [nidOrPassport, setNidOrPassport] = useState(
    info.nid_or_passport || info.nid_number || info.passport_number || ''
  );
  const [nominees, setNominees] = useState<NomineeDraft[]>(() =>
    nomineeDraftsFromList(application.nominees)
  );

  const [isSaving, setIsSaving] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isReviewing, setIsReviewing] = useState(false);
  const [reviewReason, setReviewReason] = useState('');
  const [uploadSelections, setUploadSelections] = useState<Record<string, File | null>>({});
  const [uploadingType, setUploadingType] = useState<string | null>(null);
  const [uploadResetKey, setUploadResetKey] = useState(0);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const populate = () => {
    const src = (application.applicant_info || {}) as Phase2Applicant;
    setProfession(src.profession || '');
    setOccupation(src.occupation || '');
    setNidOrPassport(src.nid_or_passport || src.nid_number || src.passport_number || '');
    setNominees(nomineeDraftsFromList(application.nominees));
  };

  // Read-only view renders straight from `application`; edit state is (re)loaded
  // explicitly from props when the user clicks "Edit Phase 2 Details".

  const setNomineeField = (idx: number, field: keyof NomineeDraft, value: string) => {
    setNominees((prev) => {
      const next = [...prev];
      next[idx] = { ...next[idx], [field]: value };
      return next;
    });
  };

  const handleSave = async () => {
    setIsSaving(true);
    setMsg(null);
    try {
      if (!hasPhase1Nid && !nidOrPassport.trim()) {
        setIsSaving(false);
        setMsg({
          type: 'error',
          text: 'NID / Passport Number is required because it was not provided during Phase 1.',
        });
        return;
      }

      const cleanedNominees = nominees
        .filter(
          (n) =>
            n.full_name.trim() ||
            n.relation.trim() ||
            n.nid_or_passport.trim() ||
            n.cell_number.trim()
        )
        .map((n, idx) => ({
          nominee_number: idx + 1,
          nominee_order: idx + 1,
          name: n.full_name.trim(),
          full_name: n.full_name.trim(),
          relationship: n.relation.trim(),
          relation: n.relation.trim(),
          father_or_husband_name: n.father_or_husband_name.trim() || null,
          nid_or_passport: n.nid_or_passport.trim() || null,
          cell_number: n.cell_number.trim() || null,
          date_of_birth: n.date_of_birth || null,
        }));

      if (cleanedNominees.length === 0) {
        setIsSaving(false);
        setMsg({
          type: 'error',
          text: 'Add at least one nominee before saving Phase 2 details. Nominee information is mandatory.',
        });
        return;
      }

      const incompleteNominee = cleanedNominees.find(
        (n) => !n.full_name || !n.relationship || !n.nid_or_passport || !n.cell_number
      );
      if (incompleteNominee) {
        setIsSaving(false);
        setMsg({
          type: 'error',
          text:
            'Each nominee needs a full name, relationship, NID/Passport and cell number before saving.',
        });
        return;
      }

      await api.applications.updatePhase2(String(application.id), {
        applicant_info: {
          profession: profession.trim() || null,
          occupation: occupation.trim() || null,
          nid_or_passport: nidOrPassport.trim() || null,
          nid_number: nidOrPassport.trim() || null,
        },
        nominees: cleanedNominees,
        declaration_accepted: true,
      });

      setIsEditing(false);
      setMsg({ type: 'success', text: 'Phase 2 details saved successfully.' });
      onRefresh();
    } catch (err) {
      setMsg({
        type: 'error',
        text: errorMessage(err) || 'Failed to save Phase 2 details.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSubmit = async () => {
    setIsSubmitting(true);
    setMsg(null);
    try {
      const submittedNid =
        info.nid_or_passport || info.nid_number || info.passport_number || '';
      if (!String(submittedNid).trim()) {
        setIsSubmitting(false);
        setMsg({
          type: 'error',
          text:
            'NID / Passport Number is required to submit Phase 2 because it was not provided during Phase 1.',
        });
        return;
      }

      const nomineeList: Phase2Nominee[] = Array.isArray(application.nominees)
        ? application.nominees
        : [];
      const hasCompleteNominee = nomineeList.some(
        (nominee) =>
          (nominee.full_name || nominee.name || '').trim() &&
          (nominee.relation || nominee.relationship || '').trim() &&
          (nominee.nid_or_passport || nominee.nid_number || '').trim() &&
          (nominee.cell_number || nominee.mobile_number || '').trim()
      );
      if (!hasCompleteNominee) {
        setIsSubmitting(false);
        setMsg({
          type: 'error',
          text:
            'Add at least one nominee with full name, relationship, NID/Passport and cell number before submitting Phase 2.',
        });
        return;
      }

      const missingDocuments = requiredSlots
        .filter((slot) => !resolveSlotDocument(slot.type))
        .map((slot) => slot.label);
      if (missingDocuments.length > 0) {
        setIsSubmitting(false);
        setMsg({
          type: 'error',
          text: `Upload the required documents before submitting: ${missingDocuments.join(', ')}.`,
        });
        return;
      }

      await api.applications.submitPhase2(String(application.id));
      setMsg({
        type: 'success',
        text: 'Phase 2 submitted for Subadmin/Admin approval.',
      });
      onRefresh();
    } catch (err) {
      setMsg({
        type: 'error',
        text:
          errorMessage(err) ||
          'Failed to submit Phase 2. NID/Passport is required if it was not provided in Phase 1.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleReview = async (action: 'approve' | 'reject' | 'correction_required') => {
    if (action !== 'approve' && !reviewReason.trim()) {
      setMsg({
        type: 'error',
        text: 'Please provide a reason before rejecting or requesting correction.',
      });
      return;
    }
    setIsReviewing(true);
    setMsg(null);
    try {
      await api.applications.reviewPhase2(
        String(application.id),
        action,
        reviewReason.trim() || undefined
      );
      setReviewReason('');
      const label =
        action === 'approve'
          ? 'approved'
          : action === 'reject'
          ? 'rejected'
          : 'returned for correction';
      setMsg({ type: 'success', text: `Phase 2 ${label} successfully.` });
      onRefresh();
    } catch (err) {
      setMsg({
        type: 'error',
        text: errorMessage(err) || 'Failed to review Phase 2.',
      });
    } finally {
      setIsReviewing(false);
    }
  };

  const handleUploadDocument = async (docType: string, label: string) => {
    const file = uploadSelections[docType];
    if (!file) return;
    setUploadingType(docType);
    setMsg(null);
    try {
      await api.applications.uploadDocument(String(application.id), docType, file);
      setUploadSelections((previous) => ({ ...previous, [docType]: null }));
      setUploadResetKey((previous) => previous + 1);
      setMsg({ type: 'success', text: `${label} uploaded successfully.` });
      onRefresh();
    } catch (err) {
      setMsg({
        type: 'error',
        text: errorMessage(err) || `Failed to upload ${label.toLowerCase()}.`,
      });
    } finally {
      setUploadingType(null);
    }
  };

  const nomineeNames = (application.nominees || [])
    .map((nominee: Phase2Nominee) => nominee.full_name || nominee.name || '')
    .filter(Boolean)
    .join(', ');

  const documentSlots: Array<{
    type: string;
    label: string;
    hint: string;
    required: boolean;
  }> = [
    {
      type: 'nid_front',
      label: 'Customer NID — Front / Passport Page',
      hint: 'Clear photo or scan of the customer NID front side, or the passport information page.',
      required: true,
    },
    {
      type: 'nid_back',
      label: 'Customer NID — Back Side',
      hint: 'Back side of the customer NID card.',
      required: false,
    },
    {
      type: 'applicant_photo',
      label: 'Customer Photograph',
      hint: 'Recent passport-size photograph of the customer.',
      required: true,
    },
    {
      type: 'nominee_nid',
      label: 'Nominee NID — Front / Passport Page',
      hint: nomineeNames
        ? `Identity document for the nominee: ${nomineeNames}.`
        : 'Identity document of the nominee recorded in Phase 2.',
      required: true,
    },
    {
      type: 'nominee_nid_back',
      label: 'Nominee NID — Back Side',
      hint: 'Back side of the nominee NID card.',
      required: false,
    },
    {
      type: 'nominee_photo',
      label: 'Nominee Photograph',
      hint: 'Passport-size photograph of the nominee.',
      required: true,
    },
    {
      type: 'tin_certificate',
      label: 'e-TIN Certificate',
      hint: 'Official TIN certificate copy, if available.',
      required: false,
    },
    {
      type: 'other',
      label: 'Other Supporting Document',
      hint: 'Any additional deed, utility bill, bank statement, or supporting paper.',
      required: false,
    },
  ];

  const uploadedByType = new Map<string, Phase2Document>();
  documents.forEach((document) => {
    const type = String(document.document_type || document.type || '').toLowerCase();
    if (!type) return;
    const existing = uploadedByType.get(type);
    if (!existing || Number(document.id || 0) >= Number(existing.id || 0)) {
      uploadedByType.set(type, document);
    }
  });
  const resolveSlotDocument = (type: string): Phase2Document | undefined => {
    if (type === 'nid_front') {
      return uploadedByType.get('nid_front') || uploadedByType.get('passport');
    }
    if (type === 'applicant_photo') {
      return (
        uploadedByType.get('applicant_photo') ||
        uploadedByType.get('photograph') ||
        uploadedByType.get('profile_photo')
      );
    }
    if (type === 'nominee_nid') {
      return uploadedByType.get('nominee_nid') || uploadedByType.get('nominee_nid_front');
    }
    return uploadedByType.get(type);
  };
  const requiredSlots = documentSlots.filter((slot) => slot.required);
  const uploadedRequiredCount = requiredSlots.filter((slot) =>
    Boolean(resolveSlotDocument(slot.type))
  ).length;

  const documentChecklist = !isApproved && !purchaseInactive ? (
    <div className="pt-3 border-t border-slate-100 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-slate-700 font-bold block">Document Checklist &amp; Attachments</span>
          <p className="text-[11px] text-slate-500">
            Upload the specific identity and nominee documents needed for this deed.
          </p>
        </div>
        <span
          className={`text-[11px] font-bold px-2.5 py-1 rounded-full border ${
            uploadedRequiredCount === requiredSlots.length
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : 'bg-amber-50 text-amber-800 border-amber-200'
          }`}
        >
          {uploadedRequiredCount} / {requiredSlots.length} required uploaded
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {documentSlots.map((slot) => {
          const uploaded = resolveSlotDocument(slot.type);
          const selectedFile = uploadSelections[slot.type] || null;
          const isCurrentUploading = uploadingType === slot.type;
          const verification = String(uploaded?.verification_status || '').toLowerCase();
          return (
            <div
              key={slot.type}
              className={`rounded-xl border p-3 space-y-2.5 ${
                uploaded ? 'border-emerald-200 bg-emerald-50/30' : 'border-slate-200 bg-white'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-xs font-bold text-slate-800 block">{slot.label}</span>
                  <p className="text-[11px] text-slate-500 mt-0.5">{slot.hint}</p>
                </div>
                {uploaded ? (
                  <span className="shrink-0 inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-100/80 px-2 py-0.5 rounded-full border border-emerald-200">
                    <Icons.Check className="w-2.5 h-2.5" /> Uploaded
                  </span>
                ) : slot.required ? (
                  <span className="shrink-0 text-[10px] font-bold text-rose-600 bg-rose-50 px-2 py-0.5 rounded-full border border-rose-200">
                    Required
                  </span>
                ) : (
                  <span className="shrink-0 text-[10px] font-medium text-slate-400 bg-slate-50 px-2 py-0.5 rounded-full border border-slate-200">
                    Optional
                  </span>
                )}
              </div>

              {uploaded ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-white px-2.5 py-2">
                  <span className="truncate text-[11px] font-semibold text-slate-700">
                    {uploaded.original_filename || uploaded.file_name || 'Uploaded file'}
                  </span>
                  {verification && (
                    <span
                      className={`shrink-0 text-[10px] font-bold uppercase ${
                        verification === 'verified'
                          ? 'text-emerald-700'
                          : verification === 'rejected'
                          ? 'text-rose-700'
                          : 'text-amber-700'
                      }`}
                    >
                      {verification.replace('_', ' ')}
                    </span>
                  )}
                </div>
              ) : (
                <p className="text-[11px] italic text-slate-400">Not uploaded yet</p>
              )}

              <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
                <input
                  key={`${slot.type}-${uploadResetKey}`}
                  type="file"
                  accept="image/*,.pdf"
                  onChange={(event) =>
                    setUploadSelections((previous) => ({
                      ...previous,
                      [slot.type]: event.target.files?.[0] || null,
                    }))
                  }
                  className="block w-full min-w-0 text-[11px] text-slate-500 file:mr-2 file:py-1 file:px-2.5 file:rounded file:border-0 file:text-[11px] file:font-semibold file:bg-emerald-50 file:text-emerald-700 hover:file:bg-emerald-100"
                />
                <Button
                  type="button"
                  variant={uploaded ? 'outline' : 'primary'}
                  size="sm"
                  onClick={() => handleUploadDocument(slot.type, slot.label)}
                  disabled={!selectedFile}
                  isLoading={isCurrentUploading}
                  leftIcon={<Icons.Upload className="w-3.5 h-3.5" />}
                  className={`shrink-0 ${
                    uploaded ? '' : 'bg-[#006B3E] hover:bg-[#005230] font-semibold'
                  }`}
                >
                  {uploaded ? 'Replace' : 'Upload'}
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      <p className="text-[11px] text-slate-400">
        Uploaded files also appear in the documents section above. For multiple nominees, upload each
        nominee&apos;s NID under <strong>Other Supporting Document</strong> and name the file clearly.
      </p>
    </div>
  ) : null;

  return (
    <Card
      title="Phase 2 — Deed of Agreement Details"
      subtitle="Profession, nominees, NID/Passport and attachments completed by the CR officer."
      action={
        <span
          className={`text-[11px] font-bold px-2.5 py-1 rounded-full border ${STATUS_STYLES[phase2Status]}`}
        >
          {STATUS_LABELS[phase2Status]}
        </span>
      }
    >
      <div className="space-y-4 text-xs">
        {msg && (
          <div
            className={`rounded-lg border px-3 py-2 font-medium ${
              msg.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {msg.text}
          </div>
        )}

        {!hasPhase1Nid && !isApproved && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800 font-medium">
            NID/Passport was not provided in Phase 1. It is required before Phase 2 can be
            submitted.
          </div>
        )}

        {application.phase2_rejection_reason &&
          (phase2Status === 'correction_required' || phase2Status === 'rejected') && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">
              <strong>Reviewer note:</strong> {application.phase2_rejection_reason}
            </div>
          )}

        {application.phase2_reviewed_by_name && application.phase2_reviewed_at && (
          <p className="text-[11px] text-slate-500">
            Reviewed by <strong>{application.phase2_reviewed_by_name}</strong> on{' '}
            {new Date(application.phase2_reviewed_at).toLocaleString()}
          </p>
        )}

        {isEditing && canEdit ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Profession"
                value={profession}
                onChange={(e) => setProfession(e.target.value)}
                placeholder="e.g. Business, Service, Doctor"
              />
              <Input
                label="Occupation"
                value={occupation}
                onChange={(e) => setOccupation(e.target.value)}
                placeholder="e.g. Managing Director"
              />
              <div className="sm:col-span-2">
                <Input sanitize={idNumberOnly}
                  label="NID / Passport Number"
                  value={nidOrPassport}
                  onChange={(e) => setNidOrPassport(e.target.value)}
                  placeholder="Required if not provided in Phase 1"
                  required={!hasPhase1Nid}
                />
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Nominees (Required)
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  leftIcon={<Icons.Plus className="w-3.5 h-3.5" />}
                  onClick={() => setNominees((prev) => [...prev, emptyNominee()])}
                >
                  Add Nominee
                </Button>
              </div>
              {nominees.map((nom, idx) => (
                <div
                  key={idx}
                  className="p-3 border border-slate-200 rounded-xl bg-slate-50/60 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-[#006B3E] uppercase tracking-wider">
                      Nominee {idx + 1}
                    </span>
                    {nominees.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setNominees((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-rose-600 hover:text-rose-700 inline-flex items-center gap-1 text-[11px] font-semibold"
                      >
                        <Icons.Trash className="w-3.5 h-3.5" /> Remove
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input sanitize={nameOnly}
                      label="Full Name"
                      value={nom.full_name}
                      onChange={(e) => setNomineeField(idx, 'full_name', e.target.value)}
                      placeholder="Nominee full name"
                      required
                    />
                    <NomineeRelationFields
                      label="Relationship"
                      value={nom.relation}
                      onChange={(value) => setNomineeField(idx, 'relation', value)}
                      required
                    />
                    <Input sanitize={nameOnly}
                      label="Father's / Husband's Name"
                      value={nom.father_or_husband_name}
                      onChange={(e) =>
                        setNomineeField(idx, 'father_or_husband_name', e.target.value)
                      }
                    />
                    <Input sanitize={idNumberOnly}
                      label="NID / Passport"
                      value={nom.nid_or_passport}
                      onChange={(e) => setNomineeField(idx, 'nid_or_passport', e.target.value)}
                      required
                    />
                    <Input sanitize={phoneOnly}
                      label="Cell Number"
                      value={nom.cell_number}
                      onChange={(e) => setNomineeField(idx, 'cell_number', e.target.value)}
                      placeholder="017XXXXXXXX"
                      required
                    />
                    <Input
                      label="Date of Birth"
                      type="date"
                      value={nom.date_of_birth}
                      onChange={(e) => setNomineeField(idx, 'date_of_birth', e.target.value)}
                    />
                  </div>
                </div>
              ))}
            </div>

            {documentChecklist}

            <div className="flex flex-col sm:flex-row gap-2 justify-end pt-2 border-t border-slate-100">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setIsEditing(false);
                  setMsg(null);
                  populate();
                }}
                disabled={isSaving}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={handleSave}
                isLoading={isSaving}
                leftIcon={<Icons.Check className="w-4 h-4" />}
                className="bg-[#006B3E] hover:bg-[#005230] font-bold"
              >
                Save Phase 2 Details
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <span className="text-slate-500 block">Profession</span>
                <span className="font-semibold text-slate-900">{info.profession || '—'}</span>
              </div>
              <div>
                <span className="text-slate-500 block">Occupation</span>
                <span className="font-semibold text-slate-900">{info.occupation || '—'}</span>
              </div>
              <div>
                <span className="text-slate-500 block">NID / Passport</span>
                <span className="font-semibold text-slate-900">
                  {info.nid_or_passport || info.nid_number || info.passport_number || '—'}
                </span>
              </div>
            </div>

            <div>
              <span className="text-slate-500 block mb-1.5">
                Nominees ({application.nominees?.length || 0}) — at least 1 required
              </span>
              {application.nominees?.length ? (
                <div className="space-y-1.5">
                  {application.nominees.map((n: Phase2Nominee, idx: number) => (
                    <div
                      key={n.id || idx}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2"
                    >
                      <span className="font-bold text-slate-900">
                        {n.full_name || n.name || `Nominee ${idx + 1}`}
                      </span>
                      <span className="text-slate-500">{n.relation || n.relationship || '—'}</span>
                      <span className="text-slate-500">{n.cell_number || '—'}</span>
                      <span className="text-slate-500">NID: {n.nid_or_passport || '—'}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-slate-400 italic">No nominees recorded yet.</p>
              )}
            </div>

            {documentChecklist}

            <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
              {canEdit && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    populate();
                    setIsEditing(true);
                    setMsg(null);
                  }}
                  leftIcon={<Icons.Edit className="w-3.5 h-3.5" />}
                  className="font-semibold"
                >
                  Edit Phase 2 Details
                </Button>
              )}
              {canSubmit && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={handleSubmit}
                  isLoading={isSubmitting}
                  leftIcon={<Icons.CheckCircle className="w-4 h-4" />}
                  className="bg-[#006B3E] hover:bg-[#005230] font-bold"
                >
                  Submit Phase 2 for Approval
                </Button>
              )}
              {isApproved && (
                <span className="text-[11px] font-semibold text-emerald-700 inline-flex items-center gap-1">
                  <Icons.Lock className="w-3.5 h-3.5" /> Phase 2 approved and locked
                </span>
              )}
            </div>
          </div>
        )}

        {/* Subadmin / Admin review actions */}
        {canReview && (
          <div className="pt-3 border-t border-slate-200 space-y-2">
            <span className="text-slate-700 font-bold block">Phase 2 Review (Subadmin/Admin)</span>
            <Textarea
              placeholder="Reason for rejection or correction (required for those actions)"
              rows={2}
              value={reviewReason}
              onChange={(e) => setReviewReason(e.target.value)}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => handleReview('approve')}
                isLoading={isReviewing}
                leftIcon={<Icons.Check className="w-4 h-4" />}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
              >
                Approve Phase 2
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleReview('correction_required')}
                disabled={isReviewing}
                className="text-purple-700 border-purple-300 hover:bg-purple-50 font-semibold"
              >
                Request Correction
              </Button>
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => handleReview('reject')}
                disabled={isReviewing}
                className="font-semibold"
              >
                Reject Phase 2
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
};
