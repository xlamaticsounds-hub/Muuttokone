import { describe, expect, it } from 'vitest';
import { describeLeadForAi, normalizeLeadUpdate, planLeadUpdate, stripQuotedReply, type LeadRecord } from './lead-update';

const CATALOG = [
  { id: 'bookshelf', label: 'Kirjahylly' },
  { id: 'sofa_3', label: 'Sohva 3-istuttava' },
];
const TODAY = '2026-12-04';

const lead = (overrides: Partial<LeadRecord> = {}): LeadRecord => ({
  fromAddress: 'Hämeenkatu 1 A 2, 33100 Tampere',
  toAddress: 'Satakunnankatu 5, 33210 Tampere',
  requestedDate: new Date('2026-12-15T00:00:00Z'),
  squareMeters: 55,
  volumeM3: null,
  floor: 2,
  hasElevator: true,
  formData: { jobItems: [{ label: 'Pakastin', qty: 1 }], preferredTime: 'klo 9' },
  contact: { firstName: 'Maija', lastName: 'Meikäläinen', phone: '0401234567', email: 'maija@example.com' },
  ...overrides,
});

const update = (raw: Record<string, unknown>) => normalizeLeadUpdate(raw, TODAY);

describe('planLeadUpdate: asiakas tarkentaa tietoja', () => {
  it('korjattu osoite, kohteen kerros ja hissi, uudet tavarat ja muut tiedot päivittyvät samaan liidiin', () => {
    const patch = planLeadUpdate(
      lead(),
      update({
        toAddress: 'Satakunnankatu 7 B 12, 33210 Tampere',
        floorTo: 4,
        elevatorTo: false,
        items: [
          { label: 'kirjahylly', qty: 2 },
          { label: 'pakastin', qty: 2 },
        ],
        otherDetails: ['Ovikoodi 1234'],
        additionalStops: ['Varasto, Nekalantie 3'],
      }),
      { fillOnly: false, catalog: CATALOG },
    );
    expect(patch.lead.toAddress).toBe('Satakunnankatu 7 B 12, 33210 Tampere');
    expect(patch.formData).toMatchObject({
      floorTo: 4,
      elevatorTo: false,
      jobItems: [
        { label: 'Pakastin', qty: 2 },
        { label: 'Kirjahylly', qty: 2 },
      ],
      jobNotes: ['Ovikoodi 1234'],
      additionalStops: ['Varasto, Nekalantie 3'],
      preferredTime: 'klo 9',
    });
    expect(patch.changes).toEqual([
      'Kohdeosoite: Satakunnankatu 5, 33210 Tampere → Satakunnankatu 7 B 12, 33210 Tampere',
      'Kerros (kohde): 4',
      'Hissi (kohde): ei',
      'Tavarat: + Kirjahylly × 2, Pakastin 1 → 2',
      'Lisäosoite: Varasto, Nekalantie 3',
      'Muut tiedot: Ovikoodi 1234',
    ]);
    expect(patch.warnings).toEqual([]);
  });

  it('sama tieto uudelleen ei ole muutos', () => {
    const patch = planLeadUpdate(
      lead(),
      update({ fromAddress: 'hämeenkatu 1 a 2,  33100 tampere', floorFrom: 2, elevatorFrom: true, items: [{ label: 'Pakastin', qty: 1 }] }),
      { fillOnly: false, catalog: CATALOG },
    );
    expect(patch.changes).toEqual([]);
    expect(patch.formData).toBeNull();
    expect(patch.lead).toEqual({});
  });

  it('päivän, kellonajan ja puhelinnumeron muutos on varoitus, ei automaattinen muutos', () => {
    const patch = planLeadUpdate(lead(), update({ date: '2026-12-18', time: 'klo 12', phone: '050 999 8888' }), { fillOnly: false, catalog: CATALOG });
    expect(patch.lead.requestedDate).toBeUndefined();
    expect(patch.contact).toEqual({});
    expect(patch.changes).toEqual([]);
    expect(patch.warnings).toHaveLength(3);
    expect(patch.warnings[0]).toContain('2026-12-18');
  });

  it('tyhjä päivä, aika, puhelin ja nimi täytetään', () => {
    const patch = planLeadUpdate(
      lead({ requestedDate: null, formData: {}, contact: { firstName: null, lastName: null, phone: null, email: 'x@example.com' } }),
      update({ date: '2026-12-20', time: 'aamupäivä', phone: '0401112222', customerName: 'Pekka Pouta Virtanen' }),
      { fillOnly: false, catalog: CATALOG },
    );
    expect(patch.lead.requestedDate?.toISOString()).toBe('2026-12-20T00:00:00.000Z');
    expect(patch.formData).toMatchObject({ preferredTime: 'aamupäivä' });
    expect(patch.contact).toEqual({ phone: '0401112222', firstName: 'Pekka', lastName: 'Pouta Virtanen' });
  });

  it('asiakas jättää tavaran pois ja lisäpalvelu lisätään', () => {
    const patch = planLeadUpdate(lead(), update({ removedItems: ['Pakastin'], packing: true, disassembly: true }), { fillOnly: false, catalog: CATALOG });
    expect(patch.formData).toMatchObject({ jobItems: [], needsPacking: true, services: ['Purkupalvelu'] });
    expect(patch.changes).toEqual(['Lisäpalvelu: purku ja kasaus', 'Lisäpalvelu: pakkaus', 'Tavarat: − Pakastin']);
  });

  it('laskurin liidin huonekalun määrä muuttuu laskurin omaan kenttään eikä tuplaannu', () => {
    const calculatorLead = lead({ formData: { furnitureItems: { bookshelf: 1, sofa_3: 1 }, customItems: [{ label: 'Akvaario', qty: 1 }] } });
    const patch = planLeadUpdate(
      calculatorLead,
      update({ items: [{ label: 'Kirjahylly', qty: 3 }, { label: 'Akvaario', qty: 2 }], removedItems: ['Sohva 3-istuttava'] }),
      { fillOnly: false, catalog: CATALOG },
    );
    expect(patch.formData).toMatchObject({ furnitureItems: { bookshelf: 3 }, customItems: [{ label: 'Akvaario', qty: 2 }] });
    expect(patch.formData!.jobItems).toBeUndefined();
    expect(patch.formData!.furnitureItems).not.toHaveProperty('sofa_3');
  });
});

