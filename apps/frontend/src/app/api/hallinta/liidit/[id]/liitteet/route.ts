import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { getLeadSession } from '@/server/access';
import { prisma } from '@/server/db';
import { readImagesFromForm, saveLeadAttachments } from '@/server/external-lead';
import { isLeadUpdateAiConfigured, updateLeadFromMaterial } from '@/server/lead-update';
import { createLog } from '@/server/repo/logs';

export const runtime = 'nodejs';

const MAX_TEXT = 8000;

/**
 * Uutta tietoa olemassa olevalle keikalle (multipart: images = kuvat, text = esim. asiakkaan viesti tekstinä).
 * Kuvat tallennetaan liidille, ja tekoäly päivittää samasta materiaalista liidin tiedot (osoitteet, tavarat,
 * kerrokset ...), server/lead-update.ts. update=0: vain kuvien tallennus.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getLeadSession(id);
  if (!session) return NextResponse.json({ success: false, message: 'Kirjaudu sisään.' }, { status: 401 });

  const lead = await prisma.lead.findUnique({ where: { id }, select: { id: true } });
  if (!lead) return NextResponse.json({ success: false, message: 'Liidiä ei löytynyt.' }, { status: 404 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ success: false, message: 'Pyyntö ei kelpaa.' }, { status: 400 });
  }
  const images = await readImagesFromForm(form);
  if (!images.ok) return NextResponse.json({ success: false, message: images.message }, { status: 400 });
  const text = String(form.get('text') ?? '').trim().slice(0, MAX_TEXT);
  if (images.images.length === 0 && !text) {
    return NextResponse.json({ success: false, message: 'Lisää kuva tai kirjoita teksti.' }, { status: 400 });
  }
  const actor = session.user?.email ?? null;

  let saved = 0;
  if (images.images.length > 0) {
    try {
      const result = await saveLeadAttachments(id, images.images, actor);
      if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: 400 });
      saved = result.saved;
      await createLog({ entityType: 'Lead', entityId: id, action: 'lead.attachments_added', message: `Keskustelun kuvia lisätty: ${saved}`, actorId: actor }).catch(() => {});
    } catch (error) {
      console.error('[liidit/liitteet] kuvien tallennus epäonnistui', error);
      return NextResponse.json({ success: false, message: 'Kuvien tallennus epäonnistui. Yritä uudelleen.' }, { status: 500 });
    }
  }

  // Samasta materiaalista liidin tiedot ajan tasalle (ei uutta liidiä)
  let update: { changes: string[]; warnings: string[]; summary: string | null; followUps: string[] } | null = null;
  let updateError: string | null = null;
  if (form.get('update') !== '0' && isLeadUpdateAiConfigured()) {
    const result = await updateLeadFromMaterial(id, { text, images: images.images }, { actor, origin: images.images.length ? 'images' : 'text' });
    if (result.ok) update = { changes: result.changes, warnings: result.warnings, summary: result.summary, followUps: result.followUps };
    else updateError = result.message;
  }

  revalidatePath(`/hallinta/liidit/${id}`);
  return NextResponse.json({ success: true, saved, update, updateError });
}
