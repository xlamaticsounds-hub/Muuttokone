'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Copy, Eye, EyeOff, KeyRound, Pencil, Plus, Shuffle, Trash2, UserCheck, UserX } from 'lucide-react';
import { createUser, deleteUser, setUserActive, setUserPassword, updateUser } from '@/server/user-actions';
import { ROLES, ROLE_LABELS, roleNeedsTeam, type Role } from '@/lib/access';
import { cardClass, dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from '../form-styles';

export type UserDto = {
  id: string;
  email: string;
  name: string;
  role: string;
  teamId: string | null;
  active: boolean;
  hasPassword: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  isSelf: boolean;
  /** Palvelimen asetuksissa määritelty omistaja: ei poisteta (vain käytöstä poisto) */
  envOwner: boolean;
  /** Viimeisin epäonnistunut kirjautuminen (7 pv) syineen, lokista */
  lastFailure: { at: string; reason: string } | null;
  /** Liian monta väärää yritystä juuri nyt: "Uusi salasana" avaa eston */
  locked: boolean;
  /** Milloin salasana viimeksi annettiin (reset = väliaikainen, set = omistajan valitsema) tai vaihdettiin (käyttäjä) */
  passwordEvent: { at: string; kind: 'reset' | 'set' | 'changed' } | null;
};

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString('fi-FI', { timeZone: 'Europe/Helsinki', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

type Team = { id: string; name: string };

const ROLE_HELP: Record<Role, string> = {
  OWNER: 'Kaikki tiimit ja toiminnot, myös käyttäjähallinta.',
  TEAM_ADMIN: 'Hallinnan työkalut, mutta vain oman tiimin keikat, työajat ja laatikot. Ei raportteja, ennustetta eikä asetuksia.',
  CREW_LEAD: 'Vain partiosivu: oman tiimin vahvistetut keikat ilman hintoja, työaikaleimat ja laatikoiden toimitukset.',
};

const ROLE_PILL: Record<string, string> = {
  OWNER: 'bg-blue-50 text-blue-800 ring-blue-200 dark:bg-blue-900/30 dark:text-blue-200 dark:ring-blue-800',
  TEAM_ADMIN: 'bg-violet-50 text-violet-800 ring-violet-200 dark:bg-violet-900/30 dark:text-violet-200 dark:ring-violet-800',
  CREW_LEAD: 'bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-200 dark:ring-emerald-800',
};

function formatLogin(iso: string | null): string {
  if (!iso) return 'ei vielä kirjautunut';
  return `kirjautui ${new Date(iso).toLocaleString('fi-FI', { timeZone: 'Europe/Helsinki', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
}

type FormState = { email: string; name: string; role: Role; teamId: string; password: string };

const MIN_PASSWORD = 10;
const PASSWORD_EVENT_LABEL = { reset: 'väliaikainen salasana annettu', set: 'salasana asetettu', changed: 'salasana vaihdettu' } as const;

// Helposti saneltava salasana (vain a–z ja numerot, ei ä/ö): kaksi sanaa ja neljä numeroa
const WORDS = ['laatikko', 'kuorma', 'muutto', 'sohva', 'hissi', 'porras', 'teippi', 'rulla', 'kassi', 'pakki', 'lava', 'nosto', 'reitti', 'avain', 'kaappi', 'peili'];
function suggestPassword(): string {
  const n = new Uint32Array(3);
  crypto.getRandomValues(n);
  return `${WORDS[n[0] % WORDS.length]}-${WORDS[n[1] % WORDS.length]}-${String(n[2] % 10000).padStart(4, '0')}`;
}

const passwordInputProps = { autoComplete: 'off', autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false } as const;

/** Salasanakenttä omistajalle: näkyvissä oletuksena (salasana kerrotaan käyttäjälle) ja "Keksi"-nappi. */
function PasswordField({ value, onChange, required, label }: { value: string; onChange: (v: string) => void; required?: boolean; label: string }) {
  const [visible, setVisible] = useState(true);
  return (
    <label className="block">
      <span className={labelClass}>{label}</span>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <input
            type={visible ? 'text' : 'password'}
            required={required}
            minLength={required || value ? MIN_PASSWORD : undefined}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className={`${inputClass} pr-10 font-mono`}
            {...passwordInputProps}
          />
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-gray-500 hover:text-gray-800 dark:hover:text-gray-200"
            aria-label={visible ? 'Piilota salasana' : 'Näytä salasana'}
          >
            {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
        <button type="button" onClick={() => onChange(suggestPassword())} className={secondaryButton} title="Keksi salasana">
          <span className="inline-flex items-center gap-1.5">
            <Shuffle className="h-4 w-4" /> Keksi
          </span>
        </button>
      </div>
    </label>
  );
}

function UserForm({
  initial,
  teams,
  withEmail,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: FormState;
  teams: Team[];
  withEmail: boolean;
  submitLabel: string;
  onSubmit: (values: FormState) => Promise<string | null>;
  onCancel?: () => void;
}) {
  const [values, setValues] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsTeam = roleNeedsTeam(values.role);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(await onSubmit(values));
    setSaving(false);
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {withEmail && (
          <label className="block">
            <span className={labelClass}>Sähköposti</span>
            <input
              type="email"
              required
              autoComplete="off"
              value={values.email}
              onChange={(e) => setValues({ ...values, email: e.target.value })}
              className={inputClass}
            />
          </label>
        )}
        <label className="block">
          <span className={labelClass}>Nimi</span>
          <input required value={values.name} onChange={(e) => setValues({ ...values, name: e.target.value })} className={inputClass} />
        </label>
        <label className="block">
          <span className={labelClass}>Rooli</span>
          <select value={values.role} onChange={(e) => setValues({ ...values, role: e.target.value as Role })} className={inputClass}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </label>
        {needsTeam && (
          <label className="block">
            <span className={labelClass}>Tiimi</span>
            <select required value={values.teamId} onChange={(e) => setValues({ ...values, teamId: e.target.value })} className={inputClass}>
              <option value="">Valitse tiimi</option>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <p className="text-xs text-gray-500 dark:text-gray-400">{ROLE_HELP[values.role]}</p>
      {withEmail && (
        <div className="max-w-md">
          <PasswordField label="Salasana (valitset itse)" required value={values.password} onChange={(password) => setValues({ ...values, password })} />
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            Vähintään {MIN_PASSWORD} merkkiä. Käyttäjä kirjautuu tällä suoraan, vaihtoa ei pakoteta.
          </p>
        </div>
      )}
      {error && <p className="text-sm font-medium text-red-600 dark:text-red-400">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={saving} className={primaryButton}>
          {saving ? 'Tallennetaan…' : submitLabel}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className={secondaryButton}>
            Peruuta
          </button>
        )}
      </div>
    </form>
  );
}

type Notice = { email: string; password: string; temporary: boolean };

/** Tunnukset näytetään kerran: omistaja välittää ne käyttäjälle (salasanaa ei voi katsoa myöhemmin). */
function PasswordNotice({ notice, onClose }: { notice: Notice; onClose: () => void }) {
  const { email, password, temporary } = notice;
  const [copied, setCopied] = useState<'message' | 'password' | null>(null);
  const loginUrl = typeof window !== 'undefined' ? `${window.location.origin}/kirjaudu` : '/kirjaudu';
  const text = temporary
    ? `Muuttokoneen hallinta: ${loginUrl}\nSähköposti: ${email}\nVäliaikainen salasana: ${password}\nKirjoita salasana itse ja vaihda se kirjautumisen jälkeen.`
    : `Muuttokoneen hallinta: ${loginUrl}\nSähköposti: ${email}\nSalasana: ${password}`;
  const copy = async (what: 'message' | 'password') => {
    try {
      await navigator.clipboard.writeText(what === 'message' ? text : password);
      setCopied(what);
    } catch {
      setCopied(null);
    }
  };
  return (
    <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-100">
      <p className="font-semibold">{temporary ? 'Väliaikainen salasana' : 'Salasana tallennettu'}: kirjautumistiedot</p>
      <dl className="mt-2 grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 rounded-md bg-white px-3 py-2 text-gray-900 dark:bg-gray-900 dark:text-white">
        <dt className="text-gray-500">Sähköposti</dt>
        <dd className="select-all break-all font-mono">{email}</dd>
        <dt className="text-gray-500">Salasana</dt>
        <dd className="select-all break-all font-mono text-lg tracking-wide">{password}</dd>
      </dl>
      <p className="mt-2">Lähetä nämä käyttäjälle esim. tekstiviestillä. Kirjautuminen: {loginUrl}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => copy('message')} className={secondaryButton}>
          <span className="inline-flex items-center gap-2">
            <Copy className="h-4 w-4" />
            {copied === 'message' ? 'Kopioitu' : 'Kopioi viesti'}
          </span>
        </button>
        <button type="button" onClick={() => copy('password')} className={secondaryButton}>
          <span className="inline-flex items-center gap-2">
            <Copy className="h-4 w-4" />
            {copied === 'password' ? 'Kopioitu' : 'Kopioi pelkkä salasana'}
          </span>
        </button>
        <button type="button" onClick={onClose} className={secondaryButton}>
          Valmis
        </button>
      </div>
    </div>
  );
}

/** Omistaja asettaa käyttäjän salasanan itse. */
function SetPasswordForm({ user, onDone, onCancel }: { user: UserDto; onDone: (password: string) => void; onCancel: () => void }) {
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const result = await setUserPassword(user.id, password);
    setSaving(false);
    if (!result.success) {
      setError(result.message);
      return;
    }
    onDone(password);
  };
  return (
    <form onSubmit={submit} className="mt-3 space-y-2 rounded-lg border border-blue-200 bg-blue-50/50 p-3 dark:border-blue-900/40 dark:bg-blue-900/10">
      <PasswordField label={`Uusi salasana käyttäjälle ${user.email}`} required value={password} onChange={setPassword} />
      <p className="text-xs text-gray-500 dark:text-gray-400">
        Vähintään {MIN_PASSWORD} merkkiä. Toimii heti, vanha lakkaa toimimasta ja mahdollinen kirjautumisesto poistuu.
      </p>
      {error && <p className="text-sm font-medium text-red-600 dark:text-red-400">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={saving} className={primaryButton}>
          {saving ? 'Tallennetaan…' : 'Tallenna salasana'}
        </button>
        <button type="button" onClick={onCancel} className={secondaryButton}>
          Peruuta
        </button>
      </div>
    </form>
  );
}

export default function UsersManager({ users, teams, missingOwners = [] }: { users: UserDto[]; teams: Team[]; missingOwners?: string[] }) {
  const router = useRouter();
  const [adding, setAdding] = useState<FormState | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [settingPassword, setSettingPassword] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const teamName = (id: string | null) => teams.find((t) => t.id === id)?.name ?? null;

  const newUser = (overrides: Partial<FormState> = {}): FormState => ({ email: '', name: '', role: 'CREW_LEAD', teamId: 'tampere', password: '', ...overrides });

  const run = async (id: string, action: () => Promise<{ success: boolean; message?: string }>) => {
    setBusy(id);
    setError(null);
    const result = await action();
    setBusy(null);
    if (!result.success) {
      setError(result.message ?? 'Toiminto epäonnistui.');
      return;
    }
    router.refresh();
  };

  return (
    <section className={`${cardClass} space-y-4`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Hallinnan käyttäjät</h2>
        {!adding && (
          <button type="button" onClick={() => setAdding(newUser())} className={primaryButton}>
            <span className="inline-flex items-center gap-2">
              <Plus className="h-4 w-4" />
              Lisää käyttäjä
            </span>
          </button>
        )}
      </div>

      {notice && <PasswordNotice notice={notice} onClose={() => setNotice(null)} />}
      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm font-medium text-red-700 dark:bg-red-900/20 dark:text-red-300">{error}</p>}

      {adding && (
        <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-4 dark:border-blue-900/40 dark:bg-blue-900/10">
          <h3 className="mb-3 font-semibold text-gray-900 dark:text-white">Uusi käyttäjä</h3>
          <UserForm
            initial={adding}
            teams={teams}
            withEmail
            submitLabel="Lisää käyttäjä"
            onCancel={() => setAdding(null)}
            onSubmit={async (v) => {
              const result = await createUser({ email: v.email, name: v.name, role: v.role, teamId: v.teamId || null, password: v.password });
              if (!result.success) return result.message;
              setAdding(null);
              const email = v.email.trim().toLowerCase();
              setNotice(result.tempPassword ? { email, password: result.tempPassword, temporary: true } : { email, password: v.password, temporary: false });
              router.refresh();
              return null;
            }}
          />
        </div>
      )}

      {missingOwners.length > 0 && !adding && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-100">
          <p className="font-semibold">Omistajat ilman omaa tunnusta</p>
          <p className="mt-0.5">Nämä pääsevät sisään vain Googlella tai yhteisellä hätäavaimella. Luo tunnus ja aseta salasana, niin kirjautuminen toimii sähköpostilla.</p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {missingOwners.map((email) => (
              <li key={email}>
                <button type="button" onClick={() => setAdding(newUser({ email, role: 'OWNER', teamId: '' }))} className={secondaryButton}>
                  <span className="inline-flex items-center gap-1.5">
                    <Plus className="h-4 w-4" /> {email}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {users.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">Ei käyttäjiä.</p>
      ) : (
        <ul className="divide-y divide-gray-100 dark:divide-gray-700">
          {users.map((u) => (
            <li key={u.id} className={`py-3 ${u.active ? '' : 'opacity-60'}`}>
              {editing === u.id ? (
                <UserForm
                  initial={{ email: u.email, name: u.name, role: u.role as Role, teamId: u.teamId ?? '', password: '' }}
                  teams={teams}
                  withEmail={false}
                  submitLabel="Tallenna"
                  onCancel={() => setEditing(null)}
                  onSubmit={async (v) => {
                    const result = await updateUser({ id: u.id, name: v.name, role: v.role, teamId: v.teamId || null });
                    if (!result.success) return result.message;
                    setEditing(null);
                    router.refresh();
                    return null;
                  }}
                />
              ) : (
                <>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-gray-900 dark:text-white">{u.name}</span>
                      {u.isSelf && <span className="text-xs text-gray-500">(sinä)</span>}
                      <span className={`rounded-full px-2 py-0.5 text-xs font-bold ring-1 ring-inset ${ROLE_PILL[u.role] ?? ''}`}>
                        {ROLE_LABELS[u.role as Role] ?? u.role}
                        {teamName(u.teamId) ? ` · ${teamName(u.teamId)}` : ''}
                      </span>
                      {!u.active && <span className="rounded-full bg-gray-200 px-2 py-0.5 text-xs font-bold text-gray-700 dark:bg-gray-700 dark:text-gray-200">Pois käytöstä</span>}
                    </div>
                    <p className="truncate text-sm text-gray-600 dark:text-gray-300">{u.email}</p>
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      {formatLogin(u.lastLoginAt)}
                      {u.mustChangePassword && u.hasPassword ? ' · väliaikainen salasana' : ''}
                      {!u.hasPassword ? ' · ei omaa salasanaa' : ''}
                      {u.passwordEvent ? ` · ${PASSWORD_EVENT_LABEL[u.passwordEvent.kind]} ${formatTime(u.passwordEvent.at)}` : ''}
                    </p>
                    {u.locked && (
                      <p className="text-xs font-semibold text-red-700 dark:text-red-300">
                        Kirjautuminen estetty liian monen väärän yrityksen takia. &quot;Aseta salasana&quot; avaa eston heti.
                      </p>
                    )}
                    {!u.locked && u.lastFailure && (
                      <p className="text-xs text-amber-700 dark:text-amber-300">
                        Epäonnistunut kirjautuminen {formatTime(u.lastFailure.at)}: {u.lastFailure.reason}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => setEditing(u.id)} disabled={busy === u.id} className={secondaryButton} title="Muokkaa">
                      <span className="inline-flex items-center gap-1.5">
                        <Pencil className="h-4 w-4" /> Muokkaa
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={busy === u.id}
                      className={secondaryButton}
                      onClick={() => setSettingPassword(settingPassword === u.id ? null : u.id)}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <KeyRound className="h-4 w-4" /> Aseta salasana
                      </span>
                    </button>
                    {!u.isSelf && (
                      <button
                        type="button"
                        disabled={busy === u.id}
                        className={secondaryButton}
                        onClick={() => run(u.id, () => setUserActive(u.id, !u.active))}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          {u.active ? <UserX className="h-4 w-4" /> : <UserCheck className="h-4 w-4" />}
                          {u.active ? 'Poista käytöstä' : 'Palauta käyttöön'}
                        </span>
                      </button>
                    )}
                    {!u.isSelf && !u.envOwner && (
                      <button
                        type="button"
                        disabled={busy === u.id}
                        className={dangerButton}
                        onClick={() => {
                          if (window.confirm(`Poistetaanko ${u.email} pysyvästi? Työaikaleimat ja lokit säilyvät.`)) {
                            run(u.id, () => deleteUser(u.id));
                          }
                        }}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Trash2 className="h-4 w-4" /> Poista
                        </span>
                      </button>
                    )}
                  </div>
                </div>
                {settingPassword === u.id && (
                  <SetPasswordForm
                    user={u}
                    onCancel={() => setSettingPassword(null)}
                    onDone={(password) => {
                      setSettingPassword(null);
                      setNotice({ email: u.email, password, temporary: false });
                      router.refresh();
                    }}
                  />
                )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
