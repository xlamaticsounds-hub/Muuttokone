// Olemassa olevan liidin päivitys uudesta materiaalista (asiakkaan sähköposti, liidille lisätyt kuvakaappaukset):
// tekoäly poimii vain sen, mitä uusi materiaali kertoo (server/lead-update.ts), ja tämä moduuli päättää, mitä
// liidille kirjoitetaan. Tiedot päivittyvät samaan liidiin, uutta liidiä ei luoda.
//
// Säännöt:
//  - Osoitteet, asunnon tiedot, kerrokset, hissit ja muuttajamäärä päivitetään uuteen arvoon (asiakas tarkensi).
//  - Tavarat: uudet lisätään, määrät päivitetään, asiakkaan pois jättämät poistetaan.
//  - Lisäpalvelut (purku, pakkaus, siivous) vain lisätään, muut tiedot ja lisäosoitteet lisätään listan perään.
//  - Päivä, kellonaika, puhelin ja nimi täytetään vain tyhjiin: muutos näytetään varoituksena, koska päivän
//    vaihto koskee kalenteria ja partiota, ja sen tekee ihminen.
//  - fillOnly (keikan luonti, vanhan keikan "täytä kuvista"): vain tyhjät kentät täytetään, mitään ei korvata.

import { addDaysIso, isIsoDate } from '@/lib/offer';
import { APARTMENT_SIZES, JOB_SERVICE_TYPES, normalizeJobDetails, type JobDetails } from '@/lib/job-details';

export type LeadUpdate = Omit<JobDetails, 'disassembly' | 'packing' | 'cleaning'> & {
  fromAddress: string | null;
  toAddress: string | null;
  date: string | null; // YYYY-MM-DD
  time: string | null;
  customerName: string | null;
  phone: string | null;
  disassembly: boolean; // true = asiakas haluaa (false ei poista)
  packing: boolean;
  cleaning: boolean;
  removedItems: string[]; // liidin nykyisten tavaroiden nimet, joita ei enää viedä
  summary: string | null;
};

export type LeadRecord = {
  fromAddress: string | null;
  toAddress: string | null;
  requestedDate: Date | null;
  squareMeters: number | null;
  volumeM3: number | null;
  floor: number | null;
  hasElevator: boolean | null;
  formData: Record<string, unknown>;
  contact: { firstName: string | null; lastName: string | null; phone: string | null; email: string | null };
};

/** Laskurin huonekaluluettelo (id -> nimi), jotta laskurin liidin tavaramääriä voi muuttaa. */
export type FurnitureCatalog = ReadonlyArray<{ id: string; label: string }>;

export type LeadPatch = {
  lead: Partial<Pick<LeadRecord, 'fromAddress' | 'toAddress' | 'requestedDate' | 'squareMeters' | 'volumeM3' | 'floor' | 'hasElevator'>>;
  formData: Record<string, unknown> | null; // null = ei muutoksia
  contact: { phone?: string; firstName?: string; lastName?: string | null };
  changes: string[];
  warnings: string[];
};

// ---------- Tekoälyn vastauksen siivous ----------

const cleanText = (value: unknown, max: number): string | null => {
  const s = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return s ? s.slice(0, max) : null;
};

export function normalizeLeadUpdate(raw: unknown, todayIso: string): LeadUpdate {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const details = normalizeJobDetails(r);
  const date = typeof r.date === 'string' && isIsoDate(r.date) && r.date >= addDaysIso(todayIso, -60) && r.date <= addDaysIso(todayIso, 400) ? r.date : null;
  const removed = Array.isArray(r.removedItems)
    ? r.removedItems.map((v) => cleanText(v, 80)).filter((v): v is string => Boolean(v)).slice(0, 30)
    : [];
  return {
    ...details,
    fromAddress: cleanText(r.fromAddress, 200),
    toAddress: cleanText(r.toAddress, 200),
    date,
    time: cleanText(r.time, 80),
    customerName: cleanText(r.customerName, 120),
    phone: cleanText(r.phone, 40),
    removedItems: removed,
    summary: cleanText(r.summary, 600),
  };
}

// ---------- Liidin nykytila ----------

