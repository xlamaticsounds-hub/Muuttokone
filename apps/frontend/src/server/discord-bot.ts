// src/server/discord-bot.ts
//
// A real Discord bot (persistent gateway connection via discord.js) — not
// the same thing as the plain DISCORD_WEBHOOK_URL notifications used
// elsewhere in api/submit/route.ts (newsletter signups, contact form
// messages). A webhook can only ever send a message; this one also has to
// read the 🔵/✅/❌ reaction someone adds to a lead message and update that
// lead's status (and its calendar event) accordingly, which requires an
// actual bot identity connected to Discord's gateway.
//
// startDiscordBot() is called once from instrumentation.ts when the Next.js
// server boots. Railway runs this app as a single long-lived container (see
// scripts/migrate-and-start.sh) rather than short-lived serverless
// functions, so keeping one persistent gateway connection alive for the
// server's whole lifetime is a natural fit, not a workaround.

import { Client, GatewayIntentBits, Partials, EmbedBuilder, Events, ChannelType, type TextChannel } from 'discord.js';
import { isCompletedStatus } from '@/lib/lead-status';
import type { LeadStatus } from '@prisma/client';
import { setLeadStatus, findLeadByDiscordMessageId } from '@/server/repo/leads';
import { createLog } from '@/server/repo/logs';
import { fitDiscordFields, sendDiscordNotification, type DiscordField } from '@/server/discord-webhook';
import { recreateConfirmedLeadEvent, syncCalendarWithLeadStatus } from '@/server/google-calendar';

const REACTION_STATUS_MAP: Record<string, LeadStatus> = {
  '🔵': 'PROPOSAL_SENT',
  '✅': 'WON',
  '❌': 'LOST',
};

const STATUS_COLOR: Record<string, number> = {
  NEW: 0x22c55e,
  PROPOSAL_SENT: 0x3b82f6,
  WON: 0x8b5cf6,
  LOST: 0xef4444,
};

// Same globalThis-singleton trick as the Prisma client in server/db.ts — a
// module-level `let` would get re-initialised on every Next.js dev hot
// reload, logging a fresh client in under the same bot token each time.
const globalForBot = globalThis as unknown as { discordBotClient?: Client };

export function isDiscordBotConfigured(): boolean {
  return Boolean(process.env.DISCORD_BOT_TOKEN && process.env.DISCORD_LEADS_CHANNEL_ID);
}

/**
 * Starts the bot's gateway connection. Safe to call repeatedly — later calls
 * just return the already-connected (or already-connecting) client.
 */
export function startDiscordBot(): Client | null {
  if (!isDiscordBotConfigured()) {
    console.warn('[discord-bot] DISCORD_BOT_TOKEN tai DISCORD_LEADS_CHANNEL_ID puuttuu, botti ei käynnisty.');
    return null;
  }

  if (globalForBot.discordBotClient) return globalForBot.discordBotClient;

  const client = new Client({
    // Neither of these needs a privileged intent in the Discord Developer
    // Portal — only Presence/Server Members/Message Content do, and this bot
    // reads none of those, just channel info and reactions.
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessageReactions],
    partials: [Partials.Message, Partials.Reaction, Partials.Channel],
  });

  client.once(Events.ClientReady, (readyClient) => {
    console.log(`[discord-bot] Kirjautunut sisään nimellä ${readyClient.user.tag}`);
    // Also visible in /hallinta/lokit, so a successful connection can be
    // confirmed without needing Railway's own console logs.
    createLog({
      entityType: 'Lead',
      entityId: 'discord-bot',
      action: 'discord.bot_ready',
      message: `Botti kirjautui sisään nimellä ${readyClient.user.tag}`,
    }).catch(() => {});
  });

  client.on(Events.MessageReactionAdd, handleReactionAdd);

  client.login(process.env.DISCORD_BOT_TOKEN).catch((error) => {
    console.error('[discord-bot] Kirjautuminen epäonnistui:', error);
    createLog({
      entityType: 'Lead',
      entityId: 'discord-bot',
      action: 'discord.bot_login.failed',
      message: error instanceof Error ? error.message : String(error),
    }).catch(() => {});
  });

  globalForBot.discordBotClient = client;
  return client;
}

