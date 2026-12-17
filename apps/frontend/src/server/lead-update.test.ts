import { beforeEach, describe, expect, it, vi } from 'vitest';

// Tekoälyn liidipäivityksen jälkikäsittely: kalenteri, tiimi ja laatikkovuokra seuraavat muutosta
// samoin kuin hallinnan käsin muokkauksessa. Tekoäly ja tietokanta korvataan mockeilla.
const mocks = vi.hoisted(() => {
  process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test';
  const state = { row: null as Record<string, any> | null, ai: {} as Record<string, unknown>, updates: [] as any[] };
  return {
    state,
    resync: vi.fn(async (_leadId: string) => ({ ok: true, message: 'Kalenteri päivitetty: ke 20.1. klo 9.00.' })),
    refreshBox: vi.fn(async (_leadId: string) => {}),
    createLog: vi.fn(async (_entry: Record<string, unknown>) => ({})),
  };
});

vi.mock('ai', () => ({ generateObject: vi.fn(async () => ({ object: mocks.state.ai })) }));
vi.mock('@ai-sdk/google', () => ({ google: () => 'model' }));
vi.mock('@/server/db', () => ({
  prisma: {
    lead: {
      findUnique: async () => mocks.state.row,
      update: async (args: any) => {
        mocks.state.updates.push(args);
        return {};
      },
    },
    contact: { update: async () => ({}) },
  },
}));
vi.mock('@/server/repo/logs', () => ({ createLog: mocks.createLog }));
vi.mock('@/server/google-calendar', () => ({ resyncLeadCalendarEvent: mocks.resync }));
vi.mock('@/server/box-rentals', () => ({ refreshBoxRentalFromLead: mocks.refreshBox }));

const { updateLeadFromMaterial } = await import('./lead-update');

const baseRow = () => ({
  id: 'lead_1',
  contactId: 'c1',
  status: 'WON',
  teamId: 'helsinki',
  calendarEventId: 'evt_1',
  fromAddress: 'Mannerheimintie 1, Helsinki',
  toAddress: 'Tapiolantie 5, Espoo',
  requestedDate: new Date('2027-01-20T00:00:00Z'),
  squareMeters: 50,
  volumeM3: null,
  floor: 2,
  hasElevator: true,
  formData: { serviceType: 'moving', jobItems: [{ label: 'Sohva', qty: 1 }] },
  contact: { firstName: 'Testi', lastName: 'Asiakas', phone: '0401111111', email: 'testi@example.com' },
});

const run = () => updateLeadFromMaterial('lead_1', { text: 'Asiakkaan tarkennus' }, { actor: 'test', origin: 'images', now: new Date('2026-12-17T10:00:00Z') });

beforeEach(() => {
  mocks.state.row = baseRow();
  mocks.state.ai = {};
  mocks.state.updates = [];
  mocks.resync.mockClear();
  mocks.refreshBox.mockClear();
  mocks.createLog.mockClear();
});

describe('liidin päivitys kuvakaappauksista: jälkikäsittely', () => {
  it('uusi osoite päivittyy myös kalenterimerkintään', async () => {
    mocks.state.ai = { toAddress: 'Kalevankatu 12 B 7, Helsinki' };
    const result = await run();
    expect(result.ok && result.changes).toEqual(['Kohdeosoite: Tapiolantie 5, Espoo → Kalevankatu 12 B 7, Helsinki']);
    expect(mocks.state.updates[0].data.toAddress).toBe('Kalevankatu 12 B 7, Helsinki');
    expect(mocks.resync).toHaveBeenCalledWith('lead_1');
    expect(result.ok && result.followUps).toEqual(['Kalenteri päivitetty: ke 20.1. klo 9.00.']);
  });

  it('pelkät tavarat ja kerrokset eivät koske kalenteriin', async () => {
    mocks.state.ai = { floorTo: 4, items: [{ label: 'Pesukone', qty: 1 }] };
    const result = await run();
    expect(result.ok && result.changes.length).toBe(2);
    expect(mocks.resync).not.toHaveBeenCalled();
    expect(result.ok && result.followUps).toEqual([]);
  });

  it('jakamaton keikka saa tiimin, kun osoite selviää', async () => {
    mocks.state.row = { ...baseRow(), teamId: null, calendarEventId: null, status: 'NEW' };
    mocks.state.ai = { fromAddress: 'Hämeenkatu 1, Tampere', toAddress: 'Hervannan valtaväylä 10, Tampere' };
    const result = await run();
    expect(mocks.state.updates.some((u) => u.data.teamId === 'tampere')).toBe(true);
    expect(result.ok && result.followUps).toContain('Tiimi: Tampere');
    expect(mocks.resync).not.toHaveBeenCalled(); // ei merkintää eikä päivää muutettu
  });

  it('vahvistettu keikka saa päivän: merkintä kalenteriin ja laatikkovuokran päivät seuraavat', async () => {
    mocks.state.row = { ...baseRow(), calendarEventId: null, requestedDate: null };
    mocks.state.ai = { date: '2027-02-03' };
    const result = await run();
    expect(result.ok && result.changes).toEqual(['Päivä: 2027-02-03']);
    expect(mocks.resync).toHaveBeenCalledWith('lead_1');
    expect(mocks.refreshBox).toHaveBeenCalledWith('lead_1');
  });

  it('kalenterin virhe ei kaada päivitystä', async () => {
    mocks.resync.mockRejectedValueOnce(new Error('Google alhaalla'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.state.ai = { fromAddress: 'Uusikatu 3, Helsinki' };
    const result = await run();
    expect(result.ok).toBe(true);
    expect(mocks.state.updates[0].data.fromAddress).toBe('Uusikatu 3, Helsinki');
    expect(result.ok && result.followUps[0]).toMatch(/epäonnistui/);
  });
});
