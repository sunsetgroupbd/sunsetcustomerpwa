'use client';

import React, { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { ApplicationShareUnits, TransferSplit } from '@/lib/types';
import { Alert } from '@/components/ui/Alert';

const taka = (value: number) => `৳${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

interface Props {
  applicationId: number;
  selected: string[];
  onChange: (codes: string[]) => void;
}

/** Pick share units for a partial transfer, with a live split of price and paid money. */
export function UnitPicker({ applicationId, selected, onChange }: Props) {
  const [units, setUnits] = useState<ApplicationShareUnits | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ key: string; split?: TransferSplit; error?: string } | null>(null);
  const key = selected.join(',');

  useEffect(() => {
    let stale = false;
    api.shareUnits
      .forApplication(applicationId)
      .then((result) => { if (!stale) setUnits(result); })
      .catch((err) => { if (!stale) setLoadError(err instanceof Error ? err.message : 'Could not load the units.'); });
    return () => { stale = true; };
  }, [applicationId]);

  useEffect(() => {
    if (!key) return;
    let stale = false;
    const timer = setTimeout(() => {
      api.transfers
        .splitPreview(applicationId, key.split(','))
        .then((split) => { if (!stale) setPreview({ key, split }); })
        .catch((err) => { if (!stale) setPreview({ key, error: err instanceof Error ? err.message : 'Could not work out the split.' }); });
    }, 350);
    return () => { stale = true; clearTimeout(timer); };
  }, [applicationId, key]);

  if (loadError) return <Alert type="error">{loadError}</Alert>;
  if (!units) return <p className="text-xs text-slate-500">Loading units…</p>;
  if (units.total_units < 2) {
    return <Alert type="info">This application has {units.total_units} unit. Use a whole transfer.</Alert>;
  }

  const chosen = new Set(selected);
  const toggle = (code: string) => {
    const next = new Set(chosen);
    if (next.has(code)) next.delete(code);
    else next.add(code);
    onChange([...next].sort());
  };
  // "Take N" keeps the lowest serials with the seller and moves the highest ones.
  const setCount = (projectCodes: string[], count: number) => {
    const others = selected.filter((code) => !projectCodes.includes(code));
    const n = Math.max(0, Math.min(projectCodes.length, count));
    onChange([...others, ...projectCodes.slice(projectCodes.length - n)].sort());
  };
  const current = preview && preview.key === key ? preview : null;
  const split = current?.split;

  return (
    <div className="space-y-3">
      {units.projects.map((project) => {
        const picked = project.unit_codes.filter((code) => chosen.has(code)).length;
        return (
          <div key={project.project_code} className="rounded-lg border border-slate-200 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-slate-800">
                {project.project_name || project.project_code}
                <span className="ml-2 text-xs font-normal text-slate-500">
                  {project.count} units{project.value_per_unit ? ` · ${taka(project.value_per_unit)} each` : ''}
                </span>
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-600">
                Move
                <input
                  type="number"
                  min={0}
                  max={project.count}
                  value={picked}
                  onWheel={(e) => e.currentTarget.blur()}
                  onChange={(e) => setCount(project.unit_codes, Number(e.target.value) || 0)}
                  className="w-16 rounded border border-slate-300 px-2 py-1 text-sm"
                />
                of {project.count}
              </label>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {project.unit_codes.map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => toggle(code)}
                  className={`rounded px-2 py-0.5 font-mono text-[11px] border ${
                    chosen.has(code)
                      ? 'border-amber-500 bg-amber-50 text-amber-800'
                      : 'border-slate-200 bg-white text-slate-500 hover:border-slate-400'
                  }`}
                >
                  {code}
                </button>
              ))}
            </div>
          </div>
        );
      })}

      {!key && <p className="text-xs text-slate-500">Pick the units the buyer gets.</p>}
      {key && current?.error && <Alert type="error">{current.error}</Alert>}
      {key && !current && <p className="text-xs text-slate-500">Working out the split…</p>}
      {split && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          {[
            { title: `Buyer gets (${split.unit_count} units, new Custom application)`, value: split.buyer_value, paid: split.buyer_paid, due: split.buyer_due },
            { title: `Seller keeps (${split.total_units - split.unit_count} units)`, value: split.seller_value, paid: split.seller_paid, due: split.seller_due },
          ].map((side) => (
            <div key={side.title} className="rounded-lg bg-slate-50 p-3 space-y-1">
              <div className="text-xs font-semibold text-slate-600">{side.title}</div>
              <div className="flex justify-between"><span className="text-slate-500">Price</span><span>{taka(side.value)}</span></div>
              <div className="flex justify-between"><span className="text-slate-500">Paid</span><span>{taka(side.paid)}</span></div>
              <div className="flex justify-between font-semibold"><span>Due</span><span>{taka(side.due)}</span></div>
            </div>
          ))}
          <p className="sm:col-span-2 text-xs text-slate-500">
            Split by unit value ({(split.ratio * 100).toFixed(2)}% of the price). Every remaining booking and installment row
            splits the same way with the same dates. Old money receipts stay with the seller.
          </p>
        </div>
      )}
    </div>
  );
}
