'use client';

import Link from 'next/link';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { LegacyDraftsScreen } from '@/components/legacy-entry/LegacyDraftsScreen';
import { Button } from '@/components/ui/Button';
import { Icons } from '@/components/ui/Icons';

export default function AdminLegacyDraftsPage() {
  return (
    <DashboardShell
      title="Previous Drafts"
      subtitle="Unfinished previous-application entries saved by admins and CR officers. Continue a draft to open it in the entry form."
      actions={
        <Link href="/admin/legacy-entry">
          <Button variant="primary" size="sm" className="bg-[#008751] hover:bg-[#007043]">
            <Icons.Plus className="w-4 h-4 mr-1.5" />
            New Entry
          </Button>
        </Link>
      }
    >
      <LegacyDraftsScreen audience="admin" />
    </DashboardShell>
  );
}
