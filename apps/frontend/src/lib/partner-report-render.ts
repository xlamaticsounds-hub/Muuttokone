import { siteConfig } from '@/config/site';
import { normalizeDiscountCode } from '@/features/calculator/discount';
import { formatEuro } from '@/lib/format';
import type { PartnerReportData, PartnerReportRow } from '@/lib/partner-report';
import { EMAIL_LOGO_PATH } from '@/lib/review-request';

// Kumppaniraportin sähköposti (HTML) ja CSV-liite. PDF-versio: server/pdf/partner-report-pdf.tsx.
// Sisältää vain laskutukseen tarvittavat tiedot: päivät, koodi, nimikirjaimet, hinnat ja palkkio —
// ei yhteystietoja eikä osoitteita.

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** "2026-10-07" -> "7.10.2026" */
export function formatDateInputFi(dateInput: string | null): string {
  if (!dateInput) return '–';
  const [y, m, d] = dateInput.split('-').map(Number);
  return `${d}.${m}.${y}`;
}

const euro = (value: number) => `${formatEuro(value)} €`;
const percent = (value: number) => `${value.toLocaleString('fi-FI', { maximumFractionDigits: 2 })} %`;

/** "1 muutto" / "3 muuttoa" */
export function movesLabel(count: number): string {
  return `${count} ${count === 1 ? 'muutto' : 'muuttoa'}`;
}

/** Raportin palkkioperuste (sama teksti sähköpostissa ja PDF:ssä). */
export function partnerReportCommissionText(report: PartnerReportData): string {
  const commissionPercents = [...new Set(report.groups.flatMap((g) => g.rows.map((r) => r.commissionPercent)))];
  return commissionPercents.length === 1
    ? `Palkkio on ${percent(commissionPercents[0])} lopullisesta hinnasta ilman arvonlisäveroa (alv 0 %).`
    : 'Palkkio on laskettu kunkin koodin palkkioprosentilla lopullisesta hinnasta ilman arvonlisäveroa (alv 0 %).';
}

/** Yhteinen palkkio-% raportin kaikille riveille, tai null jos koodeilla on eri prosentit. */
function singleCommissionPercent(report: PartnerReportData): number | null {
  const percents = [...new Set(report.groups.flatMap((g) => g.rows.map((r) => r.commissionPercent)))];
  return percents.length === 1 ? percents[0] : null;
}

export function partnerReportEmptyText(report: PartnerReportData): string {
  return `Jaksolla ${report.periodLabel} ei toteutunut yhtään ${report.partner}n alennuskoodilla tehtyä muuttoa, joten välityspalkkiota ei kerry.`;
}

export function partnerReportSubject(report: PartnerReportData, preview: boolean, waitingApproval = false): string {
  const base = `Muuttokone.fi – välityspalkkioraportti ${report.periodLabel} (${report.partner})`;
  if (!preview) return base;
  return waitingApproval ? `[Odottaa hyväksyntää – ei lähetetty] ${base}` : `[Esikatselu – ei lähetetty] ${base}`;
}

/** Esikatselun (vain meille) lisätiedot: hyväksyntälinkki, vastaanottaja ja miksi raportti ei lähtenyt. */
export type PartnerReportPreviewInfo = {
  approveUrl: string;
  recipient: string | null;
  /** Miksi automaattinen lähetys jäi tekemättä (esim. merkitsemättömät keikat). */
  notice?: { text: string; items?: string[] } | null;
};

/** "muuttokone-valityspalkkio-kiinteistomaailma-2026-10" (ilman päätettä) */
function partnerReportFileBase(report: PartnerReportData): string {
  const partnerSlug = normalizeDiscountCode(report.partner).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return `muuttokone-valityspalkkio-${partnerSlug}-${report.year}-${String(report.month).padStart(2, '0')}`;
}

export function partnerReportCsvFilename(report: PartnerReportData): string {
  return `${partnerReportFileBase(report)}.csv`;
}

export function partnerReportPdfFilename(report: PartnerReportData): string {
  return `${partnerReportFileBase(report)}.pdf`;
}

// Värit logosta: sininen kyltti ja keltainen paita.
const BRAND = '#1d4ed8';
const BRAND_DARK = '#1e3a8a';
const BRAND_SOFT = '#eff6ff';
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const SITE_URL = 'https://www.muuttokone.fi';

