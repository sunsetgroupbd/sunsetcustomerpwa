'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { Card } from '@/components/ui/Card';
import { Icons } from '@/components/ui/Icons';
import { LegacyEntryDrafts } from './LegacyEntryDrafts';

interface Props {
  audience: 'admin' | 'cr';
}

/** Standalone "Saved Drafts" page for manual previous-application entries. */
export function LegacyDraftsScreen({ audience }: Props) {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();
  // Admin side is full-admin only, matching the Legacy Entry page; CR side is CR only.
  const isAllowed = audience === 'admin' ? user?.role === 'admin' : user?.role === 'cr';

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.push('/login');
      return;
    }
    if (!isAllowed) {
      router.push(user.role === 'cr' ? '/cr/dashboard' : '/admin/dashboard');
    }
  }, [authLoading, user, isAllowed, router]);

  if (authLoading || !isAllowed) {
    return (
      <Card>
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <Icons.Spinner className="w-4 h-4 animate-spin" />
          Loading saved drafts…
        </div>
      </Card>
    );
  }

  return <LegacyEntryDrafts basePath={audience === 'admin' ? '/admin/legacy-entry' : '/cr/legacy-entry'} />;
}
