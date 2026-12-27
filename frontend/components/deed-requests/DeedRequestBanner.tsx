'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Icons } from '@/components/ui/Icons';

/** One-line reminder on the CR dashboard while deed requests are waiting. */
export function DeedRequestBanner() {
  const [open, setOpen] = useState<{ fresh: number; total: number } | null>(null);

  useEffect(() => {
    let stale = false;
    api.deedRequests
      .list({ status: 'open' })
      .then((data) => {
        if (!stale) setOpen({ fresh: data.counts.pending, total: data.counts.pending + data.counts.in_progress });
      })
      .catch(() => {
        // The banner is only a shortcut; the Deed Requests page shows any error.
      });
    return () => {
      stale = true;
    };
  }, []);

  if (!open || open.total === 0) return null;
  return (
    <Link
      href="/cr/deed-requests"
      className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800 hover:bg-amber-100 transition"
    >
      <span className="flex items-center gap-2">
        <Icons.FileText className="w-4 h-4 shrink-0" />
        <span>
          <span className="font-bold">{open.total}</span> deed request{open.total === 1 ? '' : 's'} open
          {open.fresh > 0 && <> · {open.fresh} new from sales</>}
        </span>
      </span>
      <span className="text-xs font-semibold whitespace-nowrap">View →</span>
    </Link>
  );
}
