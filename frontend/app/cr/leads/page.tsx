'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { IncomingLeadItem, Business, CustomerProjectSummary, LegacyEntryAccess, CrMyStats } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import { Icons } from '@/components/ui/Icons';
import { SerialNumber } from '@/components/ui/SerialNumber';
import { openSmsWithCredentials } from '@/lib/sms';
import { getDivisionPackages } from '@/lib/packages';
import { DeedRequestBanner } from '@/components/deed-requests/DeedRequestBanner';

type PurchaseAction = 'on_hold' | 'resume' | 'cancelled';
const purchaseActionLabels = {
  on_hold: 'Put on hold', resume: 'Resume application', cancelled: 'Cancel application',
};
const isPurchaseInactive = (lead: IncomingLeadItem) =>
  lead.application_status === 'on_hold' || lead.application_status === 'cancelled';

type ActionTone = 'default' | 'primary' | 'info' | 'warning' | 'danger';

const actionToneStyles: Record<ActionTone, { row: string; icon: string }> = {
  default: { row: 'text-slate-700 hover:bg-slate-50', icon: 'bg-slate-100 text-slate-600' },
  primary: { row: 'text-[#006B3E] hover:bg-emerald-50', icon: 'bg-emerald-100 text-[#006B3E]' },
  info: { row: 'text-sky-800 hover:bg-sky-50', icon: 'bg-sky-100 text-sky-700' },
  warning: { row: 'text-amber-800 hover:bg-amber-50', icon: 'bg-amber-100 text-amber-700' },
  danger: { row: 'text-rose-700 hover:bg-rose-50', icon: 'bg-rose-100 text-rose-700' },
};

function LeadActionItem({
  icon,
  label,
  hint,
  tone = 'default',
  onClick,
  href,
}: {
  icon: React.ReactNode;
  label: string;
  hint?: string;
  tone?: ActionTone;
  onClick?: () => void;
  href?: string;
}) {
  const styles = actionToneStyles[tone];
  const content = (
    <>
      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${styles.icon}`}>
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block leading-snug">{label}</span>
        {hint && <span className="mt-0.5 block text-[11px] font-normal leading-snug text-slate-500">{hint}</span>}
      </span>
    </>
  );
  const className = `flex w-full items-center gap-3 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-left text-xs font-semibold transition-colors ${styles.row}`;

  if (href) {
    return (
      <Link href={href} className={className} onClick={onClick}>
        {content}
      </Link>
    );
  }
  return (
    <button type="button" className={className} onClick={onClick}>
      {content}
    </button>
  );
}

function CrStatCard({
  label,
  value,
  icon,
  tone,
}: {
  label: string;
  value: number;
  icon: React.ReactNode;
  tone: 'neutral' | 'success' | 'warning';
}) {
  const tones = {
    neutral: 'bg-slate-100 text-slate-600',
    success: 'bg-emerald-50 text-[#006B3E]',
    warning: 'bg-amber-50 text-amber-700',
  };
  return (
    <div className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 shadow-xs sm:gap-3 sm:px-4">
      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg sm:h-9 sm:w-9 ${tones[tone]}`}>
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-base font-bold leading-tight text-slate-900 tabular-nums sm:text-lg">{value}</span>
        <span className="block truncate text-[10px] font-medium text-slate-500 sm:text-[11px]">{label}</span>
      </span>
    </div>
  );
}

