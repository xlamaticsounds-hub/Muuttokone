import { prisma } from '@/server/db';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, Calendar, MapPin, User, Phone, Mail, FileText, Globe, Package, Image as ImageIcon, Timer, StickyNote, MessageSquareText } from 'lucide-react';
import {
  getInventoryEntries,
  getWasteTypeLabels,
  getExtraServices,
  getServiceLabel,
  getPackageLabel,
  getPhotoUrls,
  getStoredPrice,
  parseLeadFormData,
} from '@/server/lead-format';
import { baseTripSummary, leadBaseTripAdvice } from '@/lib/base-trip';
import { AI_TRAFFIC_SOURCES, sanitizeAttribution, trafficSourceLabel, type TrafficSource } from '@/lib/traffic-source';
import { leadMailSearchKeys } from '@/lib/mail-search';
import { parseEmailSummary } from '@/server/email-summary';
import StatusSelector from './StatusSelector';
import LeadDetailActions from './LeadDetailActions';
import EmailSummarySection from './EmailSummarySection';
import LeadCompletionCard from './LeadCompletionCard';
import LeadWorkTimeCard from './LeadWorkTimeCard';
import LeadAttachmentsCard, { type AttachmentDto } from './LeadAttachmentsCard';
import CalendarStatus from './CalendarStatus';
import PriceFloorCard from './PriceFloorCard';
import BoxRentalCard, { type BoxRentalDto } from './BoxRentalCard';
import { addDaysToKey, dateToKey } from '@/lib/box-inventory';
import { boxRentalWarning, ensureBoxRentalForLead } from '@/server/box-rentals';
import { BOX_ITEM_ID, getRentalItem } from '@/features/vuokraus/rental';
import { PRICE_FLOOR_COSTS_KEY, estimateFloorJob, parsePriceFloorCosts } from '@/lib/price-floor';
import { getAppState } from '@/server/app-state';
import { leadOrigin } from '@/lib/lead-origin';
import { calendarEventStart, formatCalendarStart, leadPreferredTime, parsePreferredTime } from '@/lib/calendar-time';
import { externalSourceLabel } from '@/lib/external-lead';
import { jobNotesOf } from '@/lib/job-details';
import NotesBoard from '../../muistiinpanot/NotesBoard';
import { toNoteDto, type NoteDto } from '../../muistiinpanot/dto';
import { leadJobLabel, toTimeEntryDto, type TimeEntryDto } from '../../tyoajat/dto';
import { completeTargetFor } from '../complete-target';
import { sentReportsContainingLead } from '@/server/partner-reports';
import { formatHelsinkiDate, toHelsinkiDateInput } from '@/lib/helsinki-time';
import { defaultFinalPrice } from '@/server/lead-format';
import { canSeeLead, requirePageAccess } from '@/server/access';
import LeadTeamSelector from './LeadTeamSelector';
import LeadCrewNotesCard from './LeadCrewNotesCard';
import { crewNotesOf } from '@/server/crew-jobs';

export const dynamic = 'force-dynamic';

