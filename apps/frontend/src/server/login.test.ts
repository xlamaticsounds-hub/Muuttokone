import { beforeEach, describe, expect, it, vi } from 'vitest';

// Kirjautumisen koko ketju samoilla funktioilla kuin tuotannossa (server/login.ts = NextAuthin authorize):
// omistaja luo partionjohtajan -> väliaikainen salasana -> pakollinen vaihto -> kirjautuminen uudella ->
// nollaus -> lukitus. Tietokanta ja istunto korvataan muistissa olevilla tauluilla.
const mocks = vi.hoisted(() => {
  type Row = Record<string, any>;
  const state = { sessionEmail: null as string | null, users: [] as Row[], workers: [] as Row[], logs: [] as Row[], failUserLookup: false };
  let seq = 0;
  let clock = Date.parse('2026-12-04T12:00:00Z');
  const tick = () => new Date((clock += 1000));
  const cmp = (actual: any, cond: any) => {
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('in' in cond) return (cond.in as unknown[]).includes(actual);
      if ('gt' in cond) return actual > cond.gt;
      if ('gte' in cond) return actual >= cond.gte;
    }
    return actual === cond;
  };
  const matches = (row: Row, where: Row = {}) => Object.entries(where).every(([k, v]) => cmp(row[k], v));
  const prisma = {
    user: {
      findUnique: vi.fn(async ({ where }: any) => {
        if (state.failUserLookup) throw new Error('db down');
        return state.users.find((u) => (where.email ? u.email === where.email : u.id === where.id)) ?? null;
      }),
      findFirst: vi.fn(async ({ where }: any) => state.users.find((u) => matches(u, where)) ?? null),
      count: vi.fn(async ({ where }: any) => state.users.filter((u) => matches(u, where)).length),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `user_${++seq}`, ...data };
        state.users.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: any) => Object.assign(state.users.find((u) => u.id === where.id)!, data)),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    worker: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `worker_${++seq}`, ...data };
        state.workers.push(row);
        return row;
      }),
    },
    log: {
      create: vi.fn(async ({ data }: any) => {
        const row = { createdAt: tick(), ...data };
        state.logs.push(row);
        return row;
      }),
      count: vi.fn(async ({ where }: any) => state.logs.filter((l) => matches(l, where)).length),
      findFirst: vi.fn(async ({ where }: any) => state.logs.filter((l) => matches(l, where)).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null),
    },
  };
  return { state, prisma, now: () => clock };
});

