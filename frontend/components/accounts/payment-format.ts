import { PaymentTransaction } from '@/lib/types';

/** "Installment #5", "Booking EMI #2", "Full payment"… */
export const paymentLabel = (tx: Pick<PaymentTransaction, 'category' | 'installment_number'>) => {
  const n = tx.installment_number;
  switch (tx.category) {
    case 'booking_money':
      return n ? `Booking EMI #${n}` : 'Booking money';
    case 'installment':
      return n ? `Installment #${n}` : 'Installment';
    case 'down_payment':
      return 'Down payment';
    case 'one_time_full':
      return 'Full payment';
    default:
      return n ? `Other #${n}` : 'Other';
  }
};

const METHODS: Record<string, string> = {
  bank_transfer: 'Bank',
  mfs: 'MFS',
  pos: 'POS',
  bangla_qr: 'Bangla QR',
  cash: 'Cash',
  cheque: 'Cheque',
  share_transfer: 'Share transfer',
};

export const methodLabel = (method?: string | null) =>
  method ? METHODS[method] || method.replaceAll('_', ' ').replace(/^\w/, (c) => c.toUpperCase()) : '—';

export const money = (v?: number | null) =>
  v == null ? '—' : `৳ ${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** dd/mm/yyyy from an ISO date or date-time. */
export const bdDate = (iso?: string | null) => {
  if (!iso) return '—';
  const plain = /^\d{4}-\d{2}-\d{2}$/.exec(iso);
  const d = plain ? new Date(`${iso}T00:00:00`) : new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
};

export const bdDateTime = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${bdDate(iso)} ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
};

/** Paid vs planned for the schedule row: "৳2,000 short" / "৳500 extra" / null when equal or unknown. */
export const planDifference = (tx: Pick<PaymentTransaction, 'amount' | 'scheduled_amount'>) => {
  if (tx.scheduled_amount == null) return null;
  const diff = Math.round((Number(tx.amount) - Number(tx.scheduled_amount)) * 100) / 100;
  if (diff === 0) return null;
  return diff < 0
    ? { kind: 'short' as const, text: `${money(-diff)} short` }
    : { kind: 'extra' as const, text: `${money(diff)} extra` };
};

export const isPreviousRecord = (tx: Pick<PaymentTransaction, 'notes'>) =>
  (tx.notes || '').startsWith('Legacy paid balance');

export const fileUrl = (url?: string | null) => {
  if (!url) return '';
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  const base = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000/api/v1').replace('/api/v1', '');
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
};

/** The receipt files the CR attached to this payment. */
export const paymentReceipts = (tx: PaymentTransaction) => {
  if (tx.receipts && tx.receipts.length > 0) {
    return tx.receipts.map((r) => ({ url: fileUrl(r.url), name: r.file_name || 'Receipt' }));
  }
  return tx.receipt_url ? [{ url: fileUrl(tx.receipt_url), name: tx.receipt_filename || 'Receipt' }] : [];
};