const fold = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const sameText = (a: string | null | undefined, b: string | null | undefined) => fold(a ?? '') === fold(b ?? '');
/** Tavaran nimi vertailuun: "Sohva (ei katalogissa)" = "sohva". */
export const itemKey = (label: string) =>
  fold(label.replace(/\(ei katalogissa\)/i, ''))
    .replace(/[^a-z0-9åäö ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

type InventoryLine = { label: string; qty: number; kind: 'furniture' | 'custom' | 'job'; ref: string | number };

const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const boolOrNull = (v: unknown) => (typeof v === 'boolean' ? v : null);
const strOrNull = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Liidin kaikki tavarat: laskurin huonekalut, laskurin omat tavarat ja muualta kirjatun keikan tavarat. */
export function currentInventory(fd: Record<string, unknown>, catalog: FurnitureCatalog): InventoryLine[] {
  const lines: InventoryLine[] = [];
  for (const [id, qty] of Object.entries(asRecord(fd.furnitureItems))) {
    const n = Number(qty);
    if (n > 0) lines.push({ label: catalog.find((c) => c.id === id)?.label ?? id, qty: n, kind: 'furniture', ref: id });
  }
  asArray(fd.customItems).forEach((item, i) => {
    const it = asRecord(item);
    const n = Number(it.qty);
    if (typeof it.label === 'string' && it.label.trim() && n > 0) lines.push({ label: it.label.trim(), qty: n, kind: 'custom', ref: i });
  });
  asArray(fd.jobItems).forEach((item, i) => {
    const it = asRecord(item);
    const n = Number(it.qty);
    if (typeof it.label === 'string' && it.label.trim() && n > 0) lines.push({ label: it.label.trim(), qty: n, kind: 'job', ref: i });
  });
  return lines;
}

const payloadOf = (fd: Record<string, unknown>) => asRecord(fd.payload);
const currentTime = (fd: Record<string, unknown>) => strOrNull(fd.preferredTime) ?? strOrNull(payloadOf(fd).preferred_time);
const currentMessage = (fd: Record<string, unknown>) => strOrNull(fd.customerMessage) ?? strOrNull(payloadOf(fd).message);
const hasService = (fd: Record<string, unknown>, label: string) => asArray(fd.services).some((s) => typeof s === 'string' && sameText(s, label));
const dateIso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const yesNo = (b: boolean | null) => (b === null ? 'ei tiedossa' : b ? 'kyllä' : 'ei');
const show = (v: unknown) => (v === null || v === undefined || v === '' ? 'ei tiedossa' : String(v));

/** Liidin nykyiset tiedot tekoälylle, jotta se palauttaa vain uudet tai muuttuneet tiedot. */
export function describeLeadForAi(lead: LeadRecord, catalog: FurnitureCatalog): string {
  const fd = lead.formData;
  const items = currentInventory(fd, catalog);
  const name = [lead.contact.firstName, lead.contact.lastName].filter(Boolean).join(' ');
  return [
    `Asiakas: ${show(name)}, puhelin ${show(lead.contact.phone)}, sähköposti ${show(lead.contact.email)}`,
    `Lähtöosoite: ${show(lead.fromAddress)}`,
    `Kohdeosoite: ${show(lead.toAddress)}`,
    `Päivä: ${show(dateIso(lead.requestedDate))}, kellonaika: ${show(currentTime(fd))}`,
    `Palvelu: ${show(fd.serviceType)}, asunnon koko: ${show(fd.apartmentSize)}, pinta-ala: ${show(lead.squareMeters)} m², tavaramäärä: ${show(lead.volumeM3)} m³, muuttajia: ${show(fd.crewSize)}`,
    `Lähtö: kerros ${show(numOrNull(fd.floorFrom) ?? lead.floor)}, hissi ${yesNo(boolOrNull(fd.elevatorFrom) ?? lead.hasElevator)}`,
    `Kohde: kerros ${show(numOrNull(fd.floorTo))}, hissi ${yesNo(boolOrNull(fd.elevatorTo))}`,
    `Lisäpalvelut: purku ${hasService(fd, 'Purkupalvelu') ? 'kyllä' : 'ei'}, pakkaus ${fd.needsPacking === true ? 'kyllä' : 'ei'}, siivous ${fd.needsCleaning === true ? 'kyllä' : 'ei'}`,
    `Tavarat: ${items.length ? items.map((i) => `${i.label} × ${i.qty}`).join('; ') : 'ei tavaralistaa'}`,
    `Lisäosoitteet: ${asArray(fd.additionalStops).filter((s) => typeof s === 'string').join('; ') || 'ei'}`,
    `Muut tiedot: ${asArray(fd.jobNotes).filter((s) => typeof s === 'string').join('; ') || 'ei'}`,
  ].join('\n');
}

// ---------- Päivityssuunnitelma ----------

const SERVICE_LABEL: Record<string, string> = Object.fromEntries(JOB_SERVICE_TYPES.map((s) => [s.id, s.label]));
const SIZE_LABEL: Record<string, string> = Object.fromEntries(APARTMENT_SIZES.map((s) => [s.id, s.label]));

export function planLeadUpdate(lead: LeadRecord, update: LeadUpdate, opts: { fillOnly: boolean; catalog: FurnitureCatalog }): LeadPatch {
  const { fillOnly, catalog } = opts;
  const fd: Record<string, unknown> = structuredClone(lead.formData ?? {});
  const patch: LeadPatch = { lead: {}, formData: null, contact: {}, changes: [], warnings: [] };
  let fdChanged = false;
  const setFd = (key: string, value: unknown) => {
    fd[key] = value;
    fdChanged = true;
  };

  /** Arvon kirjoitus: tyhjään aina, olemassa olevan päälle vain päivitystilassa ja jos arvo muuttuu. */
  const decide = <T>(label: string, current: T | null, next: T | null, format: (v: T) => string = (v) => String(v)): boolean => {
    if (next === null || next === undefined) return false;
    if (current !== null && current !== undefined) {
      if (typeof current === 'string' && typeof next === 'string' ? sameText(current, next) : current === next) return false;
      if (fillOnly) return false;
      patch.changes.push(`${label}: ${format(current)} → ${format(next)}`);
      return true;
    }
    patch.changes.push(`${label}: ${format(next)}`);
    return true;
  };

  // Osoitteet
  if (decide('Lähtöosoite', lead.fromAddress, update.fromAddress)) patch.lead.fromAddress = update.fromAddress!;
  if (decide('Kohdeosoite', lead.toAddress, update.toAddress)) patch.lead.toAddress = update.toAddress!;

  // Päivä ja aika: vain tyhjään, muutos varoituksena
  const currentDate = dateIso(lead.requestedDate);
  if (update.date) {
    if (!currentDate) {
      patch.lead.requestedDate = new Date(`${update.date}T00:00:00Z`);
      patch.changes.push(`Päivä: ${update.date}`);
    } else if (update.date !== currentDate && !fillOnly) {
      patch.warnings.push(`Uudessa viestissä päivä ${update.date}, liidillä ${currentDate}. Päivää ei vaihdettu automaattisesti: vaihda se liidille, jos muutto siirtyy.`);
    }
  }
  const time = currentTime(fd);
  if (update.time) {
    if (!time) {
      setFd('preferredTime', update.time);
      patch.changes.push(`Kellonaika: ${update.time}`);
    } else if (!sameText(time, update.time) && !fillOnly) {
      patch.warnings.push(`Uudessa viestissä kellonaika "${update.time}", liidillä "${time}". Aikaa ei vaihdettu automaattisesti.`);
    }
  }

  // Yhteystiedot: vain tyhjään
  if (update.phone) {
    if (!lead.contact.phone) {
      patch.contact.phone = update.phone;
      patch.changes.push(`Puhelin: ${update.phone}`);
    } else if (update.phone.replace(/\D/g, '').slice(-9) !== lead.contact.phone.replace(/\D/g, '').slice(-9) && !fillOnly) {
      patch.warnings.push(`Uudessa viestissä puhelinnumero ${update.phone}, liidillä ${lead.contact.phone}. Numeroa ei vaihdettu.`);
    }
  }
  if (update.customerName && !lead.contact.firstName && !lead.contact.lastName) {
    const [first, ...rest] = update.customerName.split(' ');
    patch.contact.firstName = first;
    patch.contact.lastName = rest.join(' ') || null;
    patch.changes.push(`Nimi: ${update.customerName}`);
  }

  // Keikan tiedot
  const currentService = strOrNull(fd.serviceType) ?? strOrNull(payloadOf(fd).service_type);
  if (update.serviceType && !currentService) {
    setFd('serviceType', update.serviceType);
    patch.changes.push(`Palvelu: ${SERVICE_LABEL[update.serviceType] ?? update.serviceType}`);
  }
  if (decide('Asunnon koko', strOrNull(fd.apartmentSize), update.apartmentSize, (v) => SIZE_LABEL[v] ?? v)) setFd('apartmentSize', update.apartmentSize);
  if (decide('Pinta-ala', lead.squareMeters, update.squareMeters, (v) => `${v} m²`)) patch.lead.squareMeters = update.squareMeters;
  if (decide('Tavaramäärä', lead.volumeM3, update.volumeM3, (v) => `${v} m³`)) patch.lead.volumeM3 = update.volumeM3;
  if (decide('Muuttajia', numOrNull(fd.crewSize), update.crewSize)) setFd('crewSize', update.crewSize);
  if (decide('Kerros (lähtö)', numOrNull(fd.floorFrom) ?? lead.floor, update.floorFrom)) {
    setFd('floorFrom', update.floorFrom);
    patch.lead.floor = update.floorFrom;
  }
  if (decide('Hissi (lähtö)', boolOrNull(fd.elevatorFrom) ?? lead.hasElevator, update.elevatorFrom, (v) => yesNo(v))) {
    setFd('elevatorFrom', update.elevatorFrom);
    patch.lead.hasElevator = update.elevatorFrom;
  }
  if (decide('Kerros (kohde)', numOrNull(fd.floorTo), update.floorTo)) setFd('floorTo', update.floorTo);
  if (decide('Hissi (kohde)', boolOrNull(fd.elevatorTo), update.elevatorTo, (v) => yesNo(v))) setFd('elevatorTo', update.elevatorTo);

  // Lisäpalvelut vain lisätään
  if (update.disassembly && !hasService(fd, 'Purkupalvelu')) {
    setFd('services', [...asArray(fd.services), 'Purkupalvelu']);
    patch.changes.push('Lisäpalvelu: purku ja kasaus');
  }
  if (update.packing && fd.needsPacking !== true) {
    setFd('needsPacking', true);
    patch.changes.push('Lisäpalvelu: pakkaus');
  }
  if (update.cleaning && fd.needsCleaning !== true) {
    setFd('needsCleaning', true);
    patch.changes.push('Lisäpalvelu: muuttosiivous');
  }

  // Tavarat
  const inventory = currentInventory(lead.formData ?? {}, catalog);
  const itemChanges: string[] = [];
  const furniture = { ...asRecord(fd.furnitureItems) };
  const custom = asArray(fd.customItems).map((i) => ({ ...asRecord(i) }));
  const job = asArray(fd.jobItems).map((i) => ({ ...asRecord(i) }));
  let furnitureChanged = false;
  let customChanged = false;
  let jobChanged = false;
  const setQty = (line: InventoryLine, qty: number) => {
    if (line.kind === 'furniture') {
      if (qty > 0) furniture[line.ref as string] = qty;
      else delete furniture[line.ref as string];
      furnitureChanged = true;
    } else if (line.kind === 'custom') {
      custom[line.ref as number].qty = qty;
      customChanged = true;
    } else {
      job[line.ref as number].qty = qty;
      jobChanged = true;
    }
  };
  const seen = new Set<string>();
  for (const item of update.items) {
    const key = itemKey(item.label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const existing = inventory.find((l) => itemKey(l.label) === key);
    if (!existing) {
      const label = item.label.charAt(0).toUpperCase() + item.label.slice(1);
      job.push({ label, qty: item.qty });
      jobChanged = true;
      itemChanges.push(`+ ${label} × ${item.qty}`);
    } else if (existing.qty !== item.qty && !fillOnly) {
      setQty(existing, item.qty);
      itemChanges.push(`${existing.label} ${existing.qty} → ${item.qty}`);
    }
  }
  if (!fillOnly) {
    for (const label of update.removedItems) {
      const existing = inventory.find((l) => itemKey(l.label) === itemKey(label));
      if (!existing || seen.has(itemKey(label))) continue;
      setQty(existing, 0);
      itemChanges.push(`− ${existing.label}`);
    }
  }
  if (furnitureChanged) setFd('furnitureItems', furniture);
  if (customChanged) setFd('customItems', custom.filter((i) => Number(i.qty) > 0));
  if (jobChanged) setFd('jobItems', job.filter((i) => Number(i.qty) > 0));
  if (itemChanges.length) patch.changes.push(`Tavarat: ${itemChanges.join(', ')}`);

  // Listat: uudet rivit perään
  const appendUnique = (key: string, label: string, values: string[]) => {
    const current = asArray(fd[key]).filter((v): v is string => typeof v === 'string');
    const added = values.filter((v) => !current.some((c) => sameText(c, v)));
    if (!added.length) return;
    setFd(key, [...current, ...added]);
    patch.changes.push(`${label}: ${added.join('; ')}`);
  };
  appendUnique('additionalStops', 'Lisäosoite', update.additionalStops);
  appendUnique('jobNotes', 'Muut tiedot', update.otherDetails);

  if (update.customerMessage && !currentMessage(fd)) {
    setFd('customerMessage', update.customerMessage);
    patch.changes.push('Asiakkaan viesti lisätty');
  }

  if (fdChanged) patch.formData = fd;
  return patch;
}

// ---------- Sähköposti ----------

/**
 * Vastausviestistä vain uusi osa: lainattu aiempi viesti (esim. meidän tarjous kaikkine tietoineen) saisi
 * tekoälyn "päivittämään" liidin vanhoilla tiedoilla.
 */
export function stripQuotedReply(text: string): string {
  const lines = text.split(/\r?\n/);
  const cut = lines.findIndex(
    (line) =>
      /^\s*>/.test(line) ||
      /^\s*-{2,}\s*(original message|alkuperäinen viesti|forwarded message|välitetty viesti)/i.test(line) ||
      // "On Wed, 3 Dec 2026 ... wrote:", "ke 3.12.2026 klo 10.00 Muuttokone <...> kirjoitti:"
      (/(wrote|kirjoitti|schrieb|skrev|a écrit)\s*:\s*$/i.test(line) && /@|\d/.test(line) && line.length <= 300) ||
      /^\s*(lähettäjä|from)\s*:\s*.+@/i.test(line),
  );
  return (cut === -1 ? lines : lines.slice(0, cut)).join('\n').trim();
}