describe('planLeadUpdate: fillOnly (keikan luonti, "Täytä tyhjät tiedot kuvista")', () => {
  it('täyttää vain tyhjät, ei korvaa eikä varoita', () => {
    const patch = planLeadUpdate(
      lead({ toAddress: null }),
      update({
        fromAddress: 'Toinen osoite 9, Tampere',
        toAddress: 'Kohdekatu 3, Tampere',
        floorFrom: 5,
        floorTo: 1,
        date: '2026-12-31',
        items: [
          { label: 'Pakastin', qty: 3 },
          { label: 'Piano', qty: 1 },
        ],
      }),
      { fillOnly: true, catalog: CATALOG },
    );
    expect(patch.lead).toEqual({ toAddress: 'Kohdekatu 3, Tampere' });
    expect(patch.formData).toMatchObject({ floorTo: 1, jobItems: [{ label: 'Pakastin', qty: 1 }, { label: 'Piano', qty: 1 }] });
    expect(patch.warnings).toEqual([]);
  });
});

describe('normalizeLeadUpdate', () => {
  it('hylkää virheellisen tai kaukaisen päivän ja siivoaa tekstit', () => {
    expect(update({ date: '2026-13-01' }).date).toBeNull();
    expect(update({ date: '2029-01-01' }).date).toBeNull();
    expect(update({ date: '2026-12-24' }).date).toBe('2026-12-24');
    expect(update({ fromAddress: '  Katu   1 ' }).fromAddress).toBe('Katu 1');
    expect(update({ removedItems: ['  ', 'Sohva'] }).removedItems).toEqual(['Sohva']);
  });
});

describe('describeLeadForAi', () => {
  it('kertoo nykyiset tiedot ja tavarat nimillään', () => {
    const text = describeLeadForAi(lead({ formData: { furnitureItems: { bookshelf: 2 }, jobItems: [{ label: 'Pakastin', qty: 1 }] } }), CATALOG);
    expect(text).toContain('Lähtöosoite: Hämeenkatu 1 A 2, 33100 Tampere');
    expect(text).toContain('Tavarat: Kirjahylly × 2; Pakastin × 1');
    expect(text).toContain('Lähtö: kerros 2, hissi kyllä');
  });
});

describe('stripQuotedReply', () => {
  it('poistaa lainatun aiemman viestin', () => {
    const mail = 'Hei, kohteessa ei olekaan hissiä.\nTerveisin Maija\n\nOn Wed, 3 Dec 2026 at 10:00, Muuttokone <tarjous@muuttokone.fi> wrote:\n> Tarjous: 450 €\n> Lähtö Hämeenkatu 1';
    expect(stripQuotedReply(mail)).toBe('Hei, kohteessa ei olekaan hissiä.\nTerveisin Maija');
    expect(stripQuotedReply('Uusi tieto\n\nke 3.12.2026 klo 10.00 Muuttokone <tarjous@muuttokone.fi> kirjoitti:\nvanha')).toBe('Uusi tieto');
    expect(stripQuotedReply('Lisäksi piano.\n-----Original Message-----\nFrom: x')).toBe('Lisäksi piano.');
    expect(stripQuotedReply('Pelkkä viesti')).toBe('Pelkkä viesti');
  });
});
