import { type NextRequest, NextResponse } from 'next/server';
import { isLocalHost } from '@/lib/local-request';

export function proxy(request: NextRequest) {
  if (isLocalHost(request.headers.get('host'))) return NextResponse.next();
  return new NextResponse('Host não permitido.', { status: 403 });
}
