import path from 'path';
import { Document, Page, View, Text, Image, StyleSheet, renderToBuffer } from '@react-pdf/renderer';
import { siteConfig } from '@/config/site';
import { formatEuro } from '@/lib/format';
import { formatHelsinkiDate } from '@/lib/helsinki-time';
import type { PartnerReportData, PartnerReportRow, PartnerReportTotals } from '@/lib/partner-report';
import {
  formatDateInputFi,
  movesLabel,
  partnerReportCommissionText,
  partnerReportEmptyText,
} from '@/lib/partner-report-render';

// Kumppanin välityspalkkioraportti PDF:nä: sama sisältö kuin sähköpostissa ja CSV:ssä
// (lib/partner-report-render.ts), sama ulkoasu ja logo kuin laskussa ja tarjouksessa.
// Asiakkaista vain nimikirjaimet. Helvetica-fontissa ei ole kaikkia merkkejä (esim. emojeja),
// joten tekstit pidetään tavallisina.
// Läpinäkyvä tausta: valkoisella sivulla ei näy logon vaaleaa laatikkoa.
const LOGO_PATH = path.join(process.cwd(), 'public/images/logo/logo-transparent.png');

const BRAND = '#1d4ed8';
const BRAND_DARK = '#1e3a8a';
const BRAND_SOFT = '#eff6ff';

const euro = (value: number) => `${formatEuro(value)} €`;
const percent = (value: number) => `${value.toLocaleString('fi-FI', { maximumFractionDigits: 2 })} %`;
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const styles = StyleSheet.create({
  page: { paddingTop: 40, paddingHorizontal: 40, paddingBottom: 64, fontSize: 9, fontFamily: 'Helvetica', color: '#111827' },
  accent: { position: 'absolute', top: 0, left: 0, right: 0, height: 6, backgroundColor: BRAND },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 22 },
  logo: { width: 84, marginBottom: 6 },
  companyName: { fontSize: 13, fontWeight: 700, marginBottom: 3 },
  muted: { fontSize: 8.5, color: '#6b7280', marginBottom: 2 },
  rightAlign: { alignItems: 'flex-end', maxWidth: 260 },
  eyebrow: { fontSize: 8, fontWeight: 700, color: BRAND, letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 4 },
  docTitle: { fontSize: 18, fontWeight: 700, marginBottom: 4, textAlign: 'right' },
  period: { fontSize: 11, color: '#374151', marginBottom: 6, textAlign: 'right' },
  intro: { fontSize: 10, lineHeight: 1.5, color: '#374151', marginBottom: 16 },

  tiles: { flexDirection: 'row', gap: 10, marginBottom: 18 },
  tile: { flex: 1, backgroundColor: '#f9fafb', borderWidth: 1, borderColor: '#e5e7eb', borderRadius: 8, paddingVertical: 10, paddingHorizontal: 12 },
  tileHighlight: { backgroundColor: BRAND, borderColor: BRAND },
  tileLabel: { fontSize: 7.5, fontWeight: 700, letterSpacing: 0.6, textTransform: 'uppercase', color: '#6b7280', marginBottom: 5 },
  tileValue: { fontSize: 16, fontWeight: 700, color: '#111827' },
  tileSub: { fontSize: 8, color: '#6b7280', marginTop: 3 },
  onBrandLabel: { color: '#bfdbfe' },
  onBrandValue: { color: '#ffffff' },
  onBrandSub: { color: '#dbeafe' },

  table: { marginBottom: 16 },
  tableHeaderRow: { flexDirection: 'row', backgroundColor: '#f3f4f6', borderRadius: 4, paddingVertical: 7, paddingHorizontal: 8, marginBottom: 2 },
  th: { fontSize: 7, fontWeight: 700, letterSpacing: 0.3, textTransform: 'uppercase', color: '#6b7280' },
  tableRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#f3f4f6', paddingVertical: 7, paddingHorizontal: 8 },
  groupRow: { backgroundColor: BRAND_SOFT, borderRadius: 4, paddingVertical: 6, paddingHorizontal: 8, marginTop: 8 },
  groupLabel: { fontSize: 9, fontWeight: 700, color: BRAND_DARK },
  subtotalRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#e5e7eb', paddingVertical: 6, paddingHorizontal: 8 },
  subtotalText: { fontSize: 8, color: '#6b7280' },
  totalRow: { flexDirection: 'row', borderTopWidth: 1.5, borderTopColor: '#111827', paddingVertical: 9, paddingHorizontal: 8 },
  totalText: { fontSize: 9.5, fontWeight: 700 },

  colMoveDate: { width: '12.5%' },
  colCompleted: { width: '12%' },
  colCode: { width: '22.5%', paddingRight: 6 },
  colCustomer: { width: '8.5%' },
  colNet: { width: '14%', textAlign: 'right' },
  colGross: { width: '13%', textAlign: 'right' },
  colPercent: { width: '5.5%', textAlign: 'right' },
  colCommission: { width: '12%', textAlign: 'right' },
  colLabelWide: { width: '55.5%' },
  code: { fontWeight: 700 },
  codeDetails: { fontSize: 7.5, color: '#6b7280', marginTop: 2 },
  grossText: { color: '#6b7280' },
  commissionText: { fontWeight: 700, color: BRAND_DARK },

  empty: { borderWidth: 1, borderStyle: 'dashed', borderColor: '#d1d5db', borderRadius: 8, backgroundColor: '#f9fafb', paddingVertical: 26, paddingHorizontal: 20, alignItems: 'center', marginBottom: 16 },
  emptyTitle: { fontSize: 13, fontWeight: 700, marginBottom: 6 },
  emptyText: { fontSize: 10, color: '#4b5563', textAlign: 'center', lineHeight: 1.5 },

  notes: { backgroundColor: '#f9fafb', borderRadius: 8, padding: 12 },
  notesTitle: { fontSize: 7.5, fontWeight: 700, letterSpacing: 0.6, textTransform: 'uppercase', color: '#6b7280', marginBottom: 5 },
  noteLine: { fontSize: 8.5, color: '#374151', lineHeight: 1.5, marginBottom: 2 },

  footer: { position: 'absolute', bottom: 26, left: 40, right: 40, flexDirection: 'row', justifyContent: 'space-between', fontSize: 7.5, color: '#9ca3af', borderTopWidth: 1, borderTopColor: '#f3f4f6', paddingTop: 8 },
});

