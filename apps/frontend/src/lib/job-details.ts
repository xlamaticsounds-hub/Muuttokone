// Muualta tulleen keikan (Muuttomaailma, WhatsApp, puhelu) tiedot: tekoäly poimii ne kuvakaappauksista,
// ihminen tarkistaa lomakkeella ja ne tallennetaan liidille samoihin kenttiin kuin muuttolaskurin liideillä
// (formData + Lead-sarakkeet), jotta liidin sivu ja partiosivu näyttävät ne. Laskurin osoitekenttiä
// (addressFrom/addressTo) ei kirjoiteta, joten laskurin hinta-arviota ei lasketa näille keikoille, eikä
// laatikkovuokraa (needsBoxRental) luoda automaattisesti: laatikkotoive kirjataan muihin tietoihin.

export const JOB_SERVICE_TYPES = [
  { id: 'moving', label: 'Muutto' },
  { id: 'yritysmuutto', label: 'Yritysmuutto' },
  { id: 'transport', label: 'Kuljetus' },
  { id: 'tyoapu', label: 'Työapu' },
  { id: 'recycling', label: 'Kierrätys' },
] as const;
export type JobServiceType = (typeof JOB_SERVICE_TYPES)[number]['id'];
export const JOB_SERVICE_TYPE_IDS = JOB_SERVICE_TYPES.map((s) => s.id) as [JobServiceType, ...JobServiceType[]];

export const APARTMENT_SIZES = [
  { id: '1h', label: 'Yksiö' },
  { id: '2h', label: 'Kaksio' },
  { id: '3h', label: 'Kolmio' },
  { id: '4h+', label: '4h+ / iso' },
  { id: 'office', label: 'Toimisto' },
] as const;
export type ApartmentSize = (typeof APARTMENT_SIZES)[number]['id'];
export const APARTMENT_SIZE_IDS = APARTMENT_SIZES.map((s) => s.id) as [ApartmentSize, ...ApartmentSize[]];

export type JobItem = { label: string; qty: number };

export type JobDetails = {
  serviceType: JobServiceType | null;
  apartmentSize: ApartmentSize | null;
  squareMeters: number | null;
  volumeM3: number | null;
  crewSize: number | null;
  floorFrom: number | null; // 0 = katutaso
  elevatorFrom: boolean | null;
  floorTo: number | null;
  elevatorTo: boolean | null;
  disassembly: boolean; // huonekalujen purku ja kasaus
  packing: boolean;
  cleaning: boolean;
  items: JobItem[];
  additionalStops: string[];
  otherDetails: string[]; // kantomatka, pysäköinti, laatikot, varastointi, raskaat esineet...
  customerMessage: string | null;
};

export const EMPTY_JOB_DETAILS: JobDetails = {
  serviceType: null,
  apartmentSize: null,
  squareMeters: null,
  volumeM3: null,
  crewSize: null,
  floorFrom: null,
  elevatorFrom: null,
  floorTo: null,
  elevatorTo: null,
  disassembly: false,
  packing: false,
  cleaning: false,
  items: [],
  additionalStops: [],
  otherDetails: [],
  customerMessage: null,
};

export const MAX_JOB_ITEMS = 60;
const MAX_LIST = 12;

const text = (value: unknown, max: number): string | null => {
  const s = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return s ? s.slice(0, max) : null;
};

const num = (value: unknown, min: number, max: number): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(',', '.').trim()) : NaN;
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

const bool = (value: unknown): boolean | null => (value === true || value === 'true' ? true : value === false || value === 'false' ? false : null);

const textList = (value: unknown, max: number): string[] =>
  Array.isArray(value) ? value.map((v) => text(v, max)).filter((v): v is string => Boolean(v)).slice(0, MAX_LIST) : [];