const TH = 'padding:10px 8px;text-align:left;font-size:11px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:#6b7280;background:#f9fafb;border-bottom:1px solid #e5e7eb;';
const TD = 'padding:10px 8px;font-size:13px;color:#111827;border-bottom:1px solid #f3f4f6;vertical-align:top;';
const NUM = 'text-align:right;white-space:nowrap;';

function rowHtml(row: PartnerReportRow): string {
  const codeDetails = [row.office, row.agentName].filter(Boolean).join(' / ');
  return `
          <tr>
            <td style="${TD}white-space:nowrap;">${esc(formatDateInputFi(row.moveDate))}</td>
            <td style="${TD}"><span style="font-weight:600;">${esc(row.code)}</span>${codeDetails ? `<br /><span style="color:#6b7280;font-size:12px;">${esc(codeDetails)}</span>` : ''}</td>
            <td style="${TD}white-space:nowrap;">${esc(row.initials)}</td>
            <td style="${TD}${NUM}">${esc(euro(row.finalPriceNet))}</td>
            <td style="${TD}${NUM}color:#6b7280;">${esc(euro(row.finalPriceGross))}</td>
            <td style="${TD}${NUM}font-weight:700;color:${BRAND_DARK};">${esc(euro(row.commissionAmount))}</td>
          </tr>`;
}

// Laatikot rivittyvät kapealla näytöllä allekkain (flex-wrap); ohjelmat ilman flexiä (Outlook)
// näyttävät ne suoraan allekkain.
function tileHtml(label: string, value: string, sub: string, highlight = false): string {
  const bg = highlight ? BRAND : '#f9fafb';
  const border = highlight ? BRAND : '#e5e7eb';
  const labelColor = highlight ? '#bfdbfe' : '#6b7280';
  const valueColor = highlight ? '#ffffff' : '#111827';
  const subColor = highlight ? '#dbeafe' : '#6b7280';
  return `
        <div style="flex:1 1 170px;margin:4px;background:${bg};border:1px solid ${border};border-radius:12px;padding:14px 14px 12px;">
          <p style="margin:0 0 6px;font-size:11px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:${labelColor};">${esc(label)}</p>
          <p style="margin:0;font-size:20px;line-height:1.2;font-weight:800;color:${valueColor};white-space:nowrap;">${esc(value)}</p>
          <p style="margin:4px 0 0;font-size:12px;color:${subColor};">${esc(sub)}</p>
        </div>`;
}

function tableHtml(report: PartnerReportData): string {
  const { totals } = report;
  const groups = report.groups
    .map((group) => {
      const header = report.grouped
        ? `
          <tr><td colspan="6" style="padding:14px 8px 8px;font-size:13px;font-weight:700;color:${BRAND_DARK};background:${BRAND_SOFT};border-bottom:1px solid #dbeafe;">${esc(group.label)}</td></tr>`
        : '';
      const subtotal = report.grouped
        ? `
          <tr>
            <td colspan="3" style="${TD}color:#6b7280;font-size:12px;">Välisumma (${esc(movesLabel(group.totals.count))})</td>
            <td style="${TD}${NUM}color:#6b7280;font-size:12px;">${esc(euro(group.totals.salesNet))}</td>
            <td style="${TD}${NUM}color:#6b7280;font-size:12px;">${esc(euro(group.totals.salesGross))}</td>
            <td style="${TD}${NUM}color:#6b7280;font-size:12px;font-weight:700;">${esc(euro(group.totals.commission))}</td>
          </tr>`
        : '';
      return `${header}${group.rows.map(rowHtml).join('')}${subtotal}`;
    })
    .join('');

  const TOTAL = 'padding:12px 8px;font-size:14px;font-weight:700;color:#111827;border-top:2px solid #111827;';
  return `
      <div style="overflow-x:auto;border:1px solid #e5e7eb;border-radius:12px;">
        <table role="presentation" width="100%" style="width:100%;border-collapse:collapse;">
          <thead>
            <tr>
              <th style="${TH}">Muuttopäivä</th>
              <th style="${TH}">Koodi</th>
              <th style="${TH}">Asiakas</th>
              <th style="${TH}${NUM}">Hinta alv 0 %</th>
              <th style="${TH}${NUM}">Sis. alv</th>
              <th style="${TH}${NUM}">Palkkio</th>
            </tr>
          </thead>
          <tbody>${groups}
            <tr>
              <td colspan="3" style="${TOTAL}">Yhteensä (${esc(movesLabel(totals.count))})</td>
              <td style="${TOTAL}${NUM}">${esc(euro(totals.salesNet))}</td>
              <td style="${TOTAL}${NUM}color:#6b7280;">${esc(euro(totals.salesGross))}</td>
              <td style="${TOTAL}${NUM}color:${BRAND_DARK};">${esc(euro(totals.commission))}</td>
            </tr>
          </tbody>
        </table>
      </div>`;
}

