'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { DeedRequestItem, DeedRequestList, DeedRequestStatus } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Icons } from '@/components/ui/Icons';
import { Modal } from '@/components/ui/Modal';
import { Textarea } from '@/components/ui/Textarea';

type Tab = 'open' | DeedRequestStatus | 'all';

const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'open', label: 'Open' },
  { key: 'pending', label: 'New' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
  { key: 'all', label: 'All' },
];

const STATUS: Record<DeedRequestStatus, { label: string; className: string }> = {
  pending: { label: 'New', className: 'bg-amber-50 text-amber-700 border-amber-200' },
  in_progress: { label: 'In progress', className: 'bg-sky-50 text-sky-700 border-sky-200' },
  completed: { label: 'Completed', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  cancelled: { label: 'Cancelled', className: 'bg-slate-100 text-slate-500 border-slate-200' },
};

const ALLOWED_ROLES = ['admin', 'subadmin', 'cr'];

const bdDateTime = (value: string | null) => {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString('en-GB', {
    timeZone: 'Asia/Dhaka',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

type Pending = { request: DeedRequestItem; status: DeedRequestStatus };

const ACTION_TEXT: Record<DeedRequestStatus, string> = {
  pending: 'Reopen',
  in_progress: 'Start',
  completed: 'Mark completed',
  cancelled: 'Cancel request',
};

/** Deed requests sent by sales executives from the sales dashboard. */
export function DeedRequestsPage() {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();
  const [data, setData] = useState<DeedRequestList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('open');
  const [search, setSearch] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [pending, setPending] = useState<Pending | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<DeedRequestItem | null>(null);

  const canView = !authLoading && !!user && ALLOWED_ROLES.includes(user.role);
  const canReopen = user?.role === 'admin' || user?.role === 'subadmin';
  const canDelete = user?.role === 'admin'; // Super Admin

  useEffect(() => {
    if (!authLoading && !canView) router.push('/login');
  }, [authLoading, canView, router]);

  useEffect(() => {
    if (!canView) return;
    let stale = false;
    api.deedRequests
      .list()
      .then((result) => {
        if (stale) return;
        setData(result);
        setError(null);
      })
      .catch((err: Error) => {
        if (!stale) setError(err?.message || 'Could not load deed requests.');
      });
    return () => {
      stale = true;
    };
  }, [canView, reloadKey]);

  const counts = useMemo(() => {
    const c = data?.counts ?? { pending: 0, in_progress: 0, completed: 0, cancelled: 0 };
    return {
      ...c,
      open: c.pending + c.in_progress,
      all: c.pending + c.in_progress + c.completed + c.cancelled,
    } as Record<Tab, number>;
  }, [data]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.items ?? []).filter((r) => {
      const inTab =
        tab === 'all' ||
        (tab === 'open' ? r.status === 'pending' || r.status === 'in_progress' : r.status === tab);
      if (!inTab) return false;
      if (!q) return true;
      return [r.customer_name, r.customer_phone, r.application_number, r.requested_by.name, r.note]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [data, tab, search]);

  const openAction = (request: DeedRequestItem, status: DeedRequestStatus) => {
    setPending({ request, status });
    setNote('');
    setActionError(null);
  };

  const removeRequest = async () => {
    if (!toDelete) return;
    setSaving(true);
    setActionError(null);
    try {
      await api.deedRequests.remove(toDelete.id);
      setToDelete(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      setActionError((err as Error)?.message || 'Could not delete the request.');
    } finally {
      setSaving(false);
    }
  };

  const confirm = async () => {
    if (!pending) return;
    if (pending.status === 'cancelled' && !note.trim()) {
      setActionError('Write why this request is cancelled.');
      return;
    }
    setSaving(true);
    setActionError(null);
    try {
      await api.deedRequests.setStatus(pending.request.id, pending.status, note.trim());
      setPending(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      setActionError((err as Error)?.message || 'Could not update the request.');
    } finally {
      setSaving(false);
    }
  };

  const actionsFor = (r: DeedRequestItem): DeedRequestStatus[] => {
    if (r.status === 'pending') return ['in_progress', 'completed', 'cancelled'];
    if (r.status === 'in_progress') return ['completed', 'cancelled'];
    return canReopen ? ['pending'] : [];
  };

  return (
    <DashboardShell title="Deed Requests" subtitle="Sent by sales executives for onboarded customers whose booking is complete.">
      <div className="space-y-4">
        <div className="flex flex-col md:flex-row md:items-center gap-3 justify-between">
          <div className="flex flex-wrap gap-2">
            {TABS.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold border transition ${
                  tab === key
                    ? 'bg-[#008751] text-white border-[#008751]'
                    : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
                }`}
              >
                {label} <span className="opacity-75">({counts[key]})</span>
              </button>
            ))}
          </div>
          <div className="relative md:w-72">
            <Icons.Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Name, mobile, app no or sales"
              className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-200"
            />
          </div>
        </div>

        {error && <Alert type="error">{error}</Alert>}

        {data === null && !error ? (
          <div className="flex justify-center py-12">
            <Icons.Spinner className="w-6 h-6 animate-spin text-slate-400" />
          </div>
        ) : shown.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white py-12 text-center text-sm text-slate-500">
            {tab === 'open' ? 'No open deed requests.' : 'Nothing here.'}
          </div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
            {shown.map((r) => {
              const status = STATUS[r.status];
              return (
                <div key={r.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 truncate">{r.customer_name}</p>
                      <p className="text-xs text-slate-500">
                        {r.customer_phone}
                        {r.customer_id_number && <> · {r.customer_id_number}</>}
                      </p>
                    </div>
                    <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-bold ${status.className}`}>
                      {status.label}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                    <span className="text-slate-500">Requested by</span>
                    <span className="font-semibold text-slate-800">
                      {r.requested_by.name || '—'}
                      {r.requested_by.phone && <span className="font-normal text-slate-500"> · {r.requested_by.phone}</span>}
                    </span>
                    <span className="text-slate-500">Requested on</span>
                    <span className="text-slate-800">{bdDateTime(r.requested_at || r.created_at)}</span>
                    <span className="text-slate-500">Application</span>
                    <span className="text-slate-800">
                      {r.application_id && r.application_number ? (
                        <Link href={`/cr/applications/${r.application_id}`} className="font-semibold text-[#008751] hover:underline">
                          {r.application_number}
                        </Link>
                      ) : (
                        <span className="text-amber-700">Not linked — find by mobile</span>
                      )}
                      {r.project_name && <span className="text-slate-500"> · {r.project_name}</span>}
                    </span>
                  </div>

                  {r.note && (
                    <p className="rounded-lg bg-slate-50 border border-slate-100 px-3 py-2 text-xs text-slate-700">
                      <span className="font-semibold">Sales note:</span> {r.note}
                    </p>
                  )}
                  {(r.cr_note || r.handled_by_name) && (
                    <p className="text-[11px] text-slate-500">
                      {r.handled_by_name && <>Updated by {r.handled_by_name} · {bdDateTime(r.handled_at)}</>}
                      {r.cr_note && <> — {r.cr_note}</>}
                    </p>
                  )}

                  {(actionsFor(r).length > 0 || canDelete) && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {actionsFor(r).map((next) => (
                        <Button
                          key={next}
                          size="sm"
                          variant={next === 'completed' ? 'primary' : next === 'cancelled' ? 'outline' : 'secondary'}
                          onClick={() => openAction(r, next)}
                        >
                          {ACTION_TEXT[next]}
                        </Button>
                      ))}
                      {canDelete && (
                        <Button
                          size="sm"
                          variant="danger"
                          className="ml-auto"
                          onClick={() => { setToDelete(r); setActionError(null); }}
                        >
                          Delete
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Modal
        isOpen={!!pending}
        onClose={() => !saving && setPending(null)}
        title={pending ? `${ACTION_TEXT[pending.status]} — ${pending.request.customer_name}` : ''}
        maxWidth="md"
      >
        <div className="space-y-3">
          <Textarea
            label={pending?.status === 'cancelled' ? 'Reason (required)' : 'Note (optional)'}
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={pending?.status === 'completed' ? 'e.g. Deed signed on 28 Dec' : ''}
          />
          {actionError && <Alert type="error">{actionError}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setPending(null)} disabled={saving}>
              Back
            </Button>
            <Button onClick={() => void confirm()} isLoading={saving}>
              {pending ? ACTION_TEXT[pending.status] : 'Save'}
            </Button>
          </div>
        </div>
      </Modal>
      <Modal
        isOpen={!!toDelete}
        onClose={() => !saving && setToDelete(null)}
        title="Delete deed request?"
        maxWidth="md"
      >
        <div className="space-y-3">
          <p className="text-sm text-slate-600">
            The request from <span className="font-semibold">{toDelete?.customer_name}</span>
            {toDelete?.customer_phone ? ` (${toDelete.customer_phone})` : ''} will be removed for everyone. This cannot be undone.
            If the sales dashboard sends it again, it comes back as a new request.
          </p>
          {actionError && <Alert type="error">{actionError}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setToDelete(null)} disabled={saving}>
              Back
            </Button>
            <Button variant="danger" onClick={() => void removeRequest()} isLoading={saving}>
              Delete
            </Button>
          </div>
        </div>
      </Modal>
    </DashboardShell>
  );
}
