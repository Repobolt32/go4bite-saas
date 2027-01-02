
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "accounts": {
                  Row: {
                    "created_at": string,"email": string,"id": string,"password_hash": string,"status": string,"token_version": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"email": string,"id"?: string,"password_hash": string,"status"?: string,"token_version"?: number,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"email"?: string,"id"?: string,"password_hash"?: string,"status"?: string,"token_version"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"addon_groups": {
                  Row: {
                    "created_at": string,"id": string,"max_selections": number | null,"min_selections": number,"name": string,"petpooja_id": string | null,"restaurant_id": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"max_selections"?: number | null,"min_selections": number,"name": string,"petpooja_id"?: string | null,"restaurant_id"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"max_selections"?: number | null,"min_selections"?: number,"name"?: string,"petpooja_id"?: string | null,"restaurant_id"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "addon_groups_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"addon_items": {
                  Row: {
                    "addon_group_id": string | null,"created_at": string | null,"id": string,"is_available": boolean,"name": string,"petpooja_id": string | null,"price": number,"restaurant_id": string | null,"updated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "addon_group_id"?: string | null,"created_at"?: string | null,"id"?: string,"is_available"?: boolean,"name": string,"petpooja_id"?: string | null,"price"?: number,"restaurant_id"?: string | null,"updated_at"?: string | null
                  }
                  Update: {
                    "addon_group_id"?: string | null,"created_at"?: string | null,"id"?: string,"is_available"?: boolean,"name"?: string,"petpooja_id"?: string | null,"price"?: number,"restaurant_id"?: string | null,"updated_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "addon_items_addon_group_id_fkey"
      columns: ["addon_group_id"]
isOneToOne: false
      referencedRelation: "addon_groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "addon_items_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"admin_session_state": {
                  Row: {
                    "id": string,"token_version": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id": string,"token_version"?: number,"updated_at"?: string
                  }
                  Update: {
                    "id"?: string,"token_version"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"app_settings": {
                  Row: {
                    "delivery_enabled": boolean | null,"delivery_fee_after_5_base": number,"delivery_fee_after_5_per_km": number,"delivery_fee_upto_2_km": number,"delivery_fee_upto_3_km": number,"delivery_fee_upto_5_km": number,"id": string,"max_delivery_radius": number | null,"rating_display_threshold": number,"resto_lat": number | null,"resto_lng": number | null,"rider_pay_per_km": number,"rider_pay_up_to_2_km": number,"rider_pay_up_to_3_5_km": number,"updated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "delivery_enabled"?: boolean | null,"delivery_fee_after_5_base"?: number,"delivery_fee_after_5_per_km"?: number,"delivery_fee_upto_2_km"?: number,"delivery_fee_upto_3_km"?: number,"delivery_fee_upto_5_km"?: number,"id": string,"max_delivery_radius"?: number | null,"rating_display_threshold"?: number,"resto_lat"?: number | null,"resto_lng"?: number | null,"rider_pay_per_km"?: number,"rider_pay_up_to_2_km"?: number,"rider_pay_up_to_3_5_km"?: number,"updated_at"?: string | null
                  }
                  Update: {
                    "delivery_enabled"?: boolean | null,"delivery_fee_after_5_base"?: number,"delivery_fee_after_5_per_km"?: number,"delivery_fee_upto_2_km"?: number,"delivery_fee_upto_3_km"?: number,"delivery_fee_upto_5_km"?: number,"id"?: string,"max_delivery_radius"?: number | null,"rating_display_threshold"?: number,"resto_lat"?: number | null,"resto_lng"?: number | null,"rider_pay_per_km"?: number,"rider_pay_up_to_2_km"?: number,"rider_pay_up_to_3_5_km"?: number,"updated_at"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"attributes": {
                  Row: {
                    "color": string,"created_at": string | null,"id": string,"name": string,"restaurant_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "color": string,"created_at"?: string | null,"id"?: string,"name": string,"restaurant_id"?: string | null
                  }
                  Update: {
                    "color"?: string,"created_at"?: string | null,"id"?: string,"name"?: string,"restaurant_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "attributes_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"auth_throttle": {
                  Row: {
                    "failures": number,"key": string,"locked_until": string | null,"updated_at": string,"window_started_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "failures"?: number,"key": string,"locked_until"?: string | null,"updated_at"?: string,"window_started_at"?: string
                  }
                  Update: {
                    "failures"?: number,"key"?: string,"locked_until"?: string | null,"updated_at"?: string,"window_started_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"batches": {
                  Row: {
                    "completed_at": string | null,"created_at": string | null,"created_by": string | null,"id": string,"order_ids": (string)[],"restaurant_id": string | null,"rider_id": string | null,"rider_phone": string | null,"solo_eta_snapshot": Json | null,"started_at": string | null,"status": string | null,"stop_order": NonNullable<Json>,"tracking_url": string | null,"trip_dead_miles": number | null,"trip_distance_km": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "completed_at"?: string | null,"created_at"?: string | null,"created_by"?: string | null,"id"?: string,"order_ids"?: (string)[],"restaurant_id"?: string | null,"rider_id"?: string | null,"rider_phone"?: string | null,"solo_eta_snapshot"?: Json | null,"started_at"?: string | null,"status"?: string | null,"stop_order"?: NonNullable<Json>,"tracking_url"?: string | null,"trip_dead_miles"?: number | null,"trip_distance_km"?: number | null
                  }
                  Update: {
                    "completed_at"?: string | null,"created_at"?: string | null,"created_by"?: string | null,"id"?: string,"order_ids"?: (string)[],"restaurant_id"?: string | null,"rider_id"?: string | null,"rider_phone"?: string | null,"solo_eta_snapshot"?: Json | null,"started_at"?: string | null,"status"?: string | null,"stop_order"?: NonNullable<Json>,"tracking_url"?: string | null,"trip_dead_miles"?: number | null,"trip_distance_km"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "batches_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "batches_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "batches_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"categories": {
                  Row: {
                    "created_at": string | null,"display_order": number | null,"id": string,"is_active": boolean | null,"name": string,"restaurant_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string | null,"display_order"?: number | null,"id"?: string,"is_active"?: boolean | null,"name": string,"restaurant_id"?: string | null
                  }
                  Update: {
                    "created_at"?: string | null,"display_order"?: number | null,"id"?: string,"is_active"?: boolean | null,"name"?: string,"restaurant_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "categories_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"cron_heartbeats": {
                  Row: {
                    "last_detail": string | null,"last_run_at": string,"last_status": string,"name": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "last_detail"?: string | null,"last_run_at"?: string,"last_status": string,"name": string,"updated_at"?: string
                  }
                  Update: {
                    "last_detail"?: string | null,"last_run_at"?: string,"last_status"?: string,"name"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"customers": {
                  Row: {
                    "address": string | null,"created_at": string | null,"id": string,"name": string | null,"phone": string,"prepaid_only": boolean,"prepaid_only_at": string | null,"prepaid_only_order_id": string | null,"prepaid_only_reset_at": string | null,"prepaid_only_reset_by": string | null,"restaurant_id": string | null,"total_orders": number | null,"updated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: string | null,"created_at"?: string | null,"id"?: string,"name"?: string | null,"phone": string,"prepaid_only"?: boolean,"prepaid_only_at"?: string | null,"prepaid_only_order_id"?: string | null,"prepaid_only_reset_at"?: string | null,"prepaid_only_reset_by"?: string | null,"restaurant_id"?: string | null,"total_orders"?: number | null,"updated_at"?: string | null
                  }
                  Update: {
                    "address"?: string | null,"created_at"?: string | null,"id"?: string,"name"?: string | null,"phone"?: string,"prepaid_only"?: boolean,"prepaid_only_at"?: string | null,"prepaid_only_order_id"?: string | null,"prepaid_only_reset_at"?: string | null,"prepaid_only_reset_by"?: string | null,"restaurant_id"?: string | null,"total_orders"?: number | null,"updated_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "customers_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"delivery_assignments": {
                  Row: {
                    "assigned_at": string,"delivered_at": string | null,"id": string,"order_id": string | null,"picked_at": string | null,"rider_id": string | null,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "assigned_at"?: string,"delivered_at"?: string | null,"id"?: string,"order_id"?: string | null,"picked_at"?: string | null,"rider_id"?: string | null,"status"?: string
                  }
                  Update: {
                    "assigned_at"?: string,"delivered_at"?: string | null,"id"?: string,"order_id"?: string | null,"picked_at"?: string | null,"rider_id"?: string | null,"status"?: string
                  }
                  Relationships: [
                    
                  ]
                },"dish_ratings": {
                  Row: {
                    "comment": string | null,"created_at": string,"id": string,"menu_item_id": string | null,"order_id": string,"rating": number,"restaurant_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "comment"?: string | null,"created_at"?: string,"id"?: string,"menu_item_id"?: string | null,"order_id": string,"rating": number,"restaurant_id"?: string | null
                  }
                  Update: {
                    "comment"?: string | null,"created_at"?: string,"id"?: string,"menu_item_id"?: string | null,"order_id"?: string,"rating"?: number,"restaurant_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "dish_ratings_menu_item_id_fkey"
      columns: ["menu_item_id"]
isOneToOne: false
      referencedRelation: "menu_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "dish_ratings_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "dish_ratings_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders_broadcast"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "dish_ratings_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders_tracking"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "dish_ratings_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"invoice_fy_counters": {
                  Row: {
                    "invoice_fy": string,"last_serial": number,"restaurant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "invoice_fy": string,"last_serial"?: number,"restaurant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "invoice_fy"?: string,"last_serial"?: number,"restaurant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "invoice_fy_counters_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"items": {
                  Row: {
                    "category_id": string | null,"created_at": string | null,"description": string | null,"id": string,"image_url": string | null,"is_available": boolean | null,"name": string,"petpooja_id": string | null,"price": number,"restaurant_id": string | null,"sort_order": number,"updated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "category_id"?: string | null,"created_at"?: string | null,"description"?: string | null,"id"?: string,"image_url"?: string | null,"is_available"?: boolean | null,"name": string,"petpooja_id"?: string | null,"price": number,"restaurant_id"?: string | null,"sort_order"?: number,"updated_at"?: string | null
                  }
                  Update: {
                    "category_id"?: string | null,"created_at"?: string | null,"description"?: string | null,"id"?: string,"image_url"?: string | null,"is_available"?: boolean | null,"name"?: string,"petpooja_id"?: string | null,"price"?: number,"restaurant_id"?: string | null,"sort_order"?: number,"updated_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "items_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"menu_items": {
                  Row: {
                    "category_id": string | null,"created_at": string | null,"description": string | null,"id": string,"image_url": string | null,"is_available": boolean | null,"is_veg": boolean | null,"name": string,"price": number,"restaurant_id": string | null,"tags": Json | null,"updated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "category_id"?: string | null,"created_at"?: string | null,"description"?: string | null,"id"?: string,"image_url"?: string | null,"is_available"?: boolean | null,"is_veg"?: boolean | null,"name": string,"price": number,"restaurant_id"?: string | null,"tags"?: Json | null,"updated_at"?: string | null
                  }
                  Update: {
                    "category_id"?: string | null,"created_at"?: string | null,"description"?: string | null,"id"?: string,"image_url"?: string | null,"is_available"?: boolean | null,"is_veg"?: boolean | null,"name"?: string,"price"?: number,"restaurant_id"?: string | null,"tags"?: Json | null,"updated_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "menu_items_category_id_fkey"
      columns: ["category_id"]
isOneToOne: false
      referencedRelation: "categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "menu_items_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"offers": {
                  Row: {
                    "active": boolean,"config": NonNullable<Json>,"created_at": string | null,"end_time": string | null,"id": string,"label": string | null,"restaurant_id": string | null,"start_time": string | null,"type": string,"updated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"config"?: NonNullable<Json>,"created_at"?: string | null,"end_time"?: string | null,"id"?: string,"label"?: string | null,"restaurant_id"?: string | null,"start_time"?: string | null,"type": string,"updated_at"?: string | null
                  }
                  Update: {
                    "active"?: boolean,"config"?: NonNullable<Json>,"created_at"?: string | null,"end_time"?: string | null,"id"?: string,"label"?: string | null,"restaurant_id"?: string | null,"start_time"?: string | null,"type"?: string,"updated_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "offers_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"order_daily_counters": {
                  Row: {
                    "last_serial": number,"order_day": string,"restaurant_id": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "last_serial"?: number,"order_day": string,"restaurant_id"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "last_serial"?: number,"order_day"?: string,"restaurant_id"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_daily_counters_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"order_items": {
                  Row: {
                    "created_at": string | null,"id": string,"menu_item_id": string | null,"order_id": string | null,"price_at_order": number,"quantity": number,"restaurant_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string | null,"id"?: string,"menu_item_id"?: string | null,"order_id"?: string | null,"price_at_order": number,"quantity": number,"restaurant_id"?: string | null
                  }
                  Update: {
                    "created_at"?: string | null,"id"?: string,"menu_item_id"?: string | null,"order_id"?: string | null,"price_at_order"?: number,"quantity"?: number,"restaurant_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_items_menu_item_id_fkey"
      columns: ["menu_item_id"]
isOneToOne: false
      referencedRelation: "menu_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_items_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_items_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders_broadcast"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_items_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders_tracking"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_items_order_restaurant_fkey"
      columns: ["order_id","restaurant_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id","restaurant_id"]
    },{
      foreignKeyName: "order_items_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"order_pickup_codes": {
                  Row: {
                    "attempts": number,"closed_at": string | null,"closed_by": string | null,"closed_reason": string | null,"code_enc": string,"code_hash": string,"created_at": string,"locked_until": string | null,"order_id": string,"restaurant_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"closed_at"?: string | null,"closed_by"?: string | null,"closed_reason"?: string | null,"code_enc": string,"code_hash": string,"created_at"?: string,"locked_until"?: string | null,"order_id": string,"restaurant_id"?: string | null
                  }
                  Update: {
                    "attempts"?: number,"closed_at"?: string | null,"closed_by"?: string | null,"closed_reason"?: string | null,"code_enc"?: string,"code_hash"?: string,"created_at"?: string,"locked_until"?: string | null,"order_id"?: string,"restaurant_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_pickup_codes_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_pickup_codes_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "orders_broadcast"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_pickup_codes_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "orders_tracking"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_pickup_codes_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"order_pickup_otps": {
                  Row: {
                    "attempts": number,"created_at": string,"expires_at": string,"locked_until": string | null,"order_id": string,"otp_code": string,"otp_code_enc": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"created_at"?: string,"expires_at": string,"locked_until"?: string | null,"order_id": string,"otp_code": string,"otp_code_enc"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "attempts"?: number,"created_at"?: string,"expires_at"?: string,"locked_until"?: string | null,"order_id"?: string,"otp_code"?: string,"otp_code_enc"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_pickup_otps_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_pickup_otps_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "orders_broadcast"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_pickup_otps_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "orders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"order_return_otps": {
                  Row: {
                    "attempts": number,"created_at": string,"expires_at": string | null,"locked_until": string | null,"order_id": string,"otp_code": string,"otp_code_enc": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"created_at"?: string,"expires_at"?: string | null,"locked_until"?: string | null,"order_id": string,"otp_code": string,"otp_code_enc"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "attempts"?: number,"created_at"?: string,"expires_at"?: string | null,"locked_until"?: string | null,"order_id"?: string,"otp_code"?: string,"otp_code_enc"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_return_otps_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_return_otps_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "orders_broadcast"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_return_otps_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "orders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"order_returns": {
                  Row: {
                    "batch_id": string | null,"clock_started_at": string | null,"confirmed_at": string | null,"confirmed_by": string | null,"created_at": string,"evidence_url": string | null,"force_close_reason": string | null,"force_closed_at": string | null,"handed_back_at": string | null,"id": string,"notes": string | null,"order_id": string,"penalty_applied_at": string | null,"penalty_applied_settlement_id": string | null,"penalty_amount": number,"penalty_reason": string | null,"restaurant_id": string | null,"return_leg_earning": number,"rider_id": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "batch_id"?: string | null,"clock_started_at"?: string | null,"confirmed_at"?: string | null,"confirmed_by"?: string | null,"created_at"?: string,"evidence_url"?: string | null,"force_close_reason"?: string | null,"force_closed_at"?: string | null,"handed_back_at"?: string | null,"id"?: string,"notes"?: string | null,"order_id": string,"penalty_applied_at"?: string | null,"penalty_applied_settlement_id"?: string | null,"penalty_amount"?: number,"penalty_reason"?: string | null,"restaurant_id"?: string | null,"return_leg_earning"?: number,"rider_id": string,"status"?: string
                  }
                  Update: {
                    "batch_id"?: string | null,"clock_started_at"?: string | null,"confirmed_at"?: string | null,"confirmed_by"?: string | null,"created_at"?: string,"evidence_url"?: string | null,"force_close_reason"?: string | null,"force_closed_at"?: string | null,"handed_back_at"?: string | null,"id"?: string,"notes"?: string | null,"order_id"?: string,"penalty_applied_at"?: string | null,"penalty_applied_settlement_id"?: string | null,"penalty_amount"?: number,"penalty_reason"?: string | null,"restaurant_id"?: string | null,"return_leg_earning"?: number,"rider_id"?: string,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_returns_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_returns_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "orders_broadcast"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_returns_order_id_fkey"
      columns: ["order_id"]
isOneToOne: true
      referencedRelation: "orders_tracking"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_returns_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_returns_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"order_unreachable_reports": {
                  Row: {
                    "declared_at": string | null,"dispute_closed_at": string | null,"dispute_opened_at": string | null,"dispute_status": string,"evidence_content_type": string | null,"evidence_object_path": string | null,"evidence_purged_at": string | null,"evidence_size_bytes": number | null,"evidence_uploaded_at": string | null,"evidence_uploaded_by": string | null,"outcome": string | null,"refund_amount": number | null,"return_id": string | null,"wait_expires_at": string | null,"wait_started_at": string | null,"batch_id": string | null,"batch_index": number | null,"cancel_due_at": string | null,"created_at": string,"first_call_at": string | null,"first_call_lat": number | null,"first_call_lng": number | null,"id": string,"leave_at_door_authorized_at": string | null,"leave_at_door_authorized_by": string | null,"order_id": string,"report_kind": string,"report_lat": number | null,"report_lng": number | null,"reported_at": string | null,"resolution_note": string | null,"resolved_at": string | null,"resolved_by": string | null,"restaurant_id": string,"retry_call_at": string | null,"retry_call_lat": number | null,"retry_call_lng": number | null,"rider_id": string,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "declared_at"?: string | null,"dispute_closed_at"?: string | null,"dispute_opened_at"?: string | null,"dispute_status"?: string,"evidence_content_type"?: string | null,"evidence_object_path"?: string | null,"evidence_purged_at"?: string | null,"evidence_size_bytes"?: number | null,"evidence_uploaded_at"?: string | null,"evidence_uploaded_by"?: string | null,"outcome"?: string | null,"refund_amount"?: number | null,"return_id"?: string | null,"wait_expires_at"?: string | null,"wait_started_at"?: string | null,"batch_id"?: string | null,"batch_index"?: number | null,"cancel_due_at"?: string | null,"created_at"?: string,"first_call_at"?: string | null,"first_call_lat"?: number | null,"first_call_lng"?: number | null,"id"?: string,"leave_at_door_authorized_at"?: string | null,"leave_at_door_authorized_by"?: string | null,"order_id": string,"report_kind"?: string,"report_lat"?: number | null,"report_lng"?: number | null,"reported_at"?: string | null,"resolution_note"?: string | null,"resolved_at"?: string | null,"resolved_by"?: string | null,"restaurant_id": string,"retry_call_at"?: string | null,"retry_call_lat"?: number | null,"retry_call_lng"?: number | null,"rider_id": string,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "declared_at"?: string | null,"dispute_closed_at"?: string | null,"dispute_opened_at"?: string | null,"dispute_status"?: string,"evidence_content_type"?: string | null,"evidence_object_path"?: string | null,"evidence_purged_at"?: string | null,"evidence_size_bytes"?: number | null,"evidence_uploaded_at"?: string | null,"evidence_uploaded_by"?: string | null,"outcome"?: string | null,"refund_amount"?: number | null,"return_id"?: string | null,"wait_expires_at"?: string | null,"wait_started_at"?: string | null,"batch_id"?: string | null,"batch_index"?: number | null,"cancel_due_at"?: string | null,"created_at"?: string,"first_call_at"?: string | null,"first_call_lat"?: number | null,"first_call_lng"?: number | null,"id"?: string,"leave_at_door_authorized_at"?: string | null,"leave_at_door_authorized_by"?: string | null,"order_id"?: string,"report_kind"?: string,"report_lat"?: number | null,"report_lng"?: number | null,"reported_at"?: string | null,"resolution_note"?: string | null,"resolved_at"?: string | null,"resolved_by"?: string | null,"restaurant_id"?: string,"retry_call_at"?: string | null,"retry_call_lat"?: number | null,"retry_call_lng"?: number | null,"rider_id"?: string,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_unreachable_reports_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_unreachable_reports_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders_broadcast"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_unreachable_reports_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders_tracking"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_unreachable_reports_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_unreachable_reports_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_unreachable_reports_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"order_unreachable_call_attempts": {
                  Row: {
                    "attempted_at": string,"id": string,"order_id": string,"report_id": string | null,"restaurant_id": string,"rider_id": string,"sequence": number
                  }
                  ComputedFields: never
                  Insert: {
                    "attempted_at"?: string,"id"?: string,"order_id": string,"report_id"?: string | null,"restaurant_id": string,"rider_id": string,"sequence": number
                  }
                  Update: {
                    "attempted_at"?: string,"id"?: string,"order_id"?: string,"report_id"?: string | null,"restaurant_id"?: string,"rider_id"?: string,"sequence"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_unreachable_call_attempts_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_unreachable_call_attempts_report_id_fkey"
      columns: ["report_id"]
isOneToOne: false
      referencedRelation: "order_unreachable_reports"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_unreachable_call_attempts_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_unreachable_call_attempts_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders"
      referencedColumns: ["id"]
    }
                  ]
                },"orders": {
                  Row: {
                    "accepted_at": string | null,"applied_offers": Json | null,"auto_completed_at": string | null,"awaiting_pickup_otp_at": string | null,"batch_id": string | null,"batch_index": number | null,"cancel_reason": string | null,"cancellation_fee_amount": number | null,"cancellation_refund_amount": number | null,"cancellation_stage": number | null,"cancelled_by": string | null,"created_at": string | null,"customer_arrival_at": string | null,"customer_arrival_lat": number | null,"customer_arrival_lng": number | null,"customer_help_message": string | null,"customer_name": string,"customer_phone": string,"deleted_at": string | null,"delivered_at": string | null,"delivery_address": string,"delivery_code_attempts": number,"delivery_code_encrypted": string | null,"delivery_code_hash": string | null,"delivery_code_locked_until": string | null,"delivery_code_required": boolean,"delivery_code_verified_at": string | null,"delivery_coordinates": Json | null,"delivery_fee": number | null,"delivery_override_at": string | null,"delivery_override_by": string | null,"delivery_override_reason": string | null,"discount_amount": number | null,"distance_km": number | null,"duration_seconds": number | null,"eta_last_updated": string | null,"eta_minutes": number | null,"food_ready_at": string | null,"friendly_id": string | null,"id": string,"idempotency_key": string | null,"invoice_fy": string | null,"invoice_issued_at": string | null,"invoice_number": string | null,"items": NonNullable<Json>,"last_location_timestamp": string | null,"lat": number | null,"latest_lat": number | null,"latest_lng": number | null,"leave_at_door_at": string | null,"leave_at_door_lat": number | null,"leave_at_door_lng": number | null,"lng": number | null,"manual_dispatch": boolean | null,"manual_dispatch_by": string | null,"manual_dispatch_note": string | null,"order_status": string | null,"order_day": string | null,"paid_at": string | null,"payment_method": string,"payment_status": string | null,"pickup_otp_verified_at": string | null,"pickup_issue_at": string | null,"prep_deadline": string | null,"rapido_booked_at": string | null,"razorpay_order_id": string | null,"razorpay_payment_id": string | null,"refund_status": string | null,"refunded_amount": number | null,"restaurant_id": string | null,"rider_accepted_at": string | null,"rider_base_pay": number | null,"rider_earning": number | null,"rider_id": string | null,"rider_peak_pay": number | null,"rider_phone": string | null,"rider_return_pay": number | null,"rider_started_at": string | null,"route_fetched_at": string | null,"route_polyline": string | null,"tax_amount": number,"tax_rate": number,"total_amount": number,"tracking_url": string | null,"updated_at": string | null,"utf_at": string | null,"utf_by": string | null,"utf_reason": string | null,"whatsapp_opt_in": boolean,"whatsapp_opt_in_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string | null,"applied_offers"?: Json | null,"auto_completed_at"?: string | null,"awaiting_pickup_otp_at"?: string | null,"batch_id"?: string | null,"batch_index"?: number | null,"cancel_reason"?: string | null,"cancellation_fee_amount"?: number | null,"cancellation_refund_amount"?: number | null,"cancellation_stage"?: number | null,"cancelled_by"?: string | null,"created_at"?: string | null,"customer_arrival_at"?: string | null,"customer_arrival_lat"?: number | null,"customer_arrival_lng"?: number | null,"customer_help_message"?: string | null,"customer_name": string,"customer_phone": string,"deleted_at"?: string | null,"delivered_at"?: string | null,"delivery_address": string,"delivery_code_attempts"?: number,"delivery_code_encrypted"?: string | null,"delivery_code_hash"?: string | null,"delivery_code_locked_until"?: string | null,"delivery_code_required"?: boolean,"delivery_code_verified_at"?: string | null,"delivery_coordinates"?: Json | null,"delivery_fee"?: number | null,"delivery_override_at"?: string | null,"delivery_override_by"?: string | null,"delivery_override_reason"?: string | null,"discount_amount"?: number | null,"distance_km"?: number | null,"duration_seconds"?: number | null,"eta_last_updated"?: string | null,"eta_minutes"?: number | null,"food_ready_at"?: string | null,"friendly_id"?: string | null,"id"?: string,"idempotency_key"?: string | null,"invoice_fy"?: string | null,"invoice_issued_at"?: string | null,"invoice_number"?: string | null,"items": NonNullable<Json>,"last_location_timestamp"?: string | null,"lat"?: number | null,"latest_lat"?: number | null,"latest_lng"?: number | null,"leave_at_door_at"?: string | null,"leave_at_door_lat"?: number | null,"leave_at_door_lng"?: number | null,"lng"?: number | null,"manual_dispatch"?: boolean | null,"manual_dispatch_by"?: string | null,"manual_dispatch_note"?: string | null,"order_status"?: string | null,"order_day"?: string | null,"paid_at"?: string | null,"payment_method": string,"payment_status"?: string | null,"pickup_otp_verified_at"?: string | null,"pickup_issue_at"?: string | null,"prep_deadline"?: string | null,"rapido_booked_at"?: string | null,"razorpay_order_id"?: string | null,"razorpay_payment_id"?: string | null,"refund_status"?: string | null,"refunded_amount"?: number | null,"restaurant_id"?: string | null,"rider_accepted_at"?: string | null,"rider_base_pay"?: number | null,"rider_earning"?: number | null,"rider_id"?: string | null,"rider_peak_pay"?: number | null,"rider_phone"?: string | null,"rider_return_pay"?: number | null,"rider_started_at"?: string | null,"route_fetched_at"?: string | null,"route_polyline"?: string | null,"tax_amount"?: number,"tax_rate"?: number,"total_amount": number,"tracking_url"?: string | null,"updated_at"?: string | null,"utf_at"?: string | null,"utf_by"?: string | null,"utf_reason"?: string | null,"whatsapp_opt_in"?: boolean,"whatsapp_opt_in_at"?: string | null
                  }
                  Update: {
                    "accepted_at"?: string | null,"applied_offers"?: Json | null,"auto_completed_at"?: string | null,"awaiting_pickup_otp_at"?: string | null,"batch_id"?: string | null,"batch_index"?: number | null,"cancel_reason"?: string | null,"cancellation_fee_amount"?: number | null,"cancellation_refund_amount"?: number | null,"cancellation_stage"?: number | null,"cancelled_by"?: string | null,"created_at"?: string | null,"customer_arrival_at"?: string | null,"customer_arrival_lat"?: number | null,"customer_arrival_lng"?: number | null,"customer_help_message"?: string | null,"customer_name"?: string,"customer_phone"?: string,"deleted_at"?: string | null,"delivered_at"?: string | null,"delivery_address"?: string,"delivery_code_attempts"?: number,"delivery_code_encrypted"?: string | null,"delivery_code_hash"?: string | null,"delivery_code_locked_until"?: string | null,"delivery_code_required"?: boolean,"delivery_code_verified_at"?: string | null,"delivery_coordinates"?: Json | null,"delivery_fee"?: number | null,"delivery_override_at"?: string | null,"delivery_override_by"?: string | null,"delivery_override_reason"?: string | null,"discount_amount"?: number | null,"distance_km"?: number | null,"duration_seconds"?: number | null,"eta_last_updated"?: string | null,"eta_minutes"?: number | null,"food_ready_at"?: string | null,"friendly_id"?: string | null,"id"?: string,"idempotency_key"?: string | null,"invoice_fy"?: string | null,"invoice_issued_at"?: string | null,"invoice_number"?: string | null,"items"?: NonNullable<Json>,"last_location_timestamp"?: string | null,"lat"?: number | null,"latest_lat"?: number | null,"latest_lng"?: number | null,"leave_at_door_at"?: string | null,"leave_at_door_lat"?: number | null,"leave_at_door_lng"?: number | null,"lng"?: number | null,"manual_dispatch"?: boolean | null,"manual_dispatch_by"?: string | null,"manual_dispatch_note"?: string | null,"order_status"?: string | null,"order_day"?: string | null,"paid_at"?: string | null,"payment_method"?: string,"payment_status"?: string | null,"pickup_otp_verified_at"?: string | null,"pickup_issue_at"?: string | null,"prep_deadline"?: string | null,"rapido_booked_at"?: string | null,"razorpay_order_id"?: string | null,"razorpay_payment_id"?: string | null,"refund_status"?: string | null,"refunded_amount"?: number | null,"restaurant_id"?: string | null,"rider_accepted_at"?: string | null,"rider_base_pay"?: number | null,"rider_earning"?: number | null,"rider_id"?: string | null,"rider_peak_pay"?: number | null,"rider_phone"?: string | null,"rider_return_pay"?: number | null,"rider_started_at"?: string | null,"route_fetched_at"?: string | null,"route_polyline"?: string | null,"tax_amount"?: number,"tax_rate"?: number,"total_amount"?: number,"tracking_url"?: string | null,"updated_at"?: string | null,"utf_at"?: string | null,"utf_by"?: string | null,"utf_reason"?: string | null,"whatsapp_opt_in"?: boolean,"whatsapp_opt_in_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "orders_batch_id_fkey"
      columns: ["batch_id"]
isOneToOne: false
      referencedRelation: "batches"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "orders_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "orders_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "orders_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"owner_credentials": {
                  Row: {
                    "id": string,"password_hash": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id": string,"password_hash": string,"updated_at"?: string
                  }
                  Update: {
                    "id"?: string,"password_hash"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"owner_recovery_codes": {
                  Row: {
                    "code_hash": string,"created_at": string,"id": string,"restaurant_id": string,"used_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "code_hash": string,"created_at"?: string,"id"?: string,"restaurant_id": string,"used_at"?: string | null
                  }
                  Update: {
                    "code_hash"?: string,"created_at"?: string,"id"?: string,"restaurant_id"?: string,"used_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "owner_recovery_codes_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"owner_totp": {
                  Row: {
                    "confirmed_at": string | null,"created_at": string,"last_used_step": number,"restaurant_id": string,"secret_encrypted": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "confirmed_at"?: string | null,"created_at"?: string,"last_used_step"?: number,"restaurant_id": string,"secret_encrypted": string,"updated_at"?: string
                  }
                  Update: {
                    "confirmed_at"?: string | null,"created_at"?: string,"last_used_step"?: number,"restaurant_id"?: string,"secret_encrypted"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "owner_totp_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: true
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"payments": {
                  Row: {
                    "amount": number,"created_at": string | null,"id": string,"method": string,"order_id": string | null,"razorpay_order_id": string | null,"razorpay_payment_id": string | null,"razorpay_signature": string | null,"restaurant_id": string | null,"status": string,"updated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount": number,"created_at"?: string | null,"id"?: string,"method": string,"order_id"?: string | null,"razorpay_order_id"?: string | null,"razorpay_payment_id"?: string | null,"razorpay_signature"?: string | null,"restaurant_id"?: string | null,"status"?: string,"updated_at"?: string | null
                  }
                  Update: {
                    "amount"?: number,"created_at"?: string | null,"id"?: string,"method"?: string,"order_id"?: string | null,"razorpay_order_id"?: string | null,"razorpay_payment_id"?: string | null,"razorpay_signature"?: string | null,"restaurant_id"?: string | null,"status"?: string,"updated_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "fk_payments_order_id"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fk_payments_order_id"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders_broadcast"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fk_payments_order_id"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders_tracking"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payments_order_restaurant_fkey"
      columns: ["order_id","restaurant_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id","restaurant_id"]
    },{
      foreignKeyName: "payments_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"platform_admins": {
                  Row: {
                    "account_id": string,"created_at": string,"token_version": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_id": string,"created_at"?: string,"token_version"?: number,"updated_at"?: string
                  }
                  Update: {
                    "account_id"?: string,"created_at"?: string,"token_version"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "platform_admins_account_id_fkey"
      columns: ["account_id"]
isOneToOne: true
      referencedRelation: "accounts"
      referencedColumns: ["id"]
    }
                  ]
                },"push_subscriptions": {
                  Row: {
                    "auth": string | null,"created_at": string,"error_count": number,"id": string,"last_error_at": string | null,"p256dh": string | null,"platform": string,"rider_id": string,"token": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "auth"?: string | null,"created_at"?: string,"error_count"?: number,"id"?: string,"last_error_at"?: string | null,"p256dh"?: string | null,"platform": string,"rider_id": string,"token": string,"updated_at"?: string
                  }
                  Update: {
                    "auth"?: string | null,"created_at"?: string,"error_count"?: number,"id"?: string,"last_error_at"?: string | null,"p256dh"?: string | null,"platform"?: string,"rider_id"?: string,"token"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "push_subscriptions_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "push_subscriptions_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"recovery_otps": {
                  Row: {
                    "attempts": number,"code_hash": string,"consumed_at": string | null,"created_at": string,"expires_at": string,"id": string,"max_attempts": number,"phone_e164": string,"phone_local": string,"request_ip": string | null,"restaurant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"code_hash": string,"consumed_at"?: string | null,"created_at"?: string,"expires_at": string,"id": string,"max_attempts"?: number,"phone_e164": string,"phone_local": string,"request_ip"?: string | null,"restaurant_id": string
                  }
                  Update: {
                    "attempts"?: number,"code_hash"?: string,"consumed_at"?: string | null,"created_at"?: string,"expires_at"?: string,"id"?: string,"max_attempts"?: number,"phone_e164"?: string,"phone_local"?: string,"request_ip"?: string | null,"restaurant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "recovery_otps_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"restaurant_members": {
                  Row: {
                    "account_id": string,"created_at": string,"restaurant_id": string,"role": string,"status": string,"token_version": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_id": string,"created_at"?: string,"restaurant_id": string,"role": string,"status"?: string,"token_version"?: number,"updated_at"?: string
                  }
                  Update: {
                    "account_id"?: string,"created_at"?: string,"restaurant_id"?: string,"role"?: string,"status"?: string,"token_version"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "restaurant_members_account_id_fkey"
      columns: ["account_id"]
isOneToOne: false
      referencedRelation: "accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "restaurant_members_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"restaurant_payment_settings": {
                  Row: {
                    "razorpay_key_id": string | null,"razorpay_key_secret": string | null,"restaurant_id": string,"updated_at": string,"webhook_secret": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "razorpay_key_id"?: string | null,"razorpay_key_secret"?: string | null,"restaurant_id": string,"updated_at"?: string,"webhook_secret"?: string | null
                  }
                  Update: {
                    "razorpay_key_id"?: string | null,"razorpay_key_secret"?: string | null,"restaurant_id"?: string,"updated_at"?: string,"webhook_secret"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "restaurant_payment_settings_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: true
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"restaurant_profile": {
                  Row: {
                    "address": string | null,"bill_footer": string | null,"city": string | null,"email": string | null,"fssai_license": string | null,"gst_rate": number,"gstin": string | null,"iso_license": string | null,"name": string | null,"order_prefix": string,"phone": string | null,"pincode": string | null,"restaurant_id": string,"state": string | null,"tax_enabled": boolean,"updated_at": string,"visiting_card_address": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: string | null,"bill_footer"?: string | null,"city"?: string | null,"email"?: string | null,"fssai_license"?: string | null,"gst_rate"?: number,"gstin"?: string | null,"iso_license"?: string | null,"name"?: string | null,"order_prefix"?: string,"phone"?: string | null,"pincode"?: string | null,"restaurant_id": string,"state"?: string | null,"tax_enabled"?: boolean,"updated_at"?: string,"visiting_card_address"?: string | null
                  }
                  Update: {
                    "address"?: string | null,"bill_footer"?: string | null,"city"?: string | null,"email"?: string | null,"fssai_license"?: string | null,"gst_rate"?: number,"gstin"?: string | null,"iso_license"?: string | null,"name"?: string | null,"order_prefix"?: string,"phone"?: string | null,"pincode"?: string | null,"restaurant_id"?: string,"state"?: string | null,"tax_enabled"?: boolean,"updated_at"?: string,"visiting_card_address"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "restaurant_profile_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: true
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"restaurant_settings": {
                  Row: {
                    "auto_reject_minutes": number | null,"close_time": string | null,"id": number,"min_order_amount": number | null,"online_status": boolean | null,"open_time": string | null,"prep_time_minutes": number | null,"updated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "auto_reject_minutes"?: number | null,"close_time"?: string | null,"id"?: number,"min_order_amount"?: number | null,"online_status"?: boolean | null,"open_time"?: string | null,"prep_time_minutes"?: number | null,"updated_at"?: string | null
                  }
                  Update: {
                    "auto_reject_minutes"?: number | null,"close_time"?: string | null,"id"?: number,"min_order_amount"?: number | null,"online_status"?: boolean | null,"open_time"?: string | null,"prep_time_minutes"?: number | null,"updated_at"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"restaurant_settings_v2": {
                  Row: {
                    "auto_reject_minutes": number,"batching_enabled": boolean,"cancellation_fee": number | null,"cancellation_fee_type": string,"close_time": string | null,"customer_unavailable_alert_template_lang": string | null,"customer_unavailable_alert_template_name": string | null,"cod_enabled": boolean,"created_at": string,"delivery_enabled": boolean,"delivery_rate_per_km": number,"leave_at_door_enabled": boolean,"max_delivery_radius": number,"min_order_amount": number,"open_time": string | null,"peak_pay_amount": number,"peak_pay_enabled": boolean,"peak_pay_end": string | null,"peak_pay_start": string | null,"prep_time_minutes": number,"rating_display_threshold": number,"restaurant_id": string,"return_pay_enabled": boolean,"return_pay_per_km": number,"rider_base_rate_per_km": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "auto_reject_minutes"?: number,"batching_enabled"?: boolean,"cancellation_fee"?: number | null,"cancellation_fee_type"?: string,"close_time"?: string | null,"customer_unavailable_alert_template_lang"?: string | null,"customer_unavailable_alert_template_name"?: string | null,"cod_enabled"?: boolean,"created_at"?: string,"delivery_enabled"?: boolean,"delivery_rate_per_km"?: number,"leave_at_door_enabled"?: boolean,"max_delivery_radius"?: number,"min_order_amount"?: number,"open_time"?: string | null,"peak_pay_amount"?: number,"peak_pay_enabled"?: boolean,"peak_pay_end"?: string | null,"peak_pay_start"?: string | null,"prep_time_minutes"?: number,"rating_display_threshold"?: number,"restaurant_id": string,"return_pay_enabled"?: boolean,"return_pay_per_km"?: number,"rider_base_rate_per_km"?: number,"updated_at"?: string
                  }
                  Update: {
                    "auto_reject_minutes"?: number,"batching_enabled"?: boolean,"cancellation_fee"?: number | null,"cancellation_fee_type"?: string,"close_time"?: string | null,"customer_unavailable_alert_template_lang"?: string | null,"customer_unavailable_alert_template_name"?: string | null,"cod_enabled"?: boolean,"created_at"?: string,"delivery_enabled"?: boolean,"delivery_rate_per_km"?: number,"leave_at_door_enabled"?: boolean,"max_delivery_radius"?: number,"min_order_amount"?: number,"open_time"?: string | null,"peak_pay_amount"?: number,"peak_pay_enabled"?: boolean,"peak_pay_end"?: string | null,"peak_pay_start"?: string | null,"prep_time_minutes"?: number,"rating_display_threshold"?: number,"restaurant_id"?: string,"return_pay_enabled"?: boolean,"return_pay_per_km"?: number,"rider_base_rate_per_km"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "restaurant_settings_v2_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: true
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"restaurants": {
                  Row: {
                    "active": boolean | null,"address": string | null,"created_at": string | null,"currency": string,"custom_domain": string | null,"id": string,"included_orders": number | null,"is_open": boolean,"latitude": number | null,"longitude": number | null,"name": string,"overage_rate": number | null,"phone": string | null,"plan_expiry": string | null,"plan_id": string | null,"restaurant_id": string | null,"slug": string | null,"status": string,"timezone": string,"updated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean | null,"address"?: string | null,"created_at"?: string | null,"currency"?: string,"custom_domain"?: string | null,"id"?: string,"included_orders"?: number | null,"is_open"?: boolean,"latitude"?: number | null,"longitude"?: number | null,"name": string,"overage_rate"?: number | null,"phone"?: string | null,"plan_expiry"?: string | null,"plan_id"?: string | null,"restaurant_id"?: string | null,"slug"?: string | null,"status"?: string,"timezone"?: string,"updated_at"?: string | null
                  }
                  Update: {
                    "active"?: boolean | null,"address"?: string | null,"created_at"?: string | null,"currency"?: string,"custom_domain"?: string | null,"id"?: string,"included_orders"?: number | null,"is_open"?: boolean,"latitude"?: number | null,"longitude"?: number | null,"name"?: string,"overage_rate"?: number | null,"phone"?: string | null,"plan_expiry"?: string | null,"plan_id"?: string | null,"restaurant_id"?: string | null,"slug"?: string | null,"status"?: string,"timezone"?: string,"updated_at"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"rider_join_codes": {
                  Row: {
                    "code_hash": string,"consumed_at": string | null,"created_at": string,"created_by": string | null,"expires_at": string,"id": string,"restaurant_id": string,"revoked_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "code_hash": string,"consumed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"expires_at": string,"id"?: string,"restaurant_id": string,"revoked_at"?: string | null
                  }
                  Update: {
                    "code_hash"?: string,"consumed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"expires_at"?: string,"id"?: string,"restaurant_id"?: string,"revoked_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "rider_join_codes_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"rider_locations": {
                  Row: {
                    "created_at": string,"id": string,"lat": number | null,"lng": number | null,"location": NonNullable<Json>,"restaurant_id": string | null,"rider_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"lat"?: number | null,"lng"?: number | null,"location": NonNullable<Json>,"restaurant_id"?: string | null,"rider_id"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"lat"?: number | null,"lng"?: number | null,"location"?: NonNullable<Json>,"restaurant_id"?: string | null,"rider_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "rider_locations_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rider_locations_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rider_locations_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"rider_memberships": {
                  Row: {
                    "created_at": string,"ended_at": string | null,"id": string,"joined_at": string,"membership_epoch": number,"restaurant_id": string,"rider_id": string,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"ended_at"?: string | null,"id"?: string,"joined_at"?: string,"membership_epoch"?: number,"restaurant_id": string,"rider_id": string,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"ended_at"?: string | null,"id"?: string,"joined_at"?: string,"membership_epoch"?: number,"restaurant_id"?: string,"rider_id"?: string,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "rider_memberships_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rider_memberships_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rider_memberships_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"rider_offer_rejections": {
                  Row: {
                    "order_id": string,"rejected_at": string,"restaurant_id": string | null,"rider_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "order_id": string,"rejected_at"?: string,"restaurant_id"?: string | null,"rider_id": string
                  }
                  Update: {
                    "order_id"?: string,"rejected_at"?: string,"restaurant_id"?: string | null,"rider_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "rider_offer_rejections_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rider_offer_rejections_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders_broadcast"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rider_offer_rejections_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders_tracking"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rider_offer_rejections_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rider_offer_rejections_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rider_offer_rejections_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"rider_debt_balances": {
                  Row: {
                    "created_at": string,"outstanding_penalty_debt": number,"restaurant_id": string,"rider_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"outstanding_penalty_debt"?: number,"restaurant_id": string,"rider_id": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"outstanding_penalty_debt"?: number,"restaurant_id"?: string,"rider_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "rider_debt_balances_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rider_debt_balances_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rider_debt_balances_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"rider_settlements": {
                  Row: {
                    "created_at": string,"delivered_base_pay": number | null,"delivered_peak_pay": number | null,"delivered_return_pay": number | null,"id": string,"notes": string | null,"restaurant_id": string | null,"rider_id": string,"settled_at": string,"total_amount": number,"total_bonus": number,"total_deliveries": number,"total_earnings": number,"week_end": string,"week_start": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"delivered_base_pay"?: number | null,"delivered_peak_pay"?: number | null,"delivered_return_pay"?: number | null,"id"?: string,"notes"?: string | null,"restaurant_id"?: string | null,"rider_id": string,"settled_at"?: string,"total_amount"?: number,"total_bonus"?: number,"total_deliveries"?: number,"total_earnings"?: number,"week_end": string,"week_start": string
                  }
                  Update: {
                    "created_at"?: string,"delivered_base_pay"?: number | null,"delivered_peak_pay"?: number | null,"delivered_return_pay"?: number | null,"id"?: string,"notes"?: string | null,"restaurant_id"?: string | null,"rider_id"?: string,"settled_at"?: string,"total_amount"?: number,"total_bonus"?: number,"total_deliveries"?: number,"total_earnings"?: number,"week_end"?: string,"week_start"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "rider_settlements_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rider_settlements_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rider_settlements_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"riders": {
                  Row: {
                    "created_at": string,"current_location": Json | null,"id": string,"is_active": boolean | null,"is_online": boolean | null,"location_updated_at": string | null,"name": string,"password_hash": string,"penalty_count": number,"phone": string,"token_version": number,"total_deliveries": number | null,"total_earnings": number | null,"total_settled": number | null,"username": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"current_location"?: Json | null,"id"?: string,"is_active"?: boolean | null,"is_online"?: boolean | null,"location_updated_at"?: string | null,"name": string,"password_hash": string,"penalty_count"?: number,"phone": string,"token_version"?: number,"total_deliveries"?: number | null,"total_earnings"?: number | null,"total_settled"?: number | null,"username": string
                  }
                  Update: {
                    "created_at"?: string,"current_location"?: Json | null,"id"?: string,"is_active"?: boolean | null,"is_online"?: boolean | null,"location_updated_at"?: string | null,"name"?: string,"password_hash"?: string,"penalty_count"?: number,"phone"?: string,"token_version"?: number,"total_deliveries"?: number | null,"total_earnings"?: number | null,"total_settled"?: number | null,"username"?: string
                  }
                  Relationships: [
                    
                  ]
                },"taxes": {
                  Row: {
                    "created_at": string | null,"id": string,"is_active": boolean | null,"name": string,"percentage": number,"restaurant_id": string | null,"updated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string | null,"id"?: string,"is_active"?: boolean | null,"name": string,"percentage": number,"restaurant_id"?: string | null,"updated_at"?: string | null
                  }
                  Update: {
                    "created_at"?: string | null,"id"?: string,"is_active"?: boolean | null,"name"?: string,"percentage"?: number,"restaurant_id"?: string | null,"updated_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "taxes_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"variations": {
                  Row: {
                    "created_at": string | null,"id": string,"is_available": boolean | null,"item_id": string | null,"name": string,"petpooja_id": string | null,"price": number | null,"restaurant_id": string | null,"updated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string | null,"id"?: string,"is_available"?: boolean | null,"item_id"?: string | null,"name": string,"petpooja_id"?: string | null,"price"?: number | null,"restaurant_id"?: string | null,"updated_at"?: string | null
                  }
                  Update: {
                    "created_at"?: string | null,"id"?: string,"is_available"?: boolean | null,"item_id"?: string | null,"name"?: string,"petpooja_id"?: string | null,"price"?: number | null,"restaurant_id"?: string | null,"updated_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "variations_item_id_fkey"
      columns: ["item_id"]
isOneToOne: false
      referencedRelation: "items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "variations_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"webhook_events": {
                  Row: {
                    "attempts": number,"event_id": string,"event_type": string,"last_error": string | null,"payload": Json | null,"processed_at": string | null,"received_at": string,"restaurant_id": string,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"event_id": string,"event_type": string,"last_error"?: string | null,"payload"?: Json | null,"processed_at"?: string | null,"received_at"?: string,"restaurant_id": string,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "attempts"?: number,"event_id"?: string,"event_type"?: string,"last_error"?: string | null,"payload"?: Json | null,"processed_at"?: string | null,"received_at"?: string,"restaurant_id"?: string,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "webhook_events_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                },"whatsapp_outbox": {
                  Row: {
                    "attempts": number,"created_at": string,"event_type": string,"id": string,"last_error": string | null,"next_attempt_at": string,"order_id": string,"provider_message_id": string | null,"restaurant_id": string | null,"sent_at": string | null,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"created_at"?: string,"event_type"?: string,"id"?: string,"last_error"?: string | null,"next_attempt_at"?: string,"order_id": string,"provider_message_id"?: string | null,"restaurant_id"?: string | null,"sent_at"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "attempts"?: number,"created_at"?: string,"event_type"?: string,"id"?: string,"last_error"?: string | null,"next_attempt_at"?: string,"order_id"?: string,"provider_message_id"?: string | null,"restaurant_id"?: string | null,"sent_at"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "whatsapp_outbox_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "whatsapp_outbox_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders_broadcast"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "whatsapp_outbox_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders_tracking"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "whatsapp_outbox_restaurant_id_fkey"
      columns: ["restaurant_id"]
isOneToOne: false
      referencedRelation: "restaurants"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            "orders_broadcast": {
                  Row: {
                    "customer_name": string,"delivery_address": string,"distance_km": number | null,"id": string,"order_status": string | null,"rider_earning": number | null,"rider_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                           "customer_name"?: string | null,"delivery_address"?: string | null,"distance_km"?: number | null,"id"?: string | null,"order_status"?: string | null,"rider_earning"?: number | null,"rider_id"?: string | null
                         }
                        Update: {
                           "customer_name"?: string | null,"delivery_address"?: string | null,"distance_km"?: number | null,"id"?: string | null,"order_status"?: string | null,"rider_earning"?: number | null,"rider_id"?: string | null
                         }
                        Relationships: [
                    {
      foreignKeyName: "orders_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "orders_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"orders_tracking": {
                  Row: {
                    "accepted_at": string | null,"created_at": string | null,"food_ready_at": string | null,"id": string,"order_status": string | null,"prep_deadline": string | null,"rider_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                           "accepted_at"?: string | null,"created_at"?: string | null,"food_ready_at"?: string | null,"id"?: string | null,"order_status"?: string | null,"prep_deadline"?: string | null,"rider_id"?: string | null
                         }
                        Update: {
                           "accepted_at"?: string | null,"created_at"?: string | null,"food_ready_at"?: string | null,"id"?: string | null,"order_status"?: string | null,"prep_deadline"?: string | null,"rider_id"?: string | null
                         }
                        Relationships: [
                    {
      foreignKeyName: "orders_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "orders_rider_id_fkey"
      columns: ["rider_id"]
isOneToOne: false
      referencedRelation: "riders_tracking"
      referencedColumns: ["id"]
    }
                  ]
                },"riders_tracking": {
                  Row: {
                    "current_location": Json | null,"id": string,"is_active": boolean | null
                  }
                  ComputedFields: never
                  Insert: {
                           "current_location"?: Json | null,"id"?: string | null,"is_active"?: boolean | null
                         }
                        Update: {
                           "current_location"?: Json | null,"id"?: string | null,"is_active"?: boolean | null
                         }
                        Relationships: [
                    
                  ]
                }
          }
          Functions: {
            "accept_second_order_batch_v2":
{ Args: { "p_active_order_id": string,"p_candidate_order_id": string,"p_expected_active_accepted_at": string | null,"p_expected_active_created_at": string | null,"p_expected_active_distance_km": number | null,"p_expected_active_duration_seconds": number | null,"p_expected_active_eta_minutes": number | null,"p_expected_active_lat": number | null,"p_expected_active_lng": number | null,"p_expected_active_prep_deadline": string | null,"p_expected_active_rider_accepted_at": string | null,"p_expected_active_rider_earning": number | null,"p_expected_active_rider_peak_pay": number | null,"p_expected_active_status": string | null,"p_expected_base_rate_per_km": number,"p_expected_candidate_accepted_at": string | null,"p_expected_candidate_created_at": string | null,"p_expected_candidate_distance_km": number | null,"p_expected_candidate_duration_seconds": number | null,"p_expected_candidate_eta_minutes": number | null,"p_expected_candidate_lat": number | null,"p_expected_candidate_lng": number | null,"p_expected_candidate_prep_deadline": string | null,"p_expected_candidate_rider_earning": number | null,"p_expected_candidate_rider_peak_pay": number | null,"p_expected_candidate_status": string | null,"p_expected_peak_pay_amount": number,"p_expected_peak_pay_enabled": boolean,"p_expected_peak_pay_end": string | null,"p_expected_peak_pay_start": string | null,"p_expected_return_pay_enabled": boolean,"p_expected_return_pay_per_km": number,"p_expected_rider_location_lat": number | null,"p_expected_rider_location_lng": number | null,"p_expected_rider_location_updated_at": string | null,"p_first_base_pay": number,"p_first_order_id": string,"p_first_return_pay": number,"p_restaurant_id": string,"p_rider_id": string,"p_second_base_pay": number,"p_second_order_id": string,"p_second_return_pay": number,"p_trip_distance_km"?: number | null }; Returns: {
              "accepted": boolean,"batch_id": string | null,"order_ids": (string)[] | null,"reason": string | null,"stop_order": Json | null
            }[]
                           },
            "allocate_order_invoice_number":
{ Args: { "p_order_id": string,"p_restaurant_id": string }; Returns: {
              "invoice_fy": string,"invoice_number": string
            }[]
                           },
"auto_complete_stuck_orders":
{ Args: { "p_restaurant_id": string }; Returns: number
                           },
"auto_reject_expired_orders":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"bump_admin_session_version":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"claim_webhook_event":
{ Args: { "p_event_id": string,"p_event_type": string,"p_payload"?: Json,"p_restaurant_id": string }; Returns: string
                           },
"claim_whatsapp_outbox":
{ Args: { "p_limit"?: number,"p_restaurant_id"?: string }; Returns: {
              "attempts": number,"created_at": string,"event_type": string,"id": string,"last_error": string,"next_attempt_at": string,"order_id": string,"provider_message_id": string,"restaurant_id": string,"sent_at": string,"status": string,"updated_at": string
            }[]
                           },
"clear_auth_attempts":
{ Args: { "p_key": string }; Returns: undefined
                           },
"consume_auth_attempt":
{ Args: { "p_key": string,"p_limit": number,"p_lock_seconds": number,"p_window_seconds": number }; Returns: {
              "allowed": boolean,"remaining": number,"retry_after_seconds": number
            }[]
                           },
"consume_owner_recovery_code":
{ Args: { "p_code_hash": string,"p_restaurant_id": string }; Returns: boolean
                           },
"consume_recovery_otp":
{ Args: { "p_id": string,"p_restaurant_id": string }; Returns: boolean
                           },
"consume_totp_step":
{ Args: { "p_restaurant_id": string,"p_step": number }; Returns: boolean
                           },
"create_order_with_items":
{ Args: { "p_items": Json,"p_order": Json }; Returns: string
                           } |
{ Args: { "p_items": Json,"p_order": Json,"p_restaurant_id": string }; Returns: string
                           },
"create_rider_join_code":
{ Args: { "p_code_hash": string,"p_created_by"?: string,"p_expires_at": string,"p_restaurant_id": string }; Returns: {
              "expires_at": string,"join_code_id": string
            }[]
                           },
"db_now":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"dearmor":
{ Args: { "": string }; Returns: string
                           },
"deliver_order":
{ Args: { "p_order_id": string,"p_rider_earning": number,"p_rider_id": string }; Returns: undefined
                           } |
{ Args: { "p_order_id": string,"p_override_by": string,"p_override_reason": string,"p_rider_earning": number,"p_rider_id": string }; Returns: undefined
                           } |
{ Args: { "p_order_id": string,"p_override_by"?: string,"p_override_reason"?: string,"p_restaurant_id": string,"p_rider_id": string }; Returns: undefined
                           },
"deliver_order_leave_at_door":
{ Args: { "p_lat": number,"p_lng": number,"p_order_id": string,"p_restaurant_id": string,"p_rider_id": string }; Returns: undefined
                           },
"disconnect_rider_membership":
{ Args: { "p_restaurant_id": string,"p_rider_id": string }; Returns: {
              "epoch": number,"outcome": string
            }[]
                           },
"dispatch_pickup_order":
{ Args: { "p_dispatched_by"?: string,"p_order_ids": (string)[] }; Returns: {
              "dispatched": boolean,"order_id": string
            }[]
                           } |
{ Args: { "p_dispatched_by"?: string,"p_order_ids": (string)[],"p_restaurant_id": string }; Returns: {
              "dispatched": boolean,"order_id": string
            }[]
                           },
"enqueue_whatsapp_confirmation":
{ Args: { "p_event_type"?: string,"p_order_id": string }; Returns: undefined
                           },
"finalize_webhook_event":
{ Args: { "p_event_id": string,"p_last_error"?: string,"p_restaurant_id": string,"p_status": string }; Returns: boolean
                           },
"finish_whatsapp_outbox":
{ Args: { "p_error"?: string,"p_id": string,"p_next_attempt_at"?: string,"p_provider_message_id"?: string,"p_status": string }; Returns: undefined
                           },
"fips_mode":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"force_close_stale_returns":
{ Args: { "p_restaurant_id": string,"p_timeout_minutes"?: number }; Returns: number
                           },
"gen_random_uuid":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"gen_salt":
{ Args: { "": string }; Returns: string
                           },
"get_dish_rating_stats":
{ Args: { "p_min_count": number,"p_restaurant_id": string }; Returns: {
              "average": number,"menu_item_id": string,"rating_count": number
            }[]
                           },
"get_pending_recovery_otp":
{ Args: { "p_phone_local": string,"p_restaurant_id": string }; Returns: {
              "attempts": number,"code_hash": string,"expires_at": string,"id": string,"max_attempts": number
            }[]
                           },
"increment_rider_settlement":
{ Args: { "p_amount": number,"p_rider_id": string }; Returns: undefined
                           },
"issue_recovery_otp":
{ Args: { "p_code_hash": string,"p_id": string,"p_max_attempts"?: number,"p_phone_e164": string,"p_phone_local": string,"p_request_ip": string,"p_restaurant_id": string,"p_ttl_seconds"?: number }; Returns: string
                           },
"join_batch":
{ Args: { "p_base_pay_a"?: number,"p_base_pay_b"?: number,"p_batch_id": string,"p_batched_eta_min_stop2": number,"p_created_by": string,"p_earning_a": number,"p_earning_b": number,"p_order_a_id": string,"p_order_b_id": string,"p_promise_min_stop2": number,"p_return_pay_a"?: number,"p_return_pay_b"?: number,"p_rider_id": string,"p_rider_phone": string,"p_solo_eta_min_stop2": number,"p_stop_order": Json,"p_trip_dead_miles": number,"p_trip_km": number }; Returns: undefined
                           },
"join_batch_held_pair":
{ Args: { "p_base_pay_a"?: number,"p_base_pay_b"?: number,"p_batch_id": string,"p_batched_eta_min_stop2": number,"p_created_by": string,"p_earning_a": number,"p_earning_b": number,"p_order_a_id": string,"p_order_b_id": string,"p_promise_min_stop2": number,"p_return_pay_a"?: number,"p_return_pay_b"?: number,"p_rider_id": string,"p_rider_phone": string,"p_solo_eta_min_stop2": number,"p_stop_order": Json,"p_trip_dead_miles": number,"p_trip_km": number }; Returns: undefined
                           },
"mark_customer_reached":
{ Args: { "p_actor": string,"p_order_id": string,"p_restaurant_id": string,"p_rider_id": string }; Returns: {
              "report_id": string,"status": string
            }[]
                           },
"open_unreachable_report":
{ Args: { "p_kind": string,"p_lat": number,"p_lng": number,"p_order_id": string,"p_restaurant_id": string,"p_rider_id": string }; Returns: {
              "cancel_due_at": string,"first_call_at": string,"report_id": string,"report_kind": string,"reported_at": string,"status": string
            }[]
                           },
"pgp_armor_headers":
{ Args: { "": string }; Returns: Record<string, unknown>[]
                           },
"provision_tenant":
{ Args: { "p_latitude"?: number,"p_longitude"?: number,"p_name": string,"p_slug": string }; Returns: string
                           } |
{ Args: { "p_menu": Json,"p_name": string,"p_owner_email": string,"p_owner_password_hash": string,"p_settings": Json,"p_slug": string }; Returns: Json
                           },
"purge_old_rider_locations":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"purge_rider_offer_rejections":
{ Args: { "p_cutoff": string }; Returns: number
                           },
"get_customer_unavailable_case":
{ Args: { "p_order_id": string,"p_restaurant_id": string }; Returns: {
              "alert_error": string | null,"alert_sent_at": string | null,"alert_status": string | null,"attempt_count": number,"declared_at": string | null,"dispute_status": string,"evidence_purged_at": string | null,"evidence_uploaded_at": string | null,"last_attempt_at": string | null,"outcome": string | null,"report_id": string,"resolution_note": string | null,"resolved_at": string | null,"resolved_by": string | null,"status": string,"wait_expires_at": string,"wait_started_at": string
            }[]
                           },
"record_customer_arrival":
{ Args: { "p_order_id": string,"p_restaurant_id": string,"p_rider_id": string }; Returns: {
              "arrival_at": string | null,"arrival_lat": number | null,"arrival_lng": number | null,"reason": string | null,"result": string
            }[]
                           },
"record_customer_call_attempt":
{ Args: { "p_order_id": string,"p_restaurant_id": string,"p_rider_id": string }; Returns: {
              "attempt_count": number | null,"attempt_id": string | null,"attempted_at": string | null,"reason": string | null,"result": string,"sequence": number | null
            }[]
                           },
"attach_customer_unavailable_evidence":
{ Args: { "p_content_type": string,"p_object_path": string,"p_order_id": string,"p_restaurant_id": string,"p_rider_id": string,"p_size": number }; Returns: {
              "case_id": string | null,"evidence_content_type": string | null,"evidence_object_path": string | null,"evidence_size_bytes": number | null,"evidence_uploaded_at": string | null,"reason": string | null,"result": string,"wait_expires_at": string | null
            }[]
                           },
"list_expired_customer_unavailable_evidence":
{ Args: { "p_limit"?: number,"p_restaurant_id": string }; Returns: {
              "case_id": string,"dispute_closed_at": string | null,"evidence_object_path": string,"order_id": string,"resolved_at": string
            }[]
                           },
"mark_customer_unavailable_evidence_purged":
{ Args: { "p_case_id": string,"p_expected_path": string,"p_restaurant_id": string }; Returns: {
              "purged": boolean
            }[]
                           },
"set_customer_unavailable_dispute":
{ Args: { "p_open": boolean,"p_order_id": string,"p_restaurant_id": string }; Returns: {
              "case_id": string | null,"dispute_closed_at": string | null,"dispute_opened_at": string | null,"dispute_status": string | null,"reason": string | null,"result": string
            }[]
                           },
"start_customer_unavailable_wait":
{ Args: { "p_order_id": string,"p_restaurant_id": string,"p_rider_id": string }; Returns: {
              "alert_outbox_id": string | null,"alert_status": string | null,"case_id": string | null,"declared_at": string | null,"outcome": string | null,"reason": string | null,"resolved_at": string | null,"result": string,"status": string | null,"wait_expires_at": string | null,"wait_started_at": string | null
            }[]
                           },
"record_customer_call":
{ Args: { "p_is_retry"?: boolean,"p_lat": number,"p_lng": number,"p_order_id": string,"p_restaurant_id": string,"p_rider_id": string }; Returns: {
              "cancel_due_at": string,"first_call_at": string,"report_id": string,"retry_call_at": string,"status": string
            }[]
                           },
"record_pickup_code_failure":
{ Args: { "p_lockout_seconds": number,"p_max_attempts": number,"p_order_id": string }; Returns: {
              "attempts": number,"locked_until": string
            }[]
                           } |
{ Args: { "p_lockout_seconds": number,"p_max_attempts": number,"p_order_id": string,"p_restaurant_id": string }; Returns: {
              "attempts": number,"locked_until": string
            }[]
                           },
"record_recovery_otp_failure":
{ Args: { "p_id": string,"p_restaurant_id": string }; Returns: undefined
                           },
"record_rider_location":
{ Args: { "p_lat": number,"p_lng": number,"p_order_stamps"?: Json,"p_restaurant_id": string,"p_rider_id": string }; Returns: undefined
                           } |
{ Args: { "p_lat": number,"p_lng": number,"p_order_stamps"?: Json,"p_rider_id": string }; Returns: undefined
                           },
"record_unreachable_retry":
{ Args: { "p_actor": string,"p_lat": number,"p_lng": number,"p_order_id": string,"p_reached": boolean,"p_restaurant_id": string,"p_rider_id": string }; Returns: {
              "cancel_due_at": string,"report_id": string,"retry_call_at": string,"status": string
            }[]
                           },
"redeem_rider_join_code":
{ Args: { "p_code_hash": string,"p_restaurant_id": string,"p_rider_id": string }; Returns: {
              "epoch": number,"membership_id": string,"outcome": string
            }[]
                           },
"resolve_customer_unreachable":
{ Args: { "p_actor": string,"p_cancellation_fee": number,"p_clock_started_at": string,"p_note": string,"p_order_id": string,"p_refund_amount": number,"p_report_kind": string,"p_require_report": boolean,"p_resolution": string,"p_restaurant_id": string,"p_rider_id": string,"p_set_prepaid_only": boolean }; Returns: {
              "outcome": string,"payment_method": string,"refund_amount": number,"report_id": string,"return_id": string,"rider_earning": number
            }[]
                           },
"settle_rider_week":
{ Args: { "p_delivered_base_pay"?: number,"p_delivered_peak_pay"?: number,"p_delivered_return_pay"?: number,"p_notes": string,"p_restaurant_id": string,"p_rider_id": string,"p_total_amount": number,"p_total_bonus": number,"p_total_deliveries": number,"p_total_earnings": number,"p_week_end": string,"p_week_start": string }; Returns: number
                           } |
{ Args: { "p_notes": string,"p_rider_id": string,"p_total_amount": number,"p_total_bonus": number,"p_total_deliveries": number,"p_total_earnings": number,"p_week_end": string,"p_week_start": string }; Returns: number
                           },
"verify_delivery_code":
{ Args: { "p_code_hash": string,"p_order_id": string,"p_rider_id": string }; Returns: {
              "attempts_remaining": number,"locked_until": string,"status": string
            }[]
                           } |
{ Args: { "p_code_hash": string,"p_order_id": string,"p_restaurant_id": string,"p_rider_id": string }; Returns: {
              "attempts_remaining": number,"locked_until": string,"status": string
            }[]
                           },
"verify_pickup_code":
{ Args: { "p_order_id": string,"p_rider_id": string }; Returns: {
              "dispatched": boolean,"order_id": string
            }[]
                           } |
{ Args: { "p_code_hash": string,"p_order_id": string,"p_restaurant_id": string,"p_rider_id": string }; Returns: {
              "dispatched": boolean,"order_id": string
            }[]
                           }
"cancel_order_batch_cleanup":
{ Args: { "p_order_id": string,"p_restaurant_id": string,"p_survivor_base_pay"?: number | null,"p_survivor_duration_seconds"?: number | null,"p_survivor_earning"?: number | null,"p_survivor_eta_minutes"?: number | null,"p_survivor_return_pay"?: number | null }; Returns: {
              "batch_deleted": boolean,"ok": boolean,"reason": string | null,"survivor_order_id": string | null
            }[]
                           },
"cancel_order_batch_cleanup_v2":
{ Args: { "p_expected_base_rate_per_km"?: number | null,"p_expected_peak_pay_amount"?: number | null,"p_expected_peak_pay_enabled"?: boolean | null,"p_expected_peak_pay_end"?: string | null,"p_expected_peak_pay_start"?: string | null,"p_expected_return_pay_enabled"?: boolean | null,"p_expected_return_pay_per_km"?: number | null,"p_expected_survivor_distance_km"?: number | null,"p_expected_survivor_duration_seconds"?: number | null,"p_expected_survivor_eta_minutes"?: number | null,"p_expected_survivor_id"?: string | null,"p_expected_survivor_lat"?: number | null,"p_expected_survivor_lng"?: number | null,"p_expected_survivor_prep_deadline"?: string | null,"p_expected_survivor_rider_base_pay"?: number | null,"p_expected_survivor_rider_earning"?: number | null,"p_expected_survivor_rider_peak_pay"?: number | null,"p_expected_survivor_rider_return_pay"?: number | null,"p_expected_survivor_status"?: string | null,"p_order_id": string,"p_restaurant_id": string,"p_survivor_base_pay"?: number | null,"p_survivor_duration_seconds"?: number | null,"p_survivor_earning"?: number | null,"p_survivor_eta_minutes"?: number | null,"p_survivor_return_pay"?: number | null }; Returns: {
              "batch_deleted": boolean,"ok": boolean,"reason": string | null,"survivor_order_id": string | null
            }[]
                           },
"dispatch_order_pickup":
{ Args: { "p_dispatched_by"?: string,"p_order_id": string,"p_restaurant_id": string }; Returns: {
              "dispatched": boolean,"order_id": string,"reason": string | null
            }[]
                           },
"dispatch_order_pickup_v2":
{ Args: { "p_dispatched_by"?: string,"p_order_id": string,"p_restaurant_id": string,"p_solo_metrics"?: Json | null }; Returns: {
              "dispatched": boolean,"order_id": string,"reason": string | null
            }[]
                           },
"normalize_invalid_prepickup_batch":
{ Args: { "p_apply"?: boolean | null,"p_batch_id": string,"p_restaurant_id": string,"p_solo_metrics"?: Json | null }; Returns: boolean
                           },
"normalize_invalid_prepickup_batch_v2":
{ Args: { "p_apply"?: boolean | null,"p_batch_id": string,"p_metrics"?: Json | null,"p_restaurant_id": string }; Returns: {
              "normalized": boolean,"ok": boolean,"reason": string | null
            }[]
                           },
"report_pickup_issue":
{ Args: { "p_order_id": string,"p_restaurant_id": string,"p_rider_id": string,"p_survivor_base_pay"?: number | null,"p_survivor_duration_seconds"?: number | null,"p_survivor_earning"?: number | null,"p_survivor_eta_minutes"?: number | null,"p_survivor_return_pay"?: number | null }; Returns: {
              "batch_deleted": boolean,"ok": boolean,"reason": string | null,"released_order_id": string | null,"survivor_order_id": string | null
            }[]
                           },
"report_pickup_issue_v2":
{ Args: { "p_expected_base_rate_per_km"?: number | null,"p_expected_peak_pay_amount"?: number | null,"p_expected_peak_pay_enabled"?: boolean | null,"p_expected_peak_pay_end"?: string | null,"p_expected_peak_pay_start"?: string | null,"p_expected_return_pay_enabled"?: boolean | null,"p_expected_return_pay_per_km"?: number | null,"p_expected_survivor_distance_km"?: number | null,"p_expected_survivor_duration_seconds"?: number | null,"p_expected_survivor_eta_minutes"?: number | null,"p_expected_survivor_id"?: string | null,"p_expected_survivor_lat"?: number | null,"p_expected_survivor_lng"?: number | null,"p_expected_survivor_prep_deadline"?: string | null,"p_expected_survivor_rider_base_pay"?: number | null,"p_expected_survivor_rider_earning"?: number | null,"p_expected_survivor_rider_peak_pay"?: number | null,"p_expected_survivor_rider_return_pay"?: number | null,"p_expected_survivor_status"?: string | null,"p_order_id": string,"p_restaurant_id": string,"p_rider_id": string,"p_survivor_base_pay"?: number | null,"p_survivor_duration_seconds"?: number | null,"p_survivor_earning"?: number | null,"p_survivor_eta_minutes"?: number | null,"p_survivor_return_pay"?: number | null }; Returns: {
              "batch_deleted": boolean,"ok": boolean,"reason": string | null,"released_order_id": string | null,"survivor_order_id": string | null
            }[]
                           },
"verify_order_pickup_code":
{ Args: { "p_order_id": string,"p_restaurant_id": string,"p_rider_id": string }; Returns: {
              "dispatched": boolean,"order_id": string,"reason": string | null
            }[]
                           },
"verify_order_pickup_code_v2":
{ Args: { "p_order_id": string,"p_restaurant_id": string,"p_rider_id": string,"p_solo_metrics"?: Json | null }; Returns: {
              "dispatched": boolean,"order_id": string,"reason": string | null
            }[]
                           },
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            
          }
        }
} as const
