import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description: 'How customer information is collected and used for food delivery orders.',
};

const restaurantName = process.env.NEXT_PUBLIC_RESTO_NAME || 'this restaurant';
const contactPhone = process.env.NEXT_PUBLIC_RESTO_PHONE || '';

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-gray-50 px-6 py-12">
      <article className="mx-auto max-w-3xl space-y-6 rounded-2xl border border-gray-200 bg-white p-8 text-gray-700">
        <header className="space-y-2">
          <h1 className="font-heading text-3xl font-bold text-gray-900">Privacy Policy</h1>
          <p className="text-sm text-gray-500">Last updated: October 2026</p>
        </header>

        <p>
          {restaurantName} collects the information needed to prepare and deliver your order. This
          page explains what is collected and how it is used.
        </p>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-gray-900">Information we collect</h2>
          <p>
            Your name, phone number, delivery address, order details, and — when you choose to share
            it — the location used to calculate delivery distance and fees.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-gray-900">How we use it</h2>
          <p>
            To accept and prepare your order, calculate delivery charges, assign a delivery rider,
            provide order tracking, and handle cancellations or refunds.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-gray-900">Sharing</h2>
          <p>
            Order and delivery details are shared with the assigned rider and, for online payments,
            with the payment provider. We do not sell customer information.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-gray-900">Retention and choices</h2>
          <p>
            Order records are kept as needed for accounting and dispute resolution. You may ask us to
            correct or delete your contact details when there is no legal or accounting reason to keep
            them.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-bold text-gray-900">Contact</h2>
          <p>
            For privacy questions, contact {restaurantName}
            {contactPhone ? ` at ${contactPhone}` : ''}.
          </p>
        </section>
      </article>
    </main>
  );
}