export function renderPartnerReportHtml(
  report: PartnerReportData,
  preview?: PartnerReportPreviewInfo | null,
): string {
  const { totals } = report;
  const isEmpty = totals.count === 0;
  const pct = singleCommissionPercent(report);

  const notice = preview?.notice
    ? `
      <div style="margin:0 0 10px;padding:10px 12px;background:#fff7ed;border:1px solid #fdba74;border-radius:8px;color:#7c2d12;">
        ${esc(preview.notice.text)}
        ${
          preview.notice.items?.length
            ? `<ul style="margin:6px 0 0;padding-left:20px;">${preview.notice.items.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>`
            : ''
        }
      </div>`
    : '';
  const previewBox = preview
    ? `
    <div style="background:#fef3c7;border:1px solid #fcd34d;border-radius:12px;padding:16px;margin-bottom:16px;font-size:14px;line-height:1.5;color:#78350f;">
      ${notice}
      <strong>Esikatselu — tätä ei ole lähetetty ${esc(report.partner)}lle.</strong><br />
      Tarkista raportti ja hyväksy lähetys hallintapaneelissa:<br />
      <a href="${esc(preview.approveUrl)}" style="color:#1d4ed8;">${esc(preview.approveUrl)}</a><br />
      Vastaanottaja hyväksynnän jälkeen: ${preview.recipient ? esc(preview.recipient) : '<strong>ei vielä asetettu</strong>'}
    </div>`
    : '';

  const summary = isEmpty
    ? `
      <div style="border:1px dashed #d1d5db;border-radius:12px;background:#f9fafb;padding:28px 20px;text-align:center;">
        <p style="margin:0 0 6px;font-size:17px;font-weight:700;color:#111827;">Ei toteutuneita muuttoja</p>
        <p style="margin:0;font-size:14px;line-height:1.6;color:#4b5563;">${esc(partnerReportEmptyText(report))}</p>
      </div>`
    : `
      <div style="display:flex;flex-wrap:wrap;margin:-4px -4px 16px;">${tileHtml('Toteutuneet muutot', String(totals.count), 'kpl jaksolla')}${tileHtml(
        'Myynti alv 0 %',
        euro(totals.salesNet),
        `${euro(totals.salesGross)} sis. alv`,
      )}${tileHtml('Välityspalkkio', euro(totals.commission), pct !== null ? `alv 0 % · ${percent(pct)} myynnistä` : 'alv 0 %', true)}
      </div>
      ${tableHtml(report)}`;

  const note = isEmpty
    ? 'Raportti on liitteenä myös PDF- ja CSV-tiedostona.'
    : `${partnerReportCommissionText(report)} Raportissa ovat mukana vain toteutuneiksi kirjatut muutot; asiakkaista näytetään tietosuojan vuoksi vain nimikirjaimet. Sama raportti on liitteenä PDF-tiedostona ja CSV-tiedostona (avautuu Excelissä).`;

  return `
  <div style="background:#f3f4f6;padding:24px 12px;font-family:${FONT};color:#111827;">
    <div style="max-width:680px;margin:0 auto;">
      ${previewBox}
      <div style="background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;overflow:hidden;">
        <div style="height:6px;background:${BRAND};font-size:0;line-height:0;">&nbsp;</div>
        <div style="padding:24px 24px 0;">
          <table role="presentation" width="100%" style="width:100%;border-collapse:collapse;">
            <tr>
              <td style="vertical-align:middle;width:88px;padding:0 16px 0 0;">
                <img src="${esc(SITE_URL + EMAIL_LOGO_PATH)}" width="80" alt="Muuttokone.fi" style="display:block;border:0;outline:none;width:80px;height:auto;" />
              </td>
              <td style="vertical-align:middle;">
                <p style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${BRAND};">Välityspalkkioraportti</p>
                <p style="margin:0;font-size:22px;line-height:1.25;font-weight:800;color:#111827;">${esc(report.partner)}</p>
                <p style="margin:2px 0 0;font-size:15px;color:#4b5563;">Jakso: <strong style="color:#111827;">${esc(report.periodLabel)}</strong></p>
              </td>
            </tr>
          </table>
        </div>
        <div style="padding:20px 24px 4px;">
          <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#374151;">
            Hei, alla ${esc(report.partner)}n alennuskoodilla tehdyt muutot, jotka toteutuivat jaksolla ${esc(report.periodLabel)}.
          </p>
          ${summary}
          <p style="margin:16px 0 20px;font-size:13px;line-height:1.6;color:#6b7280;">${esc(note)}</p>
        </div>
        <div style="background:#f9fafb;border-top:1px solid #e5e7eb;padding:16px 24px;font-size:13px;line-height:1.6;color:#6b7280;">
          <strong style="color:#111827;">${esc(siteConfig.invoicePayee)}</strong> · Y-tunnus ${esc(siteConfig.businessId)}<br />
          ${esc(siteConfig.contact.phone.display)} · <a href="mailto:${esc(siteConfig.contact.email)}" style="color:${BRAND};text-decoration:none;">${esc(siteConfig.contact.email)}</a> · <a href="${SITE_URL}" style="color:${BRAND};text-decoration:none;">muuttokone.fi</a>
        </div>
      </div>
    </div>
  </div>`;
}

// ── CSV ─────────────────────────────────────────────────────────────────────────────────────────

const CSV_HEADER = [
  'Muuttopäivä',
  'Kirjattu toteutuneeksi',
  'Koodi',
  'Toimipaikka',
  'Välittäjä',
  'Asiakas',
  'Lopullinen hinta alv 0 % (€)',
  'Lopullinen hinta sis. alv (€)',
  'Palkkio %',
  'Välityspalkkio alv 0 % (€)',
];

const csvNumber = (value: number) => value.toFixed(2).replace('.', ',');
const csvPercent = (value: number) => String(value).replace('.', ',');
function csvField(value: string): string {
  return /[;"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
/** Hallinnassa kirjoitettu teksti (toimipaikka, välittäjä): Excel ei saa tulkita sitä kaavaksi. */
const csvText = (value: string) => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);
/** Jokainen rivi yhtä leveä, ettei Excel/Numbers siirrä sarakkeita tyhjissä raporteissa. */
const padRow = (cells: string[]) => [...cells, ...Array(Math.max(0, CSV_HEADER.length - cells.length)).fill('')];

/** Puolipisteerotin + desimaalipilkku + BOM: aukeaa suomenkielisessä Excelissä suoraan oikein. */
export function partnerReportCsv(report: PartnerReportData): string {
  const rows = report.groups.flatMap((group) => group.rows);
  const body =
    rows.length === 0
      ? [[`Ei toteutuneita muuttoja jaksolla ${report.periodLabel} – välityspalkkiota ei kerry.`]]
      : rows.map((row) => [
          formatDateInputFi(row.moveDate),
          formatDateInputFi(row.completedDate),
          csvText(row.code),
          csvText(row.office ?? ''),
          csvText(row.agentName ?? ''),
          row.initials,
          csvNumber(row.finalPriceNet),
          csvNumber(row.finalPriceGross),
          csvPercent(row.commissionPercent),
          csvNumber(row.commissionAmount),
        ]);
  const lines = [
    CSV_HEADER,
    ...body,
    [],
    [
      `Yhteensä ${report.periodLabel} (${movesLabel(report.totals.count)})`,
      '',
      '',
      '',
      '',
      '',
      csvNumber(report.totals.salesNet),
      csvNumber(report.totals.salesGross),
      '',
      csvNumber(report.totals.commission),
    ],
  ];
  return '\uFEFF' + lines.map((line) => padRow(line).map((v) => csvField(String(v))).join(';')).join('\r\n') + '\r\n';
}
