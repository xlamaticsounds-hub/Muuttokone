import { describe, expect, it } from 'vitest';
import { DEFAULT_OFFER_DESCRIPTION } from '@/lib/offer';
import { crewDescriptionOf, crewExtras } from './crew-jobs';

const withDescription = (description: unknown) => ({ offer: { description } });

describe('crewDescriptionOf', () => {
  it('näyttää tarjouksen palvelun kuvauksen', () => {
    expect(crewDescriptionOf(withDescription('Kaksion muutto 3. kerroksesta (hissi). Kolme muuttajaa ja pakettiauto.'))).toBe(
      'Kaksion muutto 3. kerroksesta (hissi). Kolme muuttajaa ja pakettiauto.',
    );
  });

  it('jättää hinnan sisältävät lauseet pois', () => {
    expect(crewDescriptionOf(withDescription('Kaksion muutto, 3 muuttajaa. Hinta 390 €. Lisätunnit 69 €/h.'))).toBe('Kaksion muutto, 3 muuttajaa.');
    expect(crewDescriptionOf(withDescription('Yksiön muutto.\nKokonaishinta 349 euroa\nPiano 2. kerrokseen'))).toBe('Yksiön muutto.\nPiano 2. kerrokseen');
    expect(crewDescriptionOf(withDescription('Kuljetus 45 e'))).toBeNull();
    // Lyhenne ennen summaa ei jätä lauseesta jämää
    expect(crewDescriptionOf(withDescription('Pihalla pysäköinti. Budjetti n. 700 €. Piano 4. kerroksesta.'))).toBe('Pihalla pysäköinti. Piano 4. kerroksesta.');
  });

  it('ei poista tavallisia lukuja', () => {
    expect(crewDescriptionOf(withDescription('2 eteisen kaappia, 3. krs, 12 m³'))).toBe('2 eteisen kaappia, 3. krs, 12 m³');
  });

  it('muualta tulleen keikan lisätiedot näkyvät partiolle ilman hintoja', () => {
    expect(crewExtras({ crewSize: 3, jobNotes: ['Kantomatka 30 m', 'Laatikot 2 €/kpl'], services: ['Purkupalvelu'] })).toEqual([
      'Huonekalujen purku ja kasaus',
      '3 muuttajaa',
      'Kantomatka 30 m',
    ]);
  });

  it('ei näytä oletuskuvausta eikä tyhjää', () => {
    expect(crewDescriptionOf(withDescription(DEFAULT_OFFER_DESCRIPTION))).toBeNull();
    expect(crewDescriptionOf(withDescription('   '))).toBeNull();
    expect(crewDescriptionOf({})).toBeNull();
    expect(crewDescriptionOf({ offer: 'x' })).toBeNull();
  });
});
