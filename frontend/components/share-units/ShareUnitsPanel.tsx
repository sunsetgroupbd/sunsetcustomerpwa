'use client';

import React, { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { ApplicationShareUnits } from '@/lib/types';
import { Card } from '@/components/ui/Card';

const taka = (value: number) => `৳${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** Collapse consecutive IDs: SKH-G-000451, …452, …453 → "SKH-G-000451 – 000453". */
export function unitRanges(codes: string[]): string[] {
  const ranges: string[] = [];
  let start = 0;
  const serial = (code: string) => Number(code.slice(code.lastIndexOf('-') + 1));
  const prefix = (code: string) => code.slice(0, code.lastIndexOf('-'));
  for (let i = 1; i <= codes.length; i += 1) {
    const continues =
      i < codes.length && prefix(codes[i]) === prefix(codes[i - 1]) && serial(codes[i]) === serial(codes[i - 1]) + 1;
    if (continues) continue;
    const first = codes[start];
    const last = codes[i - 1];
    ranges.push(first === last ? first : `${first} – ${last.slice(last.lastIndexOf('-') + 1)}`);
    start = i;
  }
  return ranges;
}

/** Share unit IDs of one application. Staff only: customers see unit counts, never IDs. */
export function ShareUnitsPanel({ applicationId, refreshKey }: { applicationId: number; refreshKey?: unknown }) {
  const [data, setData] = useState<ApplicationShareUnits | null>(null);
  const [failed, setFailed] = useState(false);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let stale = false;
    api.shareUnits
      .forApplication(applicationId)
      .then((result) => {
        if (stale) return;
        setData(result);
        setFailed(false);
      })
      .catch(() => {
        if (!stale) setFailed(true);
      });
    return () => {
      stale = true;
    };
  }, [applicationId, refreshKey]);

  if (failed) return null;
  if (!data) return null;

  return (
    <Card
      title={`Share Units${data.total_units ? ` (${data.total_units})` : ''}`}
      subtitle="Permanent unit IDs · staff only, not shown to the customer"
    >
      {data.total_units === 0 ? (
        <p className="text-xs text-slate-500">
          {data.status === 'approved'
            ? 'No package is set on this application, so no units were issued.'
            : 'Unit IDs are issued when the application is approved.'}
        </p>
      ) : (
        <div className="space-y-3">
          {data.projects.map((p) => (
            <div key={p.project_code} className="rounded-lg border border-slate-200 p-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className="text-xs font-bold text-slate-800">
                  {p.project_name || p.project_code}
                  {p.package && <span className="font-normal text-slate-500"> · {p.package}</span>}
                </span>
                <span className="text-[11px] text-slate-500">
                  {p.count} unit{p.count === 1 ? '' : 's'}
                  {p.value_per_unit !== null && <> · {taka(p.value_per_unit)} each</>}
                </span>
              </div>
              <p className="mt-1 font-mono text-[11px] text-slate-700 break-words">
                {(showAll ? p.unit_codes : unitRanges(p.unit_codes)).join(', ')}
              </p>
              {p.transferred_in > 0 && (
                <p className="mt-0.5 text-[10px] text-sky-700">{p.transferred_in} received by transfer</p>
              )}
            </div>
          ))}
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="text-[11px] font-semibold text-[#008751] hover:underline"
          >
            {showAll ? 'Show as ranges' : 'Show every ID'}
          </button>
        </div>
      )}
    </Card>
  );
}