export default function CrLeadsPage() {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const [leads, setLeads] = useState<IncomingLeadItem[]>([]);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);
  // Search text used by the last request, and a counter so a slow older response
  // never overwrites the results of a newer search.
  const lastSearchRef = useRef('');
  const loadSeqRef = useRef(0);
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'activated'>('pending');
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [legacyAccess, setLegacyAccess] = useState<LegacyEntryAccess | null>(null);
  const [myStats, setMyStats] = useState<CrMyStats | null>(null);

  // Lead Details Modal
  const [selectedLead, setSelectedLead] = useState<IncomingLeadItem | null>(null);
  const [actionsLead, setActionsLead] = useState<IncomingLeadItem | null>(null);
  const [managingLead, setManagingLead] = useState<IncomingLeadItem | null>(null);
  const [purchaseAction, setPurchaseAction] = useState<PurchaseAction | null>(null);
  const [purchaseReason, setPurchaseReason] = useState('');
  const [purchaseError, setPurchaseError] = useState('');
  const [purchaseSaving, setPurchaseSaving] = useState(false);

  const managePurchase = (lead: IncomingLeadItem) => {
    setManagingLead(lead);
    setPurchaseAction(null);
    setPurchaseReason('');
    setPurchaseError('');
  };

  const savePurchaseAction = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!managingLead?.application_id || !purchaseAction || purchaseSaving) return;
    const note = purchaseReason.trim();
    if (purchaseAction !== 'resume' && !note) {
      setPurchaseError('Enter the reason for the customer’s request.');
      return;
    }
    setPurchaseSaving(true);
    setPurchaseError('');
    try {
      const updated = await api.applications.updateStatus(String(managingLead.application_id), purchaseAction, note);
      setLeads((current) => current.map((lead) => lead.id === managingLead.id
        ? { ...lead, application_status: updated.status ?? updated.application_status } : lead));
      setManagingLead(null);
      setStatusMsg({ type: 'success', text: purchaseAction === 'resume' ? 'Application resumed.' : purchaseAction === 'on_hold' ? 'Application put on hold.' : 'Application cancelled. Existing payments remain in the ledger.' });
    } catch (error) {
      setPurchaseError(error instanceof Error ? error.message : 'Could not update the application.');
    } finally {
      setPurchaseSaving(false);
    }
  };

  const renderLeadActions = (lead: IncomingLeadItem) => (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
      {lead.activation_status === 'pending' ? (
        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={() => router.push(`/customer/apply?lead_id=${lead.id}`)}
          className="bg-[#008751] hover:bg-[#006B3E] text-white font-bold whitespace-nowrap"
        >
          Activate
        </Button>
      ) : lead.application_id ? (
        <>
          <Link href={`/cr/applications/${lead.application_id}`}>
            <Button variant="primary" size="sm" className="bg-[#008751] hover:bg-[#006B3E] text-white font-bold whitespace-nowrap">
              View app.
            </Button>
          </Link>
          {lead.customer_user_id && (
            // Wrapper owns the visibility: Button's base `inline-flex` would override `hidden`.
            // On mobile, "Add another project" lives in the Actions menu instead.
            <span className="hidden lg:inline-flex">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleOpenAddProject(lead)}
                className="border-[#008751]/40 text-[#006B3E] hover:bg-emerald-50 whitespace-nowrap"
              >
                <Icons.Plus className="w-3.5 h-3.5 mr-1" />
                Add project
              </Button>
            </span>
          )}
        </>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setSelectedLead(lead)} className="whitespace-nowrap">
          Details
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setActionsLead(lead)}
        className="whitespace-nowrap border-slate-300 text-slate-700 hover:bg-slate-50"
        aria-label="Open all lead actions"
      >
        <Icons.ChevronDown className="w-3.5 h-3.5 mr-1" />
        Actions
      </Button>
    </div>
  );

  // Lead Deletion State
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<number>>(new Set());
  const [deletingLead, setDeletingLead] = useState<IncomingLeadItem | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isBulkDeleteModalOpen, setIsBulkDeleteModalOpen] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);

  // Lead Activation Modal
  const [activatingLead, setActivatingLead] = useState<IncomingLeadItem | null>(null);
  const [selectedBusinessId, setSelectedBusinessId] = useState<string>('');
  const [tempPassword, setTempPassword] = useState('Sunset@123');
  const [sendSms, setSendSms] = useState(true);
  const [customNotes, setCustomNotes] = useState('');
  const [isActivating, setIsActivating] = useState(false);
  const [activatedResult, setActivatedResult] = useState<{
    customerName: string;
    phone: string;
    tempPassword: string;
    applicationId: number;
    referenceNumber: string;
    smsSent: boolean;
  } | null>(null);

  // Add another project for an existing (activated) customer
  const [addProjectLead, setAddProjectLead] = useState<IncomingLeadItem | null>(null);
  const [addProjectBusinessId, setAddProjectBusinessId] = useState('');
  const [addProjectPackage, setAddProjectPackage] = useState('');
  const [addProjectExisting, setAddProjectExisting] = useState<CustomerProjectSummary[]>([]);
  const [isLoadingProjects, setIsLoadingProjects] = useState(false);
  const [isAddingProject, setIsAddingProject] = useState(false);
  const [addProjectError, setAddProjectError] = useState<string | null>(null);

  const loadData = async () => {
    const seq = ++loadSeqRef.current;
    lastSearchRef.current = search.trim();
    setIsLoading(true);
    try {
      const [leadsRes, bizRes, statsRes] = await Promise.all([
        api.leads.list({
          status: statusFilter === 'all' ? undefined : statusFilter,
          search: search.trim() || undefined,
          limit: 100,
        }),
        api.businesses.list().catch(() => []),
        user?.role === 'cr' ? api.cr.myStats().catch(() => null) : Promise.resolve(null),
      ]);
      if (seq !== loadSeqRef.current) return;
      setLeads(leadsRes.items || []);
      setBusinesses(bizRes || []);
      if (statsRes) setMyStats(statsRes);
      if (bizRes && bizRes.length > 0 && !selectedBusinessId) {
        setSelectedBusinessId(String(bizRes[0].id));
      }
    } catch (err: any) {
      console.error('Failed to load incoming leads', err);
      if (seq === loadSeqRef.current) {
        setStatusMsg({ type: 'error', text: err.message || 'Failed to fetch incoming leads.' });
      }
    } finally {
      if (seq === loadSeqRef.current) setIsLoading(false);
    }
  };

  // Search as you type: reload the list once typing pauses.
  useEffect(() => {
    if (!user || debouncedSearch.trim() === lastSearchRef.current) return;
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  useEffect(() => {
    if (!authLoading && (!user || (user.role !== 'cr' && user.role !== 'admin' && user.role !== 'subadmin'))) {
      router.push('/login');
      return;
    }
    if (user) {
      loadData();
      api.legacyEntry
        .getAccess()
        .then(setLegacyAccess)
        .catch(() => setLegacyAccess(null));
    }
  }, [user, authLoading, statusFilter, router]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadData();
  };

  const handleOpenActivateModal = (lead: IncomingLeadItem) => {
    setActivatingLead(lead);
    setTempPassword('Sunset@123');
    setSendSms(true);
    setCustomNotes('');
    setActivatedResult(null);
  };

  const handleSendSms = async (lead: IncomingLeadItem) => {
    let referenceNumber: string | undefined;
    if (lead.application_id) {
      try {
        const application = await api.applications.get(String(lead.application_id));
        referenceNumber = application.reference_number || application.application_number;
      } catch (err) {
        console.error('Failed to load application reference for SMS', err);
      }
    }
    openSmsWithCredentials({
      phone: lead.phone,
      customerName: lead.name,
      referenceNumber,
    });
  };

  const handleConfirmActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activatingLead) return;

    setIsActivating(true);
    setStatusMsg(null);
    try {
      const res = await api.leads.activate({
        lead_id: activatingLead.id,
        business_id: selectedBusinessId ? Number(selectedBusinessId) : undefined,
        temp_password: tempPassword.trim() || 'Sunset@123',
        send_sms: sendSms,
        custom_notes: customNotes.trim() || undefined,
      });

      setActivatedResult({
        customerName: res.customer_name,
        phone: res.phone_number,
        tempPassword: res.temp_password,
        applicationId: res.application_id,
        referenceNumber: res.reference_number,
        smsSent: res.sms_sent,
      });

      setStatusMsg({
        type: 'success',
        text: `Lead "${activatingLead.name}" activated! Customer Account and Application ${res.reference_number} created.`,
      });

      // Reload list
      loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to activate lead.' });
    } finally {
      setIsActivating(false);
    }
  };

  const handleOpenAddProject = async (lead: IncomingLeadItem) => {
    setAddProjectLead(lead);
    setAddProjectError(null);
    setAddProjectExisting([]);
    const defaultBusinessId = selectedBusinessId || (businesses[0] ? String(businesses[0].id) : '');
    setAddProjectBusinessId(defaultBusinessId);
    const defaultCode = businesses.find((b) => String(b.id) === defaultBusinessId)?.code;
    const packages = getDivisionPackages(defaultCode);
    setAddProjectPackage(packages[0]?.name || '');

    if (!lead.customer_user_id) return;

    setIsLoadingProjects(true);
    try {
      const projects = await api.applications.listCustomerProjects(lead.customer_user_id);
      setAddProjectExisting(projects || []);
    } catch (err: any) {
      console.error('Failed to load customer projects', err);
      setAddProjectError(err.message || 'Could not load existing projects for this customer.');
    } finally {
      setIsLoadingProjects(false);
    }
  };

  const handleAddProjectBusinessChange = (value: string) => {
    setAddProjectBusinessId(value);
    const code = businesses.find((b) => String(b.id) === value)?.code;
    const packages = getDivisionPackages(code);
    setAddProjectPackage(packages[0]?.name || '');
  };

  const handleConfirmAddProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addProjectLead?.customer_user_id) return;

    setIsAddingProject(true);
    setAddProjectError(null);
    try {
      const res = await api.applications.createForCustomer(addProjectLead.customer_user_id, {
        business_id: Number(addProjectBusinessId),
        package_type: addProjectPackage || undefined,
      });
      const appId = res.application?.id;
      setStatusMsg({
        type: 'success',
        text: res.resumed
          ? `Existing draft for ${addProjectLead.name} resumed. Continue the application to submit it.`
          : `New project draft created for ${addProjectLead.name}. Customer ID is unchanged.`,
      });
      setAddProjectLead(null);
      loadData();
      if (appId) {
        router.push(`/cr/applications/${appId}`);
      }
    } catch (err: any) {
      setAddProjectError(err.message || 'Failed to add a new project for this customer.');
    } finally {
      setIsAddingProject(false);
    }
  };

  // Role Checks - Exclusively Super Admin
  const isAdmin = user?.role === 'admin';

  // Selection & Deletion Helpers (Admin Only)
  const deletableLeads = isAdmin ? leads : [];

  const isAllSelected = isAdmin && deletableLeads.length > 0 && deletableLeads.every((l) => selectedLeadIds.has(l.id));

  const toggleSelectAll = () => {
    if (!isAdmin) return;
    if (isAllSelected) {
      setSelectedLeadIds(new Set());
    } else {
      setSelectedLeadIds(new Set(deletableLeads.map((l) => l.id)));
    }
  };

  const toggleSelectLead = (id: number) => {
    if (!isAdmin) return;
    setSelectedLeadIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleConfirmSingleDelete = async () => {
    if (!deletingLead) return;
    setIsDeleting(true);
    try {
      await api.leads.delete(deletingLead.id);
      setStatusMsg({ type: 'success', text: `Lead "${deletingLead.name}" was successfully deleted.` });
      setDeletingLead(null);
      setSelectedLeadIds((prev) => {
        const next = new Set(prev);
        next.delete(deletingLead.id);
        return next;
      });
      loadData();
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to delete lead.' });
    } finally {
      setIsDeleting(false);
    }
  };

  const handleConfirmBulkDelete = async () => {
    if (selectedLeadIds.size === 0) return;
    setIsBulkDeleting(true);
    const ids = Array.from(selectedLeadIds);
    try {
      const res = await api.leads.bulkDelete(ids);
      setStatusMsg({ type: 'success', text: res.message || `Successfully deleted ${ids.length} lead(s).` });
      setSelectedLeadIds(new Set());
      setIsBulkDeleteModalOpen(false);
      loadData();
    } catch (err: any) {
      // Fallback to individual deletes
      try {
        let deletedCount = 0;
        for (const id of ids) {
          await api.leads.delete(id);
          deletedCount++;
        }
        setStatusMsg({ type: 'success', text: `Successfully deleted ${deletedCount} lead(s).` });
        setSelectedLeadIds(new Set());
        setIsBulkDeleteModalOpen(false);
        loadData();
      } catch (fallbackErr: any) {
        setStatusMsg({ type: 'error', text: fallbackErr.message || 'Failed to delete selected leads.' });
      }
    } finally {
      setIsBulkDeleting(false);
    }
  };

  return (
    <DashboardShell
      title="Onboarded Leads"
      subtitle="Leads received via Webhook API integration from your sales & marketing CRM platform."
      actions={
        <div className="flex items-center gap-2">
          {legacyAccess?.can_access && (
            <Link href="/cr/legacy-entry">
              <Button variant="primary" size="sm" className="bg-[#008751] hover:bg-[#007043]">
                <Icons.Plus className="w-3.5 h-3.5 mr-1" />
                Enter Previous Application
              </Button>
            </Link>
          )}
          <Button variant="outline" size="sm" onClick={() => loadData()} isLoading={isLoading}>
            <Icons.Refresh className="w-3.5 h-3.5 mr-1" />
            Refresh
          </Button>
        </div>
      }
    >
      <div className="space-y-6">
        {statusMsg && <Alert type={statusMsg.type}>{statusMsg.text}</Alert>}

        <DeedRequestBanner />

        {/* Minimal personal workload snapshot (CR only) */}
        {myStats && (
          <div className="grid grid-cols-3 gap-2.5 sm:gap-4">
            <CrStatCard
              label="Applications"
              value={myStats.total}
              tone="neutral"
              icon={<Icons.FileText className="h-4 w-4" />}
            />
            <CrStatCard
              label="Approved"
              value={myStats.approved}
              tone="success"
              icon={<Icons.CheckCircle className="h-4 w-4" />}
            />
            <CrStatCard
              label="In review"
              value={myStats.in_review}
              tone="warning"
              icon={<Icons.Clock className="h-4 w-4" />}
            />
          </div>
        )}

        {/* Filter and Search Bar */}
        <Card>
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 sm:gap-3">
            <form onSubmit={handleSearchSubmit} className="flex-1 flex gap-2">
              <div className="flex-1 relative">
                <input
                  type="text"
                  placeholder="Search by customer name, mobile phone, or external lead ID..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 bg-white text-slate-900 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                />
                <Icons.Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              </div>
              <Button type="submit" variant="primary" size="sm">
                Search
              </Button>
            </form>

            {/* Modern Native-App Segmented Filter Tabs */}
            <div className="w-full md:w-auto overflow-x-auto no-scrollbar py-0.5">
              <div className="flex items-center gap-1.5 p-1 bg-slate-100/90 border border-slate-200/80 rounded-xl min-w-max md:min-w-0">
                <button
                  type="button"
                  onClick={() => setStatusFilter('pending')}
                  className={`flex items-center gap-1.5 px-3.5 py-2 md:py-1.5 rounded-lg text-xs font-semibold transition-all active:scale-[0.98] ${
                    statusFilter === 'pending'
                      ? 'bg-white text-amber-900 shadow-xs ring-1 ring-amber-400/30 font-bold'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                  }`}
                >
                  <Icons.Clock className={`w-3.5 h-3.5 ${statusFilter === 'pending' ? 'text-amber-600' : 'text-slate-400'}`} />
                  <span>Pending Activation</span>
                  {statusFilter === 'pending' && leads.length > 0 && (
                    <span className="ml-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                      {leads.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('activated')}
                  className={`flex items-center gap-1.5 px-3.5 py-2 md:py-1.5 rounded-lg text-xs font-semibold transition-all active:scale-[0.98] ${
                    statusFilter === 'activated'
                      ? 'bg-white text-emerald-900 shadow-xs ring-1 ring-emerald-400/30 font-bold'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                  }`}
                >
                  <Icons.CheckCircle className={`w-3.5 h-3.5 ${statusFilter === 'activated' ? 'text-emerald-600' : 'text-slate-400'}`} />
                  <span>Activated</span>
                  {statusFilter === 'activated' && leads.length > 0 && (
                    <span className="ml-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                      {leads.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('all')}
                  className={`flex items-center gap-1.5 px-3.5 py-2 md:py-1.5 rounded-lg text-xs font-semibold transition-all active:scale-[0.98] ${
                    statusFilter === 'all'
                      ? 'bg-white text-slate-950 shadow-xs ring-1 ring-slate-300 font-bold'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                  }`}
                >
                  <Icons.Users className={`w-3.5 h-3.5 ${statusFilter === 'all' ? 'text-slate-700' : 'text-slate-400'}`} />
                  <span>All Leads</span>
                  {statusFilter === 'all' && leads.length > 0 && (
                    <span className="ml-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-slate-200 text-slate-800">
                      {leads.length}
                    </span>
                  )}
                </button>
              </div>
            </div>
          </div>
        </Card>

        {/* Leads Table */}
        <Card
          title="Onboarded Lead Roster"
          subtitle={leads.length > 0 ? `Showing ${leads.length} lead records` : 'No leads matching current criteria'}
          action={
            isAdmin && selectedLeadIds.size > 0 ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => setIsBulkDeleteModalOpen(true)}
                className="bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs flex items-center gap-1.5 shadow-xs"
              >
                <Icons.Trash className="w-3.5 h-3.5" />
                <span>Delete Selected ({selectedLeadIds.size})</span>
              </Button>
            ) : undefined
          }
        >
          {isLoading ? (
            <div className="py-12 text-center text-xs text-slate-500">
              <Icons.Spinner className="w-6 h-6 text-[#008751] mx-auto mb-2" />
              Loading onboarded leads...
            </div>
          ) : leads.length === 0 ? (
            <div className="text-center py-10 text-xs text-slate-500">
              No onboarded leads found in this queue.
            </div>
          ) : (
            <div>
              {/* Mobile View - Full Responsive Card Feed */}
              <div className="md:hidden divide-y divide-slate-100">
                {leads.map((l, index) => {
                  return (
                    <div key={l.id} className="py-3.5 block hover:bg-slate-50 transition-colors">
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2">
                          {isAdmin && (
                            <input
                              type="checkbox"
                              checked={selectedLeadIds.has(l.id)}
                              onChange={() => toggleSelectLead(l.id)}
                              className="w-4 h-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer shrink-0"
                            />
                          )}
                          <span className="font-mono text-xs text-slate-400 font-semibold">#{index + 1}</span>
                          <div>
                            <div className="font-bold text-sm text-slate-900">{l.name}</div>
                            {l.external_lead_id && (
                              <span className="text-[10px] font-mono text-slate-400 bg-slate-100 px-1 py-0.2 rounded inline-block mt-0.5">
                                EXT ID: #{l.external_lead_id}
                              </span>
                            )}
                          </div>
                        </div>
                        {l.activation_status === 'activated' ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-100/90 px-2 py-0.5 rounded-full shrink-0">
                            <Icons.Check className="w-3 h-3" /> Activated
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 bg-amber-100/90 px-2 py-0.5 rounded-full shrink-0">
                            <Icons.Clock className="w-3 h-3" /> Pending Activation
                          </span>
                        )}
                      </div>

                      <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-100 my-2 space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-500 font-medium">Phone:</span>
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
                          <span className="text-slate-500 font-medium">Sales Owner:</span>
                          <span className="font-semibold text-slate-800">
                            {l.owner_info?.name || 'Not Assigned'}
                            {l.owner_info?.employee_id && ` (${l.owner_info.employee_id})`}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-500 font-medium">Lead Source:</span>
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-white text-slate-800 border border-slate-200 capitalize">
                            {l.source?.replace('_', ' ') || 'External CRM'}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-col gap-2 pt-2 sm:flex-row sm:items-center sm:justify-between">
                        <span className="text-[11px] text-slate-400">
                          {new Date(l.created_at).toLocaleDateString()}
                        </span>
                        {renderLeadActions(l)}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop View */}
              <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 uppercase font-semibold border-y border-slate-200">
                  <tr>
                    {isAdmin && (
                      <th className="py-3 px-3 text-center w-10">
                        <input
                          type="checkbox"
                          checked={isAllSelected}
                          onChange={toggleSelectAll}
                          className="w-4 h-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer"
                          title="Select All Leads"
                        />
                      </th>
                    )}
                    <th className="py-3 px-2 text-center w-10 font-mono">#</th>
                    <th className="py-3 px-4">Lead Particulars</th>
                    <th className="py-3 px-4">Phone / Contact</th>
                    <th className="py-3 px-4">Sales Owner</th>
                    <th className="py-3 px-4">Lead Source</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Received Time</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leads.map((l, index) => {
                    return (
                      <tr key={l.id} className={`hover:bg-slate-50/80 transition-colors ${isAdmin && selectedLeadIds.has(l.id) ? 'bg-rose-50/40' : ''}`}>
                        {isAdmin && (
                          <td className="py-3 px-3 text-center">
                            <input
                              type="checkbox"
                              checked={selectedLeadIds.has(l.id)}
                              onChange={() => toggleSelectLead(l.id)}
                              className="w-4 h-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer"
                            />
                          </td>
                        )}
                        <td className="py-3 px-2 text-center font-mono text-slate-500 font-semibold">{index + 1}</td>
                        <td className="py-3 px-4">
                          <div className="font-bold text-slate-900">{l.name}</div>
                          {l.email && <div className="text-[11px] text-slate-500 truncate max-w-[170px]">{l.email}</div>}
                          {l.external_lead_id && (
                            <span className="text-[10px] font-mono text-slate-400 bg-slate-100 px-1 py-0.2 rounded inline-block mt-0.5">
                              EXT ID: #{l.external_lead_id}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-bold font-mono text-[#008751] text-xs">{l.phone}</div>
                        </td>
                        <td className="py-3 px-4">
                          {l.owner_info?.name ? (
                            <div className="space-y-0.5">
                              <div className="font-bold text-slate-800">{l.owner_info.name}</div>
                              <div className="flex items-center gap-1.5 text-[10px] text-slate-500 font-mono">
                                {l.owner_info.employee_id && (
                                  <span className="bg-slate-100 border border-slate-200 px-1 py-0.2 rounded font-semibold text-slate-700">
                                    ID: {l.owner_info.employee_id}
                                  </span>
                                )}
                                {l.owner_info.phone && <span>{l.owner_info.phone}</span>}
                              </div>
                            </div>
                          ) : (
                            <span className="text-slate-400 italic">Not Assigned</span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 text-slate-800 border border-slate-200 capitalize">
                            {l.source?.replace('_', ' ') || 'External'}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          {l.activation_status === 'activated' ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-100/80 px-2 py-0.5 rounded-full">
                              <Icons.Check className="w-3 h-3" /> Activated
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-100/80 px-2 py-0.5 rounded-full">
                              <Icons.Clock className="w-3 h-3" /> Pending Activation
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-500 font-mono text-[11px]">
                          {new Date(l.created_at).toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {renderLeadActions(l)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
        </Card>
      </div>

      {/* Modal: View Full Lead Particulars & Call History */}
      <Modal
        isOpen={!!selectedLead}
        onClose={() => setSelectedLead(null)}
        title={selectedLead ? `Lead Particulars: ${selectedLead.name}` : 'Lead Details'}
        description="Complete information ingested from external CRM webhook."
      >
        {selectedLead && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3 p-3 bg-slate-50 rounded-lg border border-slate-200">
              <div>
                <span className="text-slate-500 block">Customer Name</span>
                <span className="font-bold text-slate-900 text-sm">{selectedLead.name}</span>
              </div>
              <div>
                <span className="text-slate-500 block">Mobile Phone</span>
                <span className="font-bold text-[#008751] text-sm">{selectedLead.phone}</span>
              </div>
              <div>
                <span className="text-slate-500 block">Email Address</span>
                <span className="font-semibold text-slate-800">{selectedLead.email || 'N/A'}</span>
              </div>
              <div>
                <span className="text-slate-500 block">Lead Source</span>
                <span className="font-semibold text-slate-800 capitalize">{selectedLead.source?.replace('_', ' ') || 'External'}</span>
              </div>
              <div>
                <span className="text-slate-500 block">Sales Owner</span>
                <span className="font-semibold text-slate-800">{selectedLead.owner_info?.name || 'N/A'}</span>
              </div>
              <div>
                <span className="text-slate-500 block">External Lead ID</span>
                <span className="font-mono text-slate-800">#{selectedLead.external_lead_id || 'N/A'}</span>
              </div>
            </div>

            <div className="flex justify-end pt-3 border-t border-slate-100">
              <Button variant="ghost" size="sm" onClick={() => setSelectedLead(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Modal: Grouped Lead Actions */}
      <Modal
        isOpen={!!actionsLead}
        onClose={() => setActionsLead(null)}
        title={actionsLead ? `Actions for ${actionsLead.name}` : 'Lead Actions'}
        description="Choose an action for this lead."
        maxWidth="lg"
      >
        {actionsLead && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs">
              <span className="font-bold text-slate-900">{actionsLead.name}</span>
              <span className="font-mono font-semibold text-[#008751]">{actionsLead.phone}</span>
              {actionsLead.external_lead_id && (
                <span className="font-mono text-[10px] text-slate-500">EXT ID: #{actionsLead.external_lead_id}</span>
              )}
              <span
                className={`ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                  actionsLead.activation_status === 'activated'
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {actionsLead.activation_status === 'activated' ? (
                  <>
                    <Icons.Check className="w-3 h-3" /> Activated
                  </>
                ) : (
                  <>
                    <Icons.Clock className="w-3 h-3" /> Pending
                  </>
                )}
              </span>
            </div>

            <section className="space-y-1.5">
              <p className="px-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Lead</p>
              <div className="grid gap-1.5 sm:grid-cols-2">
                <LeadActionItem
                  icon={<Icons.Eye className="w-4 h-4" />}
                  label="View details"
                  hint="Lead particulars and contact info"
                  onClick={() => {
                    setActionsLead(null);
                    setSelectedLead(actionsLead);
                  }}
                />
                {actionsLead.activation_status === 'pending' && (
                  <LeadActionItem
                    tone="primary"
                    icon={<Icons.PlusCircle className="w-4 h-4" />}
                    label="Activate lead"
                    hint="Start the customer application"
                    onClick={() => {
                      setActionsLead(null);
                      router.push(`/customer/apply?lead_id=${actionsLead.id}`);
                    }}
                  />
                )}
                {actionsLead.activation_status === 'activated' && (
                  <LeadActionItem
                    tone="info"
                    icon={<Icons.MessageSquare className="w-4 h-4" />}
                    label="Send SMS"
                    hint="Share portal credentials with the customer"
                    onClick={() => {
                      const lead = actionsLead;
                      setActionsLead(null);
                      handleSendSms(lead);
                    }}
                  />
                )}
              </div>
            </section>

            {actionsLead.application_id && (
              <section className="space-y-1.5">
                <p className="px-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Application</p>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  <LeadActionItem
                    tone="primary"
                    icon={<Icons.FileText className="w-4 h-4" />}
                    label="View application"
                    hint="Open the full application record"
                    href={`/cr/applications/${actionsLead.application_id}`}
                    onClick={() => setActionsLead(null)}
                  />
                  {actionsLead.customer_user_id && (
                    <LeadActionItem
                      icon={<Icons.PlusCircle className="w-4 h-4" />}
                      label="Add another project"
                      hint="Create a new draft under the same customer ID"
                      onClick={() => {
                        const lead = actionsLead;
                        setActionsLead(null);
                        handleOpenAddProject(lead);
                      }}
                    />
                  )}
                  {!isPurchaseInactive(actionsLead) && (
                    <>
                      <LeadActionItem
                        icon={<Icons.Briefcase className="w-4 h-4" />}
                        label="Phase 2 info"
                        hint="Deed of agreement details"
                        href={`/cr/applications/${actionsLead.application_id}/phase2`}
                        onClick={() => setActionsLead(null)}
                      />
                      <LeadActionItem
                        tone="primary"
                        icon={<Icons.CreditCard className="w-4 h-4" />}
                        label="Record payment"
                        hint="Post a customer payment"
                        href={`/cr/applications/${actionsLead.application_id}/record-payment`}
                        onClick={() => setActionsLead(null)}
                      />
                      <LeadActionItem
                        tone="warning"
                        icon={<Icons.Upload className="w-4 h-4" />}
                        label="Money receipt"
                        hint="Upload a receipt for Accounts verification"
                        href={`/cr/applications/${actionsLead.application_id}/money-receipt`}
                        onClick={() => setActionsLead(null)}
                      />
                    </>
                  )}
                  {actionsLead.application_status !== 'cancelled' && (
                    <LeadActionItem
                      tone={actionsLead.application_status === 'on_hold' ? 'warning' : 'default'}
                      icon={<Icons.Edit className="w-4 h-4" />}
                      label="Manage application"
                      hint={
                        actionsLead.application_status === 'on_hold'
                          ? 'Resume or cancel this application'
                          : 'Put on hold or cancel this application'
                      }
                      onClick={() => {
                        const lead = actionsLead;
                        setActionsLead(null);
                        managePurchase(lead);
                      }}
                    />
                  )}
                </div>
                {isPurchaseInactive(actionsLead) && (
                  <p
                    className={`rounded-lg border px-3 py-2 text-[11px] font-medium ${
                      actionsLead.application_status === 'on_hold'
                        ? 'border-amber-200 bg-amber-50 text-amber-800'
                        : 'border-rose-200 bg-rose-50 text-rose-700'
                    }`}
                  >
                    {actionsLead.application_status === 'on_hold'
                      ? 'This application is on hold. Payment actions are paused until it is resumed.'
                      : 'This application is cancelled. Payment actions are unavailable.'}
                  </p>
                )}
              </section>
            )}

            {isAdmin && (
              <section className="space-y-1.5">
                <p className="px-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Admin</p>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  <LeadActionItem
                    tone="danger"
                    icon={<Icons.Trash className="w-4 h-4" />}
                    label="Delete lead"
                    hint="Permanently remove this lead"
                    onClick={() => {
                      const lead = actionsLead;
                      setActionsLead(null);
                      setDeletingLead(lead);
                    }}
                  />
                </div>
              </section>
            )}
          </div>
        )}
      </Modal>

      <Modal isOpen={!!managingLead} onClose={() => { if (!purchaseSaving) setManagingLead(null); }} title="Manage application" description={managingLead?.name}>
        <form onSubmit={savePurchaseAction} className="space-y-4">
          {purchaseError && <Alert type="error">{purchaseError}</Alert>}
          <div className="flex flex-wrap gap-2">
            {([managingLead?.application_status === 'on_hold' ? 'resume' : 'on_hold', 'cancelled'] as const).map((action) => (
              <Button key={action} type="button" size="sm" variant={purchaseAction === action ? 'primary' : 'outline'}
                disabled={purchaseSaving} onClick={() => { setPurchaseAction(action); setPurchaseError(''); }}>
                {purchaseActionLabels[action]}
              </Button>
            ))}
          </div>
          {purchaseAction && <>
            <p className="text-sm text-slate-600">
              {purchaseAction === 'on_hold' ? 'Pause application processing and new payments until the customer is ready to continue.' :
                purchaseAction === 'resume' ? 'Restore the application to its status before the hold.' :
                'This ends the application and cannot be undone. Existing payments stay in the ledger. No refund is issued automatically.'}
            </p>
            <Textarea label={purchaseAction === 'resume' ? 'Note (optional)' : 'Customer’s reason (required)'}
              required={purchaseAction !== 'resume'} value={purchaseReason} onChange={(event) => setPurchaseReason(event.target.value)} disabled={purchaseSaving} />
            <div className="flex justify-end">
              <Button type="submit" variant={purchaseAction === 'cancelled' ? 'danger' : 'primary'} isLoading={purchaseSaving}>
                Confirm {purchaseAction === 'cancelled' ? 'cancellation' : purchaseAction === 'on_hold' ? 'hold' : 'resume'}
              </Button>
            </div>
          </>}
        </form>
      </Modal>

      {/* Modal: Activate Lead -> Create Account & Credential */}
      <Modal
        isOpen={!!activatingLead}
        onClose={() => {
          setActivatingLead(null);
          setActivatedResult(null);
        }}
        title="Activate Onboarded Lead"
        description="Provision customer portal credentials and initiate official application review."
      >
        {activatedResult ? (
          <div className="space-y-4">
            <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl space-y-2">
              <div className="flex items-center gap-2 font-bold text-emerald-900">
                <Icons.Check className="w-5 h-5 text-emerald-600" />
                <span>Customer Credential Successfully Created!</span>
              </div>
              <p className="text-xs text-emerald-800">
                Application <strong>{activatedResult.referenceNumber}</strong> has been created in <em>Under Review</em> state.
              </p>

              <div className="p-3 bg-white border border-emerald-300 rounded-lg font-mono text-xs space-y-1 mt-2">
                <div>Customer Name: <strong>{activatedResult.customerName}</strong></div>
                <div>Login Phone: <strong>{activatedResult.phone}</strong></div>
                <div>Portal Password: <strong>{activatedResult.tempPassword}</strong></div>
                <div>Application Ref: <strong>{activatedResult.referenceNumber}</strong></div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  openSmsWithCredentials({
                    phone: activatedResult.phone,
                    tempPassword: activatedResult.tempPassword,
                    customerName: activatedResult.customerName,
                    referenceNumber: activatedResult.referenceNumber,
                  })
                }
                leftIcon={<Icons.Phone className="w-3.5 h-3.5 text-[#008751]" />}
              >
                Send SMS to Customer
              </Button>

              <Link href={`/cr/applications/${activatedResult.applicationId}`}>
                <Button variant="primary" size="sm">
                  Go to Application Review
                </Button>
              </Link>
            </div>
          </div>
        ) : (
          activatingLead && (
            <form onSubmit={handleConfirmActivate} className="space-y-4 text-xs">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
                <div>Customer: <strong>{activatingLead.name}</strong></div>
                <div>Mobile: <strong className="font-mono text-[#008751]">{activatingLead.phone}</strong></div>
                {activatingLead.owner_info?.name && (
                  <div>Sales Executive: <strong>{activatingLead.owner_info.name}</strong></div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Assign to Business Project <span className="text-rose-500">*</span>
                </label>
                <select
                  value={selectedBusinessId}
                  onChange={(e) => setSelectedBusinessId(e.target.value)}
                  className="w-full px-3 py-2 bg-white text-slate-900 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#008751]/30 font-medium"
                >
                  {businesses.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </div>

              <Input
                label="Customer Portal Password"
                required
                value={tempPassword}
                onChange={(e) => setTempPassword(e.target.value)}
                helperText="Temporary login password sent to customer for self-service portal access."
              />

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-700">CR Internal Notes (Optional)</label>
                <textarea
                  rows={2}
                  value={customNotes}
                  onChange={(e) => setCustomNotes(e.target.value)}
                  placeholder="Notes about onboarding source, priority, or client preferences..."
                  className="w-full p-2.5 bg-white text-slate-900 border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#008751]/30"
                />
              </div>

              <label className="flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={sendSms}
                  onChange={(e) => setSendSms(e.target.checked)}
                  className="rounded border-slate-300 text-[#008751] focus:ring-[#008751]"
                />
                <span className="text-slate-700 font-medium">Trigger automated SMS credentials to customer mobile</span>
              </label>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <Button variant="ghost" size="sm" type="button" onClick={() => setActivatingLead(null)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  type="submit"
                  isLoading={isActivating}
                  className="bg-[#008751] hover:bg-[#006B3E] text-white font-bold"
                >
                  Activate &amp; Create Credential
                </Button>
              </div>
            </form>
          )
        )}
      </Modal>

      {/* Modal: Add Another Project for an Existing Customer */}
      <Modal
        isOpen={!!addProjectLead}
        onClose={() => {
          if (!isAddingProject) {
            setAddProjectLead(null);
            setAddProjectError(null);
          }
        }}
        title="Add another project"
        description="Create a new application for this customer without issuing a new customer ID."
      >
        {addProjectLead && (
          <form onSubmit={handleConfirmAddProject} className="space-y-4 text-xs">
            {addProjectError && <Alert type="error">{addProjectError}</Alert>}

            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div>Customer: <strong>{addProjectLead.name}</strong></div>
              <div>Mobile: <strong className="font-mono text-[#008751]">{addProjectLead.phone}</strong></div>
              <div>
                Customer ID:{' '}
                <strong className="font-mono text-slate-800">
                  {addProjectLead.customer_id_number || 'Assigned'}
                </strong>
              </div>
            </div>

            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-medium text-emerald-800">
              The existing customer record and customer ID are reused. The new application follows the
              normal flow: submit → Accounts payment verification → Subadmin/Admin approval.
            </p>

            <Select
              label="Business Project"
              required
              value={addProjectBusinessId}
              onChange={(e) => handleAddProjectBusinessChange(e.target.value)}
              options={businesses.map((b) => ({
                value: String(b.id),
                label: `${b.name} (${b.code})`,
              }))}
            />

            <Select
              label="Package"
              value={addProjectPackage}
              onChange={(e) => setAddProjectPackage(e.target.value)}
              options={getDivisionPackages(
                businesses.find((b) => String(b.id) === addProjectBusinessId)?.code
              ).map((pkg) => ({
                value: pkg.name,
                label: `${pkg.name} — BDT ${pkg.price.toLocaleString()}`,
              }))}
              helperText="Package can be adjusted later in the application wizard."
            />

            <div className="space-y-1.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Existing projects
              </p>
              {isLoadingProjects ? (
                <p className="flex items-center gap-2 text-slate-500">
                  <Icons.Spinner className="w-4 h-4 text-[#008751]" /> Loading projects...
                </p>
              ) : addProjectExisting.length === 0 ? (
                <p className="text-slate-500">No existing projects found for this customer.</p>
              ) : (
                <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {addProjectExisting.map((project, index) => (
                    <li key={project.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
                      <SerialNumber number={index + 1} />
                      <span className="font-mono font-semibold text-slate-800">
                        {project.application_number}
                      </span>
                      <span className="text-slate-600">
                        {project.business_name || project.business_code || 'Project'}
                      </span>
                      {project.package && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-700">
                          {project.package}
                        </span>
                      )}
                      <span className="ml-auto rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold capitalize text-slate-700">
                        {project.status.replace(/_/g, ' ')}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <p className="text-[11px] text-slate-500">
              If a draft for the selected project already exists, it will be resumed instead of creating a duplicate.
            </p>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setAddProjectLead(null)}
                disabled={isAddingProject}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                isLoading={isAddingProject}
                disabled={!addProjectBusinessId}
                className="bg-[#008751] hover:bg-[#006B3E] text-white font-bold"
              >
                Create project draft
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Floating Bulk Action Bar (Admin Only) */}
      {isAdmin && selectedLeadIds.size > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 bg-slate-900 text-white px-4 py-3 rounded-2xl shadow-2xl flex items-center gap-3 sm:gap-4 border border-slate-700 animate-in fade-in slide-in-from-bottom-4">
          <div className="flex items-center gap-2 text-xs font-semibold whitespace-nowrap">
            <span className="w-6 h-6 rounded-full bg-rose-600 text-white flex items-center justify-center font-bold text-[11px]">
              {selectedLeadIds.size}
            </span>
            <span>Selected</span>
          </div>
          <div className="h-4 w-px bg-slate-700" />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedLeadIds(new Set())}
              className="text-xs text-slate-300 hover:text-white px-2.5 py-1.5 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              Clear
            </button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => setIsBulkDeleteModalOpen(true)}
              className="bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl shadow-md whitespace-nowrap"
            >
              <Icons.Trash className="w-3.5 h-3.5" />
              <span>Delete Selected ({selectedLeadIds.size})</span>
            </Button>
          </div>
        </div>
      )}

      {/* Modal: Single Lead Delete Confirmation */}
      <Modal
        isOpen={!!deletingLead}
        onClose={() => {
          if (!isDeleting) setDeletingLead(null);
        }}
        title="Delete Pending Lead"
        description="Remove this lead record permanently from the onboarded leads queue."
        maxWidth="sm"
      >
        {deletingLead && (
          <div className="space-y-4">
            <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl flex items-start gap-3">
              <Icons.AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div className="text-xs text-rose-800 space-y-1">
                <p className="font-bold">Are you sure you want to delete this lead?</p>
                <p>
                  <span className="font-semibold text-slate-900">{deletingLead.name}</span> ({deletingLead.phone})
                </p>
                <p className="text-[11px] text-rose-600">
                  This will remove the lead record permanently from the roster. This action cannot be undone.
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setDeletingLead(null)}
                disabled={isDeleting}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={handleConfirmSingleDelete}
                isLoading={isDeleting}
                className="bg-rose-600 hover:bg-rose-700 text-white font-bold shadow-xs"
              >
                Yes, Delete Lead
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Modal: Bulk Lead Delete Confirmation */}
      <Modal
        isOpen={isBulkDeleteModalOpen}
        onClose={() => {
          if (!isBulkDeleting) setIsBulkDeleteModalOpen(false);
        }}
        title={`Bulk Delete ${selectedLeadIds.size} Leads`}
        description="Permanently remove selected leads from the roster."
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl flex items-start gap-3">
            <Icons.AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div className="text-xs text-rose-800 space-y-1">
              <p className="font-bold">
                Are you sure you want to delete {selectedLeadIds.size} selected leads?
              </p>
              <p className="text-[11px] text-rose-600">
                This will permanently purge the selected lead records from the queue. This action cannot be undone.
              </p>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setIsBulkDeleteModalOpen(false)}
              disabled={isBulkDeleting}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleConfirmBulkDelete}
              isLoading={isBulkDeleting}
              className="bg-rose-600 hover:bg-rose-700 text-white font-bold shadow-xs"
            >
              Yes, Delete {selectedLeadIds.size} Leads
            </Button>
          </div>
        </div>
      </Modal>
    </DashboardShell>
  );
}
