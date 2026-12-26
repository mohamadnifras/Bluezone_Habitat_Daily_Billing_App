import { NextResponse } from 'next/server';
const googleSheets = require('../../../lib/google-sheets');
const companiesLib = require('../../../lib/companies');
const security = require('../../../lib/security');

export async function GET(request) {
  try {
    const auth = await companiesLib.authorizeCompanyRequest(request);
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.error, requiresAuth: Boolean(auth.requiresAuth) },
        { status: auth.status }
      );
    }

    const { company, actor } = auth;
    let bills = [];
    if (googleSheets.isGoogleSheetsConfigured(company)) {
      bills = await googleSheets.fetchBillsFromGoogleSheets(company);
      await googleSheets.appendActivityLog(company, {
        action: 'EXPORT_BACKUP',
        actor,
        details: `Exported JSON backup (${bills.length} bills)`
      });
    }

    const backupPack = {
      application: `${company.name} Daily Accounts`,
      companyId: company.id,
      companyName: company.name,
      version: 2,
      exportedAt: new Date().toISOString(),
      bills
    };

    return NextResponse.json(backupPack);
  } catch (error) {
    console.error('Error generating backup:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to generate backup: ' + error.message },
      { status: 500 }
    );
  }
}

export async function POST(request) {
  const csrf = security.verifyCsrfOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ success: false, error: csrf.error }, { status: 403 });
  }

  try {
    const data = await request.json();
    const explicitCompanyId = data?.companyId ? String(data.companyId).trim() : null;
    const auth = await companiesLib.authorizeCompanyRequest(
      request,
      explicitCompanyId,
      ['super_admin', 'company_admin']
    );
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.error, requiresAuth: Boolean(auth.requiresAuth) },
        { status: auth.status }
      );
    }

    if (!data || !Array.isArray(data.bills)) {
      return NextResponse.json(
        { success: false, error: 'Invalid backup file format' },
        { status: 400 }
      );
    }

    const { company, actor } = auth;
    if (data.sourceCompanyId && data.sourceCompanyId !== company.id) {
      return NextResponse.json(
        { success: false, error: `Backup belongs to "${data.sourceCompanyId}", not "${company.id}".` },
        { status: 400 }
      );
    }

    if (!googleSheets.isGoogleSheetsConfigured(company)) {
      return NextResponse.json(
        { success: false, error: `Google Sheets is not configured for ${company.name}.` },
        { status: 500 }
      );
    }

    const spreadsheetId = googleSheets.resolveSpreadsheetId(company);
    const result = await googleSheets.withSheetLock(spreadsheetId || company.id, async () => {
      const currentBills = await googleSheets.fetchBillsFromGoogleSheets(company);
      const map = new Map(currentBills.map(b => [b.id, b]));

      let validCount = 0;
      data.bills.forEach(b => {
        if (b && b.id && b.form && Array.isArray(b.items)) {
          map.set(b.id, b);
          validCount++;
        }
      });

      const merged = Array.from(map.values()).sort((a, b) =>
        String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
      );

      await googleSheets.syncBillsToGoogleSheets(merged, company);
      return { validCount, merged };
    });

    await googleSheets.appendActivityLog(company, {
      action: 'IMPORT_BACKUP',
      actor,
      details: `Imported ${result.validCount} bills from JSON backup (total now ${result.merged.length})`
    });

    return NextResponse.json({
      success: true,
      companyId: company.id,
      importedCount: result.validCount,
      totalBills: result.merged.length,
      bills: result.merged
    });
  } catch (error) {
    console.error('Error importing backup:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to import backup: ' + error.message },
      { status: 500 }
    );
  }
}
