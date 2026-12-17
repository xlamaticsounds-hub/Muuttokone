// Olemassa olevan liidin päivitys uudesta materiaalista: asiakkaan sähköposti (server/mail-ingest.ts),
// liidille lisätyt kuvakaappaukset tai liitetty teksti (/api/hallinta/liidit/[id]/liitteet) ja muualta
// tulleen keikan tyhjiksi jääneet kentät (keikan luonti, "Täytä tiedot kuvista"). Tiedot päivittyvät samaan
// liidiin, uutta liidiä ei luoda. Mitä kirjoitetaan: lib/lead-update.ts. Jokainen muutos kirjataan lokiin
// vanhoine arvoineen (lead.details_updated_by_ai).

import { google } from '@ai-sdk/google';
import { generateObject } from 'ai';
import { z } from 'zod';
import type { LeadStatus, Prisma } from '@prisma/client';
import { prisma } from '@/server/db';
import { createLog } from '@/server/repo/logs';
import { parseLeadFormData } from '@/server/lead-format';
import { FURNITURE_CATALOG } from '@/features/calculator/pricing';
import { HELSINKI_TZ, toHelsinkiDateInput } from '@/lib/helsinki-time';
import { formatIsoDateFi } from '@/lib/offer';
import { APARTMENT_SIZE_IDS, JOB_SERVICE_TYPE_IDS } from '@/lib/job-details';
import { describeLeadForAi, normalizeLeadUpdate, planLeadUpdate, type LeadPatch, type LeadRecord, type LeadUpdate } from '@/lib/lead-update';
import { leadPreferredTime } from '@/lib/calendar-time';
import { suggestTeamId, teamLabel } from '@/lib/teams';
import type { UploadedImage } from '@/server/external-lead';

const MODEL = 'gemini-flash-latest';
/** Kuinka monta liidin tallennettua kuvaa luetaan "Täytä tiedot kuvista" -napilla (uusimmat). */
export const MAX_STORED_IMAGES_TO_READ = 10;

const CATALOG = FURNITURE_CATALOG.map((f) => ({ id: f.id, label: f.label }));

export const isLeadUpdateAiConfigured = () => Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY);

const n = () => z.number().nullable();
const UpdateSchema = z.object({
  fromAddress: z.string().nullable().describe('Lähtöosoite kokonaisuudessaan, jos uusi materiaali kertoo sen tai korjaa sen. Muuten null.'),
  toAddress: z.string().nullable().describe('Kohdeosoite samoin. Muuten null.'),
  date: z.string().nullable().describe('Muuttopäivä YYYY-MM-DD, jos uusi materiaali mainitsee sen'),
  time: z.string().nullable().describe('Kellonaika tai aikaikkuna, jos mainitaan'),
  customerName: z.string().nullable().describe('Asiakkaan nimi, jos mainitaan'),
  phone: z.string().nullable().describe('Asiakkaan puhelinnumero, jos mainitaan'),
  serviceType: z.enum(JOB_SERVICE_TYPE_IDS).nullable().describe('moving, yritysmuutto, transport, tyoapu tai recycling'),
  apartmentSize: z.enum(APARTMENT_SIZE_IDS).nullable().describe('1h = yksiö, 2h = kaksio, 3h = kolmio, 4h+ = isompi tai omakotitalo, office = toimisto'),
  squareMeters: n().describe('Lähtöasunnon pinta-ala m²'),
  volumeM3: n().describe('Tavaramäärä m³, vain jos mainitaan'),
  crewSize: n().describe('Muuttajien määrä, vain jos sovitaan'),
  floorFrom: n().describe('Lähtöosoitteen kerros, 0 = katutaso'),
  elevatorFrom: z.boolean().nullable().describe('Onko lähtöosoitteessa hissi'),
  floorTo: n().describe('Kohdeosoitteen kerros, 0 = katutaso'),
  elevatorTo: z.boolean().nullable().describe('Onko kohdeosoitteessa hissi'),
  disassembly: z.boolean().describe('true jos asiakas haluaa huonekalujen purun ja kasauksen'),
  packing: z.boolean().describe('true jos asiakas haluaa, että me pakkaamme'),
  cleaning: z.boolean().describe('true jos asiakas haluaa muuttosiivouksen'),
  items: z
    .array(z.object({ label: z.string(), qty: z.number() }))
    .describe(
      'Tavarat, jotka ovat uusia tai joiden määrä muuttuu: qty = uusi kokonaismäärä. Käytä liidillä jo olevalle tavaralle täsmälleen sen nykyistä nimeä. Huonekalut, kodinkoneet ja isot tai erikoiset tavarat, ei pientavaraa.',
    ),
  removedItems: z.array(z.string()).describe('Liidin nykyiset tavarat (täsmälleen nykyisellä nimellä), joita asiakas sanoo, ettei niitä viedä'),
  additionalStops: z.array(z.string()).describe('Uudet muut nouto- tai vientiosoitteet, esim. varasto'),
  otherDetails: z
    .array(z.string())
    .describe('Uudet keikkaan vaikuttavat tiedot lyhyinä riveinä: kantomatka, pysäköinti, ovikoodi, laatikot, raskaat esineet, aikataulurajoitteet. Ei hintoja, ei jo liidillä olevia.'),
  customerMessage: z.string().nullable().describe('Asiakkaan oma vapaa viesti sellaisenaan, jos materiaali on asiakkaan tarjouspyyntö (esim. Muuttomaailman Lisätiedot)'),
  summary: z.string().describe('Yhden lauseen suomenkielinen tiivistelmä siitä, mitä uutta materiaali kertoo keikasta. Tyhjä merkkijono, jos ei mitään.'),
});

