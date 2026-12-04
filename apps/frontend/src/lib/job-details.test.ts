import { describe, expect, it } from 'vitest';
import {
  EMPTY_JOB_DETAILS,
  customerMessageOf,
  jobDetailsFromForm,
  jobDetailsToForm,
  jobDetailsToLead,
  jobNotesOf,
  mergeJobDetailsForm,
  normalizeJobDetails,
  parseItemLines,
} from './job-details';

describe('normalizeJobDetails', () => {
  it('siistii tekoälyn vastauksen', () => {
    const d = normalizeJobDetails({
      serviceType: 'moving',
      apartmentSize: '2h',
      squareMeters: '58,5',
      volumeM3: 22,
      crewSize: 3,
      floorFrom: 3,
      elevatorFrom: false,
      floorTo: '0',
      elevatorTo: 'true',
      disassembly: true,
      packing: false,
      cleaning: true,
      items: [{ label: '  Kolmen istuttava   sohva ', qty: 1 }, { label: 'Kirjahylly', qty: '2' }, { label: '', qty: 3 }, { label: 'Tuoli' }],
      additionalStops: ['Varasto, Nekalantie 12', ''],
      otherDetails: ['Kantomatka 30 m', 'Laatikoita 20 kpl'],
      customerMessage: '  Kissa kantolaatikossa.  ',
    });
    expect(d).toEqual({
      serviceType: 'moving',
      apartmentSize: '2h',
      squareMeters: 58.5,
      volumeM3: 22,
      crewSize: 3,
      floorFrom: 3,
      elevatorFrom: false,
      floorTo: 0,
      elevatorTo: true,
      disassembly: true,
      packing: false,
      cleaning: true,
      items: [
        { label: 'Kolmen istuttava sohva', qty: 1 },
        { label: 'Kirjahylly', qty: 2 },
        { label: 'Tuoli', qty: 1 },
      ],
      additionalStops: ['Varasto, Nekalantie 12'],
      otherDetails: ['Kantomatka 30 m', 'Laatikoita 20 kpl'],
      customerMessage: 'Kissa kantolaatikossa.',
    });
  });

  it('hylkää tuntemattomat ja epäilyttävät arvot', () => {
    const d = normalizeJobDetails({ serviceType: 'avaruus', apartmentSize: '9h', squareMeters: -5, crewSize: 40, floorFrom: 'kolmas', elevatorFrom: 'kyllä', disassembly: 'true' });
    expect(d).toEqual(EMPTY_JOB_DETAILS);
    expect(normalizeJobDetails(null)).toEqual(EMPTY_JOB_DETAILS);
    expect(normalizeJobDetails('roskaa')).toEqual(EMPTY_JOB_DETAILS);
  });
});

describe('parseItemLines', () => {
  it('lukee määrän eri muodoissa', () => {
    expect(parseItemLines('Sohva × 2\nSänky x1\nTuoli 4 kpl\n3 x pöytä\n2 kpl lipasto\nPakastin\n\n')).toEqual([
      { label: 'Sohva', qty: 2 },
      { label: 'Sänky', qty: 1 },
      { label: 'Tuoli', qty: 4 },
      { label: 'pöytä', qty: 3 },
      { label: 'lipasto', qty: 2 },
      { label: 'Pakastin', qty: 1 },
    ]);
  });

  it('ei tulkitse mittoja määräksi', () => {
    expect(parseItemLines('Pöytä 120x80')).toEqual([{ label: 'Pöytä 120x80', qty: 1 }]);
  });
});

describe('jobDetailsToLead', () => {
  it('kirjoittaa laskurin kenttiin, mutta ei hintaan eikä laatikkovuokraan vaikuttavia kenttiä', () => {
    const { columns, formData } = jobDetailsToLead(
      normalizeJobDetails({
        serviceType: 'moving',
        apartmentSize: '3h',
        squareMeters: 70,
        floorFrom: 2,
        elevatorFrom: true,
        floorTo: 4,
        elevatorTo: false,
        crewSize: 3,
        disassembly: true,
        packing: true,
        items: [{ label: 'Sohva', qty: 1 }],
        otherDetails: ['Laatikoita 30 kpl'],
        customerMessage: 'Moi',
      }),
    );
    expect(columns).toEqual({ squareMeters: 70, volumeM3: null, floor: 2, hasElevator: true });
    expect(formData).toEqual({
      serviceType: 'moving',
      apartmentSize: '3h',
      floorFrom: 2,
      elevatorFrom: true,
      floorTo: 4,
      elevatorTo: false,
      crewSize: 3,
      services: ['Purkupalvelu'],
      needsPacking: true,
      jobItems: [{ label: 'Sohva', qty: 1 }],
      jobNotes: ['Laatikoita 30 kpl'],
      customerMessage: 'Moi',
    });
    expect(formData).not.toHaveProperty('addressFrom');
    expect(formData).not.toHaveProperty('needsBoxRental');
  });

  it('tyhjistä tiedoista ei kirjoiteta mitään', () => {
    expect(jobDetailsToLead(EMPTY_JOB_DETAILS)).toEqual({
      columns: { squareMeters: null, volumeM3: null, floor: null, hasElevator: null },
      formData: {},
    });
  });
});

describe('lomake', () => {
  it('säilyttää tiedot edestakaisin', () => {
    const d = normalizeJobDetails({
      serviceType: 'yritysmuutto',
      apartmentSize: 'office',
      floorFrom: 0,
      elevatorFrom: false,
      items: [{ label: 'Arkistokaappi', qty: 4 }],
      additionalStops: ['Varasto'],
      otherDetails: ['Lastauslaituri'],
    });
    expect(jobDetailsFromForm(jobDetailsToForm(d))).toEqual(d);
  });

  it('tekoälyn täyttö ei pyyhi käsin kirjoitettua', () => {
    const current = { ...jobDetailsToForm(EMPTY_JOB_DETAILS), squareMeters: '60', packing: true };
    const extracted = { ...jobDetailsToForm(EMPTY_JOB_DETAILS), apartmentSize: '2h', floorFrom: '3' };
    expect(mergeJobDetailsForm(current, extracted)).toMatchObject({ squareMeters: '60', packing: true, apartmentSize: '2h', floorFrom: '3' });
  });
});

describe('tallennettujen tietojen luku', () => {
  it('jobNotesOf: muuttajat ja muut tiedot', () => {
    expect(jobNotesOf({ crewSize: 3, jobNotes: ['Kantomatka 30 m', '', 5] })).toEqual(['3 muuttajaa', 'Kantomatka 30 m']);
    expect(jobNotesOf({})).toEqual([]);
  });

  it('customerMessageOf: oma kenttä tai lomakkeen viesti', () => {
    expect(customerMessageOf({ customerMessage: ' Hei ' })).toBe('Hei');
    expect(customerMessageOf({ payload: { message: 'Lomakkeelta' } })).toBe('Lomakkeelta');
    expect(customerMessageOf({})).toBeNull();
  });
});
