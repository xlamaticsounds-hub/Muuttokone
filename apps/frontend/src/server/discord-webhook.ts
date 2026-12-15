// Yksinkertainen ilmoitus DISCORD_WEBHOOK_URL-kanavalle (ei vaadi bottia, toisin kuin
// discord-bot.ts). Ei koskaan heitä — ilmoituksen epäonnistuminen ei saa kaataa kutsujaa.
export type DiscordField = { name: string; value: string; inline?: boolean };

// Discordin embed-rajat: yli menevä viesti hylätään kokonaan (webhook: 400, botti: validointivirhe
// jo ennen lähetystä), joten pitkä asiakkaan viesti vei aiemmin koko ilmoituksen mukanaan.
export const DISCORD_LIMITS = { title: 256, description: 4096, fieldName: 256, fieldValue: 1024, fields: 25 } as const;

/** Lyhentää tekstin rajaan ja merkitsee lyhennyksen "…"-merkillä. Tyhjä teksti → "-" (Discord ei hyväksy tyhjää). */
export function clampDiscordText(text: string | null | undefined, max: number): string {
  const value = (text ?? '').trim();
  if (!value) return '-';
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/** Kentät Discordin rajoihin: nimi ja arvo lyhennetään, kenttiä enintään 25. */
export function fitDiscordFields(fields: DiscordField[]): DiscordField[] {
  return fields.slice(0, DISCORD_LIMITS.fields).map((field) => ({
    name: clampDiscordText(field.name, DISCORD_LIMITS.fieldName),
    value: clampDiscordText(field.value, DISCORD_LIMITS.fieldValue),
    ...(field.inline !== undefined && { inline: field.inline }),
  }));
}

/**
 * Lähettää embed-ilmoituksen webhook-kanavalle. Palauttaa true vain, kun Discord hyväksyi viestin
 * (aiemmin hylätty viesti katosi jälkiä jättämättä, koska vastausta ei tarkistettu).
 */
export async function sendDiscordNotification(
  title: string,
  fields: DiscordField[],
  options: { description?: string; color?: number } = {},
): Promise<boolean> {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL;

  if (!webhookUrl) {
    console.warn('DISCORD_WEBHOOK_URL is not defined. Skipping notification.');
    return false;
  }

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embeds: [
          {
            title: clampDiscordText(title, DISCORD_LIMITS.title),
            ...(options.description && { description: clampDiscordText(options.description, DISCORD_LIMITS.description) }),
            color: options.color ?? 5814783, // #58b9ff (Primary Blue-ish)
            fields: fitDiscordFields(fields),
            timestamp: new Date().toISOString(),
            footer: {
              text: 'Muuttokone Lead System',
            },
          },
        ],
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      console.error(`Discord webhook rejected notification "${title}": ${res.status} ${body.slice(0, 300)}`);
      return false;
    }
    return true;
  } catch (error) {
    console.error('Failed to send Discord notification:', error);
    return false;
  }
}

/**
 * Pidempi tekstiviesti (embed-kuvaus) webhook-kanavalle: aamuyhteenveto ja kiireelliset huomiot.
 * Palauttaa true vain kun Discord hyväksyi viestin; ei koskaan heitä (kuten sendDiscordNotification).
 */
export async function sendDiscordEmbed(params: { title: string; description: string; color?: number; url?: string }): Promise<boolean> {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
  if (!webhookUrl) return false;
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embeds: [
          {
            title: params.title.slice(0, 256),
            description: params.description.slice(0, 4000),
            color: params.color ?? 5814783,
            ...(params.url && { url: params.url }),
            timestamp: new Date().toISOString(),
            footer: { text: 'Muuttokone Lead System' },
          },
        ],
      }),
    });
    return res.ok;
  } catch (error) {
    console.error('Failed to send Discord embed:', error);
    return false;
  }
}
