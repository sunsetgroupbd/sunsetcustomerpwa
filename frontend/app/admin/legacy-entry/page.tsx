'use client';

import Link from 'next/link';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { LegacyEntryScreen } from '@/components/legacy-entry/LegacyEntryScreen';
import { Button } from '@/components/ui/Button';
import { Icons } from '@/components/ui/Icons';

export default function AdminLegacyEntryPage() {
  return (
    <DashboardShell
      title="Previous Application Entry"
      subtitle="Enter previous records that cannot be imported cleanly from the Excel/CSV file. The same schedule, payment and Phase 2 rules apply."
      actions={
        <>
          <Link href="/admin/legacy-entry/drafts">
            <Button variant="outline" size="sm">
              <Icons.Edit className="w-4 h-4 mr-1.5" />
              Saved Drafts
            </Button>
          </Link>
          <Link href="/admin/dashboard?tab=applications">
            <Button variant="outline" size="sm">
              <Icons.FileSpreadsheet className="w-4 h-4 mr-1.5" />
              Bulk Import
            </Button>
          </Link>
        </>
      }
    >
      <LegacyEntryScreen audience="admin" />
    </DashboardShell>
  );
}
