import { prisma } from '@/server/db';
import { requirePageAccess } from '@/server/access';
import { envOwnerEmails, tooManyFailedLogins } from '@/server/actors';
import { USERS_PATH, loginFailureLabel } from '@/lib/access';
import { TEAMS } from '@/lib/teams';
import UsersManager, { type UserDto } from './UsersManager';
import WorkersManager, { type WorkerDto } from '../partio/WorkersManager';

export const dynamic = 'force-dynamic';

const FAILURE_DAYS = 7;

type FailedLogin = { at: string; email: string; reason: string };

const logReason = (row: { action: string; data: unknown }) =>
  row.action === 'auth.login_locked'
    ? loginFailureLabel('locked')
    : loginFailureLabel(row.data && typeof row.data === 'object' ? (row.data as Record<string, unknown>).reason : undefined);

const formatTime = (date: Date) =>
  date.toLocaleString('fi-FI', { timeZone: 'Europe/Helsinki', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

// Käyttäjähallinta (vain omistajat): hallinnan käyttäjät, roolit, tiimit ja tiimien työntekijät. Kirjautumisongelmien
// selvitystä varten näytetään epäonnistuneet kirjautumiset syineen (server/login.ts) ja salasanojen vaihdot.
export default async function KayttajatPage() {
  const actor = await requirePageAccess(USERS_PATH);

  let dbUnavailable = false;
  let users: UserDto[] = [];
  let workers: WorkerDto[] = [];
  let failures: FailedLogin[] = [];
  let missingOwners: string[] = [];
  try {
    const since = new Date(Date.now() - FAILURE_DAYS * 86_400_000);
    const [userRows, workerRows, failureRows, passwordRows] = await Promise.all([
      prisma.user.findMany({ orderBy: [{ active: 'desc' }, { role: 'asc' }, { name: 'asc' }] }),
      prisma.worker.findMany({ orderBy: [{ active: 'desc' }, { name: 'asc' }] }),
      prisma.log.findMany({
        where: { entityType: 'User', action: { in: ['auth.login_failed', 'auth.login_locked'] }, createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      prisma.log.findMany({
        where: { action: { in: ['user.password_reset', 'user.password_set', 'user.password_changed'] } },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
    ]);
    const lockedFlags = await Promise.all(userRows.map((u) => tooManyFailedLogins(u.email)));
    failures = failureRows.map((r) => ({ at: formatTime(r.createdAt), email: r.entityId, reason: logReason(r) }));
    const envOwners = envOwnerEmails();
    users = userRows.map((u, i) => {
      const failure = failureRows.find((r) => r.entityId === u.email);
      const passwordLog = passwordRows.find((r) => r.entityId === u.id || r.entityId === u.email);
      return {
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      teamId: u.teamId ?? null,
      active: u.active,
      hasPassword: Boolean(u.passwordHash),
      mustChangePassword: u.mustChangePassword,
      lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
      isSelf: u.email === actor.email,
      envOwner: envOwners.includes(u.email),
      lastFailure: failure ? { at: failure.createdAt.toISOString(), reason: logReason(failure) } : null,
      locked: lockedFlags[i],
      passwordEvent: passwordLog
        ? {
            at: passwordLog.createdAt.toISOString(),
            kind: passwordLog.action === 'user.password_reset' ? 'reset' : passwordLog.action === 'user.password_set' ? 'set' : 'changed',
          }
        : null,
      };
    });
    missingOwners = envOwners.filter((email) => !userRows.some((u) => u.email === email));
    workers = workerRows.map((w) => ({ id: w.id, teamId: w.teamId, name: w.name, active: w.active }));
  } catch (error) {
    dbUnavailable = true;
    console.warn('[hallinta/kayttajat] tietokanta ei vastaa', error);
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Käyttäjät</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Hallinnan käyttäjät ja oikeudet. Valitset käyttäjän salasanan itse (Lisää käyttäjä / Aseta salasana) ja kerrot sen hänelle.
        </p>
      </div>

      {dbUnavailable && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-200">
          Tietokantaan ei juuri nyt saada yhteyttä.
        </div>
      )}

      <UsersManager users={users} teams={TEAMS.map((t) => ({ id: t.id, name: t.name }))} missingOwners={missingOwners} />

      <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm sm:p-5 dark:border-gray-700 dark:bg-gray-800">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Epäonnistuneet kirjautumiset ({FAILURE_DAYS} pv)</h2>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Syy näkyy, kun joku ei pääse sisään: väärin kirjoitettu sähköposti näkyy &quot;tuntemattomana sähköpostina&quot;. Ennen 4.12.2026 kirjatuilla ei ole syytä.
        </p>
        {failures.length === 0 ? (
          <p className="mt-3 text-sm text-gray-500 dark:text-gray-400">Ei epäonnistuneita kirjautumisia.</p>
        ) : (
          <ul className="mt-3 divide-y divide-gray-100 text-sm dark:divide-gray-700">
            {failures.map((f, i) => (
              <li key={`${f.email}-${f.at}-${i}`} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-2">
                <span className="min-w-0 break-all font-medium text-gray-900 dark:text-white">{f.email}</span>
                <span className="text-gray-600 dark:text-gray-300">
                  {f.at} · {f.reason}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Tiimien työntekijät</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Partionjohtaja valitsee työaikaleimaan, ketkä olivat mukana. Työntekijät eivät kirjaudu. Aluevastaava ylläpitää oman tiiminsä listaa partiosivulla.
          </p>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          {TEAMS.map((team) => (
            <WorkersManager key={team.id} teamId={team.id} teamName={team.name} workers={workers.filter((w) => w.teamId === team.id)} />
          ))}
        </div>
      </section>
    </div>
  );
}
