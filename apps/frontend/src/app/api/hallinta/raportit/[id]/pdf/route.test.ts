import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { buildPartnerReport } from '@/lib/partner-report';

const mocks = vi.hoisted(() => ({
  state: { owner: true, reports: [] as Record<string, unknown>[] },
}));

vi.mock('@/server/access', () => ({
  getOwnerSession: vi.fn(async () => (mocks.state.owner ? { user: { email: 'owner@example.com' } } : null)),
}));
vi.mock('@/server/db', () => ({
  prisma: {
    partnerReport: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => mocks.state.reports.find((r) => r.id === where.id) ?? null),
    },
  },
}));

const { GET } = await import('./route');
const call = (id: string) => GET(new NextRequest(`http://localhost/api/hallinta/raportit/${id}/pdf`), { params: Promise.resolve({ id }) });

beforeEach(() => {
  mocks.state.owner = true;
  // Tyhjä kuukausi: PDF syntyy silti (ilmoitus "Ei toteutuneita muuttoja")
  const data = buildPartnerReport({ partner: 'Kiinteistömaailma', year: 2026, month: 11, leads: [] });
  mocks.state.reports = [{ id: 'rep_1', partner: 'Kiinteistömaailma', data: JSON.parse(JSON.stringify(data)) }];
});

describe('GET /api/hallinta/raportit/[id]/pdf', () => {
  it('vain omistajalle', async () => {
    mocks.state.owner = false;
    expect((await call('rep_1')).status).toBe(401);
  });

  it('tuntematon raportti -> 404', async () => {
    expect((await call('ei-ole')).status).toBe(404);
  });

  it('palauttaa PDF:n myös tyhjälle kuukaudelle', async () => {
    const res = await call('rep_1');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toBe('inline; filename="muuttokone-valityspalkkio-kiinteistomaailma-2026-11.pdf"');
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });
});
