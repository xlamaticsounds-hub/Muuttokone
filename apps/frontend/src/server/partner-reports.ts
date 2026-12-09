import type { PartnerReport } from '@prisma/client';
import { COMPLETED_STATUSES } from '@/lib/lead-status';
import { prisma } from '@/server/db';
import { createLog } from '@/server/repo/logs';
import { isSmtpConfigured, sendMail, SMTP_NOT_CONFIGURED_MESSAGE } from '@/server/mailer';
import { helsinkiMonthRange, previousHelsinkiMonth } from '@/lib/helsinki-time';
import {
  buildPartnerReport,
  UNFINISHED_STATUSES,
  unfinishedPartnerMoves,
  type PartnerReportData,
  type UnfinishedPartnerMove,
} from '@/lib/partner-report';
import {
  formatDateInputFi,
  partnerReportCsv,
  partnerReportCsvFilename,
  partnerReportPdfFilename,
  partnerReportSubject,
  renderPartnerReportHtml,
  type PartnerReportPreviewInfo,
} from '@/lib/partner-report-render';
import { renderPartnerReportPdf } from '@/server/pdf/partner-report-pdf';

// Kumppanin kuukausiraportin kulku:
//   - Ajastettuna kuun 1. päivä (runMonthlyPartnerReports): edellisen kuun raportti luodaan ja
//     lähetetään AUTOMAATTISESTI kumppanille (reportEmail) + kopio meille (reportCcEmail), tila SENT.
//     Jos kuun keikkoja on vielä merkitsemättä toteutuneiksi, vastaanottaja puuttuu tai lähetys
//     epäonnistuu, raportti jää luonnokseksi (DRAFT) ja meille lähtee esikatselu, jossa syy.
//   - Käsin hallinnasta mille tahansa kuulle: luonti -> esikatselu VAIN meille -> hyväksyntä
//     hallinnasta -> lähetys kumppanille, tila SENT.

export type ReportActor = string | null; // hallinnan käyttäjän sähköposti, null = ajastin

/** approvedBy-arvo, kun ajastin lähetti raportin ilman käsin hyväksyntää. */
export const AUTO_SENT_BY = 'automaattinen';

export function adminReportsUrl(): string {
  const base = process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_BASE_URL || 'https://www.muuttokone.fi';
  return `${base.replace(/\/$/, '')}/hallinta/raportit`;
}

export function reportData(report: Pick<PartnerReport, 'data'>): PartnerReportData {
  return report.data as unknown as PartnerReportData;
}

export async function getPartnerSettings(partner: string): Promise<{ reportEmail: string | null; reportCcEmail: string | null }> {
  const settings = await prisma.partnerSettings.findUnique({ where: { partner } });
  return { reportEmail: settings?.reportEmail ?? null, reportCcEmail: settings?.reportCcEmail ?? null };
}

/**
 * Kumppanit joilla on alennuskoodeja tai koodilla tehtyjä liidejä (raportti tehdään kullekin
 * erikseen). Liidien varaushetken nimet mukana, jotta koodin kumppanin nimen muutos ei piilota
 * vanhalla nimellä tehtyjä kauppoja raporteista.
 */
export async function listPartners(): Promise<string[]> {
  const [codes, leads] = await Promise.all([
    prisma.discountCode.findMany({ select: { partner: true } }),
    prisma.lead.findMany({ where: { discountPartner: { not: null } }, select: { discountPartner: true } }),
  ]);
  const names = [...codes.map((c) => c.partner), ...leads.map((l) => l.discountPartner)].filter(
    (name): name is string => Boolean(name),
  );
  return [...new Set(names)].sort((a, b) => a.localeCompare(b, 'fi'));
}

/** Lähetetyt raportit joissa liidi on mukana (palkkio jo laskutettu) — esim. "syyskuu 2026". */
export async function sentReportsContainingLead(leadId: string): Promise<{ partner: string; periodLabel: string }[]> {
  const sent = await prisma.partnerReport.findMany({ where: { status: 'SENT' } });
  return sent
    .map((report) => reportData(report))
    .filter((data) => data.groups?.some((group) => group.rows.some((row) => row.leadId === leadId)))
    .map((data) => ({ partner: data.partner, periodLabel: data.periodLabel }));
}

