'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { Application, LegacyEntryAccess } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { SerialCell, SerialHeading, SerialNumber } from '@/components/ui/SerialNumber';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Icons } from '@/components/ui/Icons';

function formatDate(value?: string | null) {
  if (!value) return '-';
  return new Date(value).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export default function CrPreviousApplicationsPage() {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const [applications, setApplications] = useState<Application[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);
  // Search text used by the last request, and a counter so a slow older response
  // never overwrites the results of a newer search.
  const lastSearchRef = useRef('');
  const loadSeqRef = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [legacyAccess, setLegacyAccess] = useState<LegacyEntryAccess | null>(null);

  const loadData = useCallback(async (searchTerm = '') => {
    const seq = ++loadSeqRef.current;
    lastSearchRef.current = searchTerm.trim();
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.applications.list({
        assigned_only: true,
        search: searchTerm.trim() || undefined,
        limit: 100,
      });
      if (seq !== loadSeqRef.current) return;
      setApplications(Array.isArray(res) ? res : res?.items || []);
    } catch (err: any) {
      if (seq === loadSeqRef.current) setError(err?.message || 'Could not load your previous applications.');
    } finally {
      if (seq === loadSeqRef.current) setIsLoading(false);
    }
  }, []);

  // Search as you type: reload the list once typing pauses.
  useEffect(() => {
    if (!user || debouncedSearch.trim() === lastSearchRef.current) return;
    void loadData(debouncedSearch);
  }, [debouncedSearch, user, loadData]);

  useEffect(() => {
    if (authLoading) return;
    if (!user || user.role !== 'cr') {
      router.push('/login');
      return;
    }
    void loadData();
    api.legacyEntry
      .getAccess()
      .then(setLegacyAccess)
      .catch(() => setLegacyAccess(null));
  }, [authLoading, user, router, loadData]);

  const handleSearch = (event: React.FormEvent) => {
    event.preventDefault();
    void loadData(search);
  };

  return (
    <DashboardShell
      title="Previous Applications"
      subtitle="Legacy and previous applications entered by you. Open any record to upload Phase 2 documents, verify payments, or review details."
      actions={
        legacyAccess?.can_access ? (
          <Link href="/cr/legacy-entry">
            <Button variant="primary" size="sm" className="bg-[#008751] hover:bg-[#007043]">
              <Icons.Plus className="w-3.5 h-3.5 mr-1" />
              Enter Previous Application
            </Button>
          </Link>
        ) : undefined
      }
    >
      <div className="space-y-4">
        <Card>
          <form onSubmit={handleSearch} className="flex flex-col sm:flex-row gap-2 sm:gap-3">
            <div className="flex-1 relative">
              <input
                type="text"
                placeholder="Search by application number, customer name, or mobile..."
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-white text-slate-900 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
              />
              <Icons.Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            </div>
            <div className="flex items-center gap-2">
              <Button type="submit" variant="primary" size="sm" className="bg-[#008751] hover:bg-[#007043]">
                Search
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => void loadData(search)}>
                <Icons.Refresh className="w-3.5 h-3.5 mr-1" />
                Refresh
              </Button>
            </div>
          </form>
        </Card>

        {error && <Alert type="error">{error}</Alert>}

        <Card
          title="My Previous Entries"
          subtitle={
            applications.length > 0
              ? `Showing ${applications.length} application${applications.length === 1 ? '' : 's'} assigned to you`
              : 'No previous applications assigned to you yet'
          }
        >
          {isLoading ? (
            <div className="py-12 text-center text-xs text-slate-500">
              <Icons.Spinner className="w-6 h-6 text-[#008751] mx-auto mb-2" />
              Loading your entries...
            </div>
          ) : applications.length === 0 ? (
            <div className="text-center py-12 text-xs text-slate-500">
              <Icons.FileText className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              Previous applications you enter will appear here so you can continue Phase 2 and payment work.
            </div>
          ) : (
            <>
              {/* Mobile cards */}
              <div className="md:hidden space-y-3">
                {applications.map((app, index) => (
                  <div
                    key={app.id}
                    className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden"
                  >
                    <Link
                      href={`/cr/applications/${app.id}`}
                      className="block p-3.5 active:bg-slate-50 transition-colors"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <span className="font-bold text-slate-900 text-xs flex items-center gap-2">
                            <SerialNumber number={index + 1} />
                            {app.application_number || app.reference_number}
                          </span>
                          <span className="text-[11px] text-slate-500 font-medium block">
                            {app.division_display || app.business_name || app.business_code || 'Sunset Group'}
                          </span>
                        </div>
                        <Badge status={app.status} className="shrink-0 text-[10px]" />
                      </div>

                      <div className="mt-2.5 bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                        <span className="text-[10px] text-slate-400 font-bold uppercase block">Customer</span>
                        <span className="text-xs font-bold text-slate-900 block truncate">
                          {app.customer_name || app.applicant_info?.full_name_en || '-'}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {app.customer_phone || app.applicant_info?.mobile_number || '-'}
                        </span>
                        {app.dealing_officer_name && (
                          <span className="text-[11px] text-slate-500 block">
                            Dealing officer: {app.dealing_officer_name}
                          </span>
                        )}
                      </div>

                      <div className="mt-2.5 flex items-center justify-between text-[10px] text-slate-500">
                        <span>Submitted: {formatDate(app.submitted_at || app.application_date)}</span>
                        <span className="font-bold text-[#008751]">Open application &rarr;</span>
                      </div>
                    </Link>
                    <div className="px-3.5 pb-3.5">
                      <Link
                        href={`/cr/legacy-entry?from_application=${app.id}`}
                        className="flex items-center justify-center gap-1.5 w-full rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-bold text-[#008751] active:bg-emerald-100 transition-colors"
                      >
                        <Icons.Plus className="w-3.5 h-3.5" />
                        Add previous project
                      </Link>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600 border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-700 uppercase font-semibold text-[11px]">
                      <SerialHeading />
                      <th className="p-3">Application #</th>
                      <th className="p-3">Customer</th>
                      <th className="p-3">Division</th>
                      <th className="p-3">Dealing Officer</th>
                      <th className="p-3">Status</th>
                      <th className="p-3">Payment</th>
                      <th className="p-3">Submitted</th>
                      <th className="p-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {applications.map((app, index) => (
                      <tr key={app.id} className="hover:bg-slate-50/80 transition-colors">
                        <SerialCell number={index + 1} />
                        <td className="p-3 font-bold text-slate-900">
                          {app.application_number || app.reference_number}
                        </td>
                        <td className="p-3">
                          <div className="font-semibold text-slate-900">
                            {app.customer_name || app.applicant_info?.full_name_en || '-'}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {app.customer_phone || app.applicant_info?.mobile_number || '-'}
                          </div>
                        </td>
                        <td className="p-3 font-medium text-slate-800">
                          {app.division_display || app.business_name || app.business_code || '-'}
                        </td>
                        <td className="p-3 text-slate-600">
                          {app.dealing_officer_name || '-'}
                        </td>
                        <td className="p-3">
                          <Badge status={app.status} />
                        </td>
                        <td className="p-3">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${
                              app.payment_status === 'paid'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : app.payment_status === 'partial'
                                ? 'bg-amber-50 text-amber-700 border-amber-200'
                                : 'bg-slate-50 text-slate-600 border-slate-200'
                            }`}
                          >
                            {app.payment_status ? app.payment_status.replace(/_/g, ' ') : 'pending'}
                          </span>
                        </td>
                        <td className="p-3 text-slate-500 text-[11px]">
                          {formatDate(app.submitted_at || app.application_date)}
                        </td>
                        <td className="p-3 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <Link href={`/cr/applications/${app.id}`}>
                              <Button variant="ghost" size="sm" className="text-[#008751] hover:text-[#007043] font-bold">
                                Open
                              </Button>
                            </Link>
                            <Link href={`/cr/legacy-entry?from_application=${app.id}`}>
                              <Button
                                variant="outline"
                                size="sm"
                                className="whitespace-nowrap border-emerald-200 bg-emerald-50 text-[#008751] hover:bg-emerald-100"
                              >
                                <Icons.Plus className="w-3.5 h-3.5 mr-1" />
                                Add previous project
                              </Button>
                            </Link>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      </div>
    </DashboardShell>
  );
}
