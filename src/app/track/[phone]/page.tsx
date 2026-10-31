"use client";

import React, { useEffect, useState } from 'react';
import { getOrdersByPhone } from '@/app/actions/trackActions';
import type { OrderSummary } from '@/types/orders';
import Header from '@/components/Header';
import RecentOrdersList from '@/components/track/RecentOrdersList';

export default function OrderListPage({ params }: { params: Promise<{ phone: string }> }) {
  const unwrappedParams = React.use(params);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function fetchOrders() {
      const data = await getOrdersByPhone(unwrappedParams.phone);
      setOrders(data);
      setLoading(false);
    }
    fetchOrders();
  }, [unwrappedParams.phone]);

  return (
    <div className="customer-type min-h-screen bg-gray-50 flex flex-col">
      <Header variant="light" />
      <RecentOrdersList orders={orders} loading={loading} />
    </div>
  );
}
