'use client';

import { useEffect, useRef, type KeyboardEvent } from 'react';
import type { Address } from './address-list';

type Props = { address: Address; onKeep: () => void; onRemove: () => void };

export function RemoveAddressDialog({ address, onKeep, onRemove }: Props) {
  const keep = useRef<HTMLButtonElement>(null);
  const remove = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    keep.current?.focus();
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') onKeep();
    if (event.key !== 'Tab') return;
    event.preventDefault();
    const next = document.activeElement === keep.current ? remove : keep;
    next.current?.focus();
  }

  return (
    <div className="fixed inset-0 grid place-items-center bg-black/50 p-4" onClick={onKeep}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="remove-title"
        aria-describedby="remove-line"
        className="w-full max-w-sm rounded-lg bg-surface p-6 text-ink"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <h2 id="remove-title" className="text-title">Remove this address?</h2>
        <p id="remove-line" className="mt-2 break-words">{address.line}</p>
        <div className="mt-6 flex flex-col gap-3">
          <button ref={keep} type="button" onClick={onKeep} className="min-h-control rounded-md border border-ink-muted focus-visible:outline-2 focus-visible:outline-focus">
            Keep address
          </button>
          <button ref={remove} type="button" onClick={onRemove} className="min-h-control rounded-md bg-danger text-surface focus-visible:outline-2 focus-visible:outline-focus">
            Remove address
          </button>
        </div>
      </div>
    </div>
  );
}