/** Liitteet: raportti PDF:nä (luettava versio) ja CSV:nä (Exceliin). */
async function reportAttachments(data: PartnerReportData) {
  return [
    {
      filename: partnerReportPdfFilename(data),
      content: await renderPartnerReportPdf(data),
      contentType: 'application/pdf',
    },
    {
      filename: partnerReportCsvFilename(data),
      content: Buffer.from(partnerReportCsv(data), 'utf8'),
      contentType: 'text/csv; charset=utf-8',
    },
  ];
}

export type PreviewOutcome =
  | { sent: true; to: string }
  | { sent: false; reason: 'not_requested' | 'no_smtp' | 'no_recipient' | 'failed'; message: string };

async function sendPreview(
  report: PartnerReport,
  actor: ReportActor,
  notice: PartnerReportPreviewInfo['notice'] = null,
): Promise<PreviewOutcome> {
  const data = reportData(report);
  const settings = await getPartnerSettings(report.partner);
  const to = settings.reportCcEmail || process.env.SMTP_USER || null;
  if (!isSmtpConfigured()) return { sent: false, reason: 'no_smtp', message: SMTP_NOT_CONFIGURED_MESSAGE };
  if (!to) return { sent: false, reason: 'no_recipient', message: 'Esikatselun vastaanottajaa (kopio meille) ei ole asetettu.' };

  try {
    await sendMail({
      to,
      subject: partnerReportSubject(data, true, Boolean(notice)),
      html: renderPartnerReportHtml(data, { approveUrl: adminReportsUrl(), recipient: settings.reportEmail, notice }),
      attachments: await reportAttachments(data),
    });
  } catch (error) {
    console.error('[partner-reports] Esikatselun lähetys epäonnistui', error);
    return { sent: false, reason: 'failed', message: `Esikatselun lähetys epäonnistui: ${error instanceof Error ? error.message : 'tuntematon virhe'}` };
  }

  await prisma.partnerReport.update({ where: { id: report.id }, data: { previewSentAt: new Date(), previewSentTo: to } });
  await createLog({
    entityType: 'PartnerReport',
    entityId: report.id,
    action: 'partner_report.preview_sent',
    message: `Esikatselu ${data.partner} ${data.periodLabel} lähetetty osoitteeseen ${to}`,
    actorId: actor,
  });
  return { sent: true, to };
}

/**
 * Luo (tai luo uudelleen) kumppanin raportin annetulle kuukaudelle. Uudelleenluonti korvaa
 * tilannekuvan ja palauttaa tilan luonnokseksi — myös jo lähetetylle, jos sitä on korjattu.
 */
export async function generatePartnerReport(params: {
  partner: string;
  year: number;
  month: number;
  sendPreviewEmail: boolean;
  actor: ReportActor;
  now?: Date;
}): Promise<{ report: PartnerReport; preview: PreviewOutcome }> {
  const { partner, year, month, sendPreviewEmail, actor, now = new Date() } = params;
  const { start, end } = helsinkiMonthRange(year, month);

  const leads = await prisma.lead.findMany({
    where: {
      status: { in: COMPLETED_STATUSES },
      discountCode: { not: null },
      completedAt: { gte: start, lt: end },
      // Varaushetken kumppani; vanhoilla liideillä (ilman sitä) koodin nykyinen kumppani
      OR: [{ discountPartner: partner }, { discountPartner: null, discount: { partner } }],
    },
    include: {
      contact: { select: { firstName: true, lastName: true } },
      discount: { select: { partner: true, office: true, agentName: true, commissionPercent: true } },
    },
  });

  // buildPartnerReport suodattaa vielä itse (status, kumppani, kuukausi) — sama sääntö pätee
  // vaikka kysely palauttaisi liikaa (esim. paikallinen mock-tietokanta).
  const data = buildPartnerReport({ partner, year, month, leads, now });
  const json = JSON.parse(JSON.stringify(data));

  const existing = await prisma.partnerReport.findFirst({ where: { partner, periodYear: year, periodMonth: month } });
  const report = existing
    ? await prisma.partnerReport.update({
        where: { id: existing.id },
        data: { data: json, status: 'DRAFT', previewSentAt: null, previewSentTo: null },
      })
    : await prisma.partnerReport.create({
        data: { partner, periodYear: year, periodMonth: month, data: json, status: 'DRAFT' },
      });

  await createLog({
    entityType: 'PartnerReport',
    entityId: report.id,
    action: existing ? 'partner_report.regenerated' : 'partner_report.generated',
    message: `${partner} ${data.periodLabel}: ${data.totals.count} muuttoa, palkkio ${data.totals.commission} €`,
    data: { totals: data.totals, previousStatus: existing?.status ?? null },
    actorId: actor,
  });

  const preview: PreviewOutcome = sendPreviewEmail
    ? await sendPreview(report, actor)
    : { sent: false, reason: 'not_requested', message: 'Esikatselua ei pyydetty.' };
  const fresh = (await prisma.partnerReport.findUnique({ where: { id: report.id } })) ?? report;
  return { report: fresh, preview };
}