export default async function LeadDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const actor = await requirePageAccess('/hallinta/liidit');
  // Aluevastaava näkee vain oman tiiminsä liidit (muut kuin olemattomat)
  if (!(await canSeeLead(actor, id))) notFound();

  const lead = await prisma.lead.findUnique({
    where: { id },
    include: {
      contact: true,
      discount: true,
    },
  });

  if (!lead) {
    notFound();
  }

  // formData is stored as a JSON-stringified string by some submit paths (calculator,
  // /api/submit) but as a raw object by others (submitContact/submitQuickQuote/submitQuote
  // in server/actions.ts) — Prisma's Json column returns whichever shape was actually
  // stored, so this has to handle both instead of always assuming a string.
  const formDataDisplay = lead.formData ? JSON.stringify(parseLeadFormData(lead.formData), null, 2) : '{}';

  // Mistä kävijä tuli ennen lomaketta (lib/traffic-source.ts): esim. "chatgpt.com → /muuttopalvelu-helsinki".
  const attribution = sanitizeAttribution(lead.attribution);
  const trafficIsAi = AI_TRAFFIC_SOURCES.includes(lead.trafficSource as TrafficSource);
  const trafficDetail = attribution
    ? [
        [attribution.referrerHost, attribution.landingPath].filter(Boolean).join(' → '),
        attribution.utmSource && `utm_source=${attribution.utmSource}`,
        attribution.utmCampaign && `utm_campaign=${attribution.utmCampaign}`,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;
  const pfd = parseLeadFormData(lead.formData);

  const inventoryEntries = getInventoryEntries(pfd);
  const wasteTypeLabels = getWasteTypeLabels(pfd);
  const extraServices = getExtraServices(pfd);
  // Muualta tulleen keikan muuttajamäärä, muut tiedot ja asiakkaan viesti (lib/job-details.ts). Lomakkeiden
  // liideillä asiakkaan viesti on jo liidin muistiinpanoissa.
  const jobNotes = jobNotesOf(pfd);
  const externalMessage = typeof pfd.customerMessage === 'string' && pfd.customerMessage.trim() ? pfd.customerMessage.trim() : null;
  const serviceTypeLabel = getServiceLabel(pfd);
  const packageLabel = getPackageLabel(pfd);
  const totalItemCount = inventoryEntries.reduce((sum, e) => sum + e.qty, 0);
  const photoUrls = getPhotoUrls(pfd);
  // Kaukana tukikohdasta: laskurin hinta ei kata tyhjää ajoa (vain varoitus, hintaa ei muuteta)
  const baseTrip = leadBaseTripAdvice(lead);
  const calculatorPrice = getStoredPrice(pfd).exact;
  const searchKeys = leadMailSearchKeys(lead);
  // Hintalattia: ei vuokrauksille eikä työavulle (niillä on omat kiinteät hintansa)
  const payloadServiceType =
    pfd.payload && typeof pfd.payload === 'object' ? (pfd.payload as Record<string, unknown>).service_type : undefined;
  const serviceKind = typeof pfd.serviceType === 'string' ? pfd.serviceType : payloadServiceType;
  const showPriceFloor = serviceKind !== 'vuokraus' && serviceKind !== 'tyoapu';
  const externalSource =
    pfd.external && typeof pfd.external === 'object' ? (pfd.external as Record<string, unknown>).source : undefined;
  const isMuuttomaailma = leadOrigin(lead) === 'muuttomaailma' && (externalSource === undefined || externalSource === 'muuttomaailma');
  const priceFloorCosts = showPriceFloor ? parsePriceFloorCosts(await getAppState<unknown>(PRICE_FLOOR_COSTS_KEY)) : null;
  const priceFloorJob = showPriceFloor ? estimateFloorJob(lead, isMuuttomaailma) : null;
  const preferredTime = leadPreferredTime(pfd);

  // Kohteen kerros/hissi ja asunnon kokoluokka elävät vain formData-JSONissa (muuttolaskurin
  // syöttämät kentät), ei omina Lead-sarakkeinaan — Lead.floor/hasElevator kuvaavat vain
  // lähtöosoitetta. calculateMovingPrice (pricing.ts) käyttää juuri näitä nimillä floorTo/elevatorTo.
  const floorTo = typeof pfd.floorTo === 'number' ? pfd.floorTo : null;
  const elevatorTo = typeof pfd.elevatorTo === 'boolean' ? pfd.elevatorTo : null;
  const APARTMENT_SIZE_LABELS: Record<string, string> = {
    '1h': 'Yksiö (1h)',
    '2h': 'Kaksio (2h)',
    '3h': 'Kolmio (3h)',
    '4h+': '4h+ / iso',
    office: 'Toimisto',
  };
  const apartmentSizeLabel =
    typeof pfd.apartmentSize === 'string' ? APARTMENT_SIZE_LABELS[pfd.apartmentSize] ?? pfd.apartmentSize : '-';

  // Helper to format date
  const formatDate = (date: Date | null) => {
    if (!date) return '-';
    return new Date(date).toLocaleDateString('fi-FI', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  };

  // Työajat ja muistiinpanot: jos taulut eivät ole käytettävissä, kortit jätetään pois eikä sivu kaadu
  let workTime: { running: TimeEntryDto[]; finished: TimeEntryDto[] } | null = null;
  let leadNotes: NoteDto[] | null = null;
  try {
    const [timeRows, noteRows] = await Promise.all([
      prisma.timeEntry.findMany({ where: { leadId: lead.id }, orderBy: { startedAt: 'desc' } }),
      prisma.note.findMany({ where: { leadId: lead.id }, orderBy: { updatedAt: 'desc' } }),
    ]);
    const timeDtos = timeRows.map((e) => toTimeEntryDto(e, lead));
    workTime = { running: timeDtos.filter((e) => !e.endedAt), finished: timeDtos.filter((e) => e.endedAt) };
    leadNotes = noteRows.map((n) => toNoteDto(n, lead));
  } catch (error) {
    console.warn('[hallinta/liidit/[id]] Työaika- ja muistiinpanotietoja ei voitu hakea', error);
  }
  const serverNow = new Date().toISOString();
  // Keskustelun kuvat: oma haku, ettei puuttuva taulu piilota työaikoja ja muistiinpanoja
  let attachments: AttachmentDto[] | null = null;
  try {
    const rows = await prisma.leadAttachment.findMany({
      where: { leadId: lead.id },
      select: { id: true, name: true, size: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });
    attachments = rows.map((a) => ({ id: a.id, name: a.name, size: a.size, createdAt: a.createdAt.toISOString() }));
  } catch (error) {
    console.warn('[hallinta/liidit/[id]] Kuvaliitteitä ei voitu hakea', error);
  }
  const external = pfd.external && typeof pfd.external === 'object' ? (pfd.external as Record<string, unknown>) : null;
  const externalLabel = external ? [externalSourceLabel(external.source) ?? 'Muu', typeof external.detail === 'string' ? external.detail : null].filter(Boolean).join(', ') : null;

  // Laatikkovuokra (inventaario): rivi luodaan lomaketiedoista, jos sitä ei vielä ole
  let boxRental: BoxRentalDto | null = null;
  let boxWarning: string | null = null;
  try {
    const row = await ensureBoxRentalForLead(lead.id);
    if (row) {
      boxRental = {
        id: row.id,
        quantity: row.quantity,
        deliveryKey: dateToKey(row.deliveryDate),
        pickupKey: dateToKey(row.pickupDate),
        datesEstimated: row.datesEstimated,
        status: row.status,
        returnedQty: row.returnedQty,
        lostQty: row.lostQty,
        notes: row.notes,
        manualCalendar: Boolean(row.manualCalendar),
      };
      boxWarning = await boxRentalWarning(row);
    }
  } catch (error) {
    console.warn('[hallinta/liidit/[id]] Laatikkovuokraa ei voitu hakea', error);
  }
  const boxItem = getRentalItem(BOX_ITEM_ID);
  const boxDeliveryDefault = lead.requestedDate ? addDaysToKey(dateToKey(lead.requestedDate), -7) : toHelsinkiDateInput(new Date());
  const boxDefaults = {
    quantity: boxItem?.qty.default ?? 50,
    deliveryKey: boxDeliveryDefault,
    pickupKey: addDaysToKey(boxDeliveryDefault, boxItem?.days.default ?? 14),
  };

  const completeTarget = completeTargetFor(lead);
  // Lähetetyt kumppaniraportit joissa tämä muutto on (palkkio jo laskutettu)
  const reportedIn = lead.discountCode ? await sentReportsContainingLead(lead.id).catch(() => []) : [];

  return (
    <div className="space-y-6">
      {/* Header / Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-4">
          <Link
            href="/hallinta/liidit"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-500 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-gray-700"
          >
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
              {lead.contact.firstName} {lead.contact.lastName}
            </h1>
            <div className="flex flex-wrap items-center gap-x-2 text-sm text-gray-500">
              {externalLabel && (
                <span className="rounded-full bg-violet-50 px-2 py-0.5 text-xs font-bold text-violet-800 dark:bg-violet-900/20 dark:text-violet-300">
                  📥 Muualta: {externalLabel}
                </span>
              )}
              {lead.discountCode && (
                <span className="rounded-full bg-green-50 px-2 py-0.5 text-xs font-bold text-green-800 dark:bg-green-900/20 dark:text-green-300">
                  🏠 {lead.discountPartner ?? lead.discount?.partner ?? 'Kumppani'}-koodi
                </span>
              )}
              <span className="break-all">ID: {lead.id}</span>
              <span>•</span>
              <span>Luotu {formatDate(lead.createdAt)}</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <LeadTeamSelector
            leadId={lead.id}
            teamId={(lead as { teamId?: string | null }).teamId ?? null}
            canChooseAny={actor.role === 'OWNER'}
          />
          <StatusSelector leadId={lead.id} initialStatus={lead.status} completeTarget={completeTarget} />
        </div>
      </div>

      <LeadCompletionCard
        leadId={lead.id}
        status={lead.status}
        completedAt={lead.completedAt ? lead.completedAt.toISOString() : null}
        finalPrice={lead.finalPrice}
        completeTarget={completeTarget}
        reportedIn={
          reportedIn.length > 0
            ? reportedIn.map((r) => `${r.partner} ${r.periodLabel}`)
            : lead.partnerReportedAt
              ? [`lähetetty ${formatHelsinkiDate(lead.partnerReportedAt)}`]
              : []
        }
        partner={
          lead.discountCode
            ? {
                partner: lead.discountPartner ?? lead.discount?.partner ?? 'Kumppani',
                code: lead.discountCode,
                office: lead.discountPartner ? lead.discountOffice : lead.discount?.office ?? null,
                agentName: lead.discountPartner ? lead.discountAgentName : lead.discount?.agentName ?? null,
                discountPercent: lead.discountPercent,
                discountAmount: lead.discountAmount,
                priceBeforeDiscount: lead.priceBeforeDiscount,
                priceAfterDiscount: lead.priceAfterDiscount,
                commissionPercent: lead.commissionPercent,
              }
            : null
        }
      />

      {priceFloorJob && (
        <PriceFloorCard costs={priceFloorCosts} initialJob={priceFloorJob} price={defaultFinalPrice(lead)} />
      )}

      <BoxRentalCard leadId={lead.id} rental={boxRental} defaults={boxDefaults} warning={boxWarning} />

      <LeadCrewNotesCard leadId={lead.id} initial={crewNotesOf(pfd)} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Left Column: Contact & Move Info */}
        <div className="space-y-6 lg:col-span-2">
          
          {/* Contact Information */}
          <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
              <User className="h-5 w-5 text-gray-400" />
              Yhteystiedot
            </h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="text-xs font-medium text-gray-500 uppercase">Nimi</label>
                <p className="font-medium text-gray-900 dark:text-white">{lead.contact.firstName} {lead.contact.lastName}</p>
              </div>
              <div>
                <label className="text-xs font-medium text-gray-500 uppercase">Sähköposti</label>
                <div className="flex items-center gap-2">
                  <Mail className="h-4 w-4 text-gray-400" />
                  <a href={`mailto:${lead.contact.email}`} className="text-blue-600 hover:underline dark:text-blue-400">
                    {lead.contact.email || '-'}
                  </a>
                </div>
              </div>
              <div>
                <label className="text-xs font-medium text-gray-500 uppercase">Puhelin</label>
                <div className="flex items-center gap-2">
                  <Phone className="h-4 w-4 text-gray-400" />
                  <a href={`tel:${lead.contact.phone}`} className="text-gray-900 hover:text-blue-600 dark:text-white">
                    {lead.contact.phone || '-'}
                  </a>
                </div>
              </div>
              <div>
                <label className="text-xs font-medium text-gray-500 uppercase">Yritys</label>
                <p className="text-gray-900 dark:text-white">{lead.contact.companyName || '-'}</p>
              </div>
            </div>
          </div>

          {/* Move Details */}
          <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
              <MapPin className="h-5 w-5 text-gray-400" />
              Muuton tiedot
            </h2>
            
            <div className="space-y-6">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                <div className="flex-1">
                  <label className="text-xs font-medium text-gray-500 uppercase">Mistä</label>
                  <p className="mt-1 text-lg font-medium text-gray-900 dark:text-white">{lead.fromAddress || '-'}</p>
                  {/* City/Postal placeholers if we had separate fields */}
                </div>
                <div className="hidden h-12 w-px bg-gray-200 dark:bg-gray-700 sm:block"></div>
                <div className="flex-1">
                  <label className="text-xs font-medium text-gray-500 uppercase">Minne</label>
                  <p className="mt-1 text-lg font-medium text-gray-900 dark:text-white">{lead.toAddress || '-'}</p>
                </div>
              </div>

              {baseTrip && (
                <div
                  role="note"
                  className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-200"
                >
                  <p className="font-semibold">{baseTrip.includedInPrice != null ? '🚚' : '⚠️'} Kaukana tukikohdasta</p>
                  {baseTrip.includedInPrice != null ? (
                    <p className="mt-1">Tässä keikassa on {baseTripSummary(baseTrip)}</p>
                  ) : (
                    <>
                      <p className="mt-1">
                        Liidi on tehty ennen kuin laskuri alkoi lisätä tukikohtalisän, joten hinta kattaa vain muuton oman matkan. Tässä keikassa on {baseTripSummary(baseTrip)}
                      </p>
                      {calculatorPrice != null && (
                        <p className="mt-1">
                          Laskurin arvio {Math.round(calculatorPrice)} € + lisä noin {baseTrip.surchargeCrew3} € (3 hengellä) ≈{' '}
                          <strong>{Math.round(calculatorPrice) + baseTrip.surchargeCrew3} €</strong>. Hintaa ei ole muutettu: tarkista ja vahvista hinta käsin.
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                 <div>
                  <label className="text-xs font-medium text-gray-500 uppercase">Muuttopäivä</label>
                  <div className="flex items-center gap-2 mt-1">
                    <Calendar className="h-4 w-4 text-gray-400" />
                    <span className="font-medium text-gray-900 dark:text-white">{formatDate(lead.requestedDate)}</span>
                  </div>
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-500 uppercase">Toivottu kellonaika</label>
                  <p className="mt-1 text-gray-900 dark:text-white">{preferredTime ?? '-'}</p>
                </div>
                <div className="sm:col-span-2">
                  <CalendarStatus
                    leadId={lead.id}
                    inCalendar={Boolean(lead.calendarEventId)}
                    startLabel={lead.requestedDate ? formatCalendarStart(calendarEventStart(lead.requestedDate, preferredTime)) : null}
                    timeRecognized={!preferredTime || parsePreferredTime(preferredTime) !== null}
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-500 uppercase">Tilavuus / Koko</label>
                  <p className="mt-1 text-gray-900 dark:text-white">{lead.volumeM3 ? `${lead.volumeM3} m³` : '-'}</p>
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-500 uppercase">Pinta-ala</label>
                  <p className="mt-1 text-gray-900 dark:text-white">{lead.squareMeters ? `${lead.squareMeters} m²` : '-'}</p>
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-500 uppercase">Kokoluokka</label>
                  <p className="mt-1 text-gray-900 dark:text-white">{apartmentSizeLabel}</p>
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-500 uppercase">Kerros (lähtö)</label>
                  <p className="mt-1 text-gray-900 dark:text-white">{lead.floor !== null ? `${lead.floor}. krs` : '-'}</p>
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-500 uppercase">Hissi (lähtö)</label>
                  <p className="mt-1 text-gray-900 dark:text-white">
                    {lead.hasElevator === true ? 'Kyllä' : lead.hasElevator === false ? 'Ei' : '-'}
                  </p>
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-500 uppercase">Kerros (kohde)</label>
                  <p className="mt-1 text-gray-900 dark:text-white">{floorTo !== null ? `${floorTo}. krs` : '-'}</p>
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-500 uppercase">Hissi (kohde)</label>
                  <p className="mt-1 text-gray-900 dark:text-white">
                    {elevatorTo === true ? 'Kyllä' : elevatorTo === false ? 'Ei' : '-'}
                  </p>
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-500 uppercase">Laatikot (arvio)</label>
                  <p className="mt-1 text-gray-900 dark:text-white">{lead.boxCount ? `${lead.boxCount} kpl` : '-'}</p>
                </div>
              </div>
            </div>
          </div>

          {/* Ilmoitetut tavarat (muuttolaskurin tavaralista) */}
          <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
                <Package className="h-5 w-5 text-gray-400" />
                Ilmoitetut tavarat
              </h2>
              {(serviceTypeLabel || packageLabel) && (
                <span className="rounded-full bg-gray-100 px-3 py-1 text-xs font-semibold text-gray-600 dark:bg-gray-700 dark:text-gray-300">
                  {[serviceTypeLabel, packageLabel].filter(Boolean).join(' · ')}
                </span>
              )}
            </div>

            {inventoryEntries.length === 0 ? (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Tälle liidille ei ole tallennettu tavaralistaa (esim. yleinen yhteydenotto tai muu lomake kuin muuttolaskuri).
              </p>
            ) : (
              <>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {inventoryEntries.map((entry, i) => (
                    <div
                      key={`${entry.label}-${i}`}
                      className="flex items-center justify-between gap-2 rounded-md bg-gray-50 px-3 py-2 text-sm dark:bg-gray-900/50"
                    >
                      <span className="flex items-center gap-2 text-gray-700 dark:text-gray-300">
                        <span>{entry.icon}</span>
                        {entry.label}
                      </span>
                      <span className="font-semibold text-gray-900 dark:text-white">× {entry.qty}</span>
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-xs font-medium uppercase text-gray-400">
                  {totalItemCount} tavaraa yhteensä ({inventoryEntries.length} nimikettä)
                </p>
              </>
            )}

            {wasteTypeLabels.length > 0 && (
              <div className="mt-4 border-t border-gray-100 pt-4 dark:border-gray-700">
                <label className="text-xs font-medium uppercase text-gray-500">Jätetyypit</label>
                <p className="mt-1 text-sm text-gray-900 dark:text-white">{wasteTypeLabels.join(', ')}</p>
              </div>
            )}

            {extraServices.length > 0 && (
              <div className="mt-4 border-t border-gray-100 pt-4 dark:border-gray-700">
                <label className="text-xs font-medium uppercase text-gray-500">Lisäpalvelut</label>
                <ul className="mt-1 list-inside list-disc text-sm text-gray-900 dark:text-white">
                  {extraServices.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </div>
            )}

            {jobNotes.length > 0 && (
              <div className="mt-4 border-t border-gray-100 pt-4 dark:border-gray-700">
                <label className="text-xs font-medium uppercase text-gray-500">Keikan lisätiedot</label>
                <ul className="mt-1 list-inside list-disc text-sm text-gray-900 dark:text-white">
                  {jobNotes.map((note, i) => (
                    <li key={`${note}-${i}`}>{note}</li>
                  ))}
                </ul>
              </div>
            )}

            {externalMessage && (
              <div className="mt-4 border-t border-gray-100 pt-4 dark:border-gray-700">
                <label className="text-xs font-medium uppercase text-gray-500">Asiakkaan viesti</label>
                <p className="mt-1 whitespace-pre-wrap text-sm text-gray-900 dark:text-white">{externalMessage}</p>
              </div>
            )}
          </div>

          {/* Asiakkaan lähettämät kuvat */}
          {photoUrls.length > 0 && (
            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
              <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
                <ImageIcon className="h-5 w-5 text-gray-400" />
                Asiakkaan lähettämät kuvat
              </h2>
              <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-5">
                {photoUrls.map((url) => (
                  <a
                    key={url}
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="aspect-square overflow-hidden rounded-md border border-gray-100 dark:border-gray-700"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={url} alt="Asiakkaan lähettämä kuva tavarasta" className="h-full w-full object-cover transition-transform hover:scale-105" />
                  </a>
                ))}
              </div>
            </div>
          )}

          {/* Additional Notes */}
           <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
              <FileText className="h-5 w-5 text-gray-400" />
              Lisätiedot & Viesti
            </h2>
            <div className="rounded-md bg-gray-50 p-4 text-gray-700 dark:bg-gray-900/50 dark:text-gray-300 whitespace-pre-wrap">
              {lead.notes || 'Ei lisätietoja.'}
            </div>
          </div>
        </div>

        {/* Right Column: Meta & Actions */}
        <div className="space-y-6">
           {/* System Info */}
           <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h3 className="mb-4 font-semibold text-gray-900 dark:text-white">Järjestelmätiedot</h3>
            <div className="space-y-3 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-500">Lähde</span>
                <span className="font-medium text-gray-900 dark:text-white flex items-center gap-1">
                  <Globe className="h-3 w-3" /> {lead.source}
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="shrink-0 text-gray-500">Mistä tuli</span>
                <span className="text-right">
                  <span className={`font-medium ${trafficIsAi ? 'text-violet-700 dark:text-violet-300' : 'text-gray-900 dark:text-white'}`}>
                    {trafficSourceLabel(lead.trafficSource) ?? 'Ei tietoa'}
                    {trafficIsAi && ' (tekoälyhaku)'}
                  </span>
                  {trafficDetail && <span className="block text-xs text-gray-500">{trafficDetail}</span>}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Luotu</span>
                <span className="text-gray-900 dark:text-white">{formatDate(lead.createdAt)}</span>
              </div>
               <div className="flex justify-between">
                <span className="text-gray-500">Päivitetty</span>
                <span className="text-gray-900 dark:text-white">{formatDate(lead.updatedAt)}</span>
              </div>
            </div>
          </div>

          {/* Raw Data (JSON) */}
          <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h3 className="mb-4 font-semibold text-gray-900 dark:text-white">Raakadata (JSON)</h3>
            <pre className="max-h-60 overflow-y-auto rounded bg-gray-900 p-3 text-xs text-green-400 font-mono">
              {formDataDisplay}
            </pre>
          </div>
          
          {/* Actions */}
           <LeadDetailActions lead={lead} />
        </div>
      </div>

      {workTime && leadNotes && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section id="tyoaika" className="scroll-mt-24 rounded-lg border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
              <Timer className="h-5 w-5 text-gray-400" />
              Työaika
            </h2>
            <LeadWorkTimeCard
              lead={{ id: lead.id, label: leadJobLabel(lead) }}
              running={workTime.running}
              entries={workTime.finished}
              price={defaultFinalPrice(lead)}
              serverNow={serverNow}
            />
          </section>
          <section id="muistiinpanot" className="scroll-mt-24 rounded-lg border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
            <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
              <StickyNote className="h-5 w-5 text-gray-400" />
              Muistiinpanot
            </h2>
            <NotesBoard notes={leadNotes} leadId={lead.id} compact />
          </section>
        </div>
      )}

      {attachments && (
        <section id="keskustelu" className="scroll-mt-24 rounded-lg border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
            <MessageSquareText className="h-5 w-5 text-gray-400" />
            Keskustelun kuvat
          </h2>
          <LeadAttachmentsCard leadId={lead.id} attachments={attachments} />
        </section>
      )}

      <EmailSummarySection
        leadId={lead.id}
        // Haku onnistuu asiakkaan sähköpostilla tai (Muuttomaailma-liidit) pyynnön katuosoitteella
        canSearch={Boolean(searchKeys.email || searchKeys.streets.length > 0)}
        initialSummary={parseEmailSummary(lead.emailSummary)}
      />
    </div>
  );
}