vi.mock('next-auth', () => ({
  getServerSession: vi.fn(async () => (mocks.state.sessionEmail ? { user: { email: mocks.state.sessionEmail } } : null)),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/auth', () => ({ authOptions: {} }));
vi.mock('@/server/db', () => ({ prisma: mocks.prisma }));

vi.useFakeTimers({ toFake: ['Date'] });

const { authorizeCredentials } = await import('./login');
const { createUser, resetUserPassword, changeOwnPassword, setUserActive, setUserPassword } = await import('./user-actions');
const { loginErrorMessage } = await import('@/lib/access');
const { passwordCandidates, passwordProblem } = await import('./password');

const EMERGENCY = 'hätäavain-testi-123';
const login = (email: string, password: string) => authorizeCredentials(email, password, EMERGENCY);
/** Virhekoodi (lib/access.ts: LOGIN_ERROR_CODES), tai 'OK' jos kirjautuminen onnistui. */
const attempt = (email: string, password: string) => login(email, password).then(() => 'OK', (e: Error) => e.message);
const as = (email: string | null) => {
  mocks.state.sessionEmail = email;
};
const lastFailure = () => [...mocks.state.logs].reverse().find((l) => l.action === 'auth.login_failed');
const syncClock = () => vi.setSystemTime(mocks.now() + 1000);

async function newCrewLead(email = 'johtaja@example.com') {
  as('owner@example.com');
  const created = await createUser({ email, name: 'Partion Johtaja', role: 'CREW_LEAD', teamId: 'tampere' });
  if (!created.success) throw new Error(created.message);
  return created.tempPassword!;
}

beforeEach(() => {
  mocks.state.users = [
    { id: 'owner', email: 'owner@example.com', name: 'Omistaja', role: 'OWNER', teamId: null, active: true, mustChangePassword: false, passwordHash: null },
  ];
  mocks.state.workers = [];
  mocks.state.logs = [];
  mocks.state.failUserLookup = false;
  syncClock();
  // owner@example.com ei ole palvelimen asetusten omistaja: istunto riittää testissä (getOwnerSession lukee rivin)
  as('owner@example.com');
});

describe('partionjohtajan kirjautuminen alusta loppuun', () => {
  it('väliaikainen -> vaihto ilman nykyistä -> kirjautuminen uudella toimii, vanhat eivät', async () => {
    const temp = await newCrewLead();
    expect(await login('johtaja@example.com', temp)).toMatchObject({ email: 'johtaja@example.com' });

    // Pakollinen vaihto: väliaikaista ei kysytä uudelleen
    as('johtaja@example.com');
    expect(await changeOwnPassword({ next: 'oma uusi salasana', confirm: 'oma uusi salasana' })).toEqual({ success: true });
    syncClock();

    expect(await login('johtaja@example.com', 'oma uusi salasana')).toMatchObject({ email: 'johtaja@example.com' });
    expect(await attempt(' Johtaja@Example.com ', 'oma uusi salasana')).toBe('OK');
    expect(await attempt('johtaja@example.com', temp)).toBe('LoginWrongPassword');
    expect(lastFailure()).toMatchObject({ entityId: 'johtaja@example.com', data: { reason: 'wrong_password' } });
    expect(lastFailure()!.message).toContain('väärä salasana');
  });

  it('väliaikainen kelpaa puhelimen muokkaamana (iso alkukirjain, välilyönnit, ajatusviivat)', async () => {
    const temp = await newCrewLead();
    const variants = [temp.toUpperCase(), temp.replace(/-/g, ' '), temp.replace(/-/g, '–'), temp.replace(/-/g, ''), ` ${temp} `];
    for (const v of variants) expect(await attempt('johtaja@example.com', v)).toBe('OK');
  });

  it('oma salasana vaatii nykyisen, kun vaihtopakkoa ei ole', async () => {
    await newCrewLead();
    as('johtaja@example.com');
    await changeOwnPassword({ next: 'ensimmäinen salasana', confirm: 'ensimmäinen salasana' });
    expect((await changeOwnPassword({ current: 'väärä', next: 'toinen salasana 2', confirm: 'toinen salasana 2' })).success).toBe(false);
    expect((await changeOwnPassword({ current: 'ensimmäinen salasana', next: 'toinen salasana 2', confirm: 'toinen salasana 2' })).success).toBe(true);
    syncClock();
    expect(await attempt('johtaja@example.com', 'toinen salasana 2')).toBe('OK');
    expect(await attempt('johtaja@example.com', 'ensimmäinen salasana')).toBe('LoginWrongPassword');
  });

  it('omistajan uusi väliaikainen toimii heti, myös lukituksen jälkeen, ja vanha oma lakkaa toimimasta', async () => {
    await newCrewLead();
    as('johtaja@example.com');
    await changeOwnPassword({ next: 'oma salasana 2026', confirm: 'oma salasana 2026' });
    syncClock();
    for (let i = 0; i < 10; i++) expect(await attempt('johtaja@example.com', `väärä ${i}`)).toBe('LoginWrongPassword');
    await expect(login('johtaja@example.com', 'oma salasana 2026')).rejects.toThrow('LoginLocked');
    expect(mocks.state.logs.some((l) => l.action === 'auth.login_locked')).toBe(true);

    as('owner@example.com');
    const reset = await resetUserPassword(mocks.state.users.find((u) => u.email === 'johtaja@example.com')!.id);
    const temp2 = reset.success ? reset.tempPassword! : '';
    syncClock();
    expect(await attempt('johtaja@example.com', temp2)).toBe('OK');
    expect(await attempt('johtaja@example.com', 'oma salasana 2026')).toBe('LoginWrongPassword');

    // Uusi oma salasana nollauksen jälkeen
    as('johtaja@example.com');
    expect((await changeOwnPassword({ next: 'kolmas salasana!', confirm: 'kolmas salasana!' })).success).toBe(true);
    syncClock();
    expect(await attempt('johtaja@example.com', 'kolmas salasana!')).toBe('OK');
  });

  it('salasanan vaihto nollaa vanhat väärät yritykset', async () => {
    const temp = await newCrewLead();
    expect(await attempt('johtaja@example.com', temp)).toBe('OK');
    // Toinen laite (vanha tallennettu salasana) yrittää 9 kertaa kirjautumisen jälkeen
    for (let i = 0; i < 9; i++) await attempt('johtaja@example.com', `puhelimen vanha ${i}`);
    as('johtaja@example.com');
    await changeOwnPassword({ next: 'uusi salasana tässä', confirm: 'uusi salasana tässä' });
    syncClock();
    // Yksi väärä lisää ei lukitse, oikea toimii heti perään
    expect(await attempt('johtaja@example.com', temp)).toBe('LoginWrongPassword');
    expect(await attempt('johtaja@example.com', 'uusi salasana tässä')).toBe('OK');
  });
});

describe('puhelimen ja selaimen muunnokset', () => {
  it('ä/ö eri Unicode-muodossa, iso alkukirjain ja välilyönti lopussa', async () => {
    await newCrewLead();
    as('johtaja@example.com');
    const nfd = 'hämeenlinna öljy 7'.normalize('NFD');
    expect((await changeOwnPassword({ next: nfd, confirm: nfd })).success).toBe(true);
    syncClock();
    expect(await attempt('johtaja@example.com', 'hämeenlinna öljy 7'.normalize('NFC'))).toBe('OK');
    expect(await attempt('johtaja@example.com', nfd)).toBe('OK');
    expect(await attempt('johtaja@example.com', 'Hämeenlinna öljy 7')).toBe('OK');
    expect(await attempt('johtaja@example.com', 'hämeenlinna öljy 7 ')).toBe('OK');
    expect(await attempt('johtaja@example.com', 'hämeenlinna öljy 8')).toBe('LoginWrongPassword');
  });

  it('uusi salasana ei saa alkaa eikä päättyä välilyöntiin', () => {
    expect(passwordProblem('salasana tässä ')).toMatch(/välilyöntiin/);
    expect(passwordProblem(' salasana tässä')).toMatch(/välilyöntiin/);
    expect(passwordProblem('salasana tässä')).toBeNull();
  });

  it('passwordCandidates', () => {
    expect(passwordCandidates('Salasana1 ')).toEqual(['Salasana1 ', 'Salasana1', 'salasana1']);
    expect(passwordCandidates('123456789x')).toEqual(['123456789x']);
  });
});

describe('epäonnistumisen syy lokiin', () => {
  it('tuntematon sähköposti, käytöstä poistettu, tietokantavirhe', async () => {
    const temp = await newCrewLead();
    expect(await attempt('johtaja@exampel.com', temp)).toBe('LoginNoUser');
    expect(lastFailure()).toMatchObject({ entityId: 'johtaja@exampel.com', data: { reason: 'no_user' } });
    expect(lastFailure()!.message).toContain('tuntematon sähköposti');

    as('owner@example.com');
    await setUserActive(mocks.state.users.find((u) => u.email === 'johtaja@example.com')!.id, false);
    expect(await attempt('johtaja@example.com', temp)).toBe('LoginInactive');
    expect(lastFailure()).toMatchObject({ data: { reason: 'inactive' } });

    mocks.state.failUserLookup = true;
    expect(await attempt('johtaja@example.com', temp)).toBe('LoginDbError');
    expect(lastFailure()).toMatchObject({ data: { reason: 'db_error' } });
  });

  it('hätäavain vain palvelimen asetusten omistajalle', async () => {
    expect(await login('domenic.eklund@gmail.com', EMERGENCY)).toMatchObject({ email: 'domenic.eklund@gmail.com' });
    await newCrewLead();
    expect(await attempt('johtaja@example.com', EMERGENCY)).toBe('LoginWrongPassword');
  });
});

describe('omistaja asettaa salasanan itse', () => {
  it('uusi käyttäjä omalla salasanalla: kirjautuu suoraan ilman vaihtopakkoa', async () => {
    as('owner@example.com');
    const created = await createUser({ email: 'Paavo.Testi@Proton.me', name: 'Paavo', role: 'OWNER', password: 'laatikko-hissi-1234' });
    expect(created).toEqual({ success: true });
    const row = mocks.state.users.find((u) => u.email === 'paavo.testi@proton.me')!;
    expect(row.mustChangePassword).toBe(false);
    syncClock();
    expect(await attempt('paavo.testi@proton.me', 'laatikko-hissi-1234')).toBe('OK');
  });

  it('liian lyhyt valittu salasana hylätään, tyhjä arpoo väliaikaisen', async () => {
    as('owner@example.com');
    expect((await createUser({ email: 'a@example.com', name: 'A', role: 'OWNER', password: 'lyhyt' })).success).toBe(false);
    const temp = await createUser({ email: 'b@example.com', name: 'B', role: 'OWNER', password: '' });
    expect(temp.success && temp.tempPassword).toBeTruthy();
  });

  it('Aseta salasana: toimii heti, vanha lakkaa, vaihtopakko ja lukitus poistuvat', async () => {
    const temp = await newCrewLead();
    for (let i = 0; i < 10; i++) await attempt('johtaja@example.com', `väärä ${i}`);
    expect(await attempt('johtaja@example.com', temp)).toBe('LoginLocked');
    as('owner@example.com');
    const id = mocks.state.users.find((u) => u.email === 'johtaja@example.com')!.id;
    expect(await setUserPassword(id, 'kuorma-sohva-0042')).toEqual({ success: true });
    expect(mocks.state.users.find((u) => u.id === id)!.mustChangePassword).toBe(false);
    syncClock();
    expect(await attempt('johtaja@example.com', 'kuorma-sohva-0042')).toBe('OK');
    expect(await attempt('johtaja@example.com', temp)).toBe('LoginWrongPassword');
    expect(mocks.state.logs.some((l) => l.action === 'user.password_set' && l.entityId === id)).toBe(true);
  });

  it('vain omistaja voi asettaa salasanan, ja sen pitää kelvata', async () => {
    await newCrewLead();
    const id = mocks.state.users.find((u) => u.email === 'johtaja@example.com')!.id;
    as('johtaja@example.com');
    expect((await setUserPassword(id, 'oma-kaappaus-123')).success).toBe(false);
    as('owner@example.com');
    expect((await setUserPassword(id, 'lyhyt')).success).toBe(false);
    expect((await setUserPassword(id, ' alkaa välilyönnillä')).success).toBe(false);
  });
});

describe('sähköpostin vaihtoehtoiset muodot', () => {
  it('proton.me-tunnus kirjautuu protonmail.com-osoitteella ja istunto saa tunnuksen osoitteen', async () => {
    as('owner@example.com');
    await createUser({ email: 'paavo.testi@proton.me', name: 'Paavo', role: 'OWNER', password: 'muutto-avain-2026' });
    syncClock();
    expect(await login('Paavo.Testi@protonmail.com', 'muutto-avain-2026')).toMatchObject({ email: 'paavo.testi@proton.me' });
    expect(await login('paavo.testi@pm.me', 'muutto-avain-2026')).toMatchObject({ email: 'paavo.testi@proton.me' });
    expect(await attempt('paavo.testi@gmail.com', 'muutto-avain-2026')).toBe('LoginNoUser');
  });

  it('palvelimen asetusten omistaja ilman tunnusta: ei salasanaa, hätäavain toimii myös vaihtoehtoisella osoitteella', async () => {
    expect(await attempt('paavo.penttinen@proton.me', 'jotain-arvattua-1')).toBe('LoginNoPassword');
    expect(await login('paavo.penttinen@protonmail.com', EMERGENCY)).toMatchObject({ email: 'paavo.penttinen@proton.me' });
    expect(await login('domenic.eklund@googlemail.com', EMERGENCY)).toMatchObject({ email: 'domenic.eklund@gmail.com' });
  });
});

describe('kirjautumissivun virheilmoitus', () => {
  it('jokaiselle syylle oma selkeä viesti', () => {
    expect(loginErrorMessage('LoginNoUser', ' Paavo@Proton.me ')).toContain('Sähköpostilla paavo@proton.me ei ole tunnusta');
    expect(loginErrorMessage('LoginWrongPassword')).toMatch(/^Salasana on väärin/);
    expect(loginErrorMessage('CredentialsSignin')).toMatch(/^Salasana on väärin/);
    expect(loginErrorMessage('LoginInactive')).toMatch(/poistettu käytöstä/);
    expect(loginErrorMessage('LoginNoPassword')).toMatch(/ei ole vielä salasanaa/);
    expect(loginErrorMessage('LoginDbError')).toMatch(/häiriö/);
    expect(loginErrorMessage('LoginLocked')).toMatch(/Liian monta/);
    expect(loginErrorMessage(undefined)).toBeNull();
    expect(loginErrorMessage('SessionRequired')).toBeNull();
  });
});
