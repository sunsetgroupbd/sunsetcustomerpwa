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
import { Phase2Panel } from '@/components/application-form/Phase2Panel';

export default function CrPhase2Page({ params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = use(params);
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const [application, setApplication] = useState<Application | null>(null);
  const [documents, setDocuments] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const applicationId = resolvedParams.id;

  const loadApplication = async () => {
    try {
      const [app, docsRes] = await Promise.all([
        api.applications.get(applicationId),
        api.applications.getDocuments(applicationId).catch(() => []),
      ]);
      setApplication(app);
      setDocuments(Array.isArray(docsRes) ? docsRes : (docsRes as any)?.data || []);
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
      title="Phase 2 Information"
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
        ) : application ? (
          <>
            <div className="rounded-xl border border-sky-200 bg-sky-50 p-3.5 text-[11px] text-sky-900">
              <div className="flex items-start gap-2">
                <Icons.AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
                <p>
                  Complete the deed of agreement details here. Saving keeps a draft; submitting sends Phase 2 to
                  Admin for review. Approved Phase 2 details become read-only.
                </p>
              </div>
            </div>

            <Phase2Panel
              application={application}
              userRole={user?.role}
              onRefresh={loadApplication}
              documents={documents}
              startInEditMode
            />
          </>
        ) : null}
      </div>
    </DashboardShell>
  );
}
