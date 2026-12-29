'use client';

import React, { useState } from 'react';
import { api } from '@/lib/api';
import { TransferBuyer } from '@/lib/types';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { NomineeRelationFields } from '@/components/ui/NomineeRelationFields';
import { digitsOnly, idNumberOnly, nameOnly, phoneOnly } from '@/lib/input-filters';
import { UnitPicker } from './UnitPicker';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  applicationId: number;
  applicationNumber: string;
  currentOwner: string | null;
  onCreated: () => void;
}

const EMPTY_BUYER: TransferBuyer = {
  full_name_en: '',
  full_name_bn: '',
  father_name: '',
  mother_name: '',
  spouse_name: '',
  mobile: '',
  email: '',
  date_of_birth: '',
  nationality: 'Bangladeshi',
  religion: '',
  nid_number: '',
  passport_number: '',
  tin_number: '',
  profession: '',
  present_address: '',
  permanent_address: '',
  nominee_name: '',
  nominee_relationship: '',
  nominee_mobile: '',
  nominee_father_or_husband_name: '',
  nominee_nid: '',
  nominee_date_of_birth: '',
};

type BuyerCheck = { kind: 'info' | 'error'; text: string } | null;

const Group = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="space-y-3">
    <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">{title}</h4>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{children}</div>
  </div>
);

