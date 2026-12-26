export type PrintKind = 'kot' | 'bill';

export interface PrintItem {
  name: string;
  price: number;
  quantity: number;
}

export interface PrintRestaurant {
  name: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  phone: string;
  gstin: string;
  fssaiLicense: string;
  gstRate: number;
  billFooter: string;
  taxEnabled: boolean;
}

export interface PrintDTO {
  orderNo: string;
  invoiceNo?: string;
  createdAt: string;
  customerName: string;
  customerPhone: string;
  customerAddress: string;
  items: PrintItem[];
  itemsSubtotal: number;
  discountAmount: number;
  deliveryFee: number;
  totalAmount: number;
  taxAmount?: number;
  taxRate?: number;
  paymentMethod: string;
  paymentStatus: string; // 'paid' | 'pending' | 'failed' | 'requires_refund' | 'refunded'
  pickupCode?: string; // active handover code; omitted when none/closed
  restaurant: PrintRestaurant;
}
