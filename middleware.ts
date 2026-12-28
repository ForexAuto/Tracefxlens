import { createServerClient } from '@supabase/ssr';
import { NextRequest, NextResponse } from 'next/server';

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const isLogin = pathname === '/login';
  const isOffline = pathname === '/offline';
  const isApi = pathname.startsWith('/api/');

  // Telegram cannot carry the owner's Supabase session cookie. Exempt only
  // this exact webhook route; the handler independently validates Telegram's
  // secret-token header and the single permitted sender ID.
  if (pathname === '/api/telegram/jarvas') {
    return NextResponse.next();
  }

  // Allow the scheduled economic-release sync through middleware only when
  // its private server-to-server secret is valid. The route validates it again.
  if (pathname === '/api/news/sync') {
    const expected = process.env.TRACEFX_NEWS_SYNC_SECRET;
    const provided = request.headers.get('x-tracefx-sync-secret');
    if (expected && provided && provided === expected) return NextResponse.next();
    return NextResponse.json(
      { error: 'Authentication required.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (isOffline) return NextResponse.next();

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY;
  const ownerId = process.env.TRACEFX_OWNER_ID;

  if (!supabaseUrl || !publishableKey || !ownerId) {
    if (isApi) {
      return NextResponse.json(
        { error: 'Authentication is not configured for this deployment.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    if (isLogin) {
      const response = NextResponse.next();
      response.headers.set('Cache-Control', 'private, no-store, max-age=0');
      return response;
    }
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.searchParams.set('error', 'configuration');
    return NextResponse.redirect(url);
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(supabaseUrl, publishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        );
        Object.entries(headers || {}).forEach(([name, value]) =>
          response.headers.set(name, value)
        );
      },
    },
  });

  // getClaims validates the JWT signature; do not authorize from getSession().
  const { data, error } = await supabase.auth.getClaims();
  const subject = !error && typeof data?.claims?.sub === 'string'
    ? data.claims.sub
    : null;
  const isOwner = Boolean(subject && subject === ownerId);

  if (isLogin) {
    if (isOwner) {
      const url = request.nextUrl.clone();
      url.pathname = '/';
      url.search = '';
      const redirect = NextResponse.redirect(url);
      response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
      return redirect;
    }
    response.headers.set('Cache-Control', 'private, no-store, max-age=0');
    if (subject && !isOwner && request.nextUrl.searchParams.get('error') !== 'not-authorized') {
      const url = request.nextUrl.clone();
      url.searchParams.set('error', 'not-authorized');
      const redirect = NextResponse.redirect(url);
      response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
      return redirect;
    }
    return response;
  }

  if (!isOwner) {
    if (isApi) {
      return NextResponse.json(
        { error: subject ? 'This account is not authorized.' : 'Authentication required.' },
        {
          status: subject ? 403 : 401,
          headers: { 'Cache-Control': 'private, no-store, max-age=0' },
        }
      );
    }
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = '';
    url.searchParams.set('next', pathname);
    if (subject) url.searchParams.set('error', 'not-authorized');
    return NextResponse.redirect(url);
  }

  response.headers.set('Cache-Control', 'private, no-store, max-age=0');
  response.headers.set('Vary', 'Cookie');
  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|sw.js|manifest.webmanifest|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|woff2?)$).*)',
  ],
};
