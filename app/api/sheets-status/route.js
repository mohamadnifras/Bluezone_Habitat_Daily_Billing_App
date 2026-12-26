import { NextResponse } from 'next/server';
const googleSheets = require('../../../lib/google-sheets');
const companiesLib = require('../../../lib/companies');

export async function GET(request) {
  try {
    const auth = await companiesLib.authorizeCompanyRequest(request);
    if (!auth.ok) {
      return NextResponse.json(
        {
          configured: false,
          connected: false,
          requiresAuth: Boolean(auth.requiresAuth),
          error: auth.error
        },
        { status: auth.status }
      );
    }

    const status = await googleSheets.testGoogleSheetsConnection(auth.company);
    return NextResponse.json(status);
  } catch (err) {
    return NextResponse.json(
      {
        configured: false,
        connected: false,
        error: err.message
      },
      { status: 500 }
    );
  }
}
