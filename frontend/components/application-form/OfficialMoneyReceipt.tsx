'use client';

import React, { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { MoneyReceiptData } from '@/lib/types';
import { numberToWords } from '@/lib/number-to-words';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Icons } from '@/components/ui/Icons';

/**
 * Official money receipt for one verified payment: a clean one-page receipt the
 * customer (or staff) can view, print, or save as PDF from the print dialog.
 * The same HTML is used for the preview and for printing, so they always match.
 */

// Project logos in /public (same files as the application form). Kept here so the
// receipt does not pull in the whole application form.
const PROJECT_LOGOS: Record<string, string> = {
  SCH: '/suncarelogo.png',
  DFI: '/dfilogo.png',
  SPC: '/sunsetcombologo.png',
  MANGROVE: '/mangrovelogo.png',
  DECK: '/thedecklogo.png',
};
const getDivisionLogo = (code: string) => PROJECT_LOGOS[code.toUpperCase().trim()] || '/sunsetlogo.png';

const esc = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const tk = (n: number | null | undefined) =>
  `৳ ${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const bdDate = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
};

const paymentFor = (r: MoneyReceiptData) => {
  switch (r.category) {
    case 'booking_money':
      return r.installment_number ? `Booking Money (EMI ${r.installment_number})` : 'Booking Money';
    case 'down_payment':
      return 'Down Payment';
    case 'installment':
      return r.installment_number ? `Installment #${r.installment_number}` : 'Installment';
    case 'one_time_full':
      return 'Full Payment';
    default:
      return 'Payment';
  }
};

const methodLabel = (m?: string | null) =>
  (m || 'bank_transfer')
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