function Tile({ label, value, sub, highlight = false }: { label: string; value: string; sub: string; highlight?: boolean }) {
  return (
    <View style={highlight ? [styles.tile, styles.tileHighlight] : styles.tile}>
      <Text style={highlight ? [styles.tileLabel, styles.onBrandLabel] : styles.tileLabel}>{label}</Text>
      <Text style={highlight ? [styles.tileValue, styles.onBrandValue] : styles.tileValue}>{value}</Text>
      <Text style={highlight ? [styles.tileSub, styles.onBrandSub] : styles.tileSub}>{sub}</Text>
    </View>
  );
}

function Row({ row }: { row: PartnerReportRow }) {
  const details = [row.office, row.agentName].filter(Boolean).join(' / ');
  return (
    <View style={styles.tableRow} wrap={false}>
      <Text style={styles.colMoveDate}>{formatDateInputFi(row.moveDate)}</Text>
      <Text style={styles.colCompleted}>{formatDateInputFi(row.completedDate)}</Text>
      <View style={styles.colCode}>
        <Text style={styles.code}>{row.code}</Text>
        {details ? <Text style={styles.codeDetails}>{details}</Text> : null}
      </View>
      <Text style={styles.colCustomer}>{row.initials}</Text>
      <Text style={styles.colNet}>{euro(row.finalPriceNet)}</Text>
      <Text style={[styles.colGross, styles.grossText]}>{euro(row.finalPriceGross)}</Text>
      <Text style={styles.colPercent}>{percent(row.commissionPercent)}</Text>
      <Text style={[styles.colCommission, styles.commissionText]}>{euro(row.commissionAmount)}</Text>
    </View>
  );
}

function SumRow({ label, totals, variant }: { label: string; totals: PartnerReportTotals; variant: 'subtotal' | 'total' }) {
  const rowStyle = variant === 'total' ? styles.totalRow : styles.subtotalRow;
  const text = variant === 'total' ? styles.totalText : styles.subtotalText;
  return (
    <View style={rowStyle} wrap={false}>
      <Text style={[styles.colLabelWide, text]}>{label}</Text>
      <Text style={[styles.colNet, text]}>{euro(totals.salesNet)}</Text>
      <Text style={[styles.colGross, text, styles.grossText]}>{euro(totals.salesGross)}</Text>
      <Text style={[styles.colPercent, text]} />
      <Text style={[styles.colCommission, text, variant === 'total' ? { color: BRAND_DARK } : {}]}>{euro(totals.commission)}</Text>
    </View>
  );
}

