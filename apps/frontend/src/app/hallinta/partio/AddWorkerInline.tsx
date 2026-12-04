'use client';

import { useState } from 'react';
import { UserPlus } from 'lucide-react';
import { addTeamWorker } from '@/server/user-actions';
import { inputClass } from '../form-styles';
import type { CrewWorker } from './dto';

// "Ketkä ovat mukana" -valinnan "Lisää henkilö": partionjohtaja kirjoittaa etu- ja sukunimen, henkilö tallentuu
// tiimin työntekijälistaan ja valitaan samalla mukaan. Ei <form>-elementtiä, koska tätä käytetään myös leiman
// korjauslomakkeen sisällä (sisäkkäiset lomakkeet eivät toimi).
export default function AddWorkerInline({ teamId, onAdded, disabled }: { teamId: string; onAdded: (worker: CrewWorker) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setOpen(false);
    setFirstName('');
    setLastName('');
    setError(null);
  };

  const add = async () => {
    if (!firstName.trim() || !lastName.trim()) {
      setError('Anna etu- ja sukunimi.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await addTeamWorker({ teamId, firstName, lastName });
      if (!result.success) {
        setError(result.message);
        return;
      }
      onAdded({ id: result.worker.id, name: result.worker.name, active: true });
      close();
    } catch {
      setError('Yhteysvirhe. Tarkista verkko ja yritä uudelleen.');
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className="inline-flex h-11 items-center gap-1.5 rounded-full border border-dashed border-gray-400 px-4 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-500 dark:text-gray-200 dark:hover:bg-gray-800"
      >
        <UserPlus className="h-4 w-4" />
        Lisää henkilö
      </button>
    );
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!busy) add();
    }
    if (e.key === 'Escape') close();
  };

  return (
    <div className="w-full space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3 dark:border-gray-700 dark:bg-gray-900/40">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="text-xs font-semibold text-gray-600 dark:text-gray-300">Etunimi</span>
          <input
            autoFocus
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            onKeyDown={onKeyDown}
            autoCapitalize="words"
            autoComplete="off"
            maxLength={40}
            className={inputClass}
          />
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-gray-600 dark:text-gray-300">Sukunimi</span>
          <input
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
            onKeyDown={onKeyDown}
            autoCapitalize="words"
            autoComplete="off"
            maxLength={40}
            className={inputClass}
          />
        </label>
      </div>
      {error && <p className="text-sm font-medium text-red-600 dark:text-red-400">{error}</p>}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={add}
          className="h-11 rounded-xl bg-emerald-600 px-5 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          {busy ? 'Lisätään…' : 'Lisää ja valitse'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={close}
          className="h-11 rounded-xl border border-gray-300 bg-white px-4 text-sm font-semibold text-gray-700 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
        >
          Peruuta
        </button>
      </div>
    </div>
  );
}
