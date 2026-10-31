"use client";

import { restaurant } from '../../config/restaurant';

export default function LicenseLock({ variant = 'page' }: { variant?: 'page' | 'banner' }) {
  if (variant === 'banner') {
    return (
      <div role="alert" className="customer-type bg-neutral-950 px-6 py-4 text-center text-white">
        <p className="text-sm font-bold">{restaurant.name} is not accepting online orders right now.</p>
        <p className="mt-1 text-xs text-neutral-400">
          You can browse the menu, but checkout is paused. Please call us to place an order.
        </p>
        {restaurant.phone ? (
          <a
            href={`tel:${restaurant.phone.replace(/\s/g, '')}`}
            className="mt-3 inline-flex rounded-full bg-white px-4 py-2 text-xs font-bold text-black"
          >
            Call {restaurant.phone}
          </a>
        ) : null}
      </div>
    );
  }

  return (
    <div className="customer-type min-h-screen flex flex-col items-center justify-center px-6 text-center bg-neutral-950 text-white">
      <h1 className="text-2xl font-bold">{restaurant.name} is temporarily unavailable</h1>
      <p className="mt-3 text-neutral-400 max-w-md">
        Our ordering service is paused. Please call us directly to place your order.
      </p>
      {restaurant.phone ? (
        <a
          href={`tel:${restaurant.phone.replace(/\s/g, '')}`}
          className="mt-6 rounded-full bg-white px-6 py-3 font-semibold text-black"
        >
          Call {restaurant.phone}
        </a>
      ) : null}
      {restaurant.phone ? (
        <a
          href={`https://wa.me/${restaurant.phone.replace(/\D/g, '')}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-green-400 underline underline-offset-4 hover:text-green-300"
        >
          WhatsApp
        </a>
      ) : null}
      {process.env.NEXT_PUBLIC_PLATFORM_WHATSAPP && (
        <a
          href={`https://wa.me/${process.env.NEXT_PUBLIC_PLATFORM_WHATSAPP}?text=${encodeURIComponent(
            `Our subscription renewal (₹999/month) — please renew ${restaurant.name}.`
          )}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-green-400 underline underline-offset-4 hover:text-green-300"
        >
          Renew / Support
        </a>
      )}
    </div>
  );
}