function PartnerReportPdfDocument({ report }: { report: PartnerReportData }) {
  const { totals } = report;
  const isEmpty = totals.count === 0;
  const percents = [...new Set(report.groups.flatMap((g) => g.rows.map((r) => r.commissionPercent)))];

  return (
    <Document
      title={`Välityspalkkioraportti ${report.periodLabel} – ${report.partner}`}
      author={siteConfig.brand.name}
      subject={`Välityspalkkioraportti ${report.partner} ${report.periodLabel}`}
      language="fi"
    >
      <Page size="A4" style={styles.page}>
        <View style={styles.accent} fixed />

        <View style={styles.headerRow}>
          <View>
            {/* eslint-disable-next-line jsx-a11y/alt-text */}
            <Image src={LOGO_PATH} style={styles.logo} />
            <Text style={styles.companyName}>{siteConfig.invoicePayee}</Text>
            <Text style={styles.muted}>Y-tunnus {siteConfig.businessId}</Text>
            <Text style={styles.muted}>{siteConfig.contact.phone.display}</Text>
            <Text style={styles.muted}>{siteConfig.contact.email}</Text>
          </View>
          <View style={styles.rightAlign}>
            <Text style={styles.eyebrow}>Välityspalkkioraportti</Text>
            <Text style={styles.docTitle}>{report.partner}</Text>
            <Text style={styles.period}>Jakso: {capitalize(report.periodLabel)}</Text>
            <Text style={styles.muted}>Laadittu {formatHelsinkiDate(new Date(report.generatedAt))}</Text>
          </View>
        </View>

        <Text style={styles.intro}>
          Alla {report.partner}n alennuskoodilla tehdyt muutot, jotka toteutuivat jaksolla {report.periodLabel}.
        </Text>

        {isEmpty ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>Ei toteutuneita muuttoja</Text>
            <Text style={styles.emptyText}>{partnerReportEmptyText(report)}</Text>
          </View>
        ) : (
          <>
            <View style={styles.tiles}>
              <Tile label="Toteutuneet muutot" value={String(totals.count)} sub="kpl jaksolla" />
              <Tile label="Myynti alv 0 %" value={euro(totals.salesNet)} sub={`sis. alv ${euro(totals.salesGross)}`} />
              <Tile
                label="Välityspalkkio"
                value={euro(totals.commission)}
                sub={percents.length === 1 ? `alv 0 % · ${percent(percents[0])} myynnistä` : 'alv 0 %'}
                highlight
              />
            </View>

            <View style={styles.table}>
              <View style={styles.tableHeaderRow} fixed>
                <Text style={[styles.th, styles.colMoveDate]}>Muuttopäivä</Text>
                <Text style={[styles.th, styles.colCompleted]}>Toteutunut</Text>
                <Text style={[styles.th, styles.colCode]}>Koodi</Text>
                <Text style={[styles.th, styles.colCustomer]}>Asiakas</Text>
                <Text style={[styles.th, styles.colNet]}>Hinta alv 0 %</Text>
                <Text style={[styles.th, styles.colGross]}>Sis. alv</Text>
                <Text style={[styles.th, styles.colPercent]}>%</Text>
                <Text style={[styles.th, styles.colCommission]}>Palkkio</Text>
              </View>
              {report.groups.map((group) => (
                <View key={group.label}>
                  {report.grouped && (
                    <View style={styles.groupRow} wrap={false} minPresenceAhead={30}>
                      <Text style={styles.groupLabel}>{group.label}</Text>
                    </View>
                  )}
                  {group.rows.map((row) => (
                    <Row key={row.leadId} row={row} />
                  ))}
                  {report.grouped && <SumRow label={`Välisumma (${movesLabel(group.totals.count)})`} totals={group.totals} variant="subtotal" />}
                </View>
              ))}
              <SumRow label={`Yhteensä (${movesLabel(totals.count)})`} totals={totals} variant="total" />
            </View>
          </>
        )}

        <View style={styles.notes} wrap={false}>
          <Text style={styles.notesTitle}>Huomioitavaa</Text>
          {!isEmpty && <Text style={styles.noteLine}>{partnerReportCommissionText(report)}</Text>}
          <Text style={styles.noteLine}>
            Raportissa ovat mukana vain {report.partner}n alennuskoodilla tehdyt muutot, jotka on kirjattu toteutuneiksi
            jaksolla {report.periodLabel} (Suomen aikaa). Perutut ja toteutumattomat varaukset eivät ole mukana.
          </Text>
          <Text style={styles.noteLine}>Asiakkaista näytetään tietosuojan vuoksi vain nimikirjaimet.</Text>
        </View>

        <View style={styles.footer} fixed>
          <Text>
            {siteConfig.invoicePayee} · Y-tunnus {siteConfig.businessId} · {siteConfig.contact.phone.display} · {siteConfig.contact.email} · muuttokone.fi
          </Text>
          <Text render={({ pageNumber, totalPages }) => `Sivu ${pageNumber}/${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}

export async function renderPartnerReportPdf(report: PartnerReportData): Promise<Buffer> {
  return renderToBuffer(<PartnerReportPdfDocument report={report} />);
}
