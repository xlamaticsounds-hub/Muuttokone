import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EmbedBuilder } from 'discord.js';

const mocks = vi.hoisted(() => ({
  createLog: vi.fn(async (_entry: Record<string, unknown>) => ({})),
  sendDiscordNotification: vi.fn(async (_title: string, _fields: unknown[], _options?: unknown) => true),
}));

vi.mock('@/server/repo/logs', () => ({ createLog: mocks.createLog }));
vi.mock('@/server/repo/leads', () => ({ setLeadStatus: vi.fn(), findLeadByDiscordMessageId: vi.fn() }));
vi.mock('@/server/google-calendar', () => ({ recreateConfirmedLeadEvent: vi.fn(), syncCalendarWithLeadStatus: vi.fn() }));
vi.mock('@/server/discord-webhook', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./discord-webhook')>()),
  sendDiscordNotification: mocks.sendDiscordNotification,
}));

const { leadMessageContent, postLeadToDiscord } = await import('./discord-bot');

const details = {
  leadId: 'lead_1',
  customerName: 'Yritys Asiakas',
  phone: '0401234567',
  email: null,
  fromAddress: 'Mannerheimintie 1, Helsinki',
  toAddress: 'Tapiolantie 5, Espoo',
  requestedDateLabel: '2027-01-15',
  sourceLabel: 'WEBSITE',
  priceLabel: null,
  apartmentSizeLabel: null,
  squareMeters: null,
  floor: null,
  hasElevator: null,
  boxCount: null,
  // Yritysten ja työavun lomakkeissa viestillä ei ole pituusrajaa
  notes: 'Toimiston muutto. '.repeat(120),
  hallintaUrl: 'https://www.muuttokone.fi/hallinta/liidit/lead_1',
  overlapWarnings: [],
  calendarLink: null,
};

beforeEach(() => {
  mocks.createLog.mockClear();
  mocks.sendDiscordNotification.mockClear();
});

describe('liidin Discord-viesti', () => {
  it('yli 1024 merkin viesti lyhennetään, joten botin viesti ei enää kaadu', () => {
    const { fields } = leadMessageContent(details);
    const notes = fields.find((f) => f.name === 'Lisätiedot')!;
    expect(notes.value.length).toBeLessThanOrEqual(1024);
    // discord.js validoi kentät: ennen korjausta tämä heitti CombinedPropertyError
    expect(() => new EmbedBuilder().addFields(fields)).not.toThrow();
  });

  it('vuokraus näyttää toimitusosoitteen ja -päivän, ei "Minne"-kenttää', () => {
    const { title, fields } = leadMessageContent({ ...details, serviceKind: 'vuokraus' });
    expect(title).toBe('📦 Uusi vuokraus');
    expect(fields.map((f) => f.name)).toEqual(expect.arrayContaining(['Toimitusosoite', 'Toimituspäivä']));
    expect(fields.some((f) => f.name === 'Minne')).toBe(false);
  });

  it('ilman bottia ilmoitus lähtee webhookilla ja syy kirjataan lokiin', async () => {
    vi.stubEnv('DISCORD_BOT_TOKEN', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(postLeadToDiscord({ ...details, serviceKind: 'vuokraus' })).resolves.toBeNull();
    expect(mocks.sendDiscordNotification).toHaveBeenCalledTimes(1);
    expect(mocks.sendDiscordNotification.mock.calls[0][0]).toBe('📦 Uusi vuokraus');
    expect(mocks.createLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'discord.post_lead.webhook_fallback' }));
    vi.unstubAllEnvs();
  });
});
