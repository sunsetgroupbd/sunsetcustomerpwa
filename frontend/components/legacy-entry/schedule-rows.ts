/**
 * Booking / installment rows for a previous application.
 *
 * `buildRows` mirrors the backend's `_build_schedule_rows` and `allocatePaid`
 * mirrors `_record_paid_balance` (token first, then the oldest rows), so the
 * preview shows exactly what will be saved.
 */

export type RowType = 'installment' | 'rest_due';

/** Amount is kept as text while the CR edits it. */
export type ScheduleRow = { date: string; amount: string; row_type: RowType };

export type RowStatus = 'paid' | 'partial' | 'due';

const cents = (value: number) => Math.round(value * 100);
const fromCents = (value: number) => value / 100;

export const rowAmount = (row: ScheduleRow): number => {
  const parsed = Number(row.amount);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

export const rowsTotal = (rows: ScheduleRow[]): number =>
  fromCents(rows.reduce((sum, row) => sum + cents(rowAmount(row)), 0));

/** Same month arithmetic as the backend: the day is clamped to the month's length. */
export const addMonths = (iso: string, months: number): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return '';
  const index = Number(match[2]) - 1 + months;
  const year = Number(match[1]) + Math.floor(index / 12);
  const month = ((index % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(Number(match[3]), lastDay);
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

export const intervalMonths = (installmentType: string): number => {
  const value = (installmentType || 'monthly').toLowerCase().replace('-', '_');
  if (value === 'quarterly') return 3;
  if (value === 'half_yearly') return 6;
  if (value === 'yearly') return 12;
  return 1;
};

export function buildRows(
  total: number,
  count: number,
  startDate: string,
  perEmi: number | null,
  interval: number,
  restDueDate: string,
): ScheduleRow[] {
  const totalCents = cents(total);
  if (totalCents <= 0) return [];
  const n = Math.max(1, Math.trunc(count) || 1);
  const step = Math.max(1, interval);
  const dateFor = (index: number) => (startDate ? addMonths(startDate, index * step) : '');
  const row = (index: number, amountCents: number): ScheduleRow => ({
    date: dateFor(index),
    amount: String(fromCents(amountCents)),
    row_type: 'installment',
  });

  const equal = () => {
    const base = Math.floor(totalCents / n);
    return Array.from({ length: n }, (_, i) => row(i, i === n - 1 ? totalCents - base * (n - 1) : base));
  };

  if (n === 1) return [row(0, totalCents)];
  if (!perEmi || perEmi <= 0) return equal();

  const requested = cents(perEmi);
  const firstTotal = requested * (n - 1);
  if (firstTotal > totalCents) return equal();

  const last = totalCents - firstTotal;
  if (last <= requested) {
    return Array.from({ length: n }, (_, i) => row(i, i === n - 1 ? last : requested));
  }
  // The per-EMI amount does not cover the total: the shortfall is a Rest Due row.
  const rows = Array.from({ length: n }, (_, i) => row(i, requested));
  rows.push({
    date: restDueDate || dateFor(n),
    amount: String(fromCents(totalCents - requested * n)),
    row_type: 'rest_due',
  });
  return rows;
}

/** Rest Due rows always come last, as the backend saves them. */
export const orderRows = (rows: ScheduleRow[]): ScheduleRow[] => [
  ...rows.filter((r) => r.row_type !== 'rest_due'),
  ...rows.filter((r) => r.row_type === 'rest_due'),
];

export type PaidPreview = {
  tokenPaid: number;
  booking: RowStatus[];
  installment: RowStatus[];
  /** Paid beyond every row, saved as an advance receipt. */
  extra: number;
  due: number;
};

export function allocatePaid(
  alreadyPaid: number,
  token: number,
  bookingRows: ScheduleRow[],
  installmentRows: ScheduleRow[],
): PaidPreview {
  let remaining = Math.max(0, cents(alreadyPaid));
  const tokenPaid = Math.min(remaining, Math.max(0, cents(token)));
  remaining -= tokenPaid;
  let dueCents = 0;

  const statuses = (rows: ScheduleRow[]): RowStatus[] =>
    rows.map((row) => {
      const planned = cents(rowAmount(row));
      const allocated = Math.min(remaining, planned);
      remaining -= allocated;
      dueCents += planned - allocated;
      if (planned > 0 && allocated === planned) return 'paid';
      return allocated > 0 ? 'partial' : 'due';
    });

  const booking = statuses(bookingRows);
  const installment = statuses(installmentRows);
  return {
    tokenPaid: fromCents(tokenPaid),
    booking,
    installment,
    extra: fromCents(remaining),
    due: fromCents(dueCents + Math.max(0, cents(token)) - tokenPaid),
  };
}
