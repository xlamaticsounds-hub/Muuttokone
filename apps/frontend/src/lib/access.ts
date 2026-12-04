// Hallinnan roolit ja oikeussäännöt (puhtaat funktiot, ei tietokantaa eikä Next.js:ää, jotta testattavissa).
// Tarkistukset tehdään palvelimella: src/server/access.ts (sivut, server actionit, API-reitit).
//
// OWNER       kaikki tiimit ja toiminnot + käyttäjähallinta
// TEAM_ADMIN  aluevastaava (esim. Tampere): hallinnan työkalut, mutta vain oman tiimin keikat
// CREW_LEAD   partionjohtaja: vain partiosivu (oman tiimin keikat, työajat ja laatikot)

export const ROLES = ['OWNER', 'TEAM_ADMIN', 'CREW_LEAD'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  OWNER: 'Omistaja',
  TEAM_ADMIN: 'Aluevastaava',
  CREW_LEAD: 'Partionjohtaja',
};

export const isRole = (value: unknown): value is Role => typeof value === 'string' && (ROLES as readonly string[]).includes(value);

/** Roolit, joilla on aina tiimi (omistaja näkee kaikki tiimit). */
export const roleNeedsTeam = (role: Role) => role !== 'OWNER';

export type Actor = {
  /** null = ympäristömuuttujan omistaja, jolla ei ole käyttäjäriviä (hätäavain) */
  userId: string | null;
  email: string;
  name: string;
  role: Role;
  teamId: string | null;
  mustChangePassword: boolean;
};

export const PASSWORD_PATH = '/hallinta/salasana';
export const CREW_HOME = '/hallinta/partio';
export const ADMIN_HOME = '/hallinta/dashboard';
export const USERS_PATH = '/hallinta/kayttajat';
export const LOGIN_PATH = '/kirjaudu';

/** Kirjautumisen virhekoodi, kun sähköpostilla on liian monta väärää yritystä (server/auth.ts). */
export const LOGIN_LOCKED_ERROR = 'LoginLocked';
export const LOGIN_LOCKED_MESSAGE =
  'Liian monta väärää yritystä. Kirjautuminen on estetty 15 minuutiksi, tai pyydä omistajaa asettamaan uusi salasana (se avaa eston heti).';

/** Epäonnistuneen kirjautumisen syy lokissa (server/login.ts) ja käyttäjähallinnassa. */
export type LoginFailureReason = 'no_user' | 'inactive' | 'no_password' | 'wrong_password' | 'locked' | 'db_error';
export const LOGIN_FAILURE_LABELS: Record<LoginFailureReason, string> = {
  no_user: 'tuntematon sähköposti',
  inactive: 'käyttäjä poistettu käytöstä',
  no_password: 'käyttäjällä ei ole salasanaa',
  wrong_password: 'väärä salasana',
  locked: 'estetty liian monen yrityksen takia',
  db_error: 'tietokanta ei vastannut',
};
export const loginFailureLabel = (reason: unknown): string =>
  typeof reason === 'string' && reason in LOGIN_FAILURE_LABELS ? LOGIN_FAILURE_LABELS[reason as LoginFailureReason] : 'syy tuntematon';

/**
 * NextAuthin virhekoodi kullekin syylle (server/login.ts heittää, lomake saa sen result.errorina).
 * Kirjautumissivu kertoo tarkan syyn: yksi yhteinen "sähköposti tai salasana väärin" ei kertonut,
 * oliko vika osoitteessa vai salasanassa, eikä käyttäjä päässyt eteenpäin.
 */
export const LOGIN_ERROR_CODES: Record<LoginFailureReason, string> = {
  no_user: 'LoginNoUser',
  inactive: 'LoginInactive',
  no_password: 'LoginNoPassword',
  wrong_password: 'LoginWrongPassword',
  locked: LOGIN_LOCKED_ERROR,
  db_error: 'LoginDbError',
};