export function TransferRequestForm({ isOpen, onClose, applicationId, applicationNumber, currentOwner, onCreated }: Props) {
  const [buyer, setBuyer] = useState<TransferBuyer>({ ...EMPTY_BUYER });
  const [fee, setFee] = useState('');
  const [transferDate, setTransferDate] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [buyerCheck, setBuyerCheck] = useState<BuyerCheck>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [mode, setMode] = useState<'whole' | 'units'>('whole');
  const [unitCodes, setUnitCodes] = useState<string[]>([]);

  const set = (field: keyof TransferBuyer, value: string) => {
    setBuyer((current) => ({ ...current, [field]: value }));
    setError(null);
  };

  const close = () => {
    if (isSaving) return;
    setBuyer({ ...EMPTY_BUYER });
    setFee('');
    setTransferDate('');
    setReason('');
    setError(null);
    setBuyerCheck(null);
    setMode('whole');
    setUnitCodes([]);
    onClose();
  };

  const checkMobile = async () => {
    const mobile = buyer.mobile.trim();
    if (mobile.length < 6) {
      setBuyerCheck(null);
      return;
    }
    try {
      const result = await api.transfers.checkBuyer(mobile);
      if (!result.exists) setBuyerCheck({ kind: 'info', text: 'New customer account will be created.' });
      else if (!result.is_customer) setBuyerCheck({ kind: 'error', text: 'This is a staff number. Use the buyer\'s own number.' });
      else setBuyerCheck({ kind: 'info', text: `Account exists: ${result.name || 'customer'}. Share will be added to it.` });
    } catch {
      setBuyerCheck(null);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!buyer.nid_number?.trim() && !buyer.passport_number?.trim()) {
      setError('Enter the buyer\'s NID or passport number.');
      return;
    }
    if (mode === 'units' && unitCodes.length === 0) {
      setError('Pick the units the buyer gets.');
      return;
    }
    setIsSaving(true);
    setError(null);
    try {
      await api.transfers.create({
        application_id: applicationId,
        reason: reason.trim(),
        transfer_date: transferDate || undefined,
        transfer_fee: fee ? Number(fee) : 0,
        buyer,
        unit_codes: mode === 'units' ? unitCodes : undefined,
      });
      setIsSaving(false);
      close();
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send the transfer request.');
      setIsSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={close}
      title="Transfer share"
      description={`${applicationNumber} · current owner: ${currentOwner || '—'}. Sub-admin will approve it.`}
      maxWidth="3xl"
    >
      <form onSubmit={submit} className="space-y-5">
        {error && <Alert type="error">{error}</Alert>}

        <div className="space-y-3">
          <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">What moves</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {([
              ['whole', 'Whole application', 'Every unit, payment and due goes to the buyer.'],
              ['units', 'Selected units', 'Buyer gets a new Custom application for the units you pick.'],
            ] as const).map(([value, label, hint]) => (
              <label
                key={value}
                className={`cursor-pointer rounded-lg border p-3 text-sm ${mode === value ? 'border-amber-500 bg-amber-50' : 'border-slate-200'}`}
              >
                <input type="radio" name="transfer-mode" className="mr-2" checked={mode === value} onChange={() => { setMode(value); setError(null); }} />
                <span className="font-semibold text-slate-800">{label}</span>
                <span className="block text-xs text-slate-500 mt-1">{hint}</span>
              </label>
            ))}
          </div>
          {mode === 'units' && <UnitPicker applicationId={applicationId} selected={unitCodes} onChange={setUnitCodes} />}
        </div>

        <Group title="Buyer (new owner)">
          <Input sanitize={nameOnly} label="Name (English)" required value={buyer.full_name_en} onChange={(e) => set('full_name_en', e.target.value)} />
          <Input sanitize={nameOnly} label="Name (Bangla)" lang="bn" value={buyer.full_name_bn || ''} onChange={(e) => set('full_name_bn', e.target.value)} />
          <Input
            sanitize={phoneOnly}
            label="Mobile"
            required
            value={buyer.mobile}
            onChange={(e) => { set('mobile', e.target.value); setBuyerCheck(null); }}
            onBlur={checkMobile}
            placeholder="01XXXXXXXXX"
            error={buyerCheck?.kind === 'error' ? buyerCheck.text : undefined}
            helperText={buyerCheck?.kind === 'info' ? buyerCheck.text : undefined}
          />
          <Input label="Email" type="email" value={buyer.email || ''} onChange={(e) => set('email', e.target.value)} />
          <Input sanitize={nameOnly} label="Father's name" required value={buyer.father_name} onChange={(e) => set('father_name', e.target.value)} />
          <Input sanitize={nameOnly} label="Mother's name" required value={buyer.mother_name} onChange={(e) => set('mother_name', e.target.value)} />
          <Input sanitize={nameOnly} label="Spouse name" value={buyer.spouse_name || ''} onChange={(e) => set('spouse_name', e.target.value)} />
          <Input label="Date of birth" type="date" required value={buyer.date_of_birth} onChange={(e) => set('date_of_birth', e.target.value)} />
          <Input sanitize={idNumberOnly} label="NID number" value={buyer.nid_number || ''} onChange={(e) => set('nid_number', e.target.value)} helperText="NID or passport is required." />
          <Input sanitize={idNumberOnly} label="Passport number" value={buyer.passport_number || ''} onChange={(e) => set('passport_number', e.target.value)} />
          <Input sanitize={nameOnly} label="Nationality" required value={buyer.nationality} onChange={(e) => set('nationality', e.target.value)} />
          <Input sanitize={nameOnly} label="Religion" value={buyer.religion || ''} onChange={(e) => set('religion', e.target.value)} />
          <Input sanitize={digitsOnly} label="TIN number" value={buyer.tin_number || ''} onChange={(e) => set('tin_number', e.target.value)} />
          <Input label="Profession" value={buyer.profession || ''} onChange={(e) => set('profession', e.target.value)} />
          <Textarea label="Present address" required rows={2} value={buyer.present_address} onChange={(e) => set('present_address', e.target.value)} />
          <Textarea label="Permanent address" required rows={2} value={buyer.permanent_address} onChange={(e) => set('permanent_address', e.target.value)} />
        </Group>

        <Group title="Buyer's nominee">
          <Input sanitize={nameOnly} label="Nominee name" required value={buyer.nominee_name} onChange={(e) => set('nominee_name', e.target.value)} />
          <NomineeRelationFields label="Relation with buyer" required value={buyer.nominee_relationship} onChange={(value) => set('nominee_relationship', value)} />
          <Input sanitize={phoneOnly} label="Nominee mobile" required value={buyer.nominee_mobile} onChange={(e) => set('nominee_mobile', e.target.value)} />
          <Input sanitize={nameOnly} label="Father / husband name" value={buyer.nominee_father_or_husband_name || ''} onChange={(e) => set('nominee_father_or_husband_name', e.target.value)} />
          <Input sanitize={idNumberOnly} label="Nominee NID / Passport" value={buyer.nominee_nid || ''} onChange={(e) => set('nominee_nid', e.target.value)} />
          <Input label="Nominee date of birth" type="date" value={buyer.nominee_date_of_birth || ''} onChange={(e) => set('nominee_date_of_birth', e.target.value)} />
        </Group>

        <Group title="Transfer">
          <Input
            label="Transfer fee (BDT)"
            type="number"
            min="0"
            step="0.01"
            value={fee}
            onChange={(e) => setFee(e.target.value)}
            helperText={Number(fee) > 0 ? 'Accounts must confirm this fee.' : 'Leave empty if no fee.'}
          />
          <Input label="Transfer date" type="date" value={transferDate} onChange={(e) => setTransferDate(e.target.value)} />
          <div className="sm:col-span-2">
            <Textarea label="Reason / note" required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Sold to Nasrin Akter by agreement" />
          </div>
        </Group>

        <p className="text-xs text-slate-500">
          {mode === 'whole'
            ? 'All payments and dues move with the share. The application number stays the same.'
            : 'The seller keeps this application number and the remaining units. Pending payments must be verified first.'}
        </p>

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" onClick={close} disabled={isSaving}>
            Cancel
          </Button>
          <Button type="submit" isLoading={isSaving} disabled={isSaving || buyerCheck?.kind === 'error'}>
            Send for approval
          </Button>
        </div>
      </form>
    </Modal>
  );
}