// Käynnissä olevat lähetykset (yksi palvelininstanssi Railwayssa): tuplaklikkaus tai kaksi
// samanaikaista hyväksyjää ei lähetä raporttia kumppanille kahdesti.
const sendingReports = new Set<string>();

/**
 * Raportti kumppanille + kopio meille: hallinnasta hyväksyttynä tai ajastimesta (automatic).
 * Jo lähetetty raportti lähetetään uudelleen vain kun sitä erikseen pyydetään (allowResend).
 */
export async function sendPartnerReport(
  reportId: string,
  actor: ReportActor,
  options: { allowResend?: boolean; automatic?: boolean } = {},
): Promise<{ success: true; sentTo: string } | { success: false; message: string }> {
  if (sendingReports.has(reportId)) return { success: false, message: 'Lähetys on jo käynnissä.' };
  sendingReports.add(reportId);
  try {
    return await sendPartnerReportInner(reportId, actor, options.allowResend === true, options.automatic === true);
  } finally {
    sendingReports.delete(reportId);
  }
}

async function sendPartnerReportInner(
  reportId: string,
  actor: ReportActor,
  allowResend: boolean,
  automatic: boolean,
): Promise<{ success: true; sentTo: string } | { success: false; message: string }> {
  const report = await prisma.partnerReport.findUnique({ where: { id: reportId } });
  if (!report) return { success: false, message: 'Raporttia ei löytynyt.' };
  if (report.status === 'SENT' && !allowResend) {
    return { success: false, message: 'Raportti on jo lähetetty. Käytä "Lähetä uudelleen", jos haluat lähettää sen uudestaan.' };
  }

  const settings = await getPartnerSettings(report.partner);
  if (!settings.reportEmail) {
    return { success: false, message: `Aseta ensin ${report.partner}n sähköpostiosoite (Vastaanottajat).` };
  }
  if (!isSmtpConfigured()) return { success: false, message: SMTP_NOT_CONFIGURED_MESSAGE };

  const data = reportData(report);
  try {
    await sendMail({
      to: settings.reportEmail,
      cc: settings.reportCcEmail ?? undefined,
      subject: partnerReportSubject(data, false),
      html: renderPartnerReportHtml(data, null),
      attachments: await reportAttachments(data),
    });
  } catch (error) {
    console.error('[partner-reports] Raportin lähetys epäonnistui', error);
    return { success: false, message: `Lähetys epäonnistui: ${error instanceof Error ? error.message : 'tuntematon virhe'}` };
  }

  const sentAt = new Date();
  await prisma.partnerReport.update({
    where: { id: report.id },
    data: {
      status: 'SENT',
      sentAt,
      sentTo: settings.reportEmail,
      sentCc: settings.reportCcEmail,
      approvedBy: automatic ? AUTO_SENT_BY : actor,
    },
  });
  // Merkitään raportin muutot laskutetuiksi (tuplapalkkion esto, ks. lead-completion-actions.ts)
  for (const leadId of data.groups.flatMap((group) => group.rows.map((row) => row.leadId))) {
    await prisma.lead.update({ where: { id: leadId }, data: { partnerReportedAt: sentAt, partnerReportId: report.id } });
  }
  await createLog({
    entityType: 'PartnerReport',
    entityId: report.id,
    action: 'partner_report.sent',
    message: `Raportti ${data.partner} ${data.periodLabel} ${automatic ? 'lähetetty automaattisesti' : 'hyväksytty ja lähetetty'} osoitteeseen ${settings.reportEmail}${settings.reportCcEmail ? ` (kopio ${settings.reportCcEmail})` : ''}`,
    data: { totals: data.totals },
    actorId: actor,
  });
  return { success: true, sentTo: settings.reportEmail };
}

