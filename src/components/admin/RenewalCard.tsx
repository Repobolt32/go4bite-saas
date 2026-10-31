'use client';

export default function RenewalCard({ upiId, platformWhatsApp }: { upiId: string; platformWhatsApp: string }) {
  const upiHref = upiId
    ? `upi://pay?pa=${encodeURIComponent(upiId)}&am=999&tn=${encodeURIComponent('Go4Bite subscription renewal')}`
    : '';
  const waHref = platformWhatsApp
    ? `https://wa.me/${platformWhatsApp}?text=${encodeURIComponent('I have paid ₹999 — please renew my subscription.')}`
    : '';

  return (
    <div className="bg-white/[0.03] backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] shadow-2xl space-y-6 text-center">
      <h2 className="font-heading text-2xl font-bold text-white">Trial ended</h2>
      <p className="text-gray-400 text-sm">
        Your subscription has expired. Pay <span className="text-white font-bold">₹999</span> to
        continue taking orders — everything resumes automatically after payment.
      </p>
      {upiHref && (
        <a href={upiHref} className="block w-full py-4 rounded-2xl bg-primary text-white font-black" data-testid="upi-link">
          Pay ₹999 with UPI
        </a>
      )}
      {waHref && (
        <a href={waHref} target="_blank" rel="noopener noreferrer" className="block text-green-400 underline text-sm" data-testid="wa-link">
          WhatsApp us after paying
        </a>
      )}
      {!upiHref && !waHref && (
        <p className="text-gray-500 text-xs">Contact support to renew.</p>
      )}
    </div>
  );
}
