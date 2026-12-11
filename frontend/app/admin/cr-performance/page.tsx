'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { Business, CrReportApplication, CrReportData, CrReportParams, CrReportRow } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { Icons } from '@/components/ui/Icons';
import { DateInput, isoToBd } from '@/components/ui/DateInput';

// ---------------------------------------------------------------- date presets

type PresetKey = 'today' | 'yesterday' | 'this_week' | 'this_month' | 'last_month' | 'this_year' | 'all' | 'custom';

const PRESETS: Array<{ key: PresetKey; label: string }> = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'this_week', label: 'This week' },
  { key: 'this_month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'this_year', label: 'This year' },
  { key: 'all', label: 'All time' },
  { key: 'custom', label: 'Custom' },
];

const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Date range for a preset, using the device's calendar (Bangladesh time in the office). */
const presetRange = (key: PresetKey): { from: string; to: string } => {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const today = new Date(y, m, now.getDate());
  switch (key) {
    case 'today':
      return { from: toIso(today), to: toIso(today) };
    case 'yesterday': {
      const d = new Date(y, m, now.getDate() - 1);
      return { from: toIso(d), to: toIso(d) };
    }
    case 'this_week': {
      // Bangladesh work week starts on Saturday.
      const back = (today.getDay() + 1) % 7;
      return { from: toIso(new Date(y, m, now.getDate() - back)), to: toIso(today) };
    }
    case 'this_month':
      return { from: toIso(new Date(y, m, 1)), to: toIso(today) };
    case 'last_month':
      return { from: toIso(new Date(y, m - 1, 1)), to: toIso(new Date(y, m, 0)) };
    case 'this_year':
      return { from: toIso(new Date(y, 0, 1)), to: toIso(today) };
    default:
      return { from: '', to: '' };
  }
};

const money = (v: number) => `৳ ${Math.round(v || 0).toLocaleString('en-IN')}`;

const formatDateTime = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${isoToBd(toIso(d))} ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
};

type SortKey = 'total' | 'approved' | 'sale_value' | 'collected' | 'avg_fields_filled' | 'cr_name';

/** Green from 80%, amber from 50%, red below. */
const fillTone = (pct: number) =>
  pct >= 80
    ? { bar: 'bg-emerald-500', text: 'text-emerald-700' }
    : pct >= 50
      ? { bar: 'bg-amber-400', text: 'text-amber-700' }
      : { bar: 'bg-rose-400', text: 'text-rose-600' };

