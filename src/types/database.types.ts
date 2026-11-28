export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      admin_session_state: {
        Row: {
          id: string
          token_version: number
          updated_at: string
        }
        Insert: {
          id: string
          token_version?: number
          updated_at?: string
        }
        Update: {
          id?: string
          token_version?: number
          updated_at?: string
        }
        Relationships: []
      }
      addon_groups: {
        Row: {
          created_at: string
          id: string
          max_selections: number | null
          min_selections: number
          name: string
          petpooja_id: string | null
          restaurant_id: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          max_selections?: number | null
          min_selections?: number
          name: string
          petpooja_id?: string | null
          restaurant_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          max_selections?: number | null
          min_selections?: number
          name?: string
          petpooja_id?: string | null
          restaurant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "addon_groups_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      addon_items: {
        Row: {
          addon_group_id: string | null
          created_at: string
          id: string
          is_available: boolean
          name: string
          petpooja_id: string | null
          price: number
          restaurant_id: string | null
          updated_at: string
        }
        Insert: {
          addon_group_id?: string | null
          created_at?: string
          id?: string
          is_available?: boolean
          name: string
          petpooja_id?: string | null
          price?: number
          restaurant_id?: string | null
          updated_at?: string
        }
        Update: {
          addon_group_id?: string | null
          created_at?: string
          id?: string
          is_available?: boolean
          name?: string
          petpooja_id?: string | null
          price?: number
          restaurant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "addon_items_addon_group_id_fkey"
            columns: ["addon_group_id"]
            isOneToOne: false
            referencedRelation: "addon_groups"
            referencedColumns: ["id"]
          },
        ]
      }
      app_settings: {
        Row: {
          delivery_enabled: boolean | null
          delivery_fee_after_5_base: string
          delivery_fee_after_5_per_km: string
          delivery_fee_upto_2_km: string
          delivery_fee_upto_3_km: string
          delivery_fee_upto_5_km: string
          id: string
          max_delivery_radius: number | null
          rating_display_threshold: number
          resto_lat: number | null
          resto_lng: number | null
          rider_pay_per_km: number
          rider_pay_up_to_2_km: number
          rider_pay_up_to_3_5_km: number
          updated_at: string | null
        }
        Insert: {
          delivery_enabled?: boolean | null
          delivery_fee_after_5_base?: string
          delivery_fee_after_5_per_km?: string
          delivery_fee_upto_2_km?: string
          delivery_fee_upto_3_km?: string
          delivery_fee_upto_5_km?: string
          id?: string
          max_delivery_radius?: number | null
          rating_display_threshold?: number
          resto_lat?: number | null
          resto_lng?: number | null
          rider_pay_per_km?: number
          rider_pay_up_to_2_km?: number
          rider_pay_up_to_3_5_km?: number
          updated_at?: string | null
        }
        Update: {
          delivery_enabled?: boolean | null
          delivery_fee_after_5_base?: string
          delivery_fee_after_5_per_km?: string
          delivery_fee_upto_2_km?: string
          delivery_fee_upto_3_km?: string
          delivery_fee_upto_5_km?: string
          id?: string
          max_delivery_radius?: number | null
          rating_display_threshold?: number
          resto_lat?: number | null
          resto_lng?: number | null
          rider_pay_per_km?: number
          rider_pay_up_to_2_km?: number
          rider_pay_up_to_3_5_km?: number
          updated_at?: string | null
        }
        Relationships: []
      }
      attributes: {
        Row: {
          color: string
          created_at: string
          id: string
          name: string
          restaurant_id: string | null
        }
        Insert: {
          color: string
          created_at?: string
          id?: string
          name: string
          restaurant_id?: string | null
        }
        Update: {
          color?: string
          created_at?: string
          id?: string
          name?: string
          restaurant_id?: string | null
        }
        Relationships: []
      }
      batches: {
        Row: {
          completed_at: string | null
          created_at: string
          created_by: string | null
          id: string
          order_ids: string[]
          rider_id: string | null
          rider_phone: string | null
          started_at: string | null
          status: string | null
          stop_order: Json
          tracking_url: string | null
          trip_dead_miles: number | null
          trip_distance_km: number | null
          restaurant_id: string
        }
        Insert: {
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          order_ids?: string[]
          rider_id?: string | null
          rider_phone?: string | null
          started_at?: string | null
          status?: string | null
          stop_order?: Json
          tracking_url?: string | null
          trip_dead_miles?: number | null
          trip_distance_km?: number | null
          restaurant_id?: string
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          order_ids?: string[]
          rider_id?: string | null
          rider_phone?: string | null
          started_at?: string | null
          status?: string | null
          stop_order?: Json
          tracking_url?: string | null
          trip_dead_miles?: number | null
          trip_distance_km?: number | null
          restaurant_id?: string
        }
        Relationships: []
      }
      categories: {
        Row: {
          created_at: string | null
          display_order: number | null
          id: string
          is_active: boolean | null
          name: string
          restaurant_id: string | null
        }
        Insert: {
          created_at?: string | null
          display_order?: number | null
          id?: string
          is_active?: boolean | null
          name: string
          restaurant_id?: string | null
        }
        Update: {
          created_at?: string | null
          display_order?: number | null
          id?: string
          is_active?: boolean | null
          name?: string
          restaurant_id?: string | null
        }
        Relationships: []
      }
      cron_heartbeats: {
        Row: {
          last_detail: string | null
          last_run_at: string
          last_status: string
          name: string
          updated_at: string
        }
        Insert: {
          last_detail?: string | null
          last_run_at?: string
          last_status: string
          name: string
          updated_at?: string
        }
        Update: {
          last_detail?: string | null
          last_run_at?: string
          last_status?: string
          name?: string
          updated_at?: string
        }
        Relationships: []
      }
      customers: {
        Row: {
          address: string | null
          created_at: string | null
          id: string
          name: string | null
          phone: string
          total_orders: number | null
          updated_at: string | null
          restaurant_id: string
        }
        Insert: {
          address?: string | null
          created_at?: string | null
          id?: string
          name?: string | null
          phone: string
          total_orders?: number | null
          updated_at?: string | null
          restaurant_id?: string
        }
        Update: {
          address?: string | null
          created_at?: string | null
          id?: string
          name?: string | null
          phone?: string
          total_orders?: number | null
          updated_at?: string | null
          restaurant_id?: string
        }
        Relationships: []
      }
      delivery_assignments: {
        Row: {
          assigned_at: string
          delivered_at: string | null
          id: string
          order_id: string | null
          picked_at: string | null
          rider_id: string | null
          status: string
          restaurant_id: string
        }
        Insert: {
          assigned_at?: string
          delivered_at?: string | null
          id?: string
          order_id?: string | null
          picked_at?: string | null
          rider_id?: string | null
          status?: string
          restaurant_id?: string
        }
        Update: {
          assigned_at?: string
          delivered_at?: string | null
          id?: string
          order_id?: string | null
          picked_at?: string | null
          rider_id?: string | null
          status?: string
          restaurant_id?: string
        }
        Relationships: []
      }
      dish_ratings: {
        Row: {
          comment: string | null
          created_at: string
          id: string
          menu_item_id: string | null
          order_id: string
          rating: number
          restaurant_id: string
        }
        Insert: {
          comment?: string | null
          created_at?: string
          id?: string
          menu_item_id?: string | null
          order_id: string
          rating: number
          restaurant_id?: string
        }
        Update: {
          comment?: string | null
          created_at?: string
          id?: string
          menu_item_id?: string | null
          order_id?: string
          rating?: number
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "dish_ratings_menu_item_id_fkey"
            columns: ["menu_item_id"]
            isOneToOne: false
            referencedRelation: "menu_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dish_ratings_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      items: {
        Row: {
          category_id: string | null
          created_at: string
          description: string | null
          id: string
          image_url: string | null
          is_available: boolean
          name: string
          petpooja_id: string | null
          price: number
          restaurant_id: string | null
          sort_order: number
          updated_at: string
        }
        Insert: {
          category_id?: string | null
          created_at?: string
          description?: string | null
          id?: string
          image_url?: string | null
          is_available?: boolean
          name: string
          petpooja_id?: string | null
          price: number
          restaurant_id?: string | null
          sort_order?: number
          updated_at?: string
        }
        Update: {
          category_id?: string | null
          created_at?: string
          description?: string | null
          id?: string
          image_url?: string | null
          is_available?: boolean
          name?: string
          petpooja_id?: string | null
          price?: number
          restaurant_id?: string | null
          sort_order?: number
          updated_at?: string
        }
        Relationships: []
      }
      menu_items: {
        Row: {
          category?: string
          category_id: string | null
          created_at: string | null
          description: string | null
          id: string
          image_url: string | null
          is_available: boolean | null
          is_veg: boolean | null
          name: string
          price: number
          restaurant_id: string | null
          tags: Json | null
          updated_at: string | null
        }
        Insert: {
          category?: string
          category_id?: string | null
          created_at?: string | null
          description?: string | null
          id?: string
          image_url?: string | null
          is_available?: boolean | null
          is_veg?: boolean | null
          name: string
          price: number
          restaurant_id?: string | null
          tags?: Json | null
          updated_at?: string | null
        }
        Update: {
          category?: string
          category_id?: string | null
          created_at?: string | null
          description?: string | null
          id?: string
          image_url?: string | null
          is_available?: boolean | null
          is_veg?: boolean | null
          name?: string
          price?: number
          restaurant_id?: string | null
          tags?: Json | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "menu_items_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
        ]
      }
      order_items: {
        Row: {
          created_at: string | null
          id: string
          menu_item_id: string | null
          order_id: string | null
          price_at_order: number
          quantity: number
          restaurant_id: string
        }
        Insert: {
          created_at?: string | null
          id?: string
          menu_item_id?: string | null
          order_id?: string | null
          price_at_order: number
          quantity: number
          restaurant_id?: string
        }
        Update: {
          created_at?: string | null
          id?: string
          menu_item_id?: string | null
          order_id?: string | null
          price_at_order?: number
          quantity?: number
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_items_menu_item_id_fkey"
            columns: ["menu_item_id"]
            isOneToOne: false
            referencedRelation: "menu_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      offers: {
        Row: {
          active: boolean
          config: Json
          created_at: string | null
          end_time: string | null
          id: string
          label: string | null
          restaurant_id: string | null
          start_time: string | null
          type: string
          updated_at: string | null
        }
        Insert: {
          active?: boolean
          config?: Json
          created_at?: string | null
          end_time?: string | null
          id?: string
          label?: string | null
          restaurant_id?: string | null
          start_time?: string | null
          type: string
          updated_at?: string | null
        }
        Update: {
          active?: boolean
          config?: Json
          created_at?: string | null
          end_time?: string | null
          id?: string
          label?: string | null
          restaurant_id?: string | null
          start_time?: string | null
          type?: string
          updated_at?: string | null
        }
        Relationships: []
      }
      order_pickup_otps: {
        Row: {
          attempts: number
          created_at: string
          expires_at: string
          locked_until: string | null
          order_id: string
          otp_code: string
          otp_code_enc: string | null
          updated_at: string
          restaurant_id: string
        }
        Insert: {
          attempts?: number
          created_at?: string
          expires_at: string
          locked_until?: string | null
          order_id: string
          otp_code: string
          otp_code_enc?: string | null
          updated_at?: string
          restaurant_id?: string
        }
        Update: {
          attempts?: number
          created_at?: string
          expires_at?: string
          locked_until?: string | null
          order_id?: string
          otp_code?: string
          otp_code_enc?: string | null
          updated_at?: string
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_pickup_otps_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_returns: {
        Row: {
          batch_id: string | null
          confirmed_at: string | null
          confirmed_by: string | null
          created_at: string
          force_closed_at: string | null
          handed_back_at: string | null
          id: string
          notes: string | null
          order_id: string
          restaurant_id: string | null
          return_leg_earning: number
          rider_id: string
          status: string
        }
        Insert: {
          batch_id?: string | null
          confirmed_at?: string | null
          confirmed_by?: string | null
          created_at?: string
          force_closed_at?: string | null
          handed_back_at?: string | null
          id?: string
          notes?: string | null
          order_id: string
          restaurant_id?: string | null
          return_leg_earning?: number
          rider_id: string
          status?: string
        }
        Update: {
          batch_id?: string | null
          confirmed_at?: string | null
          confirmed_by?: string | null
          created_at?: string
          force_closed_at?: string | null
          handed_back_at?: string | null
          id?: string
          notes?: string | null
          order_id?: string
          restaurant_id?: string | null
          return_leg_earning?: number
          rider_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_returns_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_returns_rider_id_fkey"
            columns: ["rider_id"]
            isOneToOne: false
            referencedRelation: "riders"
            referencedColumns: ["id"]
          },
        ]
      }
      // hand-appended: regenerate with supabase gen types when local stack available
      order_return_otps: {
        Row: {
          attempts: number
          created_at: string
          expires_at: string | null
          locked_until: string | null
          order_id: string
          otp_code: string
          otp_code_enc: string | null
          updated_at: string
          restaurant_id: string
        }
        Insert: {
          attempts?: number
          created_at?: string
          expires_at?: string | null
          locked_until?: string | null
          order_id: string
          otp_code: string
          otp_code_enc?: string | null
          updated_at?: string
          restaurant_id?: string
        }
        Update: {
          attempts?: number
          created_at?: string
          expires_at?: string | null
          locked_until?: string | null
          order_id?: string
          otp_code?: string
          otp_code_enc?: string | null
          updated_at?: string
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_return_otps_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      orders: {
        Row: {
          accepted_at: string | null
          applied_offers: Json | null
          batch_id: string | null
          batch_index: number | null
          created_at: string | null
          customer_name: string
          customer_phone: string
          delivered_at: string | null
          delivery_address: string
          delivery_coordinates: Json | null
          delivery_fee: number | null
          discount_amount: number | null
          distance_km: number | null
          duration_seconds: number | null
          eta_last_updated: string | null
          eta_minutes: number | null
          food_ready_at: string | null
          friendly_id: string | null
          id: string
          items: Json
          last_location_timestamp: string | null
          lat: number | null
          latest_lat: number | null
          latest_lng: number | null
          lng: number | null
          manual_dispatch: boolean | null
          manual_dispatch_note: string | null
          order_status: string | null
          payment_method: string
          payment_status: string | null
          prep_deadline: string | null
          razorpay_order_id: string | null
          razorpay_payment_id: string | null
          restaurant_id: string | null
          rider_accepted_at: string | null
          rider_earning: number | null
          rider_id: string | null
          rider_phone: string | null
          rider_started_at: string | null
          route_fetched_at: string | null
          route_polyline: string | null
          total_amount: number
          tracking_url: string | null
          updated_at: string | null
          cancelled_by: string | null
          cancel_reason: string | null
          customer_help_message: string | null
          refund_status: string | null
          deleted_at: string | null
          idempotency_key: string | null
          rapido_booked_at: string | null
          auto_completed_at: string | null
          awaiting_pickup_otp_at: string | null
          pickup_otp_verified_at: string | null
          delivery_override_at: string | null
          delivery_override_reason: string | null
          delivery_override_by: string | null
          cancellation_stage: number | null
          cancellation_refund_amount: number | null
          tax_amount: number
          tax_rate: number
        }
        Insert: {
          accepted_at?: string | null
          applied_offers?: Json | null
          batch_id?: string | null
          batch_index?: number | null
          created_at?: string | null
          customer_name: string
          customer_phone: string
          delivered_at?: string | null
          delivery_address: string
          delivery_coordinates?: Json | null
          delivery_fee?: number | null
          discount_amount?: number | null
          distance_km?: number | null
          duration_seconds?: number | null
          eta_last_updated?: string | null
          eta_minutes?: number | null
          food_ready_at?: string | null
          friendly_id?: string | null
          id?: string
          items: Json
          last_location_timestamp?: string | null
          lat?: number | null
          latest_lat?: number | null
          latest_lng?: number | null
          lng?: number | null
          manual_dispatch?: boolean | null
          manual_dispatch_note?: string | null
          order_status?: string | null
          payment_method: string
          payment_status?: string | null
          prep_deadline?: string | null
          razorpay_order_id?: string | null
          razorpay_payment_id?: string | null
          restaurant_id?: string | null
          rider_accepted_at?: string | null
          rider_earning?: number | null
          rider_id?: string | null
          rider_phone?: string | null
          rider_started_at?: string | null
          route_fetched_at?: string | null
          route_polyline?: string | null
          total_amount: number
          tracking_url?: string | null
          updated_at?: string | null
          cancelled_by?: string | null
          cancel_reason?: string | null
          customer_help_message?: string | null
          refund_status?: string | null
          deleted_at?: string | null
          idempotency_key?: string | null
          rapido_booked_at?: string | null
          auto_completed_at?: string | null
          awaiting_pickup_otp_at?: string | null
          pickup_otp_verified_at?: string | null
          delivery_override_at?: string | null
          delivery_override_reason?: string | null
          delivery_override_by?: string | null
          cancellation_stage?: number | null
          cancellation_refund_amount?: number | null
          tax_amount?: number
          tax_rate?: number
        }
        Update: {
          accepted_at?: string | null
          applied_offers?: Json | null
          batch_id?: string | null
          batch_index?: number | null
          created_at?: string | null
          customer_name?: string
          customer_phone?: string
          delivered_at?: string | null
          delivery_address?: string
          delivery_coordinates?: Json | null
          delivery_fee?: number | null
          discount_amount?: number | null
          distance_km?: number | null
          duration_seconds?: number | null
          eta_last_updated?: string | null
          eta_minutes?: number | null
          food_ready_at?: string | null
          friendly_id?: string | null
          id?: string
          items?: Json
          last_location_timestamp?: string | null
          lat?: number | null
          latest_lat?: number | null
          latest_lng?: number | null
          lng?: number | null
          manual_dispatch?: boolean | null
          manual_dispatch_note?: string | null
          order_status?: string | null
          payment_method?: string
          payment_status?: string | null
          prep_deadline?: string | null
          razorpay_order_id?: string | null
          razorpay_payment_id?: string | null
          restaurant_id?: string | null
          rider_accepted_at?: string | null
          rider_earning?: number | null
          rider_id?: string | null
          rider_phone?: string | null
          rider_started_at?: string | null
          route_fetched_at?: string | null
          route_polyline?: string | null
          total_amount?: number
          tracking_url?: string | null
          updated_at?: string | null
          cancelled_by?: string | null
          cancel_reason?: string | null
          customer_help_message?: string | null
          refund_status?: string | null
          deleted_at?: string | null
          idempotency_key?: string | null
          rapido_booked_at?: string | null
          auto_completed_at?: string | null
          awaiting_pickup_otp_at?: string | null
          pickup_otp_verified_at?: string | null
          delivery_override_at?: string | null
          delivery_override_reason?: string | null
          delivery_override_by?: string | null
          cancellation_stage?: number | null
          cancellation_refund_amount?: number | null
          tax_amount?: number
          tax_rate?: number
        }
        Relationships: [
          {
            foreignKeyName: "orders_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_rider_id_fkey"
            columns: ["rider_id"]
            isOneToOne: false
            referencedRelation: "riders"
            referencedColumns: ["id"]
          },
        ]
      }
      payments: {
        Row: {
          amount: number
          created_at: string
          id: string
          method: string
          order_id: string | null
          razorpay_order_id: string | null
          razorpay_payment_id: string | null
          razorpay_signature: string | null
          status: string
          updated_at: string
          restaurant_id: string
        }
        Insert: {
          amount: number
          created_at?: string
          id?: string
          method: string
          order_id?: string | null
          razorpay_order_id?: string | null
          razorpay_payment_id?: string | null
          razorpay_signature?: string | null
          status?: string
          updated_at?: string
          restaurant_id?: string
        }
        Update: {
          amount?: number
          created_at?: string
          id?: string
          method?: string
          order_id?: string | null
          razorpay_order_id?: string | null
          razorpay_payment_id?: string | null
          razorpay_signature?: string | null
          status?: string
          updated_at?: string
          restaurant_id?: string
        }
        Relationships: []
      }
      restaurant_payment_settings: {
        Row: {
          razorpay_key_id: string | null
          razorpay_key_secret: string | null
          restaurant_id: string
          updated_at: string
          webhook_secret: string | null
        }
        Insert: {
          razorpay_key_id?: string | null
          razorpay_key_secret?: string | null
          restaurant_id: string
          updated_at?: string
          webhook_secret?: string | null
        }
        Update: {
          razorpay_key_id?: string | null
          razorpay_key_secret?: string | null
          restaurant_id?: string
          updated_at?: string
          webhook_secret?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "restaurant_payment_settings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      restaurant_profile: {
        Row: {
          address: string | null
          bill_footer: string | null
          city: string | null
          email: string | null
          fssai_license: string | null
          gst_rate: number
          gstin: string | null
          iso_license: string | null
          tax_enabled: boolean
          name: string | null
          phone: string | null
          pincode: string | null
          restaurant_id: string
          state: string | null
          updated_at: string
        }
        Insert: {
          address?: string | null
          bill_footer?: string | null
          city?: string | null
          email?: string | null
          fssai_license?: string | null
          gst_rate?: number
          gstin?: string | null
          iso_license?: string | null
          tax_enabled?: boolean
          name?: string | null
          phone?: string | null
          pincode?: string | null
          restaurant_id: string
          state?: string | null
          updated_at?: string
        }
        Update: {
          address?: string | null
          bill_footer?: string | null
          city?: string | null
          email?: string | null
          fssai_license?: string | null
          gst_rate?: number
          gstin?: string | null
          iso_license?: string | null
          tax_enabled?: boolean
          name?: string | null
          phone?: string | null
          pincode?: string | null
          restaurant_id?: string
          state?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "restaurant_profile_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      restaurant_settings: {
        Row: {
          auto_reject_minutes: number | null
          id: number
          online_status: boolean | null
          prep_time_minutes: number | null
          updated_at: string | null
          min_order_amount: number | null
          open_time: string | null
          close_time: string | null
        }
        Insert: {
          auto_reject_minutes?: number | null
          id?: number
          online_status?: boolean | null
          prep_time_minutes?: number | null
          updated_at?: string | null
          min_order_amount?: number | null
          open_time?: string | null
          close_time?: string | null
        }
        Update: {
          auto_reject_minutes?: number | null
          id?: number
          online_status?: boolean | null
          prep_time_minutes?: number | null
          updated_at?: string | null
          min_order_amount?: number | null
          open_time?: string | null
          close_time?: string | null
        }
        Relationships: []
      }
      restaurant_settings_v2: {
        Row: {
          auto_reject_minutes: number
          close_time: string | null
          created_at: string
          delivery_enabled: boolean
          max_delivery_radius: number
          min_order_amount: number
          open_time: string | null
          prep_time_minutes: number
          rating_display_threshold: number
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          auto_reject_minutes?: number
          close_time?: string | null
          created_at?: string
          delivery_enabled?: boolean
          max_delivery_radius?: number
          min_order_amount?: number
          open_time?: string | null
          prep_time_minutes?: number
          rating_display_threshold?: number
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          auto_reject_minutes?: number
          close_time?: string | null
          created_at?: string
          delivery_enabled?: boolean
          max_delivery_radius?: number
          min_order_amount?: number
          open_time?: string | null
          prep_time_minutes?: number
          rating_display_threshold?: number
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "restaurant_settings_v2_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      restaurants: {
        Row: {
          active: boolean | null
          address: string | null
          created_at: string
          currency: string
          custom_domain: string | null
          slug: string | null
          status: string
          timezone: string
          id: string
          included_orders: number | null
          is_open: boolean
          latitude: number | null
          longitude: number | null
          name: string
          overage_rate: number | null
          phone: string | null
          plan_expiry: string | null
          plan_id: string | null
          restaurant_id: string | null
          updated_at: string
        }
        Insert: {
          active?: boolean | null
          address?: string | null
          created_at?: string
          currency?: string
          custom_domain?: string | null
          slug?: string | null
          status?: string
          timezone?: string
          id?: string
          included_orders?: number | null
          is_open?: boolean
          latitude?: number | null
          longitude?: number | null
          name: string
          overage_rate?: number | null
          phone?: string | null
          plan_expiry?: string | null
          plan_id?: string | null
          restaurant_id?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean | null
          address?: string | null
          created_at?: string
          currency?: string
          custom_domain?: string | null
          slug?: string | null
          status?: string
          timezone?: string
          id?: string
          included_orders?: number | null
          is_open?: boolean
          latitude?: number | null
          longitude?: number | null
          name?: string
          overage_rate?: number | null
          phone?: string | null
          plan_expiry?: string | null
          plan_id?: string | null
          restaurant_id?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      rider_locations: {
        Row: {
          created_at: string
          id: number
          lat: number
          lng: number
          location: Json
          restaurant_id: string
          rider_id: string
        }
        Insert: {
          created_at?: string
          id?: number
          lat: number
          lng: number
          location: Json
          restaurant_id: string
          rider_id: string
        }
        Update: {
          created_at?: string
          id?: number
          lat?: number
          lng?: number
          location?: Json
          restaurant_id?: string
          rider_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "rider_locations_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rider_locations_rider_id_fkey"
            columns: ["rider_id"]
            isOneToOne: false
            referencedRelation: "riders"
            referencedColumns: ["id"]
          },
        ]
      }
      push_subscriptions: {
        Row: {
          auth: string | null
          created_at: string
          error_count: number
          id: string
          last_error_at: string | null
          p256dh: string | null
          platform: string
          rider_id: string
          token: string
          updated_at: string
        }
        Insert: {
          auth?: string | null
          created_at?: string
          error_count?: number
          id?: string
          last_error_at?: string | null
          p256dh?: string | null
          platform: string
          rider_id: string
          token: string
          updated_at?: string
        }
        Update: {
          auth?: string | null
          created_at?: string
          error_count?: number
          id?: string
          last_error_at?: string | null
          p256dh?: string | null
          platform?: string
          rider_id?: string
          token?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "push_subscriptions_rider_id_fkey"
            columns: ["rider_id"]
            isOneToOne: false
            referencedRelation: "riders"
            referencedColumns: ["id"]
          },
        ]
      }
      riders: {
        Row: {
          created_at: string
          current_location: Json | null
          id: string
          is_active: boolean | null
          is_online: boolean | null
          location_updated_at: string | null
          name: string
          password_hash: string
          phone: string
          status: string | null
          total_deliveries: number | null
          total_earnings: number | null
          total_settled: number | null
          token_version: number
          username: string
        }
        Insert: {
          created_at?: string
          current_location?: Json | null
          id?: string
          is_active?: boolean | null
          is_online?: boolean | null
          location_updated_at?: string | null
          name: string
          password_hash: string
          phone: string
          status?: string | null
          total_deliveries?: number | null
          total_earnings?: number | null
          total_settled?: number | null
          token_version?: number
          username: string
        }
        Update: {
          created_at?: string
          current_location?: Json | null
          id?: string
          is_active?: boolean | null
          is_online?: boolean | null
          location_updated_at?: string | null
          name?: string
          password_hash?: string
          phone?: string
          status?: string | null
          total_deliveries?: number | null
          total_earnings?: number | null
          total_settled?: number | null
          token_version?: number
          username?: string
        }
        Relationships: [
          {
            foreignKeyName: "rider_memberships_rider_id_fkey"
            columns: ["id"]
            isOneToOne: false
            referencedRelation: "rider_memberships"
            referencedColumns: ["rider_id"]
          },
        ]
      }
      rider_memberships: {
        Row: {
          created_at: string
          ended_at: string | null
          id: string
          joined_at: string
          restaurant_id: string
          rider_id: string
          started_at: string
          status: string
          token_version: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          ended_at?: string | null
          id?: string
          joined_at?: string
          restaurant_id: string
          rider_id: string
          started_at?: string
          status?: string
          token_version?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          ended_at?: string | null
          id?: string
          joined_at?: string
          restaurant_id?: string
          rider_id?: string
          started_at?: string
          status?: string
          token_version?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "rider_memberships_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rider_memberships_rider_id_fkey"
            columns: ["rider_id"]
            isOneToOne: false
            referencedRelation: "riders"
            referencedColumns: ["id"]
          },
        ]
      }
      rider_join_codes: {
        Row: {
          code_hash: string
          consumed_at: string | null
          consumed_by: string | null
          created_at: string
          created_by: string | null
          expires_at: string
          id: string
          restaurant_id: string
          revoked_at: string | null
        }
        Insert: {
          code_hash: string
          consumed_at?: string | null
          consumed_by?: string | null
          created_at?: string
          created_by?: string | null
          expires_at: string
          id?: string
          restaurant_id: string
          revoked_at?: string | null
        }
        Update: {
          code_hash?: string
          consumed_at?: string | null
          consumed_by?: string | null
          created_at?: string
          created_by?: string | null
          expires_at?: string
          id?: string
          restaurant_id?: string
          revoked_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "rider_join_codes_consumed_by_fkey"
            columns: ["consumed_by"]
            isOneToOne: false
            referencedRelation: "riders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rider_join_codes_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      rider_offer_rejections: {
        Row: {
          order_id: string
          rejected_at: string
          restaurant_id: string
          rider_id: string
        }
        Insert: {
          order_id: string
          rejected_at?: string
          restaurant_id?: string
          rider_id: string
        }
        Update: {
          order_id?: string
          rejected_at?: string
          restaurant_id?: string
          rider_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "rider_offer_rejections_order_fk"
            columns: ["restaurant_id", "order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["restaurant_id", "id"]
          },
          {
            foreignKeyName: "rider_offer_rejections_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rider_offer_rejections_rider_id_fkey"
            columns: ["rider_id"]
            isOneToOne: false
            referencedRelation: "riders"
            referencedColumns: ["id"]
          },
        ]
      }
      rider_settlements: {
        Row: {
          created_at: string
          id: string
          notes: string | null
          restaurant_id: string
          rider_id: string
          settled_at: string
          total_amount: number
          total_bonus: number
          total_deliveries: number
          total_earnings: number
          week_end: string
          week_start: string
        }
        Insert: {
          created_at?: string
          id?: string
          notes?: string | null
          restaurant_id: string
          rider_id: string
          settled_at?: string
          total_amount?: number
          total_bonus?: number
          total_deliveries?: number
          total_earnings?: number
          week_end: string
          week_start: string
        }
        Update: {
          created_at?: string
          id?: string
          notes?: string | null
          restaurant_id?: string
          rider_id?: string
          settled_at?: string
          total_amount?: number
          total_bonus?: number
          total_deliveries?: number
          total_earnings?: number
          week_end?: string
          week_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "rider_settlements_membership_fk"
            columns: ["restaurant_id", "rider_id"]
            isOneToOne: false
            referencedRelation: "rider_memberships"
            referencedColumns: ["restaurant_id", "rider_id"]
          },
          {
            foreignKeyName: "rider_settlements_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rider_settlements_rider_id_fkey"
            columns: ["rider_id"]
            isOneToOne: false
            referencedRelation: "riders"
            referencedColumns: ["id"]
          },
        ]
      }
      taxes: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          name: string
          percentage: number
          restaurant_id: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
          percentage: number
          restaurant_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
          percentage?: number
          restaurant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "taxes_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      owner_credentials: {
        Row: {
          id: string
          password_hash: string
          updated_at: string
        }
        Insert: {
          id: string
          password_hash: string
          updated_at?: string
        }
        Update: {
          id?: string
          password_hash?: string
          updated_at?: string
        }
        Relationships: []
      }
      variations: {
        Row: {
          created_at: string
          id: string
          is_available: boolean
          item_id: string | null
          name: string
          petpooja_id: string | null
          price: number
          restaurant_id: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_available?: boolean
          item_id?: string | null
          name: string
          petpooja_id?: string | null
          price?: number
          restaurant_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          is_available?: boolean
          item_id?: string | null
          name?: string
          petpooja_id?: string | null
          price?: number
          restaurant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "variations_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "items"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      bump_admin_session_version: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      bump_rider_membership_version: {
        Args: {
          p_restaurant_id: string
          p_rider_id: string
        }
        Returns: number
      }
      bump_rider_token_version: {
        Args: {
          p_rider_id: string
        }
        Returns: number
      }
      claim_webhook_event: {
        Args: {
          p_event_id: string
          p_event_type: string
        }
        Returns: boolean
      }
      auto_complete_stuck_orders: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      auto_reject_expired_orders: { Args: never; Returns: undefined }
      db_now: { Args: Record<PropertyKey, never>; Returns: string }
      disconnect_rider_membership: {
        Args: {
          p_restaurant_id: string
          p_rider_id: string
        }
        Returns: number
      }
      record_rider_location: {
        Args: {
          p_lat: number
          p_lng: number
          p_order_stamps?: Json
          p_restaurant_id: string
          p_rider_id: string
        }
        Returns: undefined
      }
      deliver_order: {
        Args: {
          p_order_id: string
          p_restaurant_id: string
          p_rider_earning: number
          p_rider_id: string
        }
        Returns: undefined
      }
      redeem_rider_join_code: {
        Args: {
          p_code_hash: string
          p_restaurant_id: string
          p_rider_id: string
        }
        Returns: Json
      }
      settle_rider_week: {
        Args: {
          p_notes?: string
          p_restaurant_id: string
          p_rider_id: string
          p_total_amount?: number
          p_total_bonus?: number
          p_total_deliveries?: number
          p_total_earnings?: number
          p_week_end?: string
          p_week_start: string
        }
        Returns: number
      }
      join_batch: {
        Args: {
          p_batch_id: string
          p_batched_eta_min_stop2: number
          p_created_by: string
          p_earning_a: number
          p_earning_b: number
          p_order_a_id: string
          p_order_b_id: string
          p_promise_min_stop2: number
          p_restaurant_id: string
          p_rider_id: string
          p_rider_phone: string
          p_solo_eta_min_stop2: number
          p_stop_order: Json
          p_trip_dead_miles: number
          p_trip_km: number
        }
        Returns: undefined
      }
      join_batch_held_pair: {
        Args: {
          p_batch_id: string
          p_batched_eta_min_stop2: number
          p_created_by: string
          p_earning_a: number
          p_earning_b: number
          p_order_a_id: string
          p_order_b_id: string
          p_promise_min_stop2: number
          p_restaurant_id: string
          p_rider_id: string
          p_rider_phone: string
          p_solo_eta_min_stop2: number
          p_stop_order: Json
          p_trip_dead_miles: number
          p_trip_km: number
        }
        Returns: undefined
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

export interface AppSettingsFeePatch {
  delivery_fee_after_5_base: string
  delivery_fee_after_5_per_km: string
  delivery_fee_upto_2_km: string
  delivery_fee_upto_3_km: string
  delivery_fee_upto_5_km: string
}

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
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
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
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {},
  },
} as const
