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
const { createUser, resetUserPassword, changeOwnPassword, setUserActive } = await import('./user-actions');
const { passwordCandidates, passwordProblem } = await import('./password');

const EMERGENCY = 'hätäavain-testi-123';
const login = (email: string, password: string) => authorizeCredentials(email, password, EMERGENCY);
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
    expect(await login(' Johtaja@Example.com ', 'oma uusi salasana')).not.toBeNull();
    expect(await login('johtaja@example.com', temp)).toBeNull();
    expect(lastFailure()).toMatchObject({ entityId: 'johtaja@example.com', data: { reason: 'wrong_password' } });
    expect(lastFailure()!.message).toContain('väärä salasana');
  });

  it('väliaikainen kelpaa puhelimen muokkaamana (iso alkukirjain, välilyönnit, ajatusviivat)', async () => {
    const temp = await newCrewLead();
    const variants = [temp.toUpperCase(), temp.replace(/-/g, ' '), temp.replace(/-/g, '–'), temp.replace(/-/g, ''), ` ${temp} `];
    for (const v of variants) expect(await login('johtaja@example.com', v)).not.toBeNull();
  });

  it('oma salasana vaatii nykyisen, kun vaihtopakkoa ei ole', async () => {
    await newCrewLead();
    as('johtaja@example.com');
    await changeOwnPassword({ next: 'ensimmäinen salasana', confirm: 'ensimmäinen salasana' });
    expect((await changeOwnPassword({ current: 'väärä', next: 'toinen salasana 2', confirm: 'toinen salasana 2' })).success).toBe(false);
    expect((await changeOwnPassword({ current: 'ensimmäinen salasana', next: 'toinen salasana 2', confirm: 'toinen salasana 2' })).success).toBe(true);
    syncClock();
    expect(await login('johtaja@example.com', 'toinen salasana 2')).not.toBeNull();
    expect(await login('johtaja@example.com', 'ensimmäinen salasana')).toBeNull();
  });

  it('omistajan uusi väliaikainen toimii heti, myös lukituksen jälkeen, ja vanha oma lakkaa toimimasta', async () => {
    await newCrewLead();
    as('johtaja@example.com');
    await changeOwnPassword({ next: 'oma salasana 2026', confirm: 'oma salasana 2026' });
    syncClock();
    for (let i = 0; i < 10; i++) expect(await login('johtaja@example.com', `väärä ${i}`)).toBeNull();
    await expect(login('johtaja@example.com', 'oma salasana 2026')).rejects.toThrow('LoginLocked');
    expect(mocks.state.logs.some((l) => l.action === 'auth.login_locked')).toBe(true);

    as('owner@example.com');
    const reset = await resetUserPassword(mocks.state.users.find((u) => u.email === 'johtaja@example.com')!.id);
    const temp2 = reset.success ? reset.tempPassword! : '';
    syncClock();
    expect(await login('johtaja@example.com', temp2)).not.toBeNull();
    expect(await login('johtaja@example.com', 'oma salasana 2026')).toBeNull();

    // Uusi oma salasana nollauksen jälkeen
    as('johtaja@example.com');
    expect((await changeOwnPassword({ next: 'kolmas salasana!', confirm: 'kolmas salasana!' })).success).toBe(true);
    syncClock();
    expect(await login('johtaja@example.com', 'kolmas salasana!')).not.toBeNull();
  });

  it('salasanan vaihto nollaa vanhat väärät yritykset', async () => {
    const temp = await newCrewLead();
    expect(await login('johtaja@example.com', temp)).not.toBeNull();
    // Toinen laite (vanha tallennettu salasana) yrittää 9 kertaa kirjautumisen jälkeen
    for (let i = 0; i < 9; i++) await login('johtaja@example.com', `puhelimen vanha ${i}`);
    as('johtaja@example.com');
    await changeOwnPassword({ next: 'uusi salasana tässä', confirm: 'uusi salasana tässä' });
    syncClock();
    // Yksi väärä lisää ei lukitse, oikea toimii heti perään
    expect(await login('johtaja@example.com', temp)).toBeNull();
    expect(await login('johtaja@example.com', 'uusi salasana tässä')).not.toBeNull();
  });
});

describe('puhelimen ja selaimen muunnokset', () => {
  it('ä/ö eri Unicode-muodossa, iso alkukirjain ja välilyönti lopussa', async () => {
    await newCrewLead();
    as('johtaja@example.com');
    const nfd = 'hämeenlinna öljy 7'.normalize('NFD');
    expect((await changeOwnPassword({ next: nfd, confirm: nfd })).success).toBe(true);
    syncClock();
    expect(await login('johtaja@example.com', 'hämeenlinna öljy 7'.normalize('NFC'))).not.toBeNull();
    expect(await login('johtaja@example.com', nfd)).not.toBeNull();
    expect(await login('johtaja@example.com', 'Hämeenlinna öljy 7')).not.toBeNull();
    expect(await login('johtaja@example.com', 'hämeenlinna öljy 7 ')).not.toBeNull();
    expect(await login('johtaja@example.com', 'hämeenlinna öljy 8')).toBeNull();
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
    expect(await login('johtaja@exampel.com', temp)).toBeNull();
    expect(lastFailure()).toMatchObject({ entityId: 'johtaja@exampel.com', data: { reason: 'no_user' } });
    expect(lastFailure()!.message).toContain('tuntematon sähköposti');

    as('owner@example.com');
    await setUserActive(mocks.state.users.find((u) => u.email === 'johtaja@example.com')!.id, false);
    expect(await login('johtaja@example.com', temp)).toBeNull();
    expect(lastFailure()).toMatchObject({ data: { reason: 'inactive' } });

    mocks.state.failUserLookup = true;
    expect(await login('johtaja@example.com', temp)).toBeNull();
    expect(lastFailure()).toMatchObject({ data: { reason: 'db_error' } });
  });

  it('hätäavain vain palvelimen asetusten omistajalle', async () => {
    expect(await login('domenic.eklund@gmail.com', EMERGENCY)).toMatchObject({ email: 'domenic.eklund@gmail.com' });
    await newCrewLead();
    expect(await login('johtaja@example.com', EMERGENCY)).toBeNull();
  });
});
