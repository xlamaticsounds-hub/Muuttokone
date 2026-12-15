// app/api/submit/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/server/db'; // <- make sure you have the hot-reload-safe prisma client here
import { LeadStatus, LeadSource } from '@prisma/client';
import { rateLimitAndRecord } from '@/server/rate-limit';
import { clientIpFromHeaders, isPrivateIp } from '@/server/request-ip';
import { postLeadToDiscord, postLeadViaWebhook } from '@/server/discord-bot';
import { sendDiscordNotification } from '@/server/discord-webhook';
import { createTentativeLeadEvent, findOverlappingEvents } from '@/server/google-calendar';
import { BOX_RENTAL, calculateBoxRental, describeBoxRental } from '@/features/calculator/boxRental';
import { MAX_EXTRA_DESTINATIONS, applianceLines, describeApplianceLine } from '@/features/calculator/pricing';
import { discountLabel } from '@/features/calculator/discount';
import { lookupDiscountCode } from '@/server/discount-codes';
import { recomputeLeadPrice } from '@/server/lead-format';
import { baseTripSummary, leadBaseTripAdvice } from '@/lib/base-trip';
import { suggestTeamId } from '@/lib/teams';
import { teamRelation } from '@/server/repo/leads';
import { attributionFields, trafficSourceLabel } from '@/lib/traffic-source';

/** Discordin "Tyyppi"-kenttään myös kävijän lähde, esim. "STEP_FORM · ChatGPT". */
const withTrafficSource = (label: string, trafficSource: string | null) => {
  const traffic = trafficSourceLabel(trafficSource);
  return traffic ? `${label} · ${traffic}` : label;
};

// Force Node.js runtime (multipart + File)
export const runtime = 'nodejs';

/* ===================== Zod Schemas ===================== */

// Lead schema for API - matches the actual leads collection structure
const LeadSchema = z
  .object({
    id: z.string().optional(), // Allow updating existing lead
    name: z.string().optional(),
    email: z.string().nullable().optional(),
    phone: z.string().nullable().optional(),
    company_name: z.string().nullable().optional(),
    from_location: z.string().nullable().optional(),
    to_location: z.string().nullable().optional(),
    apartment_size: z.string().nullable().optional(),
    moving_date: z.string().nullable().optional(), // ISO or YYYY-MM-DD; we’ll parse
    message: z.string().nullable().optional(),
    service_type: z.string().optional(),
    source: z.string().optional(),
    ip: z.string().optional(),
    user_agent: z.string().optional(),
    files: z.array(z.string()).optional(),
    // New fields
    square_meters: z.string().or(z.number()).optional(),
    floor: z.string().or(z.number()).optional(),
    has_elevator: z.string().or(z.boolean()).optional(),
    box_count: z.string().or(z.number()).optional(),
    gdpr_consent: z.boolean().optional(),
  })
  .passthrough(); // allow extra fields without failing

const SubmissionSchema = z.object({
  type: z.enum(['newsletter', 'lead', 'booking', 'message']),
  data: z.any(), // validated below per type
});

const MessageSchema = z
  .object({
    name: z.string().min(1),
    email: z.string().email().nullable().optional(),
    phone: z.string().nullable().optional(),
    message: z.string().min(1),
    source: z.string().optional(),
    ip: z.string().optional(),
    user_agent: z.string().optional(),
    gdpr_consent: z.boolean().optional(),
  })
  .passthrough();

/* ===================== Helpers ===================== */

async function uploadFile(file: File) {
  const formData = new FormData();
  formData.append('file', file);

  const response = await fetch(`${process.env.NEXT_PUBLIC_BASE_URL ?? ''}/api/upload`, {
    method: 'POST',
    body: formData,
  });

  if (!response.ok) {
    throw new Error('File upload failed');
  }
  return response.json();
}

