'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { Application, Business, IncomingLeadItem } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { SerialCell, SerialHeading, SerialNumber } from '@/components/ui/SerialNumber';
import { Button } from '@/components/ui/Button';
import { Icons } from '@/components/ui/Icons';
import { openSmsWithCredentials } from '@/lib/sms';
import { NotificationBell } from '@/components/layout/NotificationBell';

export default function SalesDashboardPage() {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const [applications, setApplications] = useState<Application[]>([]);
  const [onboardedLeads, setOnboardedLeads] = useState<IncomingLeadItem[]>([]);
  const [activeTab, setActiveTab] = useState<'applications' | 'leads'>('leads');
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);
  // Search text used by the last request, and a counter so a slow older response
  // never overwrites the results of a newer search.
  const lastSearchRef = useRef('');
  const loadSeqRef = useRef(0);
  const [statusFilter, setStatusFilter] = useState('');
  const [bizFilter, setBizFilter] = useState('');

  const loadData = async () => {
    const seq = ++loadSeqRef.current;
    lastSearchRef.current = search;
    setIsLoading(true);
    try {
      const [appRes, bizRes, leadsRes] = await Promise.all([
        api.applications.list({
          business_id: bizFilter || undefined,
          status: statusFilter || undefined,
          search: search || undefined,
        }),
        api.businesses.list().catch(() => []),
        api.leads.list({
          search: search || undefined,
          limit: 100,
        }).catch(() => ({ items: [], total: 0 })),
      ]);
      if (seq !== loadSeqRef.current) return;
      const apps = Array.isArray(appRes) ? appRes : ((appRes as any)?.items || (appRes as any)?.data || []);
      setApplications(apps);
      setBusinesses(bizRes);
      setOnboardedLeads(leadsRes.items || []);
    } catch (err) {
      console.error('Failed to load sales applications', err);
    } finally {
      if (seq === loadSeqRef.current) setIsLoading(false);
    }
  };

  // Search as you type: reload both lists once typing pauses.
  useEffect(() => {
    if (!user || debouncedSearch === lastSearchRef.current) return;
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  useEffect(() => {
    if (!authLoading && (!user || (user.role !== 'sales' && user.role !== 'admin'))) {
      router.push('/login');
      return;
    }
    if (user) {
      loadData();
    }
  }, [user, authLoading, statusFilter, bizFilter, router]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadData();
  };

  // Metrics
  const totalCount = applications.length;
  const inReviewCount = applications.filter((a) => a.status === 'submitted' || a.status === 'under_review').length;
  const approvedCount = applications.filter((a) => a.status === 'approved').length;
  const actionNeededCount = applications.filter((a) => a.status === 'action_required' || a.status === 'returned').length;

  return (
    <DashboardShell
      title="Sales Executive Desk"
      subtitle="Track your onboarded leads and customer application pipeline."
    >
      <div className="space-y-6">
        {/* Metric Cards - Architectural SVG Geometric Accented */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {/* Total Managed */}
          <div
            onClick={() => setStatusFilter('')}
            className={`cursor-pointer group relative overflow-hidden rounded-2xl bg-white p-4 sm:p-5 border transition-all duration-200 hover:shadow-md ${
              statusFilter === ''
                ? 'border-[#008751] ring-2 ring-[#008751]/15 shadow-sm'
                : 'border-slate-200/90 hover:border-slate-300'
            }`}
          >
            {/* Architectural SVG Background Accent */}
            <div className="absolute -top-6 -right-6 w-24 h-24 overflow-hidden pointer-events-none rounded-tr-2xl opacity-60 group-hover:opacity-100 transition-opacity">
              <svg viewBox="0 0 100 100" className="w-full h-full text-emerald-800/[0.08]" fill="currentColor">
                <path d="M0,0 L100,0 L100,100 C65,100 45,80 35,55 C25,30 15,15 0,0 Z" />
              </svg>
            </div>

            <div className="relative z-10 flex flex-col justify-between h-full">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] sm:text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  Total Managed
                </span>
                <div className="w-8 h-8 rounded-xl bg-emerald-50/80 border border-emerald-100 flex items-center justify-center text-[#008751] shadow-xs shrink-0 group-hover:scale-105 transition-transform">
                  <Icons.Users className="w-4 h-4 text-[#008751]" size={16} />
                </div>
              </div>

              <div className="mt-2.5">
                <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight leading-none">
                  {totalCount}
                </div>
                <div className="flex items-center gap-1.5 mt-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-slate-400"></span>
                  <span className="text-[11px] font-medium text-slate-500 truncate">Initiated applications</span>
                </div>
              </div>
            </div>
          </div>

          {/* In Review / Processing */}
          <div
            onClick={() => setStatusFilter(statusFilter === 'submitted' ? '' : 'submitted')}
            className={`cursor-pointer group relative overflow-hidden rounded-2xl bg-white p-4 sm:p-5 border transition-all duration-200 hover:shadow-md ${
              statusFilter === 'submitted' || statusFilter === 'under_review'
                ? 'border-blue-500 ring-2 ring-blue-500/15 shadow-sm'
                : 'border-slate-200/90 hover:border-slate-300'
            }`}
          >
            {/* Concentric Geometric Rings SVG Accent */}
            <div className="absolute -top-6 -right-6 w-24 h-24 overflow-hidden pointer-events-none rounded-tr-2xl opacity-60 group-hover:opacity-100 transition-opacity">
              <svg viewBox="0 0 100 100" className="w-full h-full text-blue-600/[0.08]" fill="currentColor">
                <circle cx="100" cy="0" r="90" fill="none" stroke="currentColor" strokeWidth="12" />
                <circle cx="100" cy="0" r="60" fill="none" stroke="currentColor" strokeWidth="12" />
                <circle cx="100" cy="0" r="30" fill="currentColor" />
              </svg>
            </div>

            <div className="relative z-10 flex flex-col justify-between h-full">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] sm:text-[11px] font-bold text-blue-700 uppercase tracking-wider">
                  In Review
                </span>
                <div className="w-8 h-8 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600 shadow-xs shrink-0 group-hover:scale-105 transition-transform">
                  <Icons.Clock className="w-4 h-4 text-blue-600" size={16} />
                </div>
              </div>

              <div className="mt-2.5">
                <div className="text-2xl sm:text-3xl font-extrabold text-blue-950 tracking-tight leading-none">
                  {inReviewCount}
                </div>
                <div className="flex items-center gap-1.5 mt-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse"></span>
                  <span className="text-[11px] font-medium text-blue-600/90 truncate">Under CR verification</span>
                </div>
              </div>
            </div>
          </div>

          {/* Approved */}
          <div
            onClick={() => setStatusFilter(statusFilter === 'approved' ? '' : 'approved')}
            className={`cursor-pointer group relative overflow-hidden rounded-2xl bg-white p-4 sm:p-5 border transition-all duration-200 hover:shadow-md ${
              statusFilter === 'approved'
                ? 'border-emerald-600 ring-2 ring-emerald-600/15 shadow-sm'
                : 'border-slate-200/90 hover:border-slate-300'
            }`}
          >
            {/* Diamond Shield Facet SVG Accent */}
            <div className="absolute -top-6 -right-6 w-24 h-24 overflow-hidden pointer-events-none rounded-tr-2xl opacity-70 group-hover:opacity-100 transition-opacity">
              <svg viewBox="0 0 100 100" className="w-full h-full text-emerald-600/[0.09]" fill="currentColor">
                <polygon points="100,0 20,0 100,80" />
                <polygon points="100,30 50,0 100,80" fillOpacity="0.5" />
                <circle cx="80" cy="20" r="6" fill="#008751" fillOpacity="0.4" />
              </svg>
            </div>

            <div className="relative z-10 flex flex-col justify-between h-full">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] sm:text-[11px] font-bold text-emerald-700 uppercase tracking-wider">
                  Approved
                </span>
                <div className="w-8 h-8 rounded-xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-[#008751] shadow-xs shrink-0 group-hover:scale-105 transition-transform">
                  <Icons.CheckCircle className="w-4 h-4 text-[#008751]" size={16} />
                </div>
              </div>

              <div className="mt-2.5">
                <div className="text-2xl sm:text-3xl font-extrabold text-emerald-950 tracking-tight leading-none">
                  {approvedCount}
                </div>
                <div className="flex items-center gap-1.5 mt-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                  <span className="text-[11px] font-medium text-emerald-600/90 truncate">Fully verified investors</span>
                </div>
              </div>
            </div>
          </div>

          {/* Action Required */}
          <div
            onClick={() => setStatusFilter(statusFilter === 'action_required' ? '' : 'action_required')}
            className={`cursor-pointer group relative overflow-hidden rounded-2xl bg-white p-4 sm:p-5 border transition-all duration-200 hover:shadow-md ${
              statusFilter === 'action_required'
                ? 'border-amber-500 ring-2 ring-amber-500/15 shadow-sm'
                : 'border-slate-200/90 hover:border-slate-300'
            }`}
          >
            {/* Warning Diagonal Geometric Chevron SVG Accent */}
            <div className="absolute -top-6 -right-6 w-24 h-24 overflow-hidden pointer-events-none rounded-tr-2xl opacity-70 group-hover:opacity-100 transition-opacity">
              <svg viewBox="0 0 100 100" className="w-full h-full text-amber-500/[0.09]" fill="currentColor">
                <polygon points="100,0 40,0 100,60" />
                <polygon points="100,20 60,0 100,60" fillOpacity="0.4" />
                <circle cx="82" cy="18" r="5" fill="#f59e0b" fillOpacity="0.6" />
              </svg>
            </div>

            <div className="relative z-10 flex flex-col justify-between h-full">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] sm:text-[11px] font-bold text-amber-700 uppercase tracking-wider">
                  Action Req.
                </span>
                <div className="w-8 h-8 rounded-xl bg-amber-50 border border-amber-100 flex items-center justify-center text-amber-600 shadow-xs shrink-0 group-hover:scale-105 transition-transform">
                  <Icons.AlertCircle className="w-4 h-4 text-amber-600" size={16} />
                </div>
              </div>

              <div className="mt-2.5">
                <div className="text-2xl sm:text-3xl font-extrabold text-amber-950 tracking-tight leading-none">
                  {actionNeededCount}
                </div>
                <div className="flex items-center gap-1.5 mt-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
                  <span className="text-[11px] font-medium text-amber-600/90 truncate">Pending corrections</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Filter Bar */}
        <Card>
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 sm:gap-3">
            <form onSubmit={handleSearchSubmit} className="flex-1 flex flex-col sm:flex-row gap-2 sm:gap-3">
              <div className="flex-1 relative">
                <input
                  type="text"
                  placeholder="Search by reference, applicant name, or phone number..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 bg-white text-slate-900 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                />
                <Icons.Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              </div>

              {activeTab === 'applications' && (
                <>
                  <select
                    value={bizFilter}
                    onChange={(e) => setBizFilter(e.target.value)}
                    className="px-3 py-2 bg-white text-slate-900 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                  >
                    <option value="">All Divisions</option>
                    {businesses.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.code} — {b.name}
                      </option>
                    ))}
                  </select>

                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="px-3 py-2 bg-white text-slate-900 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                  >
                    <option value="">All Statuses</option>
                    <option value="draft">Draft</option>
                    <option value="submitted">Submitted</option>
                    <option value="under_review">Under Review</option>
                    <option value="action_required">Action Required</option>
                    <option value="approved">Approved</option>
                    <option value="returned">Returned</option>
                    <option value="rejected">Rejected</option>
                  </select>
                </>
              )}

              <Button type="submit" variant="secondary" size="sm">
                Search
              </Button>
            </form>

            {/* Native-App Segmented View Mode Switcher */}
            <div className="w-full md:w-auto overflow-x-auto no-scrollbar py-0.5">
              <div className="inline-flex items-center gap-1.5 p-1 bg-slate-100/90 border border-slate-200/80 rounded-xl min-w-full sm:min-w-0">
                <button
                  type="button"
                  onClick={() => setActiveTab('applications')}
                  className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-3.5 sm:px-4 py-2 sm:py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-all active:scale-[0.98] ${
                    activeTab === 'applications'
                      ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-300/80 font-bold'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                  }`}
                >
                  <Icons.FileText className={`w-3.5 h-3.5 shrink-0 ${activeTab === 'applications' ? 'text-[#008751]' : 'text-slate-400'}`} />
                  <span className="whitespace-nowrap">Applications</span>
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold shrink-0 ${
                    activeTab === 'applications' ? 'bg-[#008751]/10 text-[#008751]' : 'bg-slate-200 text-slate-700'
                  }`}>
                    {applications.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('leads')}
                  className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-3.5 sm:px-4 py-2 sm:py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-all active:scale-[0.98] ${
                    activeTab === 'leads'
                      ? 'bg-white text-[#008751] shadow-xs ring-1 ring-[#008751]/30 font-bold'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                  }`}
                >
                  <Icons.Users className={`w-3.5 h-3.5 shrink-0 ${activeTab === 'leads' ? 'text-[#008751]' : 'text-slate-400'}`} />
                  <span className="whitespace-nowrap">My Leads</span>
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold shrink-0 ${
                    activeTab === 'leads' ? 'bg-[#008751]/10 text-[#008751]' : 'bg-slate-200 text-slate-700'
                  }`}>
                    {onboardedLeads.length}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </Card>

        {/* Directory Content Based on Active Tab */}
        {activeTab === 'leads' ? (
          <Card
            title="My Onboarded Leads"
            subtitle={`Showing ${onboardedLeads.length} leads`}
          >
            {isLoading ? (
              <div className="py-12 text-center text-xs text-slate-500">
                <Icons.Spinner className="w-6 h-6 text-[#008751] mx-auto mb-2" />
                Loading leads...
              </div>
            ) : onboardedLeads.length === 0 ? (
              <div className="text-center py-10 text-xs text-slate-500">
                <Icons.Users className="w-7 h-7 text-slate-300 mx-auto mb-1.5" />
                <p>No onboarded leads found.</p>
              </div>
            ) : (
              <div>
                {/* Mobile View - Full Responsive Card Feed */}
                <div className="md:hidden divide-y divide-slate-100">
                  {onboardedLeads.map((l, index) => (
                    <div key={l.id} className="py-3.5 block hover:bg-slate-50 transition-colors">
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-slate-400 font-semibold">#{index + 1}</span>
                          <span className="font-bold text-sm text-slate-900">{l.name}</span>
                        </div>
                        {l.activation_status === 'activated' ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-100/90 px-2 py-0.5 rounded-full shrink-0">
                            <Icons.Check className="w-3 h-3" /> Activated by CR
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 bg-amber-100/90 px-2 py-0.5 rounded-full shrink-0">
                            <Icons.Clock className="w-3 h-3" /> Pending CR
                          </span>
                        )}
                      </div>

                      <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-100 my-2 space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-500 font-medium">Mobile Phone:</span>
                          <a href={`tel:${l.phone}`} className="font-mono font-bold text-[#008751] hover:underline">
                            {l.phone}
                          </a>
                        </div>
                        {l.email && (
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-slate-500 font-medium">Email:</span>
                            <span className="text-slate-700 truncate max-w-[200px]">{l.email}</span>
                          </div>
                        )}
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-500 font-medium">Lead Source:</span>
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-white text-slate-800 border border-slate-200 capitalize">
                            {l.source?.replace('_', ' ') || 'External CRM'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                        <span>{new Date(l.created_at).toLocaleDateString()}</span>
                        <div className="font-mono">
                          {l.customer_id_number ? (
                            <span className="font-bold text-emerald-700">Ref: {l.customer_id_number}</span>
                          ) : l.application_id ? (
                            <span className="text-slate-600 font-semibold">App #{l.application_id}</span>
                          ) : (
                            <span className="text-slate-400 italic">No app yet</span>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop Table View */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600 uppercase font-semibold border-y border-slate-200">
                      <tr>
                        <th className="py-3 px-3 text-center w-12 font-mono">#</th>
                        <th className="py-3 px-4">Lead Customer Name</th>
                        <th className="py-3 px-4">Mobile Number</th>
                        <th className="py-3 px-4">Lead Source</th>
                        <th className="py-3 px-4">CR Activation Status</th>
                        <th className="py-3 px-4">Onboarded Time</th>
                        <th className="py-3 px-4 text-right">Application Reference</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {onboardedLeads.map((l, index) => (
                        <tr key={l.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-3 px-3 text-center font-mono text-slate-500 font-semibold">{index + 1}</td>
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900">{l.name}</div>
                            {l.email && <div className="text-[11px] text-slate-500">{l.email}</div>}
                          </td>
                          <td className="py-3 px-4 font-mono font-bold text-[#008751]">{l.phone}</td>
                          <td className="py-3 px-4">
                            <span className="inline-block px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 text-slate-800 border border-slate-200 capitalize">
                              {l.source?.replace('_', ' ') || 'External'}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            {l.activation_status === 'activated' ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-100/80 px-2.5 py-0.5 rounded-full">
                                <Icons.Check className="w-3 h-3" /> Activated by CR
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-100/80 px-2.5 py-0.5 rounded-full">
                                <Icons.Clock className="w-3 h-3" /> Pending CR Activation
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-500 text-[11px]">
                            {new Date(l.created_at).toLocaleString()}
                          </td>
                          <td className="py-3 px-4 text-right font-mono">
                            {l.customer_id_number ? (
                              <span className="font-bold text-emerald-700">{l.customer_id_number}</span>
                            ) : l.application_id ? (
                              <span className="text-slate-600 font-semibold">App #{l.application_id}</span>
                            ) : (
                              <span className="text-slate-400 italic">Not created yet</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </Card>
        ) : (
        /* Applications Directory */
        <Card
          title="Initiated Applications"
          subtitle={`Showing ${applications.length} applications registered by your sales desk`}
        >
          {isLoading ? (
            <div className="py-12 text-center text-xs text-slate-500">
              <Icons.Spinner className="w-6 h-6 text-[#008751] mx-auto mb-2" />
              Loading applications...
            </div>
          ) : applications.length === 0 ? (
            <div className="text-center py-12 text-xs text-slate-500">
              <p>No activated customer applications found under your account yet.</p>
            </div>
          ) : (
            <div>
              {/* Mobile View */}
              <div className="md:hidden divide-y divide-slate-100">
                {applications.map((app, index) => (
                  <div key={app.id} className="py-3.5 block hover:bg-slate-50 transition-colors">
                    <div className="flex items-center justify-between mb-1.5">
                      <div className="flex items-center gap-2">
                        <SerialNumber number={index + 1} />
                        <span className="font-mono font-bold text-xs text-slate-900">
                          {app.reference_number || (app as any).application_number}
                        </span>
                        <span className="text-[10px] font-bold text-[#008751] bg-[#008751]/10 px-1.5 py-0.5 rounded">
                          {app.business?.code || 'SKH'}
                        </span>
                      </div>
                      <Badge status={app.status} />
                    </div>
                    <h4 className="text-sm font-semibold text-slate-800">
                      {app.applicant_info?.full_name_en || 'Pending Draft'}
                    </h4>
                    <div className="flex items-center justify-between text-xs text-slate-500 mt-2">
                      <span>Phone: {app.applicant_info?.mobile_number || '-'}</span>
                      <span className="text-slate-400">
                        {app.submission_date ? new Date(app.submission_date).toLocaleDateString() : 'Draft'}
                      </span>
                    </div>
                    {app.applicant_info?.mobile_number && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openSmsWithCredentials({
                            phone: app.applicant_info?.mobile_number || '',
                            customerName: app.applicant_info?.full_name_en,
                            tempPassword: 'Sunset@123',
                            referenceNumber: app.reference_number,
                            businessCode: app.business?.code,
                          });
                        }}
                        className="mt-2.5 w-full flex items-center justify-center gap-1.5 py-2 px-3 bg-emerald-50 hover:bg-emerald-100 text-[#008751] font-bold text-xs rounded-lg border border-emerald-200 transition-colors"
                      >
                        <Icons.MessageSquare className="w-3.5 h-3.5" />
                        <span>SMS Credentials</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {/* Desktop Table View */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 uppercase font-semibold border-y border-slate-200">
                    <tr>
                      <SerialHeading />
                      <th className="py-3 px-4">Ref Number</th>
                      <th className="py-3 px-4">Customer Name</th>
                      <th className="py-3 px-4">Mobile Phone</th>
                      <th className="py-3 px-4">Division</th>
                      <th className="py-3 px-4">Package</th>
                      <th className="py-3 px-4">Shares</th>
                      <th className="py-3 px-4">Lead Source</th>
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {applications.map((app, index) => (
                      <tr key={app.id} className="hover:bg-slate-50/80 transition-colors">
                        <SerialCell number={index + 1} />
                        <td className="py-3 px-4 font-mono font-bold text-slate-900">
                          {app.reference_number || (app as any).application_number}
                        </td>
                        <td className="py-3 px-4 font-medium text-slate-800">
                          {app.applicant_info?.full_name_en || 'Pending Draft'}
                        </td>
                        <td className="py-3 px-4 text-slate-600 font-mono">
                          {app.applicant_info?.mobile_number || '-'}
                        </td>
                        <td className="py-3 px-4 font-semibold text-slate-700">
                          {app.business?.code || 'SKH'}
                        </td>
                        <td className="py-3 px-4 text-slate-600">
                          {app.ownership_detail?.package_type || 'Standard'}
                        </td>
                        <td className="py-3 px-4 text-slate-600">
                          {app.ownership_detail?.number_of_shares || app.ownership_detail?.number_of_ownership || 1}
                        </td>
                        <td className="py-3 px-4">
                          {app.lead_source ? (
                            <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                              {app.lead_source}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-500">
                          {app.submission_date ? new Date(app.submission_date).toLocaleDateString() : 'Draft'}
                        </td>
                        <td className="py-3 px-4">
                          <Badge status={app.status} />
                        </td>
                        <td className="py-3 px-4 text-right">
                          {app.applicant_info?.mobile_number ? (
                            <button
                              type="button"
                              onClick={() =>
                                openSmsWithCredentials({
                                  phone: app.applicant_info?.mobile_number || '',
                                  customerName: app.applicant_info?.full_name_en,
                                  tempPassword: 'Sunset@123',
                                  referenceNumber: app.reference_number,
                                  businessCode: app.business?.code,
                                })
                              }
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-[#008751] bg-emerald-50 hover:bg-emerald-100 rounded border border-emerald-200 transition-colors"
                              title="Open SMS app with credentials"
                            >
                              <Icons.MessageSquare className="w-3.5 h-3.5" />
                              <span>SMS</span>
                            </button>
                          ) : (
                            <span className="text-slate-300">-</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </Card>
        )}
      </div>

    </DashboardShell>
  );
}