/** Selkokielinen virhe kirjautumissivulle NextAuthin virhekoodista. null = ei virhettä näytettäväksi. */
export function loginErrorMessage(code: string | null | undefined, email?: string): string | null {
  if (!code || code === 'SessionRequired') return null;
  const address = email?.trim() ? ` ${email.trim().toLowerCase()}` : '';
  switch (code) {
    case LOGIN_ERROR_CODES.no_user:
      return `Sähköpostilla${address} ei ole tunnusta. Tarkista osoite tai pyydä omistajaa lisäämään sinut Käyttäjät-sivulla.`;
    case LOGIN_ERROR_CODES.wrong_password:
    case 'CredentialsSignin':
      return 'Salasana on väärin. Kirjoita se itse (puhelin voi täyttää vanhan) tai pyydä omistajaa asettamaan uusi salasana.';
    case LOGIN_ERROR_CODES.inactive:
      return 'Tunnuksesi on poistettu käytöstä. Ota yhteys omistajaan.';
    case LOGIN_ERROR_CODES.no_password:
      return 'Tunnuksellasi ei ole vielä salasanaa. Pyydä omistajaa asettamaan salasana Käyttäjät-sivulla.';
    case LOGIN_ERROR_CODES.db_error:
      return 'Palvelussa on häiriö (tietokanta ei vastaa). Yritä hetken päästä uudelleen.';
    case LOGIN_LOCKED_ERROR:
      return LOGIN_LOCKED_MESSAGE;
    case 'AccessDenied':
      return 'Google-kirjautuminen on vain omistajille. Kirjaudu sähköpostilla ja salasanalla.';
    default:
      return 'Kirjautuminen ei onnistunut. Yritä uudelleen.';
  }
}

/** Kirjautumissivu, jolta palataan annetulle hallinnan sivulle. */
export function loginUrl(callbackPath: string): string {
  return `${LOGIN_PATH}?callbackUrl=${encodeURIComponent(callbackPath)}`;
}

/** Kirjautumisen jälkeinen paluuosoite: vain hallinnan sisäinen polku, ettei sivua voi käyttää ohjaamaan muualle. */
export function safeCallbackPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!/^\/hallinta(?:[/?#]|$)/.test(value)) return null;
  if (value.includes('\\') || value.includes('//')) return null;
  return value;
}

// Aluevastaavan osiot. Puuttuvat (raportit, ennuste, asetukset, alennuskoodit, blogi, galleria, analytiikka,
// lokit, laskutus, käyttäjät) koskevat koko yritystä, joten ne ovat vain omistajille.
const TEAM_ADMIN_SECTIONS = [
  ADMIN_HOME,
  '/hallinta/liidit',
  '/hallinta/keikat',
  '/hallinta/inventaario',
  '/hallinta/tyoajat',
  '/hallinta/asiakkaat',
  '/hallinta/diilit',
  '/hallinta/postilaatikko',
  '/hallinta/muistiinpanot',
  CREW_HOME,
];
const CREW_LEAD_SECTIONS = [CREW_HOME];

const isUnder = (pathname: string, section: string) => pathname === section || pathname.startsWith(`${section}/`);

export function homePath(role: Role): string {
  return role === 'CREW_LEAD' ? CREW_HOME : ADMIN_HOME;
}

/** Saako rooli avata hallinnan sivun (polku ilman kyselyosaa). */
export function canAccessPath(actor: Pick<Actor, 'role'>, pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (!isUnder(path, '/hallinta')) return true;
  // Juuri ohjaa roolin etusivulle, salasanan vaihto kuuluu kaikille
  if (path === '/hallinta' || isUnder(path, PASSWORD_PATH)) return true;
  if (actor.role === 'OWNER') return true;
  const sections = actor.role === 'TEAM_ADMIN' ? TEAM_ADMIN_SECTIONS : CREW_LEAD_SECTIONS;
  return sections.some((s) => isUnder(path, s));
}

export const isAdminRole = (role: Role) => role === 'OWNER' || role === 'TEAM_ADMIN';

/** Tiimi, jota ei ole olemassa: käyttäjä ilman tiimiä ei näe yhtään keikkaa (virheellinen asetus ei avaa kaikkea). */
export const NO_TEAM = '__ei_tiimia__';

/** Keikkojen rajaus: null = kaikki tiimit (omistaja), muuten käyttäjän tiimi. */
export function scopeTeamId(actor: Pick<Actor, 'role' | 'teamId'>): string | null {
  if (actor.role === 'OWNER') return null;
  return actor.teamId || NO_TEAM;
}

/** Prisma-ehto liideille / työaikaleimoille: {} omistajalle, muuten { teamId }. */
export function teamWhere(actor: Pick<Actor, 'role' | 'teamId'>): { teamId?: string } {
  const teamId = scopeTeamId(actor);
  return teamId ? { teamId } : {};
}

/** Kuuluuko tietue (liidi, leima, laatikkovuokra liidin kautta) käyttäjän näkyviin. */
export function canAccessTeam(actor: Pick<Actor, 'role' | 'teamId'>, teamId: string | null | undefined): boolean {
  const scope = scopeTeamId(actor);
  return scope === null || teamId === scope;
}

/** Partionjohtaja saa korjata omia leimojaan näin monta päivää taaksepäin; vanhemmat korjaa hallinto. */
export const CREW_EDIT_DAYS = 7;

export function crewCanEditEntry(startedAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - startedAt.getTime() <= CREW_EDIT_DAYS * 24 * 60 * 60 * 1000;
}
