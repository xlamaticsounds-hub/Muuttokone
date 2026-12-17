'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Sparkles, Trash2 } from 'lucide-react';
import { deleteLeadAttachment } from '@/server/offer-actions';
import ImagePicker, { type PickedImage } from '../../ImagePicker';
import { primaryButton, secondaryButton, textareaClass } from '../../form-styles';

export type AttachmentDto = { id: string; name: string; size: number; createdAt: string };

export type UpdateResult = { changes: string[]; warnings: string[]; summary: string | null; followUps?: string[] };

/** Mitä tekoäly päivitti liidille (tai ettei mitään uutta löytynyt). */
export function UpdateReport({ result, note }: { result: UpdateResult; note: string | null }) {
  const nothing = result.changes.length === 0 && result.warnings.length === 0;
  return (
    <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-900/40 dark:bg-emerald-900/20 dark:text-emerald-100" role="status">
      {note && <p>{note}</p>}
      {nothing ? (
        <p className={note ? 'mt-1' : ''}>Ei uusia tietoja liidille: kaikki oli jo ajan tasalla.</p>
      ) : (
        <>
          {result.changes.length > 0 && (
            <>
              <p className={`font-semibold ${note ? 'mt-1' : ''}`}>Liidin tiedot päivitetty:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {result.changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </>
          )}
          {(result.followUps?.length ?? 0) > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-5">
              {result.followUps!.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
          {result.warnings.length > 0 && (
            <div className="mt-2 rounded bg-amber-50 p-2 text-amber-900 dark:bg-amber-900/20 dark:text-amber-100">
              <p className="font-semibold">Tarkista:</p>
              <ul className="list-disc space-y-0.5 pl-5">
                {result.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// Liidin sivun kuvakortti: kuvakaappaukset asiakkaan kanssa käydystä keskustelusta. Kuvat haetaan
// kirjautumista vaativasta reitistä, koska niissä on asiakkaan henkilötietoja. Uudet kuvat ja liitetty
// teksti (esim. asiakkaan tarkennus) päivittävät tämän liidin tiedot tekoälyllä: uutta liidiä ei tehdä.
export default function LeadAttachmentsCard({ leadId, attachments }: { leadId: string; attachments: AttachmentDto[] }) {
  const router = useRouter();
  const [picked, setPicked] = useState<PickedImage[]>([]);
  const [text, setText] = useState('');
  const [uploading, setUploading] = useState(false);
  const [filling, setFilling] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<{ result: UpdateResult; note: string | null } | null>(null);

  const upload = async () => {
    setUploading(true);
    setError(null);
    setReport(null);
    const form = new FormData();
    picked.forEach((img) => form.append('images', img.file, img.file.name));
    if (text.trim()) form.set('text', text.trim());
    try {
      const res = await fetch(`/api/hallinta/liidit/${leadId}/liitteet`, { method: 'POST', body: form });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setError(json?.message ?? 'Tallennus epäonnistui.');
      } else {
        picked.forEach((img) => URL.revokeObjectURL(img.url));
        setPicked([]);
        setText('');
        const note = json.saved ? `Kuvat tallennettu (${json.saved}).` : null;
        if (json.update) setReport({ result: json.update as UpdateResult, note });
        else if (json.updateError) setError(`${note ?? ''} Tietojen päivitys ei onnistunut: ${json.updateError}`.trim());
        else if (note) setReport({ result: { changes: [], warnings: [], summary: null }, note });
        router.refresh();
      }
    } catch {
      setError('Yhteysvirhe. Tarkista verkko ja yritä uudelleen.');
    } finally {
      setUploading(false);
    }
  };

  const fillFromStored = async () => {
    setFilling(true);
    setError(null);
    setReport(null);
    try {
      const res = await fetch(`/api/hallinta/liidit/${leadId}/tayta`, { method: 'POST' });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) setError(json?.message ?? 'Tietojen täyttö epäonnistui.');
      else {
        setReport({ result: json.update as UpdateResult, note: null });
        router.refresh();
      }
    } catch {
      setError('Yhteysvirhe. Tarkista verkko ja yritä uudelleen.');
    } finally {
      setFilling(false);
    }
  };

  const busy = uploading || filling;
  const canSend = picked.length > 0 || text.trim().length > 0;

  const remove = async (attachment: AttachmentDto) => {
    if (!window.confirm('Poistetaanko kuva pysyvästi?')) return;
    setBusyId(attachment.id);
    setError(null);
    try {
      const result = await deleteLeadAttachment(attachment.id);
      if (result.success) router.refresh();
      else setError(result.message);
    } catch {
      setError('Yhteysvirhe. Tarkista verkko ja yritä uudelleen.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      {attachments.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">Ei kuvia. Lisää kuvakaappauksia asiakkaan kanssa käydystä keskustelusta.</p>
      ) : (
        <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          {attachments.map((a) => (
            <li key={a.id} className="relative">
              <a
                href={`/api/hallinta/liitteet/${a.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="block aspect-square overflow-hidden rounded-md border border-gray-200 bg-gray-50 dark:border-gray-700"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/hallinta/liitteet/${a.id}`} alt={a.name} loading="lazy" className="h-full w-full object-cover object-top transition-transform hover:scale-105" />
              </a>
              <button
                type="button"
                onClick={() => remove(a)}
                disabled={busyId === a.id}
                aria-label={`Poista kuva ${a.name}`}
                className="absolute right-1 top-1 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-red-600 disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {attachments.length > 0 && (
        <button type="button" onClick={fillFromStored} disabled={busy} className={secondaryButton}>
          <span className="inline-flex items-center gap-2">
            <Sparkles className="h-4 w-4" />
            {filling ? 'Tekoäly lukee kuvia…' : 'Täytä tyhjät tiedot kuvista'}
          </span>
        </button>
      )}

      <div className="space-y-2 rounded-lg border border-dashed border-gray-300 p-3 dark:border-gray-600">
        <p className="text-sm text-gray-600 dark:text-gray-300">
          Asiakas tarkensi tietoja? Lisää kuvakaappaus tai liitä viesti tekstinä, niin tekoäly päivittää tämän liidin (osoitteet,
          tavarat, kerrokset ...). Uutta liidiä ei tehdä.
        </p>
        <ImagePicker images={picked} onChange={setPicked} disabled={busy} enablePaste={false} compact />
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          maxLength={8000}
          disabled={busy}
          placeholder="Esim. asiakkaan sähköposti: &quot;Lisäksi lähtee pakastin ja kaksi kirjahyllyä, kohteessa ei ole hissiä.&quot;"
          className={textareaClass}
        />
        {canSend && (
          <button type="button" onClick={upload} disabled={busy} className={primaryButton}>
            {uploading ? 'Tekoäly päivittää liidiä…' : picked.length > 0 ? `Tallenna kuvat ja päivitä liidi (${picked.length})` : 'Päivitä liidi tekstistä'}
          </button>
        )}
      </div>

      {report && <UpdateReport result={report.result} note={report.note} />}
      {error && (
        <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
