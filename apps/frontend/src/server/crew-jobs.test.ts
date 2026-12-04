import { describe, expect, it } from 'vitest';
import { DEFAULT_OFFER_DESCRIPTION } from '@/lib/offer';
import { crewDescriptionOf } from './crew-jobs';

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
  });

  it('ei poista tavallisia lukuja', () => {
    expect(crewDescriptionOf(withDescription('2 eteisen kaappia, 3. krs, 12 m³'))).toBe('2 eteisen kaappia, 3. krs, 12 m³');
  });

  it('ei näytä oletuskuvausta eikä tyhjää', () => {
    expect(crewDescriptionOf(withDescription(DEFAULT_OFFER_DESCRIPTION))).toBeNull();
    expect(crewDescriptionOf(withDescription('   '))).toBeNull();
    expect(crewDescriptionOf({})).toBeNull();
    expect(crewDescriptionOf({ offer: 'x' })).toBeNull();
  });
});
