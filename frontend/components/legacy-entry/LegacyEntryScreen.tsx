'use client';

import React, { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';
import { LegacyEntryAccess } from '@/lib/types';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Icons } from '@/components/ui/Icons';
import { LegacyEntryForm } from './LegacyEntryForm';
import { LegacyEntryDrafts } from './LegacyEntryDrafts';

interface Props {
  audience: 'admin' | 'cr';
}

export function LegacyEntryScreen({ audience }: Props) {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();
  const [access, setAccess] = useState<LegacyEntryAccess | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const isFullAdmin = user?.role === 'admin';
  const isAllowedRole = user?.role === 'admin' || user?.role === 'cr';

  const loadAccess = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const data = await api.legacyEntry.getAccess();
      setAccess(data);
    } catch (error: any) {
      setLoadError(error?.message || 'Could not check legacy entry access.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.push('/login');
      return;
    }
    if (!isAllowedRole) {
      // Subadmins and other roles never get manual legacy-entry access.
      router.push('/admin/dashboard');
      return;
    }
    void loadAccess();
  }, [authLoading, user, isAllowedRole, router, loadAccess]);

  const toggleSetting = async (key: 'cr_enabled') => {
    if (!access || savingKey) return;
    setSavingKey(key);
    setNotice(null);
    setLoadError(null);
    try {
      const updated = await api.legacyEntry.updateAdminSettings({ [key]: !access[key] });
      setAccess((current) => (current ? { ...current, ...updated } : current));
      setNotice('CR access updated.');
    } catch (error: any) {
      setLoadError(error?.message || 'Could not update access.');
    } finally {
      setSavingKey(null);
    }
  };

  if (authLoading || isLoading) {
    return (
      <Card>
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <Icons.Spinner className="w-4 h-4 animate-spin" />
          Checking manual entry access…
        </div>
      </Card>
    );
  }

  if (loadError) {
    return (
      <div className="space-y-3">
        <Alert type="error">{loadError}</Alert>
        <Button variant="outline" size="sm" onClick={() => void loadAccess()}>
          <Icons.Refresh className="w-4 h-4 mr-1" />
          Retry
        </Button>
      </div>
    );
  }

  if (!access?.can_access) {
    return (
      <Card>
        <div className="flex flex-col sm:flex-row sm:items-start gap-3">
          <div className="p-2.5 rounded-full bg-amber-50 text-amber-700 shrink-0">
            <Icons.Lock className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-900">Manual entry is turned off</h3>
            <p className="text-sm text-slate-600 mt-1 max-w-2xl">
              An administrator has disabled manual entry for previous applications for your role.
              Bulk import and existing applications are unaffected.
            </p>
            <Link href={audience === 'admin' ? '/admin/dashboard' : '/cr/dashboard'} className="inline-block mt-4">
              <Button variant="outline" size="sm">
                <Icons.ArrowLeft className="w-4 h-4 mr-1" />
                Back to dashboard
              </Button>
            </Link>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {notice && <Alert type="success">{notice}</Alert>}

      {audience === 'admin' && isFullAdmin && (
        <Card
          title="Migration Access"
          subtitle="Control who can manually enter previous applications. Admins always keep access."
        >
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-3 rounded-lg border border-slate-200 bg-slate-50/60">
              <div>
                <p className="text-sm font-semibold text-slate-900">CR officers</p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Allow CR officers to add previous applications from their dashboard. Turn this off when migration is complete.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={access.cr_enabled}
                disabled={savingKey !== null}
                onClick={() => void toggleSetting('cr_enabled')}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${
                  access.cr_enabled ? 'bg-[#008751]' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                    access.cr_enabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <p className="text-xs text-slate-500">
              Admin access cannot be switched off, so corrections remain possible after migration closes.
              Subadmins never get manual entry access.
            </p>
          </div>
        </Card>
      )}

      <LegacyEntryDrafts
        basePath={audience === 'admin' ? '/admin/legacy-entry' : '/cr/legacy-entry'}
      />

      <Suspense
        fallback={
          <Card>
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <Icons.Spinner className="w-4 h-4 animate-spin" />
              Loading the entry form…
            </div>
          </Card>
        }
      >
        <LegacyEntryForm />
      </Suspense>
    </div>
  );
}
