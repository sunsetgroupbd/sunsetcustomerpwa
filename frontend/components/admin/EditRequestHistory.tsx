'use client';

import React, { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { EditRequestHistoryEvent } from '@/lib/types';
import { Icons } from '@/components/ui/Icons';

const EVENT_LABELS: Record<string, string> = {
  requested: 'Requested',
  approved: 'Approved',
  rejected: 'Rejected',
  edited: 'Edited',
  phase2_edited: 'Phase 2 edited',
  resubmitted: 'Resubmitted',
};

const DOT_COLORS: Record<string, string> = {
  requested: 'bg-amber-400',
  approved: 'bg-emerald-500',
  rejected: 'bg-rose-500',
  edited: 'bg-sky-500',
  phase2_edited: 'bg-sky-500',
  resubmitted: 'bg-slate-500',
};

const ROLE_LABELS: Record<string, string> = {
  cr: 'CR',
  admin: 'Admin',
  subadmin: 'Subadmin',
  customer: 'Customer',
  accounts: 'Accounts',
};

function formatWhen(value: string | null) {
  if (!value) return '';
  return new Date(value).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Timeline of one edit request: who asked, who reviewed, and which important fields changed. */
export function EditRequestHistory({ requestId }: { requestId: number }) {
  const [events, setEvents] = useState<EditRequestHistoryEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.admin
      .getEditRequestHistory(requestId)
      .then((rows) => {
        if (!cancelled) setEvents(rows);
      })
      .catch((err: { message?: string }) => {
        if (!cancelled) setError(err?.message || 'Could not load the edit history.');
      });
    return () => {
      cancelled = true;
    };
  }, [requestId]);

  if (error) return <p className="text-xs text-rose-600">{error}</p>;
  if (!events) {
    return (
      <p className="flex items-center gap-2 text-xs text-slate-500">
        <Icons.Spinner className="w-3.5 h-3.5" /> Loading history…
      </p>
    );
  }

  const hasEdits = events.some((event) => event.type === 'edited' || event.type === 'phase2_edited');
  const approved = events.some((event) => event.type === 'approved');

  return (
    <div className="space-y-3">
      <ol className="relative ml-1.5 border-l border-slate-200 space-y-3">
        {events.map((event, index) => (
          <li key={index} className="pl-4">
            <span
              className={`absolute -left-[5px] mt-1 h-2.5 w-2.5 rounded-full ring-2 ring-white ${
                DOT_COLORS[event.type] || 'bg-slate-400'
              }`}
            />
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
              <span className="font-semibold text-slate-900">{EVENT_LABELS[event.type] || event.type}</span>
              {event.by_name && (
                <span className="text-slate-600">
                  by {event.by_name}
                  {event.by_role && ROLE_LABELS[event.by_role] ? ` (${ROLE_LABELS[event.by_role]})` : ''}
                </span>
              )}
              <span className="text-[11px] text-slate-400">{formatWhen(event.at)}</span>
            </div>
            {event.note && <p className="mt-0.5 text-xs text-slate-600">“{event.note}”</p>}
            {(event.type === 'edited' || event.type === 'phase2_edited') &&
              (event.changes.length > 0 ? (
                <div className="mt-1.5 overflow-x-auto">
                  <table className="text-[11px]">
                    <tbody>
                      {event.changes.map(([label, oldValue, newValue], row) => (
                        <tr key={row} className="align-top">
                          <td className="py-0.5 pr-3 font-medium text-slate-600 whitespace-nowrap">{label}</td>
                          <td className="py-0.5 pr-2 text-slate-400 line-through decoration-slate-300">
                            {oldValue || '—'}
                          </td>
                          <td className="py-0.5 pr-2 text-slate-400">→</td>
                          <td className="py-0.5 font-semibold text-slate-900">{newValue || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Saved with no change to tracked fields (or saved before change tracking started).
                </p>
              ))}
          </li>
        ))}
      </ol>
      {approved && !hasEdits && <p className="text-[11px] text-slate-400">No edits recorded yet.</p>}
    </div>
  );
}
