import { NextRequest, NextResponse } from 'next/server';
import { getRequestBaseUrl, verifyTrackingToken } from '@/lib/trackingToken';
import { resolveTenantBySlug, TENANT_HEADER } from '@/lib/tenant';
import { normalizeTenantSlug } from '@/lib/tenantSlug';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

function gone(): NextResponse {
  return new NextResponse('Gone', {
    status: 410,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ token: string }> | { token: string } }
) {
  const { token } = await Promise.resolve(context.params);
  if (!token) {
    return gone();
  }

  const result = await verifyTrackingToken(token);
  if (!result.valid) {
    return gone();
  }

  const slug = normalizeTenantSlug(req.headers.get(TENANT_HEADER));
  const baseUrl = getRequestBaseUrl(req.headers) ?? req.url;

  if (slug) {
    const tenant = await resolveTenantBySlug(slug);
    if (!tenant || tenant.status !== 'active') {
      return gone();
    }
    if (result.restaurantId && result.restaurantId !== tenant.id) {
      return gone();
    }

    const { data: order, error: orderErr } = await supabaseAdmin
      .from('orders')
      .select('id, restaurant_id')
      .eq('id', result.orderId)
      .maybeSingle();

    if (orderErr || !order || order.restaurant_id !== tenant.id) {
      return gone();
    }

    const redirectUrl = new URL(
      `/${encodeURIComponent(tenant.slug)}/track/order/${encodeURIComponent(result.orderId)}?t=${encodeURIComponent(token)}`,
      baseUrl
    );
    return NextResponse.redirect(redirectUrl, {
      status: 307,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  if (result.restaurantId) {
    const { data: order, error: orderErr } = await supabaseAdmin
      .from('orders')
      .select('id, restaurant_id')
      .eq('id', result.orderId)
      .maybeSingle();

    if (orderErr || !order || order.restaurant_id !== result.restaurantId) {
      return gone();
    }

    const { data: restaurant } = await supabaseAdmin
      .from('restaurants')
      .select('slug, status')
      .eq('id', result.restaurantId)
      .maybeSingle();

    const resolvedSlug = normalizeTenantSlug(restaurant?.slug);
    if (!restaurant || restaurant.status !== 'active' || !resolvedSlug) {
      return gone();
    }

    const redirectUrl = new URL(
      `/${encodeURIComponent(resolvedSlug)}/track/order/${encodeURIComponent(result.orderId)}?t=${encodeURIComponent(token)}`,
      baseUrl
    );
    return NextResponse.redirect(redirectUrl, {
      status: 307,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  const redirectUrl = new URL(
    `/track/order/${encodeURIComponent(result.orderId)}?t=${encodeURIComponent(token)}`,
    baseUrl
  );

  return NextResponse.redirect(redirectUrl, {
    status: 307,
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}
