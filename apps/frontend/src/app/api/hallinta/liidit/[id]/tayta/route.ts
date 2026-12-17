import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { getLeadSession } from '@/server/access';
import { prisma } from '@/server/db';
import { isLeadUpdateAiConfigured, storedLeadImages, updateLeadFromMaterial } from '@/server/lead-update';

export const runtime = 'nodejs';

/**
 * "Täytä tiedot kuvista": tekoäly lukee liidin tallennetut kuvakaappaukset ja keskustelun muistiinpanot ja
 * täyttää liidin tyhjät kentät (osoitteet, kerrokset, tavarat ...). Käsin kirjoitettuja tietoja ei korvata.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getLeadSession(id);
  if (!session) return NextResponse.json({ success: false, message: 'Kirjaudu sisään.' }, { status: 401 });
  if (!isLeadUpdateAiConfigured()) return NextResponse.json({ success: false, message: 'Tekoäly ei ole käytössä.' }, { status: 503 });

  const [images, notes] = await Promise.all([
    storedLeadImages(id),
    prisma.note.findMany({ where: { leadId: id, title: { startsWith: 'Keskustelu' } }, select: { body: true }, take: 5 }),
  ]);
  const text = notes.map((n) => n.body).filter(Boolean).join('\n\n');
  if (images.length === 0 && !text) {
    return NextResponse.json({ success: false, message: 'Liidillä ei ole kuvia eikä keskustelun muistiinpanoja luettavaksi.' }, { status: 400 });
  }

  const result = await updateLeadFromMaterial(id, { text, images }, { fillOnly: true, actor: session.user?.email ?? null, origin: 'stored_images' });
  if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: 500 });
  revalidatePath(`/hallinta/liidit/${id}`);
  return NextResponse.json({ success: true, update: { changes: result.changes, warnings: result.warnings, summary: result.summary, followUps: result.followUps } });
}