/** Kuukauden kumppanikeikat, joita ei ole vielä merkitty toteutuneiksi (ks. unfinishedPartnerMoves). */
export async function findUnfinishedPartnerMoves(partner: string, year: number, month: number): Promise<UnfinishedPartnerMove[]> {
  const { start, end } = helsinkiMonthRange(year, month);
  const leads = await prisma.lead.findMany({
    where: {
      status: { in: [...UNFINISHED_STATUSES] },
      discountCode: { not: null },
      requestedDate: { gte: start, lt: end },
      OR: [{ discountPartner: partner }, { discountPartner: null, discount: { partner } }],
    },
    include: {
      contact: { select: { firstName: true, lastName: true } },
      discount: { select: { partner: true, office: true, agentName: true, commissionPercent: true } },
    },
  });
  // Sama sääntö suodatetaan vielä itse (kuten buildPartnerReport), jos kysely palauttaa liikaa.
  return unfinishedPartnerMoves({ partner, year, month, leads });
}

function unfinishedNotice(moves: UnfinishedPartnerMove[], periodLabel: string) {
  const count = moves.length === 1 ? '1 keikka' : `${moves.length} keikkaa`;
  return {
    text:
      `Raporttia ei lähetetty automaattisesti, koska ${count} jaksolta ${periodLabel} on vielä merkitsemättä toteutuneeksi ` +
      `(muuten niiden palkkio jäisi raportoimatta). Merkitse ne toteutuneiksi tai perutuiksi, luo raportti uudelleen ja hyväksy lähetys.`,
    items: moves.map((move) => `${formatDateInputFi(move.moveDate)} ${move.customerName}`),
  };
}

export type MonthlyReportResult =
  | { partner: string; status: 'exists' }
  | { partner: string; status: 'sent'; moves: number; sentTo: string }
  | { partner: string; status: 'needs_approval'; moves: number; reason: string; preview: PreviewOutcome };

/**
 * Ajastettu kuukausiajo (kuun 1. päivä): edellinen kalenterikuukausi Suomen aikaa, jokaiselle
 * kumppanille. Raportti lähtee kumppanille automaattisesti (myös tyhjä kuukausi), paitsi jos kuun
 * keikkoja on merkitsemättä, vastaanottaja puuttuu tai lähetys epäonnistuu: silloin se jää
 * hyväksyttäväksi ja meille lähtee esikatselu syineen. Jo olemassa olevaa raporttia ei luoda eikä
 * lähetetä uudelleen (ajastimen uusintayritys ei lähetä mitään kahdesti).
 */
export async function runMonthlyPartnerReports(now: Date = new Date()) {
  const { year, month } = previousHelsinkiMonth(now);
  const results: MonthlyReportResult[] = [];
  for (const partner of await listPartners()) {
    const existing = await prisma.partnerReport.findFirst({ where: { partner, periodYear: year, periodMonth: month } });
    if (existing) {
      results.push({ partner, status: 'exists' });
      continue;
    }
    const { report } = await generatePartnerReport({ partner, year, month, sendPreviewEmail: false, actor: null, now });
    const data = reportData(report);
    const moves = data.totals.count;

    let notice: { text: string; items?: string[] };
    const unfinished = await findUnfinishedPartnerMoves(partner, year, month);
    if (unfinished.length > 0) {
      notice = unfinishedNotice(unfinished, data.periodLabel);
    } else {
      const sent = await sendPartnerReport(report.id, null, { automatic: true });
      if (sent.success) {
        results.push({ partner, status: 'sent', moves, sentTo: sent.sentTo });
        continue;
      }
      notice = { text: `Raporttia ei lähetetty automaattisesti: ${sent.message}` };
    }

    const fresh = (await prisma.partnerReport.findUnique({ where: { id: report.id } })) ?? report;
    const preview = await sendPreview(fresh, null, notice);
    await createLog({
      entityType: 'PartnerReport',
      entityId: report.id,
      action: 'partner_report.auto_send_skipped',
      message: `${partner} ${data.periodLabel}: ${notice.text}`,
      data: { unfinishedLeadIds: unfinished.map((m) => m.leadId) },
      actorId: null,
    });
    results.push({ partner, status: 'needs_approval', moves, reason: notice.text, preview });
  }
  return { year, month, results };
}
