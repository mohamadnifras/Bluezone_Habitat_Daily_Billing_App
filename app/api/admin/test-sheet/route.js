import { NextResponse } from 'next/server';
const companiesLib = require('../../../../lib/companies');
const googleSheets = require('../../../../lib/google-sheets');
const security = require('../../../../lib/security');

export async function POST(request) {
  const csrf = security.verifyCsrfOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ success: false, error: csrf.error }, { status: 403 });
  }

  const auth = await companiesLib.authorizeSuperAdmin(request);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  try {
    const body = await request.json();
    const sheetId = String(body?.sheetId || '').trim();
    if (!sheetId) {
      return NextResponse.json({ configured: false, connected: false, error: 'Enter a Google Sheet ID to test.' }, { status: 400 });
    }

    const status = await googleSheets.testGoogleSheetsConnection({
      id: body?.companyId || 'test',
      name: body?.name || 'Sheet Test',
      sheetId
    });

    return NextResponse.json(status);
  } catch (error) {
    return NextResponse.json(
      { configured: false, connected: false, error: error.message },
      { status: 500 }
    );
  }
}

