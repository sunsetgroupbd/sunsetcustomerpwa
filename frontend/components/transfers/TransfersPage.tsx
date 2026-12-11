'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { OwnershipTransfer } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Alert } from '@/components/ui/Alert';
import { Icons } from '@/components/ui/Icons';
import { TransferCard, transferActions } from './TransferCard';

type Tab = 'action' | 'open' | 'completed' | 'closed' | 'all';

const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'action', label: 'Needs my action' },
  { key: 'open', label: 'In progress' },
  { key: 'completed', label: 'Completed' },
  { key: 'closed', label: 'Rejected / cancelled' },
  { key: 'all', label: 'All' },
];

const ALLOWED_ROLES = ['admin', 'subadmin', 'cr', 'accounts'];

/** Share transfer list for admin, sub-admin, CR and accounts. Actions depend on the role. */
export function TransfersPage() {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();
  const [transfers, setTransfers] = useState<OwnershipTransfer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('action');
  const [search, setSearch] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const canView = !authLoading && !!user && ALLOWED_ROLES.includes(user.role);

  useEffect(() => {
    if (!authLoading && !canView) router.push('/login');
  }, [authLoading, canView, router]);

  useEffect(() => {
    if (!canView) return;
    let stale = false;
    api.transfers
      .list()
      .then((data) => {
        if (stale) return;
        setTransfers(data);
        setError(null);
      })
      .catch((err: Error) => {
        if (!stale) setError(err?.message || 'Could not load share transfers.');
      });
    return () => {
      stale = true;
    };
  }, [canView, reloadKey]);

  const viewer = useMemo(() => ({ id: user?.id ?? '', role: user?.role ?? '' }), [user]);

  const counts = useMemo(() => {
    const list = transfers || [];
    const isOpen = (t: OwnershipTransfer) => t.status === 'pending_subadmin' || t.status === 'pending_accounts';
    return {
      action: list.filter((t) => transferActions(t, viewer).canReview).length,
      open: list.filter(isOpen).length,
      completed: list.filter((t) => t.status === 'completed').length,
      closed: list.filter((t) => t.status === 'rejected' || t.status === 'cancelled').length,
      all: list.length,
    };
  }, [transfers, viewer]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (transfers || []).filter((t) => {
      const inTab =
        tab === 'all' ||
        (tab === 'action' && transferActions(t, viewer).canReview) ||
        (tab === 'open' && (t.status === 'pending_subadmin' || t.status === 'pending_accounts')) ||
        (tab === 'completed' && t.status === 'completed') ||
        (tab === 'closed' && (t.status === 'rejected' || t.status === 'cancelled'));
      if (!inTab) return false;
      if (!q) return true;
      return [t.application_number, t.seller.name, t.seller.mobile, t.buyer.full_name_en, t.buyer.mobile]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [transfers, tab, search, viewer]);

  return (
    <DashboardShell title="Share Transfers" subtitle="CR requests → Sub-admin approves → Accounts confirms fee (if any).">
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
              placeholder="App no, name or mobile"
              className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-200"
            />
          </div>
        </div>

        {error && <Alert type="error">{error}</Alert>}

        {transfers === null && !error ? (
          <div className="flex justify-center py-12">
            <Icons.Spinner className="w-6 h-6 animate-spin text-slate-400" />
          </div>
        ) : shown.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white py-12 text-center text-sm text-slate-500">
            {tab === 'action' ? 'Nothing waiting for you.' : 'No transfers here.'}
            {user?.role === 'cr' && (
              <p className="mt-1 text-xs">To start a transfer, open the application and press “Transfer share”.</p>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
            {shown.map((t) => (
              <TransferCard
                key={t.id}
                transfer={t}
                viewer={viewer}
                showApplicationLink={user?.role !== 'accounts'}
                onChanged={() => setReloadKey((k) => k + 1)}
              />
            ))}
          </div>
        )}
      </div>
    </DashboardShell>
  );
}