function toDateOrNull(v?: string | null) {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

function splitName(full?: string | null) {
  if (!full) return { firstName: null as string | null, lastName: null as string | null };
  const parts = full.trim().split(/\s+/);
  const first = parts[0] ?? null;
  const last = parts.length > 1 ? parts.slice(1).join(' ') : null;
  return { firstName: first, lastName: last };
}

/** Upsert contact WITHOUT requiring unique email */
async function upsertContactLoose(input: {
  email?: string | null;
  phone?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  city?: string | null;
  street?: string | null;
  postalCode?: string | null;
  companyName?: string | null;
  notes?: string | null;
  gdprConsent?: boolean;
  tags?: string[];
}) {
  const email = input.email?.trim().toLowerCase() ?? null;

  if (email) {
    const existing = await prisma.contact.findFirst({ where: { email } });
    if (existing) {
      return prisma.contact.update({
        where: { id: existing.id },
        data: {
          phone: input.phone ?? existing.phone,
          firstName: input.firstName ?? existing.firstName,
          lastName: input.lastName ?? existing.lastName,
          city: input.city ?? existing.city,
          street: input.street ?? existing.street,
          postalCode: input.postalCode ?? existing.postalCode,
          companyName: input.companyName ?? existing.companyName,
          notes: input.notes ?? existing.notes,
          gdprConsentAt: input.gdprConsent ? new Date() : existing.gdprConsentAt,
          tags:
            input.tags && input.tags.length > 0
              ? Array.from(new Set([...(existing.tags ?? []), ...input.tags]))
              : existing.tags,
        },
      });
    }
  }

  return prisma.contact.create({
    data: {
      email,
      phone: input.phone ?? null,
      firstName: input.firstName ?? null,
      lastName: input.lastName ?? null,
      city: input.city ?? null,
      street: input.street ?? null,
      postalCode: input.postalCode ?? null,
      companyName: input.companyName ?? null,
      notes: input.notes ?? null,
      gdprConsentAt: input.gdprConsent ? new Date() : null,
      tags: input.tags ?? [],
    },
  });
}

async function logEvent(params: {
  entityType: string;
  entityId: string;
  action: string;
  message: string;
  data?: Record<string, any>;
  ip?: string | null;
}) {
  return prisma.log.create({
    data: {
      entityType: params.entityType,
      entityId: params.entityId,
      action: params.action,
      message: params.message,
      data: params.data ?? undefined,
      ip: params.ip ?? null,
    },
  });
}
/* ===================== Submitters ===================== */

async function submitLead(data: z.infer<typeof LeadSchema>) {
  // Basic mapping from your lead payload to Prisma models
  const { firstName, lastName } = splitName(data.name ?? undefined);

  const contact = await upsertContactLoose({
    email: data.email ?? undefined,
    phone: data.phone ?? undefined,
    firstName,
    lastName,
    companyName: data.company_name ?? undefined,
    // If you collect granular address in other fields, map them in:
    // city: data.from_city ?? null,
    // street: data.from_street ?? null,
    // postalCode: data.from_postal ?? null,
    notes: data.message ?? undefined,
    gdprConsent: data.gdpr_consent === true,
  });

  const requestedDate = toDateOrNull(data.moving_date ?? undefined);
  const fromAddress = data.from_location ?? null;
  const toAddress = data.to_location ?? null;

  const source =
    (data.source?.toUpperCase().replace(/[^A-Z_]/g, '_') as keyof typeof LeadSource) || 'WEBSITE';
  const leadSource = LeadSource[source] ?? LeadSource.WEBSITE;

  // Optional: parse apartment size or volume
  const volumeM3 =
    typeof data.apartment_size === 'string'
      ? Number(String(data.apartment_size).replace(/[^\d.]/g, '')) || null
      : null;

  // Parse new fields
  const squareMeters = data.square_meters ? Number(data.square_meters) : null;
  const floor = data.floor ? Number(data.floor) : null;
  const boxCount = data.box_count ? Number(data.box_count) : null;
  
  let hasElevator: boolean | null = null;
  if (data.has_elevator !== undefined && data.has_elevator !== null) {
    if (typeof data.has_elevator === 'boolean') hasElevator = data.has_elevator;
    else if (data.has_elevator === 'yes' || data.has_elevator === 'true') hasElevator = true;
    else if (data.has_elevator === 'no' || data.has_elevator === 'false') hasElevator = false;
  }

  // Prepare data object for create/update
  const leadData = {
    contact: { connect: { id: contact.id } },
    status: LeadStatus.NEW,
    // If updating, we might not want to overwrite source if it's already set?
    // But for simplicity, we'll allow source update or keep it consistent.
    // source: leadSource, // Handled below
    formData: JSON.stringify({ kind: 'api-lead', payload: data }),
    requestedDate,
    fromAddress,
    toAddress,
    volumeM3,
    notes: data.message ?? null,
    squareMeters,
    floor,
    hasElevator,
    boxCount,
  };

  let lead;
  let action;

  if (data.id) {
    // UPDATE existing lead
    lead = await prisma.lead.update({
      where: { id: data.id },
      data: {
        ...leadData,
        // Only update source if provided? Or keep original?
        // Let's keep original source if it exists, or update if this is a "refinement"
        // For now, we won't force-update source on existing leads unless we want to track "re-conversion"
      },
    });
    action = 'lead.update';
  } else {
    // CREATE new lead. Lähde (attribution) vain luonnissa: päivitys ei korvaa ensimmäistä kosketusta.
    lead = await prisma.lead.create({
      data: {
        ...leadData,
        source: leadSource,
        ...teamRelation(suggestTeamId({ fromAddress, toAddress })),
        ...attributionFields(data.attribution),
      },
    });
    action = 'lead.create';
  }

  await logEvent({
    entityType: 'Lead',
    entityId: lead.id,
    action: action,
    message: `Lead ${action === 'lead.create' ? 'submitted' : 'updated'} via /api/submit`,
    data: { email: data.email ?? null, source: leadSource, ua: data.user_agent ?? null },
    ip: data.ip ?? null,
  });

  if (!lead.discordMessageId) {
    // First time THIS lead is ever posted to Discord — regardless of
    // whether this particular call was a create or an update. Relying on
    // action === 'lead.create' here used to miss the muuttolaskuri's actual
    // final submission: the calculator posts an early "create" as the user
    // starts, then updates that same lead by id as they fill in more
    // fields, so the create step often isn't the one carrying the complete
    // picture. Checking discordMessageId instead means the bot/calendar
    // workflow runs exactly once per lead, on whichever call is genuinely
    // first, and never re-fires on later refinements of the same lead.
    // Deliberately NOT awaited: Discord + Calendar together can take a
    // couple of seconds, and the person submitting the quote form shouldn't
    // sit waiting on that. Runs in the background after the response is
    // already on its way; any failure is caught right here so it can never
    // reach the person submitting the form as a 500, on top of every
    // individual step inside already being wrapped to never throw (see the
    // "never throw" comments in google-calendar.ts and discord-bot.ts).
    notifyNewLeadSafely(lead, {
      customerName: data.name || 'Ei nimeä',
      phone: data.phone ?? null,
      email: data.email ?? null,
      requestedDateLabel: data.moving_date || null,
      sourceLabel: withTrafficSource(leadSource, lead.trafficSource),
      priceLabel: null,
      apartmentSizeLabel: null,
      squareMeters,
      floor,
      hasElevator,
      boxCount,
      notes: data.message || null,
      // Muuttolaatikot-sivun tilaus: toivottu aikaikkuna (HH:MM) kalenteriin ja päivä nimetään toimituspäiväksi
      preferredTime:
        typeof data.preferred_time === 'string' && /^\d{2}:\d{2}$/.test(data.preferred_time) ? data.preferred_time : null,
      serviceKind: data.service_type === 'vuokraus' ? 'vuokraus' : 'muutto',
    });
  } else {
    // Already posted once — the reaction-driven bot workflow only runs the
    // first time, a further refinement just gets the same lightweight
    // heads-up the app has always sent, without touching the original
    // Discord message or spawning a second calendar event for the same job.
    const discordFields = [
      { name: 'Nimi', value: data.name || 'Ei nimeä', inline: true },
      { name: 'Puhelin', value: data.phone || 'Ei puhelinta', inline: true },
      { name: 'Sähköposti', value: data.email || 'Ei sähköpostia', inline: true },
      { name: 'Mistä', value: data.from_location || '-', inline: true },
      { name: 'Minne', value: data.to_location || '-', inline: true },
      { name: 'Muuttopäivä', value: data.moving_date || '-', inline: true },
      { name: 'Tyyppi', value: leadSource, inline: true },
    ];

    if (squareMeters) discordFields.push({ name: 'Pinta-ala', value: `${squareMeters} m²`, inline: true });
    if (floor !== null) discordFields.push({ name: 'Kerros', value: `${floor}`, inline: true });
    if (hasElevator !== null) discordFields.push({ name: 'Hissi', value: hasElevator ? 'Kyllä' : 'Ei', inline: true });
    if (boxCount) discordFields.push({ name: 'Laatikot', value: `${boxCount} kpl`, inline: true });
    if (data.message) discordFields.push({ name: 'Lisätiedot', value: data.message, inline: false });

    await sendDiscordNotification('🚀 Uusi tarjouspyyntö (Päivitys)', discordFields);
  }

  return { leadId: lead.id, contactId: contact.id };
}

type NotifyLeadDetails = {
  customerName: string;
  phone: string | null;
  email: string | null;
  requestedDateLabel: string | null;
  sourceLabel: string;
  priceLabel: string | null;
  apartmentSizeLabel: string | null;
  squareMeters: number | null;
  floor: number | null;
  hasElevator: boolean | null;
  boxCount: number | null;
  notes: string | null;
  preferredTime?: string | null; // laskurin "Toivottu kellonaika" (HH:MM)
  // 'vuokraus' = Muuttolaatikot-sivun tilaus: päivä on toimituspäivä eikä muuttopäivä (Discord + kalenteri)
  serviceKind?: 'muutto' | 'vuokraus';
  // Kumppanin alennuskoodilla tullut liidi (esim. "🏠 Kiinteistömaailma-koodi")
  discountField?: { name: string; value: string } | null;
};

/**
 * notifyNewLead taustalla (ei odoteta, ks. submitLead). Jos jokin vaihe ennen Discord-viestiä
 * kaatuu (kalenteri, laatikkoinventaario…), uusi liidi ilmoitetaan silti webhookilla — aiemmin
 * virhe jäi vain lokiin, eikä Discordiin tullut mitään.
 */
function notifyNewLeadSafely(lead: Parameters<typeof notifyNewLead>[0], details: NotifyLeadDetails) {
  notifyNewLead(lead, details).catch(async (error) => {
    const reason = error instanceof Error ? error.message : String(error);
    console.error('[submit] notifyNewLead failed:', error);
    await logEvent({ entityType: 'Lead', entityId: lead.id, action: 'notify_new_lead.failed', message: reason }).catch(() => {});
    await postLeadViaWebhook(
      {
        ...details,
        leadId: lead.id,
        fromAddress: lead.fromAddress,
        toAddress: lead.toAddress,
        hallintaUrl: `${process.env.NEXT_PUBLIC_BASE_URL || 'https://www.muuttokone.fi'}/hallinta/liidit/${lead.id}`,
        overlapWarnings: [],
        calendarLink: null,
      },
      reason,
    ).catch(() => {});
  });
}

// Shared by both submission paths that create a genuinely new lead —
// submitLead's first-ever call for a given lead, and submitBooking's
// calculator "book now" step (which used to call sendDiscordNotification
// directly and skip this whole workflow entirely, including Calendar).
async function notifyNewLead(
  lead: {
    id: string;
    requestedDate: Date | null;
    fromAddress: string | null;
    toAddress: string | null;
    notes: string | null;
    formData?: unknown;
  },
  details: NotifyLeadDetails,
) {
  const hallintaUrl = `${process.env.NEXT_PUBLIC_BASE_URL || 'https://www.muuttokone.fi'}/hallinta/liidit/${lead.id}`;

  // Kaukana tukikohdasta: laskurin hinta ei kata tyhjää ajoa. Vain muistutus Discordiin ja kalenteriin —
  // hintaa ei muuteta (ks. lib/base-trip.ts).
  const baseTrip = details.serviceKind === 'vuokraus' ? null : leadBaseTripAdvice(lead);
  const baseTripNote = baseTrip ? baseTripSummary(baseTrip) : null;

  let overlapWarnings: string[] = [];
  let calendarEvent: { eventId: string; htmlLink: string | null } | null = null;

  // Only Calendar-relevant if we actually have a date to put an event on.
  if (lead.requestedDate) {
    overlapWarnings = await findOverlappingEvents(lead.id, lead.requestedDate);
    calendarEvent = await createTentativeLeadEvent({
      leadId: lead.id,
      customerName: details.customerName,
      fromAddress: lead.fromAddress,
      toAddress: lead.toAddress,
      requestedDate: lead.requestedDate,
      preferredTime: details.preferredTime ?? null,
      serviceKind: details.serviceKind,
      notes: lead.notes,
      baseTripNote,
      hallintaUrl,
    });
  } else {
    // Otherwise indistinguishable from "Calendar was attempted and failed" —
    // this is the third possible reason no event shows up, and the only one
    // that isn't a bug: there's genuinely no date to put on a calendar yet.
    await logEvent({
      entityType: 'Lead',
      entityId: lead.id,
      action: 'calendar.skipped_no_date',
      message: 'Ei muuttopäivää liidillä — kalenteritapahtumaa ei yritetty luoda.',
    }).catch(() => {});
  }

  // Laatikkovuokra inventaarioon (luo vuokrausrivin) ja varoitus, jos laatikot eivät riitä vuokra-ajalla
  const { boxRentalWarningForNewLead } = await import('@/server/box-rentals');
  const boxWarning = await boxRentalWarningForNewLead(lead.id);

  const posted = await postLeadToDiscord({
    leadId: lead.id,
    customerName: details.customerName,
    phone: details.phone,
    email: details.email,
    fromAddress: lead.fromAddress,
    toAddress: lead.toAddress,
    requestedDateLabel: details.requestedDateLabel,
    sourceLabel: details.sourceLabel,
    priceLabel: details.priceLabel,
    apartmentSizeLabel: details.apartmentSizeLabel,
    squareMeters: details.squareMeters,
    floor: details.floor,
    hasElevator: details.hasElevator,
    boxCount: details.boxCount,
    notes: details.notes,
    serviceKind: details.serviceKind,
    discountField: details.discountField ?? null,
    hallintaUrl,
    overlapWarnings,
    calendarLink: calendarEvent?.htmlLink ?? null,
    baseTripNote,
    boxWarning,
  });

  // Best-effort: save whatever actually succeeded, so a later Discord
  // reaction or a moving-date edit can still find what it needs even if the
  // other integration (Calendar or Discord) wasn't reachable this time.
  const idUpdates: { discordMessageId?: string; discordChannelId?: string; calendarEventId?: string } = {};
  if (posted) {
    idUpdates.discordMessageId = posted.messageId;
    idUpdates.discordChannelId = posted.channelId;
  }
  if (calendarEvent) {
    idUpdates.calendarEventId = calendarEvent.eventId;
  }
  if (Object.keys(idUpdates).length > 0) {
    try {
      await prisma.lead.update({ where: { id: lead.id }, data: idUpdates });
    } catch (error) {
      // If this specific write fails, the Discord message (and/or calendar
      // event) still exists out there with nothing pointing back to this
      // lead — worth its own specific log line rather than folding into the
      // generic failure the caller already catches.
      console.error('[submit] Failed to save discord/calendar ids onto lead:', error);
      await logEvent({
        entityType: 'Lead',
        entityId: lead.id,
        action: 'notify_new_lead.save_ids_failed',
        message: error instanceof Error ? error.message : String(error),
        data: idUpdates,
      }).catch(() => {});
    }
  }
}

/**
 * No newsletter table: store/merge email into Contact with a "newsletter" tag.
 * This keeps your endpoint functional and your db clean.
 */
async function submitNewsletter(data: any) {
  const parsed = z
    .object({
      email: z.string().email(),
      name: z.string().optional(),
      phone: z.string().optional(),
    })
    .passthrough()
    .safeParse(data);

  if (!parsed.success) {
    throw new Error('Newsletter requires a valid email');
  }

  const { email, name, phone } = parsed.data;
  const { firstName, lastName } = splitName(name);
  const contact = await upsertContactLoose({
    email,
    phone,
    firstName,
    lastName,
    gdprConsent: true,
    tags: ['newsletter'],
  });

  await logEvent({
    entityType: 'Contact',
    entityId: contact.id,
    action: 'newsletter.subscribe',
    message: 'Newsletter subscription recorded on Contact',
    data: { email },
  });

  // Send Discord Notification
  await sendDiscordNotification('📧 Uusi uutiskirjeen tilaaja', [
    { name: 'Sähköposti', value: email, inline: true },
    { name: 'Nimi', value: name || '-', inline: true },
  ]);

  return { contactId: contact.id };
}

async function submitBooking(data: any) {
  // Map calculator data to Lead schema
  // NOTE: the calculator form fields are named contactName/contactEmail/contactPhone,
  // not name/email/phone — using the wrong names here silently dropped all contact info.
  const { firstName, lastName } = splitName(data.contactName || data.contactEmail?.split('@')[0]);

  const contact = await upsertContactLoose({
    email: data.contactEmail || null,
    phone: data.contactPhone || null,
    firstName,
    lastName,
    gdprConsent: data.gdpr_consent === true,
    notes: `Varaus muuttolaskurin kautta. Asunnon koko: ${data.apartmentSize}, Pinta-ala: ${data.squareMeters || '?'}, Kerros: ${data.floorFrom} -> ${data.floorTo}`,
  });

  const requestedDate = toDateOrNull(data.date);

  // Laatikkovuokra (lisäpalvelu) näkyy liidin muistiinpanoissa, Discordissa ja kalenteritapahtuman
  // kuvauksessa, jotta toimitus ja nouto osataan sopia. Hinta (data.price) sisältää jo vuokran.
  const boxRentalText =
    data.needsBoxRental === true && data.serviceType === 'moving'
      ? describeBoxRental(
          calculateBoxRental({
            count: Number(data.boxRentalCount),
            days: Number(data.boxRentalDays) || BOX_RENTAL.defaultDays,
            withMove: true,
          }),
        )
      : null;
  const boxRentalLine = boxRentalText ? `📦 ${boxRentalText}` : null;

  // Useampi kohdeosoite (lisäkohteet): osoitteet muistiinpanoihin, Discordiin ja kalenteriin, koska
  // Lead.toAddress sisältää vain ensimmäisen kohteen.
  const extraDestinations =
    data.serviceType === 'moving' && Array.isArray(data.additionalStops)
      ? data.additionalStops
          .filter((stop: unknown): stop is string => typeof stop === 'string' && stop.trim().length > 0)
          .map((stop: string) => stop.trim())
          .slice(0, MAX_EXTRA_DESTINATIONS)
      : [];
  const extraDestinationsLine =
    extraDestinations.length > 0 ? `📍 Lisäkohteet (${extraDestinations.length}): ${extraDestinations.join('; ')}` : null;

  // Alennuskoodi tarkistetaan ja hinta lasketaan aina palvelimella samalla funktiolla kuin
  // laskurissa — selaimen lähettämään hintaan (data.price) ei luoteta. Ilman koodia tulos on
  // sama kuin laskurin näyttämä hinta.
  // Koodin tarkistuksen virhe ei saa kaataa varausta — liidi tallennetaan ilman alennusta ja
  // koodi jätetään muistiinpanoihin käsin tarkistettavaksi.
  let codeLookupFailed = false;
  const discountLookup = data.discountCode
    ? await lookupDiscountCode(data.discountCode).catch((error) => {
        console.error('[submit] Alennuskoodin tarkistus epäonnistui:', error);
        codeLookupFailed = true;
        return null;
      })
    : null;
  const discountRecord = discountLookup?.check.ok ? discountLookup.record : null;
  const priced = recomputeLeadPrice(data, discountRecord?.discountPercent ?? null);
  const partnerDiscount = priced?.discount ?? null;

  const discountLine = discountRecord
    ? partnerDiscount
      ? `🏠 ${discountLabel(discountRecord.partner, discountRecord.discountPercent)} (koodi ${discountRecord.code}): ${partnerDiscount.priceBeforeDiscount} € - ${partnerDiscount.discountAmount} € = ${partnerDiscount.priceAfterDiscount} €`
      : `🏠 ${discountRecord.partner}-koodi ${discountRecord.code} — hintaa ei voitu laskea palvelimella, laske alennus käsin`
    : null;
  // Asiakas yritti koodia joka ei kelvannut — näkyviin, ettei asiakas luule saaneensa alennusta.
  const rejectedCodeLine = codeLookupFailed
    ? `⚠️ Alennuskoodia "${String(data.discountCode).slice(0, 64)}" ei voitu tarkistaa — tarkista ja laske alennus käsin`
    : discountLookup && !discountLookup.check.ok && discountLookup.code
      ? `⚠️ Alennuskoodi "${discountLookup.code.slice(0, 64)}" ei kelvannut: ${discountLookup.check.message}`
      : null;
  // Laitepalvelut (pesukone, TV) muistiinpanoihin ja Discordiin, jotta työkalut osataan ottaa mukaan.
  const appliances = data.serviceType === 'moving' ? applianceLines(data.applianceServices) : [];
  const appliancesLine = appliances.length > 0 ? `🔧 Lisäpalvelut: ${appliances.map(describeApplianceLine).join('; ')}` : null;

  // Tukikohtalisä on jo hinnassa; "hinta tarjouksella" -keikoissa asiakas ei nähnyt hintaa laskurissa.
  const baseTripLine = priced?.baseTripSurcharge ? `🚚 Tukikohtalisä ${priced.baseTripSurcharge} € sisältyy hinta-arvioon` : null;
  const quoteOnlyLine = priced?.quoteOnly
    ? `⚠️ Hinta tarjouksella (${priced.quoteOnly === 'far_from_base' ? 'kaukana tukikohdasta' : 'pitkä muutto'}): asiakas ei nähnyt hintaa, laske ja lähetä tarjous`
    : null;

  const extraNotes = [quoteOnlyLine, discountLine, rejectedCodeLine, boxRentalLine, appliancesLine, baseTripLine, extraDestinationsLine]
    .filter((line): line is string => Boolean(line))
    .join('\n');

  const priceNote = priced
    ? `Hinta-arvio: ${priced.price}€`
    : `Hinta-arvio: ${data.price}€ (selaimen arvio, ei tarkistettu palvelimella)`;

  const lead = await prisma.lead.create({
    data: {
      contact: { connect: { id: contact.id } },
      status: LeadStatus.SCHEDULED,
      source: LeadSource.STEP_FORM,
      formData: JSON.stringify({
        ...data,
        ...(priced && { price: priced.price, priceRangeLow: priced.priceRangeLow, priceRangeHigh: priced.priceRangeHigh }),
        // Aina palvelimen laskemana (undefined pudottaa selaimen lähettämän arvon pois JSONista).
        baseTripSurcharge: priced?.baseTripSurcharge ?? undefined,
        quoteOnly: priced?.quoteOnly ?? undefined,
        discountCode: discountRecord?.code,
      }),
      requestedDate,
      fromAddress: data.addressFrom,
      toAddress: data.addressTo,
      ...teamRelation(suggestTeamId({ fromAddress: data.addressFrom, toAddress: data.addressTo })),
      ...attributionFields(data.attribution),
      notes: `${priceNote}${extraNotes ? `\n${extraNotes}` : ''}`,
      floor: data.floorFrom,
      hasElevator: data.elevatorFrom,
      boxCount: data.boxCount,
      ...(discountRecord && {
        discount: { connect: { id: discountRecord.id } },
        discountCode: discountRecord.code,
        discountPartner: discountRecord.partner,
        discountOffice: discountRecord.office,
        discountAgentName: discountRecord.agentName,
        discountPercent: discountRecord.discountPercent,
        commissionPercent: discountRecord.commissionPercent,
        priceBeforeDiscount: partnerDiscount?.priceBeforeDiscount ?? null,
        discountAmount: partnerDiscount?.discountAmount ?? null,
        priceAfterDiscount: partnerDiscount?.priceAfterDiscount ?? null,
      }),
    },
  });

  await logEvent({
    entityType: 'Lead',
    entityId: lead.id,
    action: 'lead.booking',
    message: 'Booking created via /muuttolaskuri',
    data: { price: priced?.price ?? null, clientPrice: data.price ?? null, discountCode: discountRecord?.code ?? null },
  });

  if (!priced) {
    await logEvent({
      entityType: 'Lead',
      entityId: lead.id,
      action: 'lead.price_recompute_failed',
      message: 'Hinnan uudelleenlaskenta palvelimella epäonnistui — liidille jäi selaimen arvio.',
      data: { clientPrice: data.price ?? null },
    }).catch(() => {});
  } else if (typeof data.price === 'number') {
    // Selain lähettää hinnan ennen kumppanialennusta; yli euron ero kertoo vanhentuneesta
    // laskurikoodista selaimessa tai muokatusta pyynnöstä.
    const serverTotal = partnerDiscount ? partnerDiscount.priceBeforeDiscount : priced.price;
    if (Math.abs(serverTotal - data.price) > 1) {
      await logEvent({
        entityType: 'Lead',
        entityId: lead.id,
        action: 'lead.price_mismatch',
        message: `Selaimen hinta ${data.price}€ poikkeaa palvelimen laskemasta ${serverTotal}€ — tallennettiin palvelimen hinta.`,
        data: { clientPrice: data.price, serverPrice: serverTotal },
      }).catch(() => {});
    }
  }

  // This is the calculator's actual final "book now" step — it always
  // creates a fresh lead (no update/refinement concept here, unlike
  // submitLead), so it always gets the full bot + calendar workflow. This
  // used to call sendDiscordNotification directly instead, which meant the
  // reaction-driven bot and the calendar event never ran for a real
  // booking at all, only for the separate quick-quote lead path.
  // Not awaited — see the matching call in submitLead for why.
  notifyNewLeadSafely(lead, {
    customerName: data.contactName || 'Ei nimeä',
    phone: data.contactPhone ?? null,
    email: data.contactEmail ?? null,
    requestedDateLabel: data.date
      ? `${new Date(data.date).toLocaleDateString('fi-FI', { timeZone: 'UTC' })}${data.preferredTime ? ` klo ${data.preferredTime}` : ''}`
      : null,
    preferredTime: typeof data.preferredTime === 'string' ? data.preferredTime : null,
    sourceLabel: withTrafficSource(LeadSource.STEP_FORM, lead.trafficSource),
    priceLabel: priced
      ? partnerDiscount
        ? `${priced.price}€ (ennen alennusta ${partnerDiscount.priceBeforeDiscount}€)`
        : `${priced.price}€`
      : data.price != null
        ? `${data.price}€ (selaimen arvio)`
        : null,
    discountField: discountRecord
      ? {
          name: `🏠 ${discountRecord.partner}-koodi`,
          value: [
            `${discountRecord.code} · -${discountRecord.discountPercent} %${partnerDiscount ? ` (-${partnerDiscount.discountAmount} €)` : ''}`,
            [discountRecord.office, discountRecord.agentName].filter(Boolean).join(' / '),
          ]
            .filter(Boolean)
            .join('\n'),
        }
      : null,
    apartmentSizeLabel: data.apartmentSize ?? null,
    squareMeters: typeof data.squareMeters === 'number' ? data.squareMeters : null,
    floor: typeof data.floorFrom === 'number' ? data.floorFrom : null,
    hasElevator: typeof data.elevatorFrom === 'boolean' ? data.elevatorFrom : null,
    boxCount: typeof data.boxCount === 'number' ? data.boxCount : null,
    notes: extraNotes || null,
  });

  return { leadId: lead.id };
}

async function submitMessage(data: z.infer<typeof MessageSchema>) {
  const { firstName, lastName } = splitName(data.name);

  const contact = await upsertContactLoose({
    email: data.email ?? undefined,
    phone: data.phone ?? undefined,
    firstName,
    lastName,
    notes: data.message,
    gdprConsent: data.gdpr_consent === true,
    tags: ['inbox-message'],
  });

  await logEvent({
    entityType: 'Contact',
    entityId: contact.id,
    action: 'inbox.message',
    message: 'Yhteydenottolomakkeen viesti vastaanotettu',
    data: {
      name: data.name,
      email: data.email ?? null,
      phone: data.phone ?? null,
      message: data.message,
      source: data.source ?? 'website_contact',
      user_agent: data.user_agent ?? null,
    },
    ip: data.ip ?? null,
  });

  await sendDiscordNotification('📥 Uusi yhteydenottoviesti', [
    { name: 'Nimi', value: data.name, inline: true },
    { name: 'Puhelin', value: data.phone || '-', inline: true },
    { name: 'Sähköposti', value: data.email || '-', inline: true },
    { name: 'Viesti', value: data.message, inline: false },
  ]);

  return { contactId: contact.id };
}

/* ===================== HTTP Handlers ===================== */

// Lähetyksiä samasta IP:stä 15 minuutissa. Väljä, jotta esim. välitystoimisto, jossa usea
// käyttää samaa nettiyhteyttä, ei törmää rajaan — pysäyttää silti botit ja kiusanteon.
const SUBMIT_LIMIT = 10;
const SUBMIT_WINDOW_MINUTES = 15;

export async function POST(request: NextRequest) {
  // IP x-forwarded-for-listan oikeasta päästä (Railwayn lisäämä) — alkupää on väärennettävissä.
  const requestIp = clientIpFromHeaders(request.headers);

  // Paikallinen kehitys (::1, 127.0.0.1) ei rajoitu; tuotannossa Railway antaa aina julkisen IP:n.
  if (requestIp && !isPrivateIp(requestIp)) {
    try {
      await rateLimitAndRecord(requestIp, 'submit', SUBMIT_LIMIT, SUBMIT_WINDOW_MINUTES);
    } catch (error) {
      return NextResponse.json(
        { success: false, message: error instanceof Error ? error.message : 'Liikaa pyyntöjä.' },
        { status: 429 },
      );
    }
  }

  try {
    let body: unknown;
    const contentType = request.headers.get('content-type');

    if (contentType?.includes('multipart/form-data')) {
      const formData = await request.formData();

      const type = formData.get('type') as string;
      const data: Record<string, any> = {};
      const files: File[] = [];

      for (const [key, value] of formData.entries()) {
        if (key === 'type') continue;
        if (value instanceof File) files.push(value);
        else data[key] = value;
      }

      // Upload files if present
      const uploadedFiles: string[] = [];
      for (const file of files) {
        try {
          const result = await uploadFile(file);
          // Expecting { id: string }
          if (result?.id) uploadedFiles.push(result.id);
        } catch (err) {
          console.error('File upload error:', err);
        }
      }
      if (uploadedFiles.length > 0) data.files = uploadedFiles;

      body = { type, data };
    } else {
      body = await request.json();
    }

    // Attach server IP & UA for leads
    const ip = requestIp ?? undefined;
    const ua = request.headers.get('user-agent') || undefined;

    if (
      body &&
      ((body as any).type === 'lead' || (body as any).type === 'booking' || (body as any).type === 'message') &&
      (body as any).data &&
      typeof (body as any).data === 'object'
    ) {
      const d = (body as any).data as Record<string, any>;
      if (ip && !d.ip) d.ip = ip;
      if (ua && !d.user_agent) d.user_agent = ua;
    }

    // Honeypot: real visitors never fill this field (see Honeypot.tsx). Pretend
    // success so the bot doesn't retry, but never touch the database.
    const honeypotValue = (body as any)?.data?.company;
    if (typeof honeypotValue === 'string' && honeypotValue.trim() !== '') {
      return NextResponse.json({ success: true, message: 'OK' });
    }

    const parsed = SubmissionSchema.parse(body);

    if (parsed.type === 'newsletter') {
      // No newsletter table: attach to Contact with "newsletter" tag
      await submitNewsletter(parsed.data);
      return NextResponse.json({ success: true, message: 'Newsletter subscription successful!' });
    }

    if (parsed.type === 'lead') {
      const leadData = LeadSchema.parse(parsed.data);
      const result = await submitLead(leadData);
      return NextResponse.json({
        success: true,
        message: 'Lead submission successful!',
        leadId: result.leadId,
      });
    }

    if (parsed.type === 'booking') {
      const result = await submitBooking(parsed.data);
      return NextResponse.json({
        success: true,
        message: 'Booking submission successful!',
        leadId: result.leadId,
      });
    }

    if (parsed.type === 'message') {
      const messageData = MessageSchema.parse(parsed.data);
      const result = await submitMessage(messageData);
      return NextResponse.json({
        success: true,
        message: 'Message submission successful!',
        contactId: result.contactId,
      });
    }

    return NextResponse.json(
      { success: false, message: 'Invalid submission type' },
      { status: 400 },
    );
  } catch (error) {
    console.error('Submission error:', error);
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { success: false, message: 'Validation error', errors: error },
        { status: 400 },
      );
    }
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    // In production, don't log the full stack trace to avoid PII leak, or use a proper logger
    console.error('Submission error');

    return NextResponse.json(
      { success: false, message: 'Internal server error', error: errorMessage },
      { status: 500 },
    );
  }
}

// GET endpoint for health check
export async function GET() {
  return NextResponse.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    endpoints: {
      newsletter: 'POST /api/submit with type: "newsletter"',
      lead: 'POST /api/submit with type: "lead"',
    },
  });
}