export function buildMoneyReceiptHtml(r: MoneyReceiptData, origin: string) {
  const logo = `${origin}${getDivisionLogo(r.project_code || '')}`;
  const bankLine = [r.bank_name, r.branch_name].filter(Boolean).join(', ');
  const row = (label: string, value: string) =>
    value ? `<div class="kv"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>` : '';

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8" /><title>${esc(r.receipt_number)}</title>
<style>
  @page { size: A5 landscape; margin: 10mm; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Segoe UI', Roboto, Arial, sans-serif; color: #0f172a; background: #fff; padding: 20px; }
  .card { max-width: 720px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; }
  .top { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 18px 22px; border-bottom: 3px solid #008751; }
  .brand { display: flex; align-items: center; gap: 12px; }
  .brand img { height: 44px; width: auto; display: block; }
  .brand h1 { font-size: 15px; font-weight: 700; }
  .brand p { font-size: 11px; color: #64748b; margin-top: 2px; }
  .doc { text-align: right; }
  .doc h2 { font-size: 13px; letter-spacing: 2px; color: #008751; font-weight: 800; white-space: nowrap; }
  .doc .no { font-size: 15px; font-weight: 800; margin-top: 3px; }
  .doc .dt { font-size: 11px; color: #64748b; margin-top: 2px; }
  .body { padding: 18px 22px; }
  .from { font-size: 13px; color: #334155; margin-bottom: 14px; }
  .from strong { color: #0f172a; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 28px; }
  .kv { display: flex; justify-content: space-between; gap: 10px; font-size: 12px; padding: 5px 0; border-bottom: 1px dashed #e2e8f0; }
  .kv span { color: #64748b; }
  .kv strong { font-weight: 600; text-align: right; }
  .amount { margin-top: 16px; display: flex; justify-content: space-between; align-items: center; gap: 16px; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 10px; padding: 14px 16px; }
  .amount .lbl { font-size: 11px; color: #166534; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; }
  .amount .words { font-size: 12px; color: #334155; margin-top: 3px; }
  .amount .val { font-size: 24px; font-weight: 800; color: #008751; white-space: nowrap; }
  .totals { display: grid; grid-template-columns: repeat(3, 1fr); margin-top: 12px; border: 1px solid #e2e8f0; border-radius: 10px; }
  .totals div { padding: 10px 12px; }
  .totals div + div { border-left: 1px solid #e2e8f0; }
  .totals span { display: block; font-size: 10px; color: #64748b; text-transform: uppercase; letter-spacing: 1px; }
  .totals strong { display: block; font-size: 14px; margin-top: 2px; }
  .foot { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; padding: 12px 22px 16px; font-size: 11px; color: #64748b; border-top: 1px solid #f1f5f9; }
  .ok { display: inline-block; color: #166534; background: #dcfce7; border-radius: 999px; padding: 3px 10px; font-weight: 700; }
  .prev { display: inline-block; color: #475569; background: #f1f5f9; border-radius: 999px; padding: 3px 10px; font-weight: 700; margin-left: 6px; }
  @media print { body { padding: 0; } .card { border-color: #cbd5e1; } * { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style></head>
<body>
  <div class="card">
    <div class="top">
      <div class="brand">
        <div>
          <img src="${esc(logo)}" alt="${esc(r.project_name || r.company_name)}"
            onerror="this.style.display='none';this.nextElementSibling.style.display='block'" />
          <h1 style="display:none">${esc(r.project_name || r.company_name)}</h1>
          <p>A concern of ${esc(r.company_name)}</p>
        </div>
      </div>
      <div class="doc">
        <h2>MONEY RECEIPT</h2>
        <div class="no">${esc(r.receipt_number)}</div>
        <div class="dt">Date: ${esc(bdDate(r.issued_at))}</div>
      </div>
    </div>

    <div class="body">
      <p class="from">Received with thanks from <strong>${esc(r.customer_name || 'Customer')}</strong>${
        r.customer_id_number ? ` (Customer ID: <strong>${esc(r.customer_id_number)}</strong>)` : ''
      }</p>

      <div class="grid">
        ${row('Application No.', r.application_number)}
        ${row('Payment for', paymentFor(r))}
        ${row('Package', [r.package, r.number_of_ownership ? `${r.number_of_ownership} ownership` : ''].filter(Boolean).join(' · '))}
        ${row('Payment date', bdDate(r.payment_date))}
        ${row('Mobile', r.customer_phone || '')}
        ${row('Payment method', methodLabel(r.payment_method))}
        ${row('Bank', bankLine)}
        ${row('Reference', r.transaction_reference || '')}
      </div>

      <div class="amount">
        <div>
          <div class="lbl">Amount received</div>
          <div class="words">${esc(numberToWords(Math.round(r.amount)))}</div>
        </div>
        <div class="val">${esc(tk(r.amount))}</div>
      </div>

      ${
        r.total_price != null
          ? `<div class="totals">
        <div><span>Total price</span><strong>${esc(tk(r.total_price))}</strong></div>
        <div><span>Paid to date</span><strong>${esc(tk(r.paid_to_date))}</strong></div>
        <div><span>Balance</span><strong>${esc(tk(r.balance))}</strong></div>
      </div>`
          : ''
      }
    </div>

    <div class="foot">
      <div>
        <span class="ok">✓ Verified by Accounts</span>${r.is_previous_record ? '<span class="prev">Previous payment record</span>' : ''}
        <div style="margin-top:6px">${esc([r.verified_by_name, bdDate(r.issued_at)].filter((v) => v && v !== '—').join(' · '))}</div>
      </div>
      <div style="text-align:right">This is a computer-generated receipt.<br />No signature is required.</div>
    </div>
  </div>
</body></html>`;
}

interface OfficialMoneyReceiptProps {
  applicationId: number | string | null;
  transactionId: number | string | null;
  onClose: () => void;
}

export function OfficialMoneyReceipt({ applicationId, transactionId, onClose }: OfficialMoneyReceiptProps) {
  const isOpen = applicationId != null && transactionId != null;
  const [receipt, setReceipt] = useState<MoneyReceiptData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);

  const key = isOpen ? `${applicationId}:${transactionId}` : null;
  const loading = isOpen && loadedFor !== key;

  useEffect(() => {
    if (!key || applicationId == null || transactionId == null) return;
    let stale = false;
    api.applications
      .getMoneyReceipt(applicationId, transactionId)
      .then((data) => {
        if (stale) return;
        setReceipt(data);
        setError(null);
      })
      .catch((err: Error) => {
        if (stale) return;
        setReceipt(null);
        setError(err?.message || 'Could not load the receipt.');
      })
      .finally(() => {
        if (!stale) setLoadedFor(key);
      });
    return () => {
      stale = true;
    };
  }, [key, applicationId, transactionId]);

  const html = receipt && !loading ? buildMoneyReceiptHtml(receipt, typeof window !== 'undefined' ? window.location.origin : '') : '';

  const print = () => {
    const win = frameRef.current?.contentWindow;
    if (!win) return;
    win.focus();
    win.print();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Money Receipt"
      description={receipt && !loading ? `${receipt.receipt_number} · ${receipt.application_number}` : 'Official receipt for a verified payment'}
      maxWidth="4xl"
    >
      {loading ? (
        <div className="flex items-center justify-center py-16 text-slate-500">
          <Icons.Spinner className="h-6 w-6 animate-spin" />
        </div>
      ) : error ? (
        <Alert type="error">{error}</Alert>
      ) : (
        <div className="space-y-3">
          <iframe
            ref={frameRef}
            srcDoc={html}
            title="Money receipt"
            className="h-[62vh] w-full rounded-lg border border-slate-200 bg-white"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-slate-500">To save as PDF, choose “Save as PDF” in the print window.</p>
            <Button size="sm" onClick={print} className="flex items-center gap-1.5 bg-[#008751] hover:bg-[#007043]">
              <Icons.Printer className="h-4 w-4" />
              <span>Print / Save PDF</span>
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
