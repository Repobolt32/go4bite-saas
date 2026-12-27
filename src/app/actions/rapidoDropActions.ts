'use server';

import { verifyAdminSession } from '@/lib/auth';
import { requireTenant, TenantResolutionError } from '@/lib/tenant';
import { tenantDb } from '@/lib/tenantDb';
import { isValidUUID } from '@/lib/validation';
import {
  getRapidoDropBaseUrl,
  isRapidoDropEligible,
  signRapidoDropToken,
  type RapidoDropOrder,
} from '@/lib/rapidoDropToken';

export interface RapidoDropUrlData {
  url: string;
  expiresAt: string;
}

export interface RapidoDropUrlResult {
  success: boolean;
  data?: RapidoDropUrlData;
  error?: string;
}

export async function createRapidoDropUrl(orderId: string): Promise<RapidoDropUrlResult> {
  const auth = await verifyAdminSession();
  if (!auth.success) {
    return { success: false, error: 'Unauthorized' };
  }

  let tenantId: string;
  try {
    const tenant = await requireTenant();
    tenantId = tenant.id;
  } catch (err) {
    if (err instanceof TenantResolutionError) {
      return { success: false, error: 'Unknown restaurant' };
    }
    throw err;
  }

  if (!auth.session?.tenantId || auth.session.tenantId !== tenantId) {
    return { success: false, error: 'Unauthorized' };
  }

  if (typeof orderId !== 'string' || !isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }

  const { data: orderRaw, error } = await tenantDb(tenantId)
    .select('orders', 'order_status, rider_id, deleted_at')
    .eq('id', orderId)
    .maybeSingle();

  if (error) {
    return { success: false, error: 'Failed to load order' };
  }
  const order = orderRaw as RapidoDropOrder | null;
  if (!order) {
    return { success: false, error: 'Order not found' };
  }
  if (!isRapidoDropEligible(order)) {
    return {
      success: false,
      error: 'Drop link is only available for preparing or ready orders with no rider assigned',
    };
  }

  const baseUrl = getRapidoDropBaseUrl();
  if (!baseUrl) {
    return { success: false, error: 'App URL is not configured' };
  }

  const { token, expiresAt } = await signRapidoDropToken(orderId, tenantId);
  return {
    success: true,
    data: {
      url: `${baseUrl}/drop/${token}`,
      expiresAt,
    },
  };
}
