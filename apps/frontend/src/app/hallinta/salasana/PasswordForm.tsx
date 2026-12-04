'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Eye, EyeOff } from 'lucide-react';
import { changeOwnPassword } from '@/server/user-actions';
import { cardClass, inputClass, labelClass, primaryButton } from '../form-styles';

// Salasanan vaihto. Lomakkeessa on käyttäjätunnus (sähköposti, autocomplete="username"): ilman sitä
// puhelimen ja selaimen salasanojen hallinta ei tiennyt, kenen salasana vaihtui, eikä päivittänyt
// tallennettua salasanaa. Kirjautumissivulla puhelin täytti sitten vanhan salasanan ("väärä salasana"),
// tai iPhone tallensi ehdottamansa vahvan salasanan tunnuksettomana. Salasanan voi näyttää, jotta
// käyttäjä näkee mitä kirjoitti, eikä puhelin muuta isoja kirjaimia tai korjaa sanoja.
const passwordInputProps = {
  autoCapitalize: 'none',
  autoCorrect: 'off',
  spellCheck: false,
} as const;

export default function PasswordForm({
  email,
  requireCurrent,
  minLength,
  homeHref,
}: {
  email: string;
  requireCurrent: boolean;
  minLength: number;
  homeHref: string;
}) {
  const router = useRouter();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next !== confirm) {
      setError('Salasanat eivät täsmää.');
      return;
    }
    setSaving(true);
    const result = await changeOwnPassword({ current, next, confirm });
    setSaving(false);
    if (!result.success) {
      setError(result.message);
      return;
    }
    setDone(true);
    setCurrent('');
    setNext('');
    setConfirm('');
    // Hetki aikaa lukea vahvistus ja puhelimelle tallentaa uusi salasana ennen siirtymistä
    window.setTimeout(() => {
      router.push(homeHref);
      router.refresh();
    }, 1500);
  };

  const type = show ? 'text' : 'password';

  return (
    <form onSubmit={submit} className={`${cardClass} space-y-4`} autoComplete="on">
      <label className="block">
        <span className={labelClass}>Käyttäjätunnus</span>
        <input
          type="email"
          name="username"
          autoComplete="username"
          value={email}
          readOnly
          className={`${inputClass} bg-gray-50 text-gray-600 dark:bg-gray-800 dark:text-gray-300`}
        />
      </label>
      {requireCurrent && (
        <label className="block">
          <span className={labelClass}>Nykyinen salasana</span>
          <input
            type={type}
            name="current-password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            className={inputClass}
            {...passwordInputProps}
          />
        </label>
      )}
      <label className="block">
        <span className={labelClass}>Uusi salasana</span>
        <input
          type={type}
          name="new-password"
          autoComplete="new-password"
          required
          minLength={minLength}
          value={next}
          onChange={(e) => setNext(e.target.value)}
          className={inputClass}
          {...passwordInputProps}
        />
        <span className="mt-1 block text-xs text-gray-500 dark:text-gray-400">
          Vähintään {minLength} merkkiä. Pitkä lause on hyvä salasana. Jos puhelin ehdottaa omaa salasanaansa, valitse mieluummin oma, jonka muistat.
        </span>
      </label>
      <label className="block">
        <span className={labelClass}>Uusi salasana uudelleen</span>
        <input
          type={type}
          name="confirm-password"
          autoComplete="new-password"
          required
          minLength={minLength}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          className={inputClass}
          {...passwordInputProps}
        />
      </label>
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-pressed={show}
        className="flex min-h-11 items-center gap-2 text-sm font-semibold text-gray-700 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white"
      >
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        {show ? 'Piilota salasanat' : 'Näytä salasanat'}
      </button>
      {error && <p className="text-sm font-medium text-red-600 dark:text-red-400">{error}</p>}
      {done && (
        <p className="text-sm font-medium text-green-700 dark:text-green-400">
          Salasana vaihdettu. Kirjaudu jatkossa sähköpostilla {email} ja uudella salasanalla.
        </p>
      )}
      <button type="submit" disabled={saving || done} className={`${primaryButton} w-full`}>
        {saving ? 'Tallennetaan…' : 'Tallenna salasana'}
      </button>
    </form>
  );
}
