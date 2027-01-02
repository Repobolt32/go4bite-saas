import pg from 'pg';
import * as dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';

dotenv.config();

const rawUrl = process.env.SUPABASE_DB_URL;
if (!rawUrl) {
  console.error('SUPABASE_DB_URL is missing in .env');
  process.exit(1);
}

// 6543 pooler workaround per supabase/CONNECTION-ISSUE.md: 5432 TLS often hangs
const dbUrl = rawUrl.includes(':5432') ? rawUrl.replace(':5432', ':6543') : rawUrl;
if (dbUrl !== rawUrl) console.log('Note: rewrote SUPABASE_DB_URL port 5432 -> 6543 for pooler TLS workaround');

const client = new pg.Client({
  connectionString: dbUrl,
  ssl: { rejectUnauthorized: false }
});

async function main() {
  await client.connect();
  console.log('Connected to PostgreSQL');

  const files = [
  'supabase/migrations/20260914000000_batch_rpc_guards.sql',
  'supabase/migrations/20260915000000_rider_token_version.sql',
  'supabase/migrations/20260916000000_rider_active_cap.sql',
  'supabase/migrations/20260917000000_wave_g_search_path_pins.sql',
  'supabase/migrations/20260917010000_wave_g_db_integrity.sql',
  'supabase/migrations/20260917020000_wave_g_retention.sql',
  'supabase/migrations/20260917030000_wave_g_payment_offer_unique.sql',
  'supabase/migrations/20260917040000_wave_g_distance_check.sql',
  'supabase/migrations/20260917050000_hunt_integrity_and_concurrency.sql',
  'supabase/migrations/20260918000000_batches_rls.sql',
  'supabase/migrations/20260918000000_license_table.sql',
  'supabase/migrations/20260918000002_fix_role_grants.sql',
  'supabase/migrations/20260918000003_fix_function_grants.sql',
  'supabase/migrations/20260919000000_fix_app_settings_id_cast.sql',
  'supabase/migrations/20260919000001_orders_tracking_security_invoker.sql',
  'supabase/migrations/20260919000003_drop_placed_order_status.sql',
  'supabase/migrations/20260919000004_revoke_anon_broad_grants.sql',
  'supabase/migrations/20260919000005_auto_cancel_stale_orders.sql',
  'supabase/migrations/20260919000006_clear_delivered_at_on_cancel.sql',
  'supabase/migrations/20260919000007_revoke_purge_rpc.sql',
  'supabase/migrations/20260919000008_create_order_total_guard.sql',
  'supabase/migrations/20260919000009_settle_rider_week.sql',
  'supabase/migrations/20260919000010_reject_offline_batch_assign.sql',
  'supabase/migrations/20260920000000_fix_batch_fk_ordering.sql',
  'supabase/migrations/20260920000000_simplified_batch_rule.sql',
  'supabase/migrations/20260920000001_customer_upsert_trigger.sql',
  'supabase/migrations/20260920000001_rider_offer_rejections.sql',
  'supabase/migrations/20260920000002_idempotency_hours_min_order_settlement.sql',
  'supabase/migrations/20260921000000_rapido_booking_flag.sql',
  'supabase/migrations/20260921000001_complete_stuck_orders.sql',
  'supabase/migrations/20260922000000_schedule_complete_stuck_orders.sql',
  'supabase/migrations/20260922000001_rapido_hardening.sql',
  'supabase/migrations/20260922000002_fix_batch_rpc_order.sql',
  'supabase/migrations/20260923000000_batch_delay_gate.sql',
  'supabase/migrations/20260923000001_drop_stale_join_batch_overloads.sql',
  'supabase/migrations/20260926000000_lock_client_privileges.sql',
  'supabase/migrations/20260929000000_rapido_sweep_scoping.sql',
  'supabase/migrations/20260930000000_orders_restaurant_id.sql',
  'supabase/migrations/20261002000000_unify_delivery_toggle.sql',
  'supabase/migrations/20261002010000_restaurant_id_unique_arbiter.sql',
  'supabase/migrations/20261004000000_owner_credentials.sql',
  'supabase/migrations/20261004010000_restaurant_payment_settings.sql',
  'supabase/migrations/20261004020000_restaurant_profile.sql',
  'supabase/migrations/20261009000000_restaurant_profile_tax_enabled.sql',
  'supabase/migrations/20261012000000_rider_locations_rider_created_index.sql',
  'supabase/migrations/20261012010000_add_rider_location_updated_at.sql',
  'supabase/migrations/20261012020000_rider_location_updated_at_db_clock.sql',
  'supabase/migrations/20261014000000_push_subscriptions.sql',
  'supabase/migrations/20261015000000_cod_revenue_on_deliver.sql',
  'supabase/migrations/20261015120000_tracking_pipeline.sql',
  'supabase/migrations/20261017000000_restaurant_profile_billing_settings.sql',
  'supabase/migrations/20261018000000_lifecycle_pickup_otp.sql',
  'supabase/migrations/20261018000100_lifecycle_cancellation.sql',
  'supabase/migrations/20261018000200_lifecycle_order_returns.sql',
  'supabase/migrations/20261018000300_create_dish_ratings.sql',
  'supabase/migrations/20261018000400_add_rating_threshold.sql',
  'supabase/migrations/20261019000000_harden_dish_ratings.sql',
  'supabase/migrations/20261020000000_webhook_event_ledger.sql',
  'supabase/migrations/20261021000000_delivery_proof.sql',
  'supabase/migrations/20261022000000_pickup_otp_hashing.sql',
  'supabase/migrations/20261023000000_lock_rider_locations_anon.sql',
  'supabase/migrations/20261023000001_default_privileges_deny.sql',
  'supabase/migrations/20261023000002_admin_session_epoch.sql',
  'supabase/migrations/20261023000003_cron_heartbeats.sql',
  'supabase/migrations/20261026000000_order_refunded_amount.sql',
  'supabase/migrations/20261026100000_return_handback_otp.sql',
  'supabase/migrations/20261027000000_orders_tax_amount.sql',
  'supabase/migrations/20261028000000_delivery_proof_backfill.sql',
  'supabase/migrations/20261030000000_rider_payout_slabs.sql',
  'supabase/migrations/20261030000001_deliver_order_credits_earning.sql',
  'supabase/migrations/20261031000000_delivery_fee_settings.sql',
  'supabase/migrations/20261031000001_owner_delivery_override.sql',
  'supabase/migrations/20261101000001_webhook_event_status_lifecycle.sql',
  'supabase/migrations/20261111000000_tenant_registry.sql',
  'supabase/migrations/20261111000001_restaurant_settings_v2.sql',
  'supabase/migrations/20261111000002_catalog_tenancy.sql',
  'supabase/migrations/20261111000003_return_penalty_evidence.sql',
  'supabase/migrations/20261111000004_order_pickup_codes.sql',
  'supabase/migrations/20261111000005_rider_entered_pickup_otp.sql',
  'supabase/migrations/20261111000006_restaurant_settings_cancellation_fee.sql',
  'supabase/migrations/20261111000100_auto_cancel_refund_amount.sql',
  'supabase/migrations/20261112000000_rapido_cod_settlement.sql',
  'supabase/migrations/20261112000100_drop_awaiting_pickup_otp_status.sql',
  'supabase/migrations/20261122000000_raise_auto_reject_default.sql',
  'supabase/migrations/20261122000001_webhook_event_processed_note.sql',
  'supabase/migrations/20261122000002_create_order_items_snapshot_guard.sql',
  'supabase/migrations/20261127000001_delivery_handover_proof.sql',
  'supabase/migrations/20261127000002_auth_hardening.sql',
  'supabase/migrations/20261127000003_whatsapp_outbox.sql',
  'supabase/migrations/20261128000001_tenant_batch_and_item_guards.sql',
  'supabase/migrations/20261210000000_order_graph_tenancy.sql',
  'supabase/migrations/20261210000001_orders_paid_at.sql',
  'supabase/migrations/20261210000002_cancellation_policy.sql',
  'supabase/migrations/20261211000000_unable_to_fulfil_audit.sql',
  'supabase/migrations/20261211000001_auto_cancel_bell_anchor.sql',
  'supabase/migrations/20261211000002_auto_cancel_preserve_refund_state.sql',
  'supabase/migrations/20261211000003_rider_membership_join_codes.sql',
  'supabase/migrations/20261211000004_delivery_rate_per_km.sql',
  'supabase/migrations/20261211000005_tenant_pickup_dispatch.sql',
  'supabase/migrations/20261211000006_tenant_delivery_pay_once.sql',
  'supabase/migrations/20261212000000_tenant_settlement.sql',
  'supabase/migrations/20261212000001_batch_tenant_membership.sql',
  'supabase/migrations/20261212000002_rider_location_rejection_tenant.sql',
  'supabase/migrations/20261213000000_customer_unreachable.sql',
  'supabase/migrations/20261213000001_tenant_recovery_otps.sql',
  'supabase/migrations/20261213000002_accounts_memberships.sql',
  'supabase/migrations/20261213000003_m7_rpc_tenantization.sql',
  'supabase/migrations/20261213000004_webhook_ledger_tenant.sql',
  'supabase/migrations/20261213000005_gst_invoice_serial.sql',
  'supabase/migrations/20261227000000_deliver_order_after_cancelled_stop1.sql',
  'supabase/migrations/20261227000001_tenant_rider_base_pay.sql',
  'supabase/migrations/20261227000002_settlement_breakdown_snapshots.sql',
  'supabase/migrations/20261227000003_return_pay_and_peak_pay.sql',
  'supabase/migrations/20270101000001_daily_order_friendly_id.sql',
  'supabase/migrations/20270101000010_automatic_batch_acceptance.sql',
  'supabase/migrations/20270101000100_batch_pickup_issue_column.sql',
  'supabase/migrations/20270101000110_legacy_invalid_batch_normalization.sql',
  'supabase/migrations/20270101000120_per_parcel_pickup_dispatch.sql',
  'supabase/migrations/20270101000130_pickup_issue_and_separation.sql',
  'supabase/migrations/20270101000140_batch_safe_cancellation.sql',
  'supabase/migrations/20270101000200_batching_switch_settings.sql',
  'supabase/migrations/20270101000201_batching_switch_acceptance.sql',
  'supabase/migrations/20270101000202_batching_switch_cap.sql',  'supabase/migrations/20270101000700_penalty_carry_forward.sql',
  'supabase/migrations/20270101001100_customer_unavailable_arrival_attempts_wait.sql',
  'supabase/migrations/20270101001101_deliver_order_db_location_proof.sql',
  'supabase/migrations/20270101001102_unreachable_report_seven_minute_wait.sql',
  'supabase/migrations/20270101001200_customer_unavailable_evidence.sql',
  'supabase/migrations/20270101001400_visiting_card_address.sql',
  'supabase/migrations/20270101001800_dish_ratings_tenancy.sql',
];

  // Drop old settle_rider_week if return type differed
  await client.query(`DROP FUNCTION IF EXISTS public.settle_rider_week(uuid,date,date,integer,numeric,numeric,numeric,text);`);

  for (const relPath of files) {
    const fullPath = path.resolve(process.cwd(), relPath);
    console.log(`Executing ${relPath}...`);
    const sql = fs.readFileSync(fullPath, 'utf8');
    await client.query(sql);
    console.log(`Successfully executed ${relPath}`);
  }

  // Gap 3 cleanup: drop old 11-arg batch overloads if they linger (pre-simplified rule)
  await client.query(`DROP FUNCTION IF EXISTS public.join_batch(uuid,uuid,uuid,uuid,text,jsonb,numeric,numeric,numeric,numeric,text)`);
  await client.query(`DROP FUNCTION IF EXISTS public.join_batch_held_pair(uuid,uuid,uuid,uuid,text,jsonb,numeric,numeric,numeric,numeric,text)`);
  console.log('Old batch overloads dropped (if existed).');

  await client.end();
  console.log('Done!');
}

main().catch(err => {
  console.error('Migration error:', err);
  process.exit(1);
});