const SYSTEM_PROMPT =
  'Olet Muuttokone.fi-muuttofirman avustaja. Saat olemassa olevan keikan (liidin) nykyiset tiedot ja uutta materiaalia samasta ' +
  'keikasta: asiakkaan sähköpostin, kuvakaappauksia keskustelusta (WhatsApp, tekstiviesti, Muuttomaailma) tai muistiinpanon. ' +
  'Palauta vain se, mitä uusi materiaali kertoo keikasta: uudet tai korjatut osoitteet, kerrokset, hissit, asunnon koko, tavarat ' +
  'ja muut keikan tiedot. Säännöt: Älä keksi mitään. Jos materiaali ei mainitse tietoa, palauta null, false tai tyhjä lista. ' +
  'Älä palauta tietoa, joka on jo liidillä samana. Tavaroissa qty on uusi kokonaismäärä, ja liidillä jo olevaan tavaraan viitataan ' +
  'sen nykyisellä nimellä. Jos materiaalissa on Muuttokoneen omia viestejä tai lainattu aiempi viesti, poimi tiedot vain siitä, mitä ' +
  'asiakas uutena kertoo tai mitä sovitaan. Tulkitse suhteelliset päivät annetun päivämäärän mukaan.';

export type LeadMaterial = { text?: string | null; images?: UploadedImage[]; kind?: 'email_thread' };

export type LeadUpdateResult =
  | {
      ok: true;
      changes: string[];
      warnings: string[];
      summary: string | null;
      /** Mitä muutos päivitti liidin ulkopuolella: kalenteri, tiimi, laatikkovuokra. */
      followUps: string[];
    }
  | { ok: false; message: string };

async function extractLeadUpdate(current: string, material: LeadMaterial, now: Date): Promise<LeadUpdate> {
  const todayIso = toHelsinkiDateInput(now);
  const weekday = new Intl.DateTimeFormat('fi-FI', { timeZone: HELSINKI_TZ, weekday: 'long' }).format(now);
  const images = material.images ?? [];
  const intro =
    `Tänään on ${weekday} ${formatIsoDateFi(todayIso)} (${todayIso}).\n\n` +
    `LIIDIN NYKYISET TIEDOT:\n${current}\n\n` +
    `UUSI MATERIAALI${material.kind === 'email_thread' ? ' (sähköpostiketju vanhimmasta uusimpaan: jos sama tieto muuttuu ketjussa, vain uusin pätee)' : ''}:\n${material.text?.trim() || '(ei tekstiä)'}\n` +
    (images.length > 0 ? `\nKuvakaappaukset (${images.length}) ovat liitteenä.` : '');
  const { object } = await generateObject({
    model: google(MODEL),
    schema: UpdateSchema,
    system: SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content: [{ type: 'text', text: intro }, ...images.map((img) => ({ type: 'image' as const, image: img.data, mediaType: img.mimeType }))],
      },
    ],
  });
  return normalizeLeadUpdate(object, todayIso);
}