async function handleReactionAdd(reaction: any, user: any) {
  try {
    if (user.bot) return;

    // Reactions on messages the client hasn't cached (e.g. after a restart)
    // arrive partial — the emoji/message data has to be fetched first.
    if (reaction.partial) await reaction.fetch();
    if (reaction.message.partial) await reaction.message.fetch();

    const rawEmoji = reaction.emoji.name as string | null;
    // Some clients send a trailing variation selector (U+FE0F) on an emoji
    // depending on how it was picked — strip it so a click on the bot's own
    // pre-added reaction always matches regardless of that.
    const emoji = rawEmoji ? rawEmoji.replace(/️/g, '') : null;

    if (!emoji || !(emoji in REACTION_STATUS_MAP)) return; // some other emoji — not ours

    const newStatus = REACTION_STATUS_MAP[emoji];
    const lead = await findLeadByDiscordMessageId(reaction.message.id);

    if (!lead) {
      // Reacted with one of our three tracked emoji, but no lead has this
      // exact discordMessageId — most likely it never got saved on the lead,
      // or this is an old/unrelated message. Log it instead of failing
      // completely silently, since this is otherwise invisible outside
      // Railway's own console output.
      await createLog({
        entityType: 'Lead',
        entityId: reaction.message.id,
        action: 'discord.reaction_no_matching_lead',
        message: `Reaktio (${emoji}) viestiin ${reaction.message.id}, mutta yhtään liidiä ei löytynyt tällä discordMessageId:llä.`,
      }).catch(() => {});
      return;
    }

    // Toteutunut muutto on kumppaniraportin ja palkkion peruste — vanhaan viestiin lisätty
    // reaktio ei saa palauttaa sitä takaisin vahvistetuksi. Muutos tehdään hallinnasta.
    if (isCompletedStatus(lead.status)) {
      await createLog({
        entityType: 'Lead',
        entityId: lead.id,
        action: 'discord.reaction_ignored_completed',
        message: `Reaktio (${emoji}) ohitettiin: liidi on jo merkitty toteutuneeksi. Muuta tilaa hallintapaneelista.`,
        data: { emoji },
      }).catch(() => {});
      return;
    }

    await setLeadStatus(lead.id, newStatus);
    await createLog({
      entityType: 'Lead',
      entityId: lead.id,
      action: 'lead.status_changed_via_discord',
      message: `Tila vaihdettu Discord-reaktiolla (${emoji}) käyttäjältä ${user.username ?? user.id}`,
      data: { emoji, newStatus },
    });

    await syncCalendarWithLeadStatus(lead, newStatus);
    // Peruttu/hävitty poisti kalenterimerkinnän — ✅ (vahvistettu) luo sen uudelleen, kuten hallinnassa.
    if (newStatus === 'WON' && !lead.calendarEventId && lead.requestedDate) {
      await recreateConfirmedLeadEvent(lead.id);
    }

    // Reflect the new status on the message itself, so it's clear at a
    // glance which reaction "won" without hovering over the reaction list.
    const originalEmbed = reaction.message.embeds?.[0];
    if (originalEmbed) {
      try {
        const updated = EmbedBuilder.from(originalEmbed)
          .setColor(STATUS_COLOR[newStatus] ?? null)
          .setFooter({ text: `Tila: ${newStatus}` });
        await reaction.message.edit({ embeds: [updated] });
      } catch (editError) {
        console.warn('[discord-bot] Failed to edit message after status change:', editError);
      }
    }
  } catch (error) {
    // Last-resort catch for anything the branches above couldn't log
    // themselves (e.g. reaction.fetch() throwing on a permissions issue).
    // Still get it into the visible log, best-effort.
    console.error('[discord-bot] Failed to handle reaction:', error);
    try {
      await createLog({
        entityType: 'Lead',
        entityId: reaction?.message?.id ?? 'unknown',
        action: 'discord.reaction_handling.failed',
        message: error instanceof Error ? error.message : String(error),
      });
    } catch {
      // truly best-effort — don't let a logging failure mask anything further
    }
  }
}