/** Tekoälyn tai lomakkeen arvot tallennettaviksi. Tuntemattomat ja epäilyttävät arvot jätetään tyhjiksi. */
export function normalizeJobDetails(raw: unknown): JobDetails {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const floor = (v: unknown) => {
    const n = num(v, -3, 40);
    return n === null ? null : Math.round(n);
  };
  const crew = num(r.crewSize, 1, 10);
  const items: JobItem[] = Array.isArray(r.items)
    ? r.items
        .map((item) => {
          const i = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
          const label = text(i.label, 80);
          const qty = num(i.qty ?? 1, 1, 999);
          return label ? { label, qty: qty === null ? 1 : Math.round(qty) } : null;
        })
        .filter((i): i is JobItem => i !== null)
        .slice(0, MAX_JOB_ITEMS)
    : [];
  const message = typeof r.customerMessage === 'string' ? r.customerMessage.trim().slice(0, 2000) : '';

  return {
    serviceType: JOB_SERVICE_TYPE_IDS.includes(r.serviceType as JobServiceType) ? (r.serviceType as JobServiceType) : null,
    apartmentSize: APARTMENT_SIZE_IDS.includes(r.apartmentSize as ApartmentSize) ? (r.apartmentSize as ApartmentSize) : null,
    squareMeters: num(r.squareMeters, 1, 5000),
    volumeM3: num(r.volumeM3, 1, 500),
    crewSize: crew === null ? null : Math.round(crew),
    floorFrom: floor(r.floorFrom),
    elevatorFrom: bool(r.elevatorFrom),
    floorTo: floor(r.floorTo),
    elevatorTo: bool(r.elevatorTo),
    disassembly: r.disassembly === true,
    packing: r.packing === true,
    cleaning: r.cleaning === true,
    items,
    additionalStops: textList(r.additionalStops, 200),
    otherDetails: textList(r.otherDetails, 300),
    customerMessage: message || null,
  };
}

/**
 * Lomakkeen tavaralista: yksi tavara riviä kohden, "Sohva × 2", "Sohva x2", "Sohva 2 kpl" tai "2 x sohva".
 * Ilman määrää 1 kpl. Erotin vaatii välilyönnin eteensä, jotta mitat ("Pöytä 120x80") eivät muutu määräksi.
 */
export function parseItemLines(input: string): JobItem[] {
  const items: JobItem[] = [];
  const push = (label: string, qty: string | number) => items.push({ label: label.slice(0, 80), qty: Math.max(1, Number(qty)) });
  for (const rawLine of input.split('\n')) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    const after = /^(.*\S)\s+[×xX*]\s*(\d{1,3})(?:\s*kpl)?$/.exec(line) ?? /^(.*\S)\s+(\d{1,3})\s*kpl$/.exec(line);
    const before = after ? null : /^(\d{1,3})\s*(?:kpl|[×xX*])?\s+(.+)$/.exec(line);
    if (after) push(after[1], after[2]);
    else if (before) push(before[2], before[1]);
    else push(line, 1);
    if (items.length >= MAX_JOB_ITEMS) break;
  }
  return items;
}

export const formatItemLines = (items: JobItem[]): string => items.map((i) => `${i.label} × ${i.qty}`).join('\n');

export const splitLines = (input: string): string[] =>
  input
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/** Tallennettavat Lead-sarakkeet ja formData-kentät. Tyhjiä arvoja ei kirjoiteta. */
export function jobDetailsToLead(d: JobDetails): {
  columns: { squareMeters: number | null; volumeM3: number | null; floor: number | null; hasElevator: boolean | null };
  formData: Record<string, unknown>;
} {
  const formData: Record<string, unknown> = {};
  if (d.serviceType) formData.serviceType = d.serviceType;
  if (d.apartmentSize) formData.apartmentSize = d.apartmentSize;
  if (d.floorFrom !== null) formData.floorFrom = d.floorFrom;
  if (d.elevatorFrom !== null) formData.elevatorFrom = d.elevatorFrom;
  if (d.floorTo !== null) formData.floorTo = d.floorTo;
  if (d.elevatorTo !== null) formData.elevatorTo = d.elevatorTo;
  if (d.crewSize !== null) formData.crewSize = d.crewSize;
  if (d.disassembly) formData.services = ['Purkupalvelu'];
  if (d.packing) formData.needsPacking = true;
  if (d.cleaning) formData.needsCleaning = true;
  if (d.items.length > 0) formData.jobItems = d.items;
  if (d.additionalStops.length > 0) formData.additionalStops = d.additionalStops;
  if (d.otherDetails.length > 0) formData.jobNotes = d.otherDetails;
  if (d.customerMessage) formData.customerMessage = d.customerMessage;
  return {
    columns: { squareMeters: d.squareMeters, volumeM3: d.volumeM3, floor: d.floorFrom, hasElevator: d.elevatorFrom },
    formData,
  };
}

