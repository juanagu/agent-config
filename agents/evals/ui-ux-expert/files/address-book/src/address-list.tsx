'use client';

import { useState } from 'react';
import { RemoveAddressDialog } from './remove-address-dialog';

export type Address = { id: string; label: string; line: string };

export function AddressList({ initial }: { initial: Address[] }) {
  const [addresses, setAddresses] = useState(initial);
  const [removing, setRemoving] = useState<Address | null>(null);

  function confirm(address: Address) {
    setAddresses((current) => current.filter((a) => a.id !== address.id));
    setRemoving(null);
  }

  return (
    <section aria-labelledby="addresses-title">
      <h1 id="addresses-title" className="text-title">Addresses</h1>
      <ul className="divide-y divide-line">
        {addresses.map((address) => (
          <li key={address.id} className="flex items-center justify-between gap-4 py-4">
            <span className="min-w-0">
              <span className="block font-medium">{address.label}</span>
              <span className="block truncate text-ink-muted">{address.line}</span>
            </span>
            <button
              type="button"
              className="min-h-control min-w-control underline focus-visible:outline-2 focus-visible:outline-focus"
              aria-label={`Remove ${address.label}`}
              onClick={() => setRemoving(address)}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      {addresses.length === 0 && <p>No saved addresses. You can add one at checkout.</p>}
      {removing && (
        <RemoveAddressDialog address={removing} onKeep={() => setRemoving(null)} onRemove={() => confirm(removing)} />
      )}
    </section>
  );
}