export type LeadMessageDetails = {
  leadId: string;
  customerName: string;
  phone: string | null;
  email: string | null;
  fromAddress: string | null;
  toAddress: string | null;
  requestedDateLabel: string | null;
  sourceLabel: string;
  priceLabel: string | null;
  apartmentSizeLabel: string | null;
  squareMeters: number | null;
  floor: number | null;
  hasElevator: boolean | null;
  boxCount: number | null;
  notes: string | null;
  // 'vuokraus' = Muuttolaatikot-sivun tilaus (toimitusosoite ja -päivä, ei muuttoa)
  serviceKind?: 'muutto' | 'vuokraus';
  // Kumppanin alennuskoodilla tullut liidi — näytetään omana kenttänään heti hinnan perässä
  discountField?: { name: string; value: string } | null;
  hallintaUrl: string;
  overlapWarnings: string[];
  calendarLink: string | null;
  // Keikka on kaukana tukikohdasta: laskurin hinta ei kata tyhjää ajoa (ks. lib/base-trip.ts)
  baseTripNote?: string | null;
  // Laatikkovuokra ei mahdu varastoon vuokra-ajalla (ks. server/box-rentals.ts)
  boxWarning?: string | null;
};

/** Liidi-ilmoituksen otsikko, kentät ja linkit — sama sisältö botin viestiin ja webhook-varalle. */
export function leadMessageContent(details: LeadMessageDetails): { title: string; fields: DiscordField[]; description: string } {
  const isRental = details.serviceKind === 'vuokraus';
  const fields: DiscordField[] = [
    { name: 'Nimi', value: details.customerName || 'Ei nimeä', inline: true },
    { name: 'Puhelin', value: details.phone || 'Ei puhelinta', inline: true },
    { name: 'Sähköposti', value: details.email || 'Ei sähköpostia', inline: true },
    { name: isRental ? 'Toimitusosoite' : 'Mistä', value: details.fromAddress || '-', inline: true },
    ...(isRental ? [] : [{ name: 'Minne', value: details.toAddress || '-', inline: true }]),
    { name: isRental ? 'Toimituspäivä' : 'Muuttopäivä', value: details.requestedDateLabel || '-', inline: true },
    { name: 'Tyyppi', value: details.sourceLabel, inline: true },
  ];

  if (details.priceLabel) fields.push({ name: 'Hinta', value: details.priceLabel, inline: true });
  if (details.discountField) fields.push({ ...details.discountField, inline: true });
  if (details.apartmentSizeLabel) fields.push({ name: 'Asunto', value: details.apartmentSizeLabel, inline: true });
  if (details.squareMeters) fields.push({ name: 'Pinta-ala', value: `${details.squareMeters} m²`, inline: true });
  if (details.floor !== null) fields.push({ name: 'Kerros', value: `${details.floor}`, inline: true });
  if (details.hasElevator !== null) fields.push({ name: 'Hissi', value: details.hasElevator ? 'Kyllä' : 'Ei', inline: true });
  if (details.boxCount) fields.push({ name: 'Laatikot', value: `${details.boxCount} kpl`, inline: true });
  if (details.notes) fields.push({ name: 'Lisätiedot', value: details.notes, inline: false });
  if (details.overlapWarnings.length > 0) {
    fields.push({ name: '⚠️ Toinen keikka samana päivänä', value: details.overlapWarnings.join(', '), inline: false });
  }
  if (details.baseTripNote) fields.push({ name: '⚠️ Kaukana tukikohdasta', value: details.baseTripNote, inline: false });
  if (details.boxWarning) fields.push({ name: '📦 Laatikot eivät riitä', value: details.boxWarning, inline: false });

  const linkLines = [`[Avaa hallintapaneelissa](${details.hallintaUrl})`];
  if (details.calendarLink) linkLines.push(`[Kalenteritapahtuma (alustava)](${details.calendarLink})`);

  return {
    title: isRental ? '📦 Uusi vuokraus' : '🚀 Uusi tarjouspyyntö',
    // Pitkä asiakkaan viesti (yli 1024 merkkiä) kaatoi aiemmin koko ilmoituksen: lyhennetään rajoihin.
    fields: fitDiscordFields(fields),
    description: linkLines.join(' · '),
  };
}

