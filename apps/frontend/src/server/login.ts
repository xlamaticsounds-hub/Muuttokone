// Sähköposti + salasana -kirjautuminen (server/auth.ts: CredentialsProvider.authorize). Erillään auth.ts:stä,
// jotta koko ketju (lukitus, käyttäjä, salasana, hätäavain, lokitus) on testattavissa ilman NextAuthia.
//
// Jokaisesta epäonnistuneesta yrityksestä kirjataan syy (Log: auth.login_failed, data.reason), jotta
// omistaja näkee käyttäjähallinnassa, miksi kirjautuminen ei onnistunut: väärä sähköposti, väärä salasana,
// käytöstä poistettu käyttäjä tai tietokantavirhe. Ennen syitä kaikki näyttivät samalta "väärältä salasanalta".

import { prisma } from '@/server/db';
import { isEnvOwner, normalizeEmail, recordLogin, tooManyFailedLogins } from '@/server/actors';
import { safeEqual, verifyUserPassword } from '@/server/password';
import { LOGIN_LOCKED_ERROR, type LoginFailureReason } from '@/lib/access';

export type LoginUser = { id: string; email: string; name: string };

type UserRow = { id: string; name: string; active: boolean; passwordHash: string | null; mustChangePassword: boolean };

async function recordLocked(email: string): Promise<void> {
  try {
    await prisma.log.create({
      data: { entityType: 'User', entityId: email, action: 'auth.login_locked', message: `Kirjautuminen estetty (liian monta yritystä): ${email}`, actorId: null },
    });
  } catch {
    // Lokitus ei saa estää vastausta
  }
}

export async function authorizeCredentials(
  rawEmail: unknown,
  rawPassword: unknown,
  emergencyKey: string = process.env.ADMIN_LOGIN_PASSWORD ?? '',
): Promise<LoginUser | null> {
  const email = typeof rawEmail === 'string' ? normalizeEmail(rawEmail) : '';
  const password = typeof rawPassword === 'string' ? rawPassword : '';
  if (!email || !password) return null;

  // Oma virhe lukitukselle: muuten oikeakin salasana näyttää lomakkeella väärältä
  if (await tooManyFailedLogins(email)) {
    await recordLocked(email);
    throw new Error(LOGIN_LOCKED_ERROR);
  }

  let user: UserRow | null = null;
  let dbFailed = false;
  try {
    user = (await prisma.user.findUnique({ where: { email } })) as UserRow | null;
  } catch (error) {
    dbFailed = true;
    console.error('[login] käyttäjän haku epäonnistui', error);
  }

  // 1) Oma salasana. Väliaikainen hyväksytään myös puhelimen muokkaamana (iso alkukirjain, välilyönnit).
  if (user?.active && user.passwordHash && (await verifyUserPassword(password, user))) {
    await recordLogin(email, true, { method: 'password' });
    return { id: user.id, email, name: user.name };
  }

  // 2) Hätäavain: vain ympäristömuuttujan omistajat, eikä käytöstä poistettu käyttäjä
  if (isEnvOwner(email) && (!user || user.active) && emergencyKey && safeEqual(password, emergencyKey)) {
    await recordLogin(email, true, { method: 'emergency_key' });
    return { id: user?.id ?? email, email, name: user?.name ?? email };
  }

  const reason: LoginFailureReason = dbFailed
    ? 'db_error'
    : !user
      ? isEnvOwner(email)
        ? 'wrong_password'
        : 'no_user'
      : !user.active
        ? 'inactive'
        : !user.passwordHash
          ? 'no_password'
          : 'wrong_password';
  await recordLogin(email, false, { reason });
  return null;
}
