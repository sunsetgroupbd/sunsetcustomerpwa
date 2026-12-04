'use client';

import React, { useEffect, useState, use } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { Application } from '@/lib/types';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Card } from '@/components/ui/Card';
import { Alert } from '@/components/ui/Alert';
import { Icons } from '@/components/ui/Icons';
import { RecordPaymentPanel } from '@/components/application-form/RecordPaymentPanel';

const money = (value?: number | null) => `৳ ${Number(value || 0).toLocaleString('en-IN')}`;

export default function CrRecordPaymentPage({ params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = use(params);
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const [application, setApplication] = useState<Application | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const applicationId = resolvedParams.id;

  const loadApplication = async () => {
    try {
      const app = await api.applications.get(applicationId);
      setApplication(app);
    } catch (err: any) {
      setError(err.message || 'Failed to load application.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!authLoading && (!user || (user.role !== 'cr' && user.role !== 'admin' && user.role !== 'subadmin'))) {
      router.push('/login');
      return;
    }
    if (user) loadApplication();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, authLoading, applicationId, router]);

  const backHref = `/cr/applications/${applicationId}`;
  const reference =
    application?.reference_number || application?.application_number || `APP-${applicationId}`;
  const customerName =
    application?.applicant_info?.full_name_en || application?.customer?.full_name || 'Customer';

  return (
    <DashboardShell
      title="Record Customer Payment"
      subtitle={`${reference} • ${customerName}`}
      actions={
        <Link
          href={backHref}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <Icons.ArrowLeft className="w-4 h-4" />
          <span>Back to application</span>
        </Link>
      }
    >
      <div className="space-y-4">
        {error && <Alert type="error">{error}</Alert>}

        {isLoading ? (
          <Card>
            <div className="py-10 text-center text-xs text-slate-400">Loading application...</div>
          </Card>
        ) : (
          <>
            {application && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <span className="block text-[10px] font-semibold uppercase text-slate-400">Customer</span>
                  <span className="block truncate text-xs font-bold text-slate-900 mt-0.5">{customerName}</span>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <span className="block text-[10px] font-semibold uppercase text-slate-400">Application</span>
                  <span className="block truncate font-mono text-xs font-bold text-slate-900 mt-0.5">{reference}</span>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <span className="block text-[10px] font-semibold uppercase text-slate-400">Total agreed price</span>
                  <span className="block truncate text-xs font-bold text-slate-900 mt-0.5">
                    {money(application.ownership_detail?.total_price)}
                  </span>
                </div>
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <span className="block text-[10px] font-semibold uppercase text-amber-700">Installments</span>
                  <span className="block truncate text-xs font-bold text-amber-950 mt-0.5">
                    {application.payment_detail?.number_of_installments || 0} planned
                  </span>
                </div>
              </div>
            )}

            {application?.status === 'on_hold' || application?.status === 'cancelled' ? (
              <Alert type="warning">New payments cannot be recorded while this application is on hold or cancelled.</Alert>
            ) : application && <RecordPaymentPanel
              applicationId={applicationId}
              backHref={backHref}
              onRecorded={loadApplication}
            />}
          </>
        )}
      </div>
    </DashboardShell>
  );
}