/** "38 / 48" with a thin bar and the percentage. */
function FillMeter({ filled, total }: { filled: number | null; total: number }) {
  if (filled == null || !total) return <span className="text-slate-400">—</span>;
  const pct = Math.round((filled / total) * 100);
  const tone = fillTone(pct);
  return (
    <div className="flex items-center justify-end gap-2">
      <span className="hidden h-1.5 w-12 overflow-hidden rounded-full bg-slate-100 sm:block">
        <span className={`block h-full rounded-full ${tone.bar}`} style={{ width: `${Math.min(100, pct)}%` }} />
      </span>
      <span className="whitespace-nowrap">
        <span className="font-semibold text-slate-800">{Number.isInteger(filled) ? filled : filled.toFixed(1)}</span>
        <span className="text-slate-400">/{total}</span>
        <span className={`ml-1.5 font-semibold ${tone.text}`}>{pct}%</span>
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- page

export default function CrPerformancePage() {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const [preset, setPreset] = useState<PresetKey>('this_month');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [dateBasis, setDateBasis] = useState<'entry' | 'application'>('entry');
  const [businessId, setBusinessId] = useState('');
  const [businesses, setBusinesses] = useState<Business[]>([]);

  const [report, setReport] = useState<CrReportData | null>(null);
  // The filters the shown report was loaded for; loading while they differ from the current ones.
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('total');

  const [drill, setDrill] = useState<CrReportRow | null>(null);
  const [drillApps, setDrillApps] = useState<CrReportApplication[]>([]);
  const [drillLoading, setDrillLoading] = useState(false);
  // Application whose empty fields are shown in the drill-down.
  const [missingFor, setMissingFor] = useState<number | null>(null);

  const range = useMemo(
    () => (preset === 'custom' ? { from: customFrom, to: customTo } : presetRange(preset)),
    [preset, customFrom, customTo]
  );

  const params: CrReportParams = useMemo(
    () => ({
      date_from: range.from || undefined,
      date_to: range.to || undefined,
      date_basis: dateBasis,
      business_id: businessId || undefined,
    }),
    [range, dateBasis, businessId]
  );

  const customInvalid = preset === 'custom' && !!customFrom && !!customTo && customFrom > customTo;

  useEffect(() => {
    if (authLoading) return;
    if (!user || (user.role !== 'admin' && user.role !== 'subadmin')) {
      router.push('/login');
      return;
    }
    api.businesses.list().then(setBusinesses).catch(() => setBusinesses([]));
  }, [authLoading, user, router]);

  const paramsKey = JSON.stringify(params);
  const isLoading = !customInvalid && loadedKey !== paramsKey;
  const canView = !authLoading && !!user && (user.role === 'admin' || user.role === 'subadmin');

  useEffect(() => {
    if (!canView || customInvalid) return;
    let stale = false; // a newer filter choice replaces this request
    api.admin
      .crReport(params)
      .then((data) => {
        if (stale) return;
        setReport(data);
        setError(null);
      })
      .catch((err: Error) => {
        if (!stale) setError(err?.message || 'Could not load the CR report.');
      })
      .finally(() => {
        if (!stale) setLoadedKey(paramsKey);
      });
    return () => {
      stale = true;
    };
  }, [canView, customInvalid, params, paramsKey]);

  const openDrill = async (row: CrReportRow) => {
    setDrill(row);
    setDrillApps([]);
    setMissingFor(null);
    setDrillLoading(true);
    try {
      setDrillApps(await api.admin.crReportApplications(row.cr_id, params));
    } catch {
      setDrillApps([]);
    } finally {
      setDrillLoading(false);
    }
  };

  const rows = useMemo(() => {
    const list = [...(report?.rows || [])];
    list.sort((a, b) =>
      sortKey === 'cr_name'
        ? a.cr_name.localeCompare(b.cr_name)
        : ((b[sortKey] as number | null) ?? -1) - ((a[sortKey] as number | null) ?? -1)
    );
    return list;
  }, [report, sortKey]);

  const periodLabel = range.from || range.to
    ? `${range.from ? isoToBd(range.from) : '…'} – ${range.to ? isoToBd(range.to) : '…'}`
    : 'All time';

  const downloadCsv = () => {
    if (!report) return;
    const head = ['CR', 'Employee ID', 'Applications', 'New', 'Previous', 'Approved', 'In progress',
      'Cancelled/Rejected', 'Drafts', 'Sale value (BDT)', 'Collected (BDT)',
      `Avg fields filled (of ${report.field_total})`, 'Fill %', 'Last entry'];
    const lines = rows.map((r) => [
      r.cr_name, r.employee_id || '', r.total, r.new_entries, r.previous_entries, r.approved, r.in_progress,
      r.closed, r.drafts, r.sale_value, r.collected,
      r.avg_fields_filled ?? '',
      r.avg_fields_filled != null ? Math.round((r.avg_fields_filled / report.field_total) * 100) : '',
      r.last_entry_at ? formatDateTime(r.last_entry_at) : '',
    ]);
    const csv = [head, ...lines]
      .map((cols) => cols.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cr-performance_${range.from || 'all'}_${range.to || 'all'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const totals = report?.totals;
  const tiles = totals
    ? [
        { label: 'Applications', value: totals.total.toLocaleString('en-IN'), hint: `${totals.new_entries} new · ${totals.previous_entries} previous` },
        { label: 'Approved', value: totals.approved.toLocaleString('en-IN'), hint: `${totals.in_progress} in progress · ${totals.closed} cancelled/rejected` },
        { label: 'Sale value', value: money(totals.sale_value), hint: 'Total price, excluding cancelled/rejected' },
        { label: 'Collected', value: money(totals.collected), hint: 'Payments verified by Accounts, by payment date' },
        { label: 'CRs with entries', value: String(totals.active_crs), hint: totals.drafts ? `${totals.drafts} unsubmitted drafts` : 'In this period' },
        {
          label: 'Avg. fields filled',
          value: totals.avg_fields_filled != null ? `${totals.avg_fields_filled} / ${report?.field_total}` : '—',
          hint: totals.avg_fields_filled != null && report?.field_total
            ? `${Math.round((totals.avg_fields_filled / report.field_total) * 100)}% of all form fields`
            : 'Per application, all fields',
        },
      ]
    : [];

  return (
    <DashboardShell
      title="CR Performance"
      subtitle="Which CR entered how many applications, and when. Pick a period to calculate KPIs."
      actions={
        <Button variant="outline" size="sm" onClick={downloadCsv} disabled={!report || isLoading} className="flex items-center gap-1.5">
          <Icons.Download className="h-4 w-4" />
          <span>Download CSV</span>
        </Button>
      }
    >
      <div className="space-y-5">
        {/* ── Filters ── */}
        <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
            {PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => setPreset(p.key)}
                className={`whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  preset === p.key
                    ? 'border-[#008751] bg-[#008751] text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {preset === 'custom' && (
              <>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  From
                  <DateInput
                    value={customFrom}
                    onChange={(e) => setCustomFrom(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#006B3E]/30"
                  />
                </label>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  To
                  <DateInput
                    value={customTo}
                    onChange={(e) => setCustomTo(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#006B3E]/30"
                  />
                </label>
              </>
            )}
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600">
              Count by
              <select
                value={dateBasis}
                onChange={(e) => setDateBasis(e.target.value as 'entry' | 'application')}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#006B3E]/30"
              >
                <option value="entry">Entry date (when the CR entered it)</option>
                <option value="application">Application date (on the form)</option>
              </select>
            </label>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600">
              Project
              <select
                value={businessId}
                onChange={(e) => setBusinessId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#006B3E]/30"
              >
                <option value="">All projects</option>
                {businesses.map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <p className="text-xs text-slate-500">
            Period: <strong className="text-slate-800">{periodLabel}</strong>
          </p>
          {customInvalid && <Alert type="warning">The “From” date must be on or before the “To” date.</Alert>}
        </div>

        {error && <Alert type="error">{error}</Alert>}

        {/* ── Summary tiles ── */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
          {(tiles.length ? tiles : Array.from({ length: 6 }, () => null)).map((t, i) => (
            <div key={i} className="rounded-2xl border border-slate-200 bg-white p-4">
              {t ? (
                <>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">{t.label}</p>
                  <p className="mt-1 text-xl font-extrabold text-slate-900">{isLoading ? '…' : t.value}</p>
                  <p className="mt-0.5 text-[11px] text-slate-500">{t.hint}</p>
                </>
              ) : (
                <div className="h-14 animate-pulse rounded bg-slate-100" />
              )}
            </div>
          ))}
        </div>

        {/* ── Per-CR table ── */}
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
            <h3 className="text-sm font-bold text-slate-900">By CR</h3>
            <label className="flex items-center gap-2 text-xs text-slate-500">
              Sort by
              <select
                value={sortKey}
                onChange={(e) => setSortKey(e.target.value as SortKey)}
                className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
              >
                <option value="total">Applications</option>
                <option value="approved">Approved</option>
                <option value="sale_value">Sale value</option>
                <option value="collected">Collected</option>
                <option value="avg_fields_filled">Fields filled</option>
                <option value="cr_name">Name</option>
              </select>
            </label>
          </div>

          {isLoading && !report ? (
            <div className="flex items-center justify-center py-16 text-slate-500">
              <Icons.Spinner className="h-6 w-6 animate-spin" />
            </div>
          ) : rows.length === 0 ? (
            <p className="px-4 py-12 text-center text-sm text-slate-500">No CR accounts found.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] text-left text-xs">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-bold">CR</th>
                    <th className="px-3 py-2.5 text-right font-bold">Applications</th>
                    <th className="px-3 py-2.5 text-right font-bold">New / Previous</th>
                    <th className="px-3 py-2.5 text-right font-bold">Approved</th>
                    <th className="px-3 py-2.5 text-right font-bold">In progress</th>
                    <th className="px-3 py-2.5 text-right font-bold">Cancelled</th>
                    <th className="px-3 py-2.5 text-right font-bold">Sale value</th>
                    <th className="px-3 py-2.5 text-right font-bold">Collected</th>
                    <th className="px-3 py-2.5 text-right font-bold" title="Average form fields filled per application (all fields)">
                      Fields filled
                    </th>
                    <th className="px-4 py-2.5 font-bold">Last entry</th>
                  </tr>
                </thead>
                <tbody className={`divide-y divide-slate-100 ${isLoading ? 'opacity-50' : ''}`}>
                  {rows.map((r) => {
                    const max = Math.max(1, ...rows.map((x) => x.total));
                    return (
                      <tr
                        key={r.cr_id}
                        onClick={() => openDrill(r)}
                        className="cursor-pointer transition-colors hover:bg-emerald-50/40"
                      >
                        <td className="px-4 py-3">
                          <p className="font-bold text-slate-900">
                            {r.cr_name}
                            {!r.is_active && <span className="ml-1.5 text-[10px] font-semibold text-slate-400">(inactive)</span>}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {r.employee_id || (r.cr_id === 0 ? 'Entered by admin' : '—')}
                            {r.drafts > 0 && ` · ${r.drafts} draft${r.drafts > 1 ? 's' : ''}`}
                          </p>
                        </td>
                        <td className="px-3 py-3 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-slate-100 sm:block">
                              <span className="block h-full rounded-full bg-[#008751]" style={{ width: `${(r.total / max) * 100}%` }} />
                            </span>
                            <span className="w-8 text-sm font-extrabold text-slate-900">{r.total}</span>
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right text-slate-600">
                          {r.new_entries} / {r.previous_entries}
                        </td>
                        <td className="px-3 py-3 text-right font-semibold text-emerald-700">{r.approved}</td>
                        <td className="px-3 py-3 text-right text-amber-700">{r.in_progress}</td>
                        <td className="px-3 py-3 text-right text-rose-600">{r.closed}</td>
                        <td className="px-3 py-3 text-right font-semibold text-slate-800">{money(r.sale_value)}</td>
                        <td className="px-3 py-3 text-right font-semibold text-slate-800">{money(r.collected)}</td>
                        <td className="px-3 py-3 text-right">
                          <FillMeter filled={r.avg_fields_filled} total={report?.field_total ?? 0} />
                        </td>
                        <td className="px-4 py-3 text-slate-500">{formatDateTime(r.last_entry_at)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="border-t border-slate-100 px-4 py-2.5 text-[11px] text-slate-400">
            Click a CR to see the applications behind the numbers. Drafts are not counted as done.
            {report ? ` Fields filled = average of all ${report.field_total} form fields per application.` : ''}
          </p>
        </div>
      </div>

      {/* ── Drill-down ── */}
      <Modal
        isOpen={!!drill}
        onClose={() => setDrill(null)}
        title={drill ? `${drill.cr_name} — applications` : 'Applications'}
        description={`${periodLabel} · counted by ${dateBasis === 'entry' ? 'entry date' : 'application date'}`}
        maxWidth="4xl"
      >
        {drillLoading ? (
          <div className="flex items-center justify-center py-12 text-slate-500">
            <Icons.Spinner className="h-6 w-6 animate-spin" />
          </div>
        ) : drillApps.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-500">No applications in this period.</p>
        ) : (
          <div className="max-h-[65vh] overflow-auto">
            <table className="w-full min-w-[820px] text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-3 py-2 font-bold">Application</th>
                  <th className="px-3 py-2 font-bold">Customer</th>
                  <th className="px-3 py-2 font-bold">Type</th>
                  <th className="px-3 py-2 font-bold">Status</th>
                  <th className="px-3 py-2 font-bold">Entered</th>
                  <th className="px-3 py-2 font-bold">App. date</th>
                  <th className="px-3 py-2 text-right font-bold">Price</th>
                  <th className="px-3 py-2 text-right font-bold">Fields</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {drillApps.map((a) => (
                  <React.Fragment key={a.id}>
                  <tr className="hover:bg-slate-50">
                    <td className="px-3 py-2">
                      <Link href={`/cr/applications/${a.id}`} className="font-bold text-[#008751] hover:underline">
                        {a.application_number}
                      </Link>
                      <p className="text-[11px] text-slate-500">{[a.project_name, a.package].filter(Boolean).join(' · ')}</p>
                    </td>
                    <td className="px-3 py-2 text-slate-800">{a.customer_name || '—'}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          a.entry_type === 'previous' ? 'bg-slate-100 text-slate-600' : 'bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        {a.entry_type === 'previous' ? 'Previous' : 'New'}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <Badge status={a.status} />
                    </td>
                    <td className="px-3 py-2 text-slate-600">{formatDateTime(a.entered_at)}</td>
                    <td className="px-3 py-2 text-slate-600">{isoToBd(a.application_date) || '—'}</td>
                    <td className="px-3 py-2 text-right font-semibold text-slate-800">
                      {a.total_price != null ? money(a.total_price) : '—'}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => setMissingFor(missingFor === a.id ? null : a.id)}
                        disabled={a.missing_fields.length === 0}
                        title={a.missing_fields.length ? 'Show empty fields' : 'All fields filled'}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-slate-100 disabled:cursor-default disabled:hover:bg-transparent"
                      >
                        <FillMeter filled={a.fields_filled} total={a.fields_total} />
                        {a.missing_fields.length > 0 && (
                          <Icons.ChevronDown
                            className={`h-3 w-3 text-slate-400 transition-transform ${missingFor === a.id ? 'rotate-180' : ''}`}
                          />
                        )}
                      </button>
                    </td>
                  </tr>
                  {missingFor === a.id && (
                    <tr className="bg-slate-50/70">
                      <td colSpan={8} className="px-3 py-2 text-[11px] text-slate-600">
                        <span className="font-semibold text-slate-700">Empty ({a.missing_fields.length}): </span>
                        {a.missing_fields.join(', ')}
                      </td>
                    </tr>
                  )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
            {drillApps.length >= 500 && (
              <p className="pt-2 text-[11px] text-slate-400">Showing the latest 500. Narrow the period to see the rest.</p>
            )}
          </div>
        )}
      </Modal>
    </DashboardShell>
  );
}
