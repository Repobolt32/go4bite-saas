'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { verifyRiderPickupCode } from '@/app/actions/riderActions';

const CODE_LENGTH = 4;
// Codes minted before the 4-digit rollout stay enterable so in-flight orders
// are never locked out at deploy.
const LEGACY_CODE_LENGTH = 6;

function hasVerifiableCodeLength(value: string): boolean {
  return value.length === CODE_LENGTH || value.length === LEGACY_CODE_LENGTH;
}

interface PickupCodeEntryProps {
  orderId: string;
  sessionToken: string;
  riderId: string;
  orderStatus: string;
  onPickupVerified?: () => void;
}

export default function PickupCodeEntry({
  orderId,
  sessionToken,
  riderId,
  orderStatus,
  onPickupVerified,
}: PickupCodeEntryProps) {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const canEnter = orderStatus === 'ready';

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canEnter || pending || !hasVerifiableCodeLength(code)) return;

    setPending(true);
    setError(null);
    try {
      const res = await verifyRiderPickupCode(sessionToken, orderId, riderId, code);
      if (!res.success) {
        setError(res.error ?? 'Could not confirm pickup.');
        return;
      }
      setCode('');
      onPickupVerified?.();
      router.refresh();
    } catch {
      setError('Could not confirm pickup. Try again.');
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3" data-testid="pickup-code-entry">
      <div>
        <label
          htmlFor={`pickup-code-${orderId}`}
          className="block text-xs font-semibold text-[#9C9C9C] mb-2"
        >
          Pickup code
        </label>
        <input
          id={`pickup-code-${orderId}`}
          value={code}
          onChange={(event) =>
            setCode(event.target.value.replace(/\D/g, '').slice(0, LEGACY_CODE_LENGTH))
          }
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={LEGACY_CODE_LENGTH}
          placeholder={'0'.repeat(CODE_LENGTH)}
          disabled={!canEnter || pending}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `pickup-code-error-${orderId}` : undefined}
          className="w-full px-4 py-3 bg-[#1C1C1C] border border-[#363636] rounded-xl text-white text-center text-2xl tracking-[0.4em] focus:outline-none focus:border-[#3AB757] disabled:opacity-50"
        />
      </div>
      <p className="text-[11px] text-[#696969]">
        {canEnter
          ? 'Ask the restaurant staff for the 4-digit code shown on their screen.'
          : 'Waiting for the restaurant to mark the order ready.'}
      </p>
      {error && (
        <p
          id={`pickup-code-error-${orderId}`}
          className="text-[11px] text-red-400"
          role="alert"
        >
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={!canEnter || pending || !hasVerifiableCodeLength(code)}
        className="w-full py-3 bg-[#3AB757] hover:bg-[#2b9241] text-white rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2 transition-all disabled:opacity-50"
      >
        {pending ? <Loader2 size={16} className="animate-spin" /> : null}
        Confirm pickup
      </button>
    </form>
  );
}