async function logDiscordFailure(leadId: string, action: string, message: string) {
  try {
    await createLog({ entityType: 'Lead', entityId: leadId, action, message });
  } catch {
    // best effort — don't let a logging failure mask the original error
  }
}

/**
 * Varareitti, kun botti ei saa liidiä kanavalle: sama ilmoitus webhookilla (ei reaktioita, joten tila
 * vaihdetaan hallinnasta). Näin uusi liidi ei koskaan jää kokonaan ilman ilmoitusta.
 */
export async function postLeadViaWebhook(details: LeadMessageDetails, reason: string): Promise<boolean> {
  const { title, fields, description } = leadMessageContent(details);
  const sent = await sendDiscordNotification(title, fields, {
    description: `${description}\n⚠️ Botti ei saanut viestiä läpi, joten tila vaihdetaan hallinnasta. Syy: ${reason}`,
    color: STATUS_COLOR.NEW,
  });
  await logDiscordFailure(
    details.leadId,
    sent ? 'discord.post_lead.webhook_fallback' : 'discord.post_lead.webhook_fallback_failed',
    sent ? `Ilmoitus lähetettiin webhookilla, koska botti ei onnistunut: ${reason}` : `Myös webhook-ilmoitus epäonnistui. Botin virhe: ${reason}`,
  );
  return sent;
}

/**
 * Posts a new lead to the configured Discord channel and pre-adds the three
 * status reactions. Returns the message/channel id to persist on the Lead so
 * a later reaction can be matched back to it, or null if the bot couldn't post
 * it — in that case the same notification goes out via the webhook instead
 * (postLeadViaWebhook), so a new lead is never left without any notification.
 * Never throws: the caller must still create the lead regardless.
 */
export async function postLeadToDiscord(
  details: LeadMessageDetails,
): Promise<{ messageId: string; channelId: string } | null> {
  const client = startDiscordBot();
  if (!client) {
    await postLeadViaWebhook(details, 'DISCORD_BOT_TOKEN tai DISCORD_LEADS_CHANNEL_ID puuttuu palvelimelta');
    return null;
  }

  let posted: { messageId: string; channelId: string };
  let message: Awaited<ReturnType<TextChannel['send']>>;
  try {
    await waitUntilReady(client);

    const channel = await client.channels.fetch(process.env.DISCORD_LEADS_CHANNEL_ID as string);
    if (!channel || channel.type !== ChannelType.GuildText) {
      throw new Error('DISCORD_LEADS_CHANNEL_ID ei osoita tekstikanavaan johon botilla on pääsy.');
    }

    const { title, fields, description } = leadMessageContent(details);
    const embed = new EmbedBuilder()
      .setTitle(title)
      .setColor(STATUS_COLOR.NEW)
      .addFields(fields)
      .setDescription(description)
      .setFooter({ text: 'Tila: NEW' });

    message = await channel.send({ embeds: [embed] });
    posted = { messageId: message.id, channelId: message.channelId };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error('[discord-bot] Failed to post lead message:', error);
    await logDiscordFailure(details.leadId, 'discord.post_lead.failed', reason);
    await postLeadViaWebhook(details, reason);
    return null;
  }

  // Viesti on jo kanavalla: reaktioiden epäonnistuminen ei saa hukata viestin tunnistetta, muuten
  // myöhempi käsin lisätty reaktio ei enää löydä liidiä (eikä varareitti saa lähettää toista viestiä).
  try {
    for (const emoji of Object.keys(REACTION_STATUS_MAP)) {
      await message.react(emoji);
    }
  } catch (error) {
    console.warn('[discord-bot] Lead posted but adding reactions failed:', error);
    await logDiscordFailure(
      details.leadId,
      'discord.post_lead.reactions_failed',
      `Viesti lähti, mutta reaktioiden lisäys epäonnistui: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return posted;
}

function waitUntilReady(client: Client, timeoutMs = 15000): Promise<void> {
  if (client.isReady()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Discord-botti ei ehtinyt yhdistää ajoissa')), timeoutMs);
    client.once(Events.ClientReady, () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}
