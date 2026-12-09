'use client';

import Link from 'next/link';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { LegacyDraftsScreen } from '@/components/legacy-entry/LegacyDraftsScreen';
import { Button } from '@/components/ui/Button';
import { Icons } from '@/components/ui/Icons';

export default function CrLegacyDraftsPage() {
  return (
    <DashboardShell
      title="Saved Drafts"
      subtitle="Previous-application entries you saved to finish later. Continue a draft to open it in the entry form."
      actions={
        <Link href="/cr/legacy-entry">
          <Button variant="primary" size="sm" className="bg-[#008751] hover:bg-[#007043]">
            <Icons.Plus className="w-4 h-4 mr-1.5" />
            New Entry
          </Button>
        </Link>
      }
    >
      <LegacyDraftsScreen audience="cr" />
    </DashboardShell>
  );
}
