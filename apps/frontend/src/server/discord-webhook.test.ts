import { afterEach, describe, expect, it, vi } from 'vitest';
import { clampDiscordText, DISCORD_LIMITS, fitDiscordFields, sendDiscordNotification } from './discord-webhook';

describe('Discord-rajat', () => {
  it('lyhentää pitkän tekstin rajaan ja merkitsee lyhennyksen', () => {
    const text = clampDiscordText('x'.repeat(2000), DISCORD_LIMITS.fieldValue);
    expect(text).toHaveLength(DISCORD_LIMITS.fieldValue);
    expect(text.endsWith('…')).toBe(true);
  });

  it('tyhjä arvo korvataan viivalla (Discord hylkää tyhjän)', () => {
    expect(clampDiscordText('', 10)).toBe('-');
    expect(clampDiscordText(null, 10)).toBe('-');
  });

  it('kenttiä enintään 25 ja jokainen arvo rajoissa', () => {
    const fields = Array.from({ length: 30 }, (_, i) => ({ name: `Kenttä ${i}`, value: 'y'.repeat(1500) }));
    const fitted = fitDiscordFields(fields);
    expect(fitted).toHaveLength(25);
    expect(fitted.every((f) => f.value.length <= 1024)).toBe(true);
  });
});

describe('sendDiscordNotification', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('palauttaa false, kun Discord hylkää viestin (ennen hylkäys katosi jäljettömiin)', async () => {
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.example/webhook');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"message":"Invalid Form Body"}', { status: 400 })));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(sendDiscordNotification('Testi', [{ name: 'A', value: 'b' }])).resolves.toBe(false);
  });

  it('lähettää pitkän yhteydenottoviestin lyhennettynä', async () => {
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.example/webhook');
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(sendDiscordNotification('📥 Uusi yhteydenottoviesti', [{ name: 'Viesti', value: 'z'.repeat(3000) }])).resolves.toBe(true);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.embeds[0].fields[0].value).toHaveLength(1024);
  });
});
