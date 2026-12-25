'use client';

import React from 'react';
import { Input } from '@/components/ui/Input';
import { RowStatus, ScheduleRow, rowsTotal } from './schedule-rows';

const taka = (value: number) =>
  `৳${value.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

const STATUS: Record<RowStatus, { label: string; className: string }> = {
  paid: { label: 'Paid', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  partial: { label: 'Part paid', className: 'bg-amber-50 text-amber-700 border-amber-200' },
  due: { label: 'Due', className: 'bg-slate-50 text-slate-500 border-slate-200' },
};

type Props = {
  title: string;
  /** "EMI" or "Installment"; used for row labels. */
  rowLabel: string;
  rows: ScheduleRow[];
  statuses: RowStatus[];
  /** What the rows must add up to. */
  expected: number;
  edited: boolean;
  disabled?: boolean;
  onChange: (rows: ScheduleRow[]) => void;
  onReset: () => void;
};

/** Editable booking / installment rows with a live Paid / Due status per row. */
export function ScheduleRowsTable({
  title,
  rowLabel,
  rows,
  statuses,
  expected,
  edited,
  disabled,
  onChange,
  onReset,
}: Props) {
  if (rows.length === 0) return null;
  const total = rowsTotal(rows);
  const difference = Math.round((expected - total) * 100) / 100;

  const setRow = (index: number, patch: Partial<ScheduleRow>) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  const labels: string[] = [];
  for (const row of rows) {
    const count = labels.filter((label) => label !== 'Rest Due').length;
    labels.push(row.row_type === 'rest_due' ? 'Rest Due' : `${rowLabel} ${count + 1}`);
  }

  return (
    <div className="sm:col-span-2 lg:col-span-3 rounded-xl border border-slate-200 bg-slate-50/40">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-200">
        <span className="text-xs font-bold text-slate-800">{title}</span>
        <div className="flex items-center gap-3 text-[11px]">
          <span className="text-slate-500">Edit any amount or date if the file shows different values.</span>
          {edited && (
            <button
              type="button"
              onClick={onReset}
              disabled={disabled}
              className="font-semibold text-[#006B3E] hover:underline disabled:opacity-50"
            >
              Reset to auto
            </button>
          )}
        </div>
      </div>

      <div className="divide-y divide-slate-100">
        {rows.map((row, index) => {
          const isRest = row.row_type === 'rest_due';
          const label = labels[index];
          const status = STATUS[statuses[index] ?? 'due'];
          return (
            <div
              key={index}
              className="grid grid-cols-[5.5rem_1fr_1fr_4.5rem] sm:grid-cols-[7rem_12rem_10rem_5rem] items-center gap-2 px-3 py-1.5"
            >
              <span className={`text-xs font-semibold ${isRest ? 'text-amber-700' : 'text-slate-700'}`}>
                {label}
              </span>
              <Input
                type="date"
                aria-label={`${label} date`}
                value={row.date}
                disabled={disabled}
                onChange={(e) => setRow(index, { date: e.target.value })}
              />
              <Input
                type="number"
                min="0"
                step="0.01"
                aria-label={`${label} amount`}
                value={row.amount}
                disabled={disabled}
                onChange={(e) => setRow(index, { amount: e.target.value })}
              />
              <span
                className={`justify-self-start rounded-full border px-2 py-0.5 text-[10px] font-bold ${status.className}`}
              >
                {status.label}
              </span>
            </div>
          );
        })}
      </div>

      <div className="px-3 py-2 border-t border-slate-200 text-[11px]">
        {difference === 0 ? (
          <span className="text-slate-500">
            Total {taka(total)} — matches.
          </span>
        ) : (
          <span className="font-semibold text-rose-600">
            Total {taka(total)}, should be {taka(expected)} ({taka(Math.abs(difference))}{' '}
            {difference > 0 ? 'short' : 'over'}).
          </span>
        )}
      </div>
    </div>
  );
}
