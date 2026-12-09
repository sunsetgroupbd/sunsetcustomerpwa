'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { LegacyEntryDraft } from '@/lib/types';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { SerialNumber } from '@/components/ui/SerialNumber';
import { Card } from '@/components/ui/Card';
import { Icons } from '@/components/ui/Icons';

function formatDateTime(value?: string | null) {
  if (!value) return '-';
  return new Date(value).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

interface Props {
  /** Legacy-entry page that should open when a draft is continued. */
  basePath: string;
  /** Hide the card entirely when there are no drafts (used on busy pages). */
  hideWhenEmpty?: boolean;
}

export function LegacyEntryDrafts({ basePath, hideWhenEmpty = false }: Props) {
  const [drafts, setDrafts] = useState<LegacyEntryDraft[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const rows = await api.legacyEntry.listDrafts();
      setDrafts(Array.isArray(rows) ? rows : []);
    } catch (err: any) {
      setError(err?.message || 'Could not load saved drafts.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    if (typeof window === 'undefined') return;
    const handleChange = () => void load();
    window.addEventListener('legacy-entry-drafts-changed', handleChange);
    return () => window.removeEventListener('legacy-entry-drafts-changed', handleChange);
  }, [load]);

  const removeDraft = async (id: number) => {
    if (deletingId !== null) return;
    setDeletingId(id);
    setError(null);
    try {
      await api.legacyEntry.deleteDraft(id);
      setDrafts((current) => current.filter((draft) => draft.id !== id));
    } catch (err: any) {
      setError(err?.message || 'Could not delete the draft.');
    } finally {
      setDeletingId(null);
    }
  };

  if (hideWhenEmpty && !isLoading && !error && drafts.length === 0) {
    return null;
  }

  return (
    <Card
      title="Saved Drafts"
      subtitle={
        isLoading
          ? 'Loading drafts...'
          : drafts.length > 0
            ? `${drafts.length} unfinished entrance${drafts.length === 1 ? '' : 's'} — continue any time.`
            : 'Drafts you save from the form appear here so you can finish them later.'
      }
      action={
        <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={isLoading}>
          <Icons.Refresh className="w-3.5 h-3.5 mr-1" />
          Refresh
        </Button>
      }
    >
      {error && <Alert type="error" className="mb-3">{error}</Alert>}

      {isLoading ? (
        <div className="py-8 text-center text-xs text-slate-500">
          <Icons.Spinner className="w-5 h-5 text-[#008751] mx-auto mb-2" />
          Loading saved drafts...
        </div>
      ) : drafts.length === 0 ? (
        <div className="text-center py-8 text-xs text-slate-500">
          <Icons.FileText className="w-7 h-7 text-slate-300 mx-auto mb-2" />
          No saved drafts. Use <span className="font-semibold text-slate-700">Save draft</span> on the form to
          finish a previous application later.
        </div>
      ) : (
        <div className="space-y-2.5">
          {drafts.map((draft, index) => {
            const name = draft.data?.full_name?.trim() || 'Untitled draft';
            const mobile = draft.data?.mobile?.trim();
            const refId = draft.data?.ref_id?.trim();
            const dealingOfficer = draft.data?.dealing_officer_name?.trim();
            return (
              <div
                key={draft.id}
                className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 rounded-xl border border-slate-200 bg-white p-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <SerialNumber number={index + 1} />
                    <span className="text-sm font-bold text-slate-900 truncate">{name}</span>
                    <span className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
                      Draft #{draft.id}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 flex flex-wrap gap-x-3 gap-y-0.5">
                    {mobile && <span>Mobile: {mobile}</span>}
                    {refId && <span>Ownership ID: {refId}</span>}
                    {dealingOfficer && <span>Dealing officer: {dealingOfficer}</span>}
                    {draft.owner_name && <span>By: {draft.owner_name}</span>}
                    <span>Updated: {formatDateTime(draft.updated_at || draft.created_at)}</span>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Link href={`${basePath}?draft=${draft.id}`}>
                    <Button type="button" variant="primary" size="sm" className="bg-[#008751] hover:bg-[#007043]">
                      <Icons.Edit className="w-3.5 h-3.5 mr-1" />
                      Continue
                    </Button>
                  </Link>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void removeDraft(draft.id)}
                    isLoading={deletingId === draft.id}
                    disabled={deletingId !== null}
                  >
                    <Icons.Trash className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
