import { NextResponse } from 'next/server';
const googleSheets = require('../../../lib/google-sheets');
const db = require('../../../lib/excel-db');
const companiesLib = require('../../../lib/companies');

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
      try {
        bills = await googleSheets.fetchBillsFromGoogleSheets(company);
        await googleSheets.appendActivityLog(company, {
          action: 'EXPORT_EXCEL',
          actor,
          details: `Exported Excel workbook (${bills.length} bills)`
        });
      } catch (err) {
        console.error('Failed to fetch from Google Sheets for Excel export:', err.message);
      }
    }

    const fileBuffer = db.generateExcelBuffer(bills, company);
    const safeName = (company.name || 'Company')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');

    return new Response(fileBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${safeName}_Daily_Billing_Database.xlsx"`
      }
    });
  } catch (error) {
    console.error('Error exporting Excel file:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to generate Excel download: ' + error.message },
      { status: 500 }
    );
  }
}
