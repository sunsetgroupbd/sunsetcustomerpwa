'use client';

import React from 'react';
import { Icons } from '@/components/ui/Icons';

/**
 * True when a file is a PDF. Checks the MIME type, the file name, and the URL
 * path without its query string (S3 signed links end in "?X-Amz-...").
 */
export const isPdfFile = (url?: string | null, fileName?: string | null, mimeType?: string | null) => {
  if (mimeType) return mimeType.toLowerCase().includes('pdf');
  if (fileName && /\.pdf$/i.test(fileName)) return true;
  if (!url) return false;
  const path = url.split(/[?#]/)[0];
  return /\.pdf$/i.test(path);
};

interface PdfPreviewProps {
  url: string;
  fileName?: string;
  /** Tailwind height class for the desktop viewer. */
  heightClass?: string;
}

/**
 * Desktop: the PDF is shown right on the page.
 * Mobile: phone browsers render embedded PDFs badly (blank or first page only),
 * so a clear "Open PDF" button opens it in the phone's own viewer instead.
 */
export function PdfPreview({ url, fileName, heightClass = 'h-[65vh]' }: PdfPreviewProps) {
  return (
    <div className="w-full">
      <iframe
        src={url}
        title={fileName || 'PDF document'}
        className={`hidden md:block w-full ${heightClass} rounded-lg border-0 bg-white`}
      />
      <div className="md:hidden py-8 text-center">
        <Icons.FileText className="mx-auto mb-3 h-14 w-14 text-rose-500" />
        {fileName && <p className="mb-1 break-all px-2 text-sm font-bold text-slate-800">{fileName}</p>}
        <p className="mb-4 text-xs text-slate-500">Tap below to view this PDF on your phone.</p>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#006B3E] px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-[#005230]"
        >
          <Icons.ExternalLink className="h-4 w-4" />
          <span>Open PDF</span>
        </a>
      </div>
    </div>
  );
}