// ---------- Lomake (hallinta/liidit/uusi) ----------

type Tri = '' | 'true' | 'false';

/** Lomakkeen kentät tekstinä: tyhjä = ei tiedossa. */
export type JobDetailsForm = {
  serviceType: string;
  apartmentSize: string;
  squareMeters: string;
  volumeM3: string;
  crewSize: string;
  floorFrom: string;
  elevatorFrom: Tri;
  floorTo: string;
  elevatorTo: Tri;
  disassembly: boolean;
  packing: boolean;
  cleaning: boolean;
  items: string; // "Sohva × 2" riveittäin
  additionalStops: string; // riveittäin
  otherDetails: string; // riveittäin
  customerMessage: string;
};

const numText = (n: number | null) => (n === null ? '' : String(n));
const triText = (b: boolean | null): Tri => (b === null ? '' : b ? 'true' : 'false');

export function jobDetailsToForm(d: JobDetails): JobDetailsForm {
  return {
    serviceType: d.serviceType ?? '',
    apartmentSize: d.apartmentSize ?? '',
    squareMeters: numText(d.squareMeters),
    volumeM3: numText(d.volumeM3),
    crewSize: numText(d.crewSize),
    floorFrom: numText(d.floorFrom),
    elevatorFrom: triText(d.elevatorFrom),
    floorTo: numText(d.floorTo),
    elevatorTo: triText(d.elevatorTo),
    disassembly: d.disassembly,
    packing: d.packing,
    cleaning: d.cleaning,
    items: formatItemLines(d.items),
    additionalStops: d.additionalStops.join('\n'),
    otherDetails: d.otherDetails.join('\n'),
    customerMessage: d.customerMessage ?? '',
  };
}

export function jobDetailsFromForm(f: JobDetailsForm): JobDetails {
  return normalizeJobDetails({
    ...f,
    items: parseItemLines(f.items),
    additionalStops: splitLines(f.additionalStops),
    otherDetails: splitLines(f.otherDetails),
  });
}

/** Tekoälyn täyttö lomakkeelle: täytetyt arvot korvaavat, tyhjät eivät pyyhi käsin kirjoitettua. */
export function mergeJobDetailsForm(current: JobDetailsForm, extracted: JobDetailsForm): JobDetailsForm {
  const merged = { ...current };
  for (const key of Object.keys(extracted) as (keyof JobDetailsForm)[]) {
    const value = extracted[key];
    if (value !== '' && value !== false) (merged as Record<string, unknown>)[key] = value;
  }
  return merged;
}

// ---------- Tallennettujen tietojen luku (liidin sivu ja partiosivu) ----------

/** Muuttajien määrä ja muut keikan tiedot (formData.crewSize, formData.jobNotes). */
export function jobNotesOf(pfd: Record<string, unknown>): string[] {
  const notes: string[] = [];
  const crew = num(pfd.crewSize, 1, 10);
  if (crew !== null) notes.push(`${Math.round(crew)} muuttajaa`);
  if (Array.isArray(pfd.jobNotes)) {
    for (const note of pfd.jobNotes) if (typeof note === 'string' && note.trim()) notes.push(note.trim());
  }
  return notes;
}

/** Asiakkaan oma viesti: muualta tulleella keikalla formData.customerMessage, lomakkeilla payload.message. */
export function customerMessageOf(pfd: Record<string, unknown>): string | null {
  if (typeof pfd.customerMessage === 'string' && pfd.customerMessage.trim()) return pfd.customerMessage.trim();
  const payload = pfd.payload && typeof pfd.payload === 'object' ? (pfd.payload as Record<string, unknown>) : null;
  return typeof payload?.message === 'string' && payload.message.trim() ? payload.message.trim() : null;
}
