import { NextRequest, NextResponse } from 'next/server';

// Get backend base URL from env, with smart defaults
function getBackendBaseUrl(): string {
  const envUrl = process.env.NEXT_PUBLIC_API_URL || process.env.BACKEND_API_URL;
  if (envUrl) {
    return envUrl.replace(/\/+$/, '');
  }
  // Production default FastAPI domain
  return 'https://portalapi.sunsetgroupbd.com/api/v1';
}

export async function GET() {
  return NextResponse.json({
    status: 'online',
    service: 'Sunset Group Customer Platform - Lead Ingestion Webhook',
    endpoint: '/api/v1/leads/webhook',
    method: 'POST required for lead ingestion',
    supported_auth: [
      'X-API-Key: sunset_lead_secret_key_2026',
      'Authorization: Bearer sunset_lead_secret_key_2026',
    ],
  });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Key',
    },
  });
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.json().catch(() => null);
    if (!rawBody) {
      return NextResponse.json(
        { success: false, detail: 'Invalid or missing JSON payload' },
        { status: 400 }
      );
    }

    const backendBase = getBackendBaseUrl();
    const targetUrl = `${backendBase}/leads/webhook`;

    // Forward relevant auth headers
    const apiKey =
      req.headers.get('x-api-key') ||
      req.headers.get('X-API-Key') ||
      'sunset_lead_secret_key_2026';
    const authHeader =
      req.headers.get('authorization') || req.headers.get('Authorization');

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-API-Key': apiKey,
    };
    if (authHeader) {
      headers['Authorization'] = authHeader;
    }

    // Forward to FastAPI backend
    const backendResponse = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(rawBody),
    });

    const data = await backendResponse.json().catch(() => null);

    return NextResponse.json(
      data || { success: backendResponse.ok },
      {
        status: backendResponse.status,
        headers: {
          'Access-Control-Allow-Origin': '*',
        },
      }
    );
  } catch (error: any) {
    console.error('Error proxying webhook to backend:', error);
    return NextResponse.json(
      {
        success: false,
        detail: error?.message || 'Failed to forward webhook to backend service',
      },
      { status: 502 }
    );
  }
}
