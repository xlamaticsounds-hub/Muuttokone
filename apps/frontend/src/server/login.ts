// Sähköposti + salasana -kirjautuminen (server/auth.ts: CredentialsProvider.authorize). Erillään auth.ts:stä,
// jotta koko ketju (lukitus, käyttäjä, salasana, hätäavain, lokitus) on testattavissa ilman NextAuthia.
//
// Epäonnistuminen heittää virheen, jonka viesti on syyn koodi (lib/access.ts: LOGIN_ERROR_CODES):
// NextAuth välittää sen lomakkeelle, joka kertoo tarkan syyn (tuntematon sähköposti, väärä salasana,
// käytöstä poistettu, ei salasanaa, tietokantavirhe, lukitus). Syy kirjataan myös lokiin (auth.login_failed,
// data.reason), josta omistaja näkee sen käyttäjähallinnassa.

import { prisma } from '@/server/db';
import { emailAliases, isEnvOwner, normalizeEmail, recordLogin, tooManyFailedLogins } from '@/server/actors';
import { safeEqual, verifyUserPassword } from '@/server/password';
import { LOGIN_ERROR_CODES, type LoginFailureReason } from '@/lib/access';

export type LoginUser = { id: string; email: string; name: string };

type UserRow = { id: string; email: string; name: string; active: boolean; passwordHash: string | null; mustChangePassword: boolean };

async function recordLocked(email: string): Promise<void> {
  try {
    await prisma.log.create({
      data: { entityType: 'User', entityId: email, action: 'auth.login_locked', message: `Kirjautuminen estetty (liian monta yritystä): ${email}`, actorId: null },
    });
  } catch {
    // Lokitus ei saa estää vastausta
  }
}

/** Käyttäjärivi kirjoitetulla osoitteella tai sen vaihtoehtoisella muodolla (proton.me / protonmail.com ...). */
async function findLoginUser(email: string): Promise<UserRow | null> {
  const exact = (await prisma.user.findUnique({ where: { email } })) as UserRow | null;
  if (exact) return exact;
  const aliases = emailAliases(email);
  if (!aliases.length) return null;
  return (await prisma.user.findFirst({ where: { email: { in: aliases } } })) as UserRow | null;
}

/** Kirjautuminen onnistuu: käyttäjä. Muuten heittää Error(syyn koodi). */
export async function authorizeCredentials(
  rawEmail: unknown,
  rawPassword: unknown,
  emergencyKey: string = process.env.ADMIN_LOGIN_PASSWORD ?? '',
): Promise<LoginUser> {
  const typed = typeof rawEmail === 'string' ? normalizeEmail(rawEmail) : '';
  const password = typeof rawPassword === 'string' ? rawPassword : '';
  if (!typed || !password) throw new Error(LOGIN_ERROR_CODES.wrong_password);

  let user: UserRow | null = null;
  let dbFailed = false;
  try {
    user = await findLoginUser(typed);
  } catch (error) {
    dbFailed = true;
    console.error('[login] käyttäjän haku epäonnistui', error);
  }

  // Tunnuksen osoite: käyttäjärivin osoite tai palvelimen asetusten omistaja (myös vaihtoehtoisella muodolla)
  const envOwnerEmail = [typed, ...emailAliases(typed)].find((e) => isEnvOwner(e)) ?? null;
  const email = user?.email ?? envOwnerEmail ?? typed;

  // Oma virhe lukitukselle: muuten oikeakin salasana näyttää lomakkeella väärältä
  if (await tooManyFailedLogins(email)) {
    await recordLocked(email);
    throw new Error(LOGIN_ERROR_CODES.locked);
  }

  // 1) Oma salasana. Väliaikainen hyväksytään myös puhelimen muokkaamana (iso alkukirjain, välilyönnit).
  if (user?.active && user.passwordHash && (await verifyUserPassword(password, user))) {
    await recordLogin(email, true, { method: 'password' });
    return { id: user.id, email, name: user.name };
  }

  // 2) Hätäavain: vain ympäristömuuttujan omistajat, eikä käytöstä poistettu käyttäjä
  if (envOwnerEmail && (!user || user.active) && emergencyKey && safeEqual(password, emergencyKey)) {
    await recordLogin(email, true, { method: 'emergency_key' });
    return { id: user?.id ?? email, email, name: user?.name ?? email };
  }

  const reason: LoginFailureReason = dbFailed
    ? 'db_error'
    : !user
      ? envOwnerEmail
        ? 'no_password'
        : 'no_user'
      : !user.active
        ? 'inactive'
        : !user.passwordHash
          ? 'no_password'
          : 'wrong_password';
  await recordLogin(email, false, { reason, ...(email !== typed ? { typed } : {}) });
  throw new Error(LOGIN_ERROR_CODES[reason]);
}