/**
 * Lukee materiaalin ja päivittää liidin. fillOnly: vain tyhjät kentät täytetään (keikan luonti ja vanhan
 * keikan "Täytä tiedot kuvista"). Ei heitä: virhe palautetaan viestinä.
 */
export async function updateLeadFromMaterial(
  leadId: string,
  material: LeadMaterial,
  options: { fillOnly?: boolean; actor: string | null; origin: 'images' | 'email' | 'email_summary' | 'text' | 'stored_images' | 'creation'; now?: Date },
): Promise<LeadUpdateResult> {
  if (!isLeadUpdateAiConfigured()) return { ok: false, message: 'Tekoäly ei ole käytössä (GOOGLE_GENERATIVE_AI_API_KEY puuttuu).' };
  const hasText = Boolean(material.text?.trim());
  const hasImages = (material.images?.length ?? 0) > 0;
  if (!hasText && !hasImages) return { ok: true, changes: [], warnings: [], summary: null, followUps: [] };

  try {
    const row = await prisma.lead.findUnique({ where: { id: leadId }, include: { contact: true } });
    if (!row) return { ok: false, message: 'Liidiä ei löytynyt.' };
    const record: LeadRecord = {
      fromAddress: row.fromAddress,
      toAddress: row.toAddress,
      requestedDate: row.requestedDate,
      squareMeters: row.squareMeters,
      volumeM3: row.volumeM3,
      floor: row.floor,
      hasElevator: row.hasElevator,
      formData: parseLeadFormData(row.formData),
      contact: { firstName: row.contact.firstName, lastName: row.contact.lastName, phone: row.contact.phone, email: row.contact.email },
    };

    const update = await extractLeadUpdate(describeLeadForAi(record, CATALOG), material, options.now ?? new Date());
    const patch = planLeadUpdate(record, update, { fillOnly: Boolean(options.fillOnly), catalog: CATALOG });

    let followUps: string[] = [];
    if (patch.changes.length > 0) {
      await prisma.lead.update({
        where: { id: leadId },
        data: { ...patch.lead, ...(patch.formData ? { formData: patch.formData as Prisma.InputJsonObject } : {}) },
      });
      if (Object.keys(patch.contact).length > 0) await prisma.contact.update({ where: { id: row.contactId }, data: patch.contact });
      followUps = await syncAfterLeadUpdate(row, record, patch, options.actor);
    }
    if (patch.changes.length > 0 || patch.warnings.length > 0) {
      await createLog({
        entityType: 'Lead',
        entityId: leadId,
        action: 'lead.details_updated_by_ai',
        message: `Tiedot päivitetty (${ORIGIN_LABEL[options.origin]}): ${patch.changes.join(' | ') || 'ei muutoksia'}${patch.warnings.length ? ` | Tarkista: ${patch.warnings.join(' ')}` : ''}`,
        data: {
          origin: options.origin,
          changes: patch.changes,
          warnings: patch.warnings,
          summary: update.summary,
          // Vanhat arvot talteen, jotta väärä päivitys voidaan korjata käsin
          before: { fromAddress: row.fromAddress, toAddress: row.toAddress, squareMeters: row.squareMeters, volumeM3: row.volumeM3, floor: row.floor, hasElevator: row.hasElevator, formData: row.formData },
        } as Record<string, unknown>,
        actorId: options.actor,
      }).catch(() => {});
    }
    return { ok: true, changes: patch.changes, warnings: patch.warnings, summary: update.summary, followUps };
  } catch (error) {
    console.error('[lead-update] päivitys epäonnistui', error);
    return { ok: false, message: 'Tekoäly ei saanut luettua tietoja. Yritä uudelleen.' };
  }
}

