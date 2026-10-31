import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Terms of Service',
  description: 'Terms of service for ordering food online.',
};

const restaurantName = process.env.NEXT_PUBLIC_RESTO_NAME || 'this restaurant';
const contactPhone = process.env.NEXT_PUBLIC_RESTO_PHONE || '';

export default function TermsPage() {
  return (
    <main className="min-h-screen bg-gray-50 px-6 py-12">
      <article className="mx-auto max-w-3xl space-y-6 rounded-2xl border border-gray-200 bg-white p-8 text-gray-700">
        <header className="space-y-2">
          <h1 className="font-heading text-3xl font-bold text-gray-900">Terms of Service</h1>
          <p className="text-sm text-gray-500">Last updated: October 2026</p>
        </header>

        <p>
          These terms apply to orders placed with {restaurantName} through this website. By placing
          an order you agree to these terms.
        </p>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-gray-900">Orders and pricing</h2>
          <p>
            Menu availability and prices are shown at checkout. The total payable is confirmed before
            you place the order. We may refuse or cancel an order when items are unavailable, the
            delivery address is outside our service area, or the order cannot be verified.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-gray-900">Payment</h2>
          <p>
            We accept cash on delivery and, where enabled, online payment through our payment
            provider. Online payments are confirmed only after the provider captures the amount.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-gray-900">Delivery</h2>
          <p>
            Delivery times are estimates. You are responsible for providing an accurate address and a
            reachable phone number. Risk in the food passes to you on delivery.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-gray-900">Cancellations and refunds</h2>
          <p>
            Cancellation is available within the window shown in the app. Approved refunds are
            returned through the original payment method. Cash-on-delivery orders are not charged
            until delivery.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-gray-900">Contact</h2>
          <p>
            Questions about an order? Contact {restaurantName}
            {contactPhone ? ` at ${contactPhone}` : ''}.
          </p>
        </section>
      </article>
    </main>
  );
}
