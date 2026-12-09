import { NextRequest, NextResponse } from 'next/server';
import { getOwnerSession } from '@/server/access';
import { prisma } from '@/server/db';
import { partnerReportPdfFilename } from '@/lib/partner-report-render';
import { reportData } from '@/server/partner-reports';
import { renderPartnerReportPdf } from '@/server/pdf/partner-report-pdf';

// Kumppaniraportti PDF:nä hallinnasta (sama tiedosto kuin sähköpostin liite). Avautuu selaimen
// PDF-katseluun (inline), josta sen voi myös tallentaa.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getOwnerSession();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await params;
  const report = await prisma.partnerReport.findUnique({ where: { id } });
  if (!report) {
    return NextResponse.json({ error: 'Raporttia ei löytynyt.' }, { status: 404 });
  }

  const data = reportData(report);
  const pdf = await renderPartnerReportPdf(data);
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${partnerReportPdfFilename(data)}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