// Tilat, joille puuttuva kalenterimerkintä luodaan (sama kuin resyncLeadCalendarEvent).
const CALENDAR_STATUSES: LeadStatus[] = ['SCHEDULED', 'WON'];

/**
 * Sama jälkikäsittely kuin hallinnan käsin muokkauksessa (updateLeadDetails): aiemmin tekoälyn päivitys
 * muutti vain liidin, ja kalenterimerkintä, tiimi ja laatikkovuokra jäivät vanhoihin tietoihin. Ei heitä.
 */
async function syncAfterLeadUpdate(
  row: { id: string; teamId: string | null; status: LeadStatus; calendarEventId: string | null; fromAddress: string | null; toAddress: string | null },
  before: LeadRecord,
  patch: LeadPatch,
  actor: string | null,
): Promise<string[]> {
  const followUps: string[] = [];
  const leadId = row.id;
  const addressChanged = patch.lead.fromAddress !== undefined || patch.lead.toAddress !== undefined;
  const dateChanged = patch.lead.requestedDate !== undefined;
  const timeChanged = patch.formData !== null && leadPreferredTime(patch.formData) !== leadPreferredTime(before.formData);
  const nameChanged = patch.contact.firstName !== undefined;

  try {
    // Jakamaton keikka saa tiimin, kun osoite selviää (valittua tiimiä ei vaihdeta)
    if (!row.teamId && addressChanged) {
      const teamId = suggestTeamId({ fromAddress: patch.lead.fromAddress ?? row.fromAddress, toAddress: patch.lead.toAddress ?? row.toAddress });
      if (teamId) {
        await prisma.lead.update({ where: { id: leadId }, data: { teamId } });
        await createLog({
          entityType: 'Lead',
          entityId: leadId,
          action: 'lead.team_changed',
          message: `Tiimi: ${teamLabel(null)} -> ${teamLabel(teamId)} (automaattinen, osoitteen mukaan)`,
          data: { from: null, to: teamId, auto: true },
          actorId: actor,
        }).catch(() => {});
        followUps.push(`Tiimi: ${teamLabel(teamId)}`);
      }
    }

    // Kalenterimerkintä seuraa osoitetta, päivää, kellonaikaa ja nimeä (myös siirto tiimin kalenteriin)
    if ((addressChanged || dateChanged || timeChanged || nameChanged) && (row.calendarEventId || (dateChanged && CALENDAR_STATUSES.includes(row.status)))) {
      const { resyncLeadCalendarEvent } = await import('@/server/google-calendar');
      const result = await resyncLeadCalendarEvent(leadId);
      followUps.push(result.ok ? result.message : `Kalenteria ei päivitetty: ${result.message}`);
    }

    // Laatikkovuokran arvioidut päivät seuraavat muuttopäivää
    if (dateChanged) {
      const { refreshBoxRentalFromLead } = await import('@/server/box-rentals');
      await refreshBoxRentalFromLead(leadId);
    }
  } catch (error) {
    console.error('[lead-update] jälkikäsittely epäonnistui', leadId, error);
    followUps.push('Kalenterin tai tiimin päivitys epäonnistui: päivitä kalenteri liidin sivulta.');
  }
  return followUps;
}

const ORIGIN_LABEL: Record<string, string> = {
  images: 'lisätyistä kuvista',
  email: 'asiakkaan sähköpostista',
  email_summary: 'sähköpostiketjusta (yhteenveto)',
  text: 'liitetystä tekstistä',
  stored_images: 'liidin kuvista',
  creation: 'keskustelusta keikan luonnissa',
};

/** Liidin tallennetut kuvat (uusimmat) tekoälylle: "Täytä tiedot kuvista". */
export async function storedLeadImages(leadId: string): Promise<UploadedImage[]> {
  const rows = await prisma.leadAttachment.findMany({
    where: { leadId },
    orderBy: { createdAt: 'desc' },
    take: MAX_STORED_IMAGES_TO_READ,
    select: { name: true, mimeType: true, data: true },
  });
  return rows
    .reverse()
    .map((r) => ({ name: r.name, mimeType: r.mimeType as UploadedImage['mimeType'], data: new Uint8Array(r.data) as Uint8Array<ArrayBuffer> }));
}
