'use client';

import Link from 'next/link';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { LegacyEntryScreen } from '@/components/legacy-entry/LegacyEntryScreen';
import { Button } from '@/components/ui/Button';
import { Icons } from '@/components/ui/Icons';

export default function CrLegacyEntryPage() {
  return (
    <DashboardShell
      title="Enter Previous Application"
      subtitle="Use this only for previous records that cannot be imported from the Excel/CSV file. Ask an administrator if access is switched off."
      actions={
        <Link href="/cr/legacy-entry/drafts">
          <Button variant="outline" size="sm">
            <Icons.Edit className="w-4 h-4 mr-1.5" />
            Saved Drafts
          </Button>
        </Link>
      }
    >
      <LegacyEntryScreen audience="cr" />
    </DashboardShell>
  );
}
