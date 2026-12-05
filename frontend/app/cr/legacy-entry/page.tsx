'use client';

import { DashboardShell } from '@/components/layout/DashboardShell';
import { LegacyEntryScreen } from '@/components/legacy-entry/LegacyEntryScreen';

export default function CrLegacyEntryPage() {
  return (
    <DashboardShell
      title="Enter Previous Application"
      subtitle="Use this only for legacy records that cannot be imported from the Excel/CSV file. Ask an administrator if access is switched off."
    >
      <LegacyEntryScreen audience="cr" />
    </DashboardShell>
  );
}
