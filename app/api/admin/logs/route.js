import { NextResponse } from 'next/server';
const companiesLib = require('../../../../lib/companies');
const registryStore = require('../../../../lib/registry-store');
const googleSheets = require('../../../../lib/google-sheets');

export async function GET(request) {
  const auth = await companiesLib.authorizeSuperAdmin(request);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  try {
    const { searchParams } = new URL(request.url);
    const companyId = (searchParams.get('companyId') || 'all').trim();
    const limit = Math.min(500, Math.max(20, Number(searchParams.get('limit')) || 150));

    const reg = await registryStore.loadRegistry();
    const companies = reg.companies || [];

    let logs = [];
    if (companyId === 'system' || companyId === 'all') {
      const sysLogs = await registryStore.fetchSystemLogs(limit);
      logs = logs.concat(sysLogs);
    }

    if (companyId !== 'system') {
      const targetCompanies = companyId === 'all'
        ? companies.filter(c => googleSheets.isGoogleSheetsConfigured(c)).slice(0, 6)
        : companies.filter(c => c.id === companyId);

      const seenSheets = new Set();
      for (const comp of targetCompanies) {
        const sid = googleSheets.resolveSpreadsheetId(comp);
        if (!sid || !googleSheets.isGoogleSheetsConfigured(comp) || seenSheets.has(sid)) continue;
        seenSheets.add(sid);
        try {
          const compLogs = await googleSheets.fetchActivityLogs(comp, limit);
          logs = logs.concat(compLogs);
        } catch (err) {
          console.warn(`Could not load logs for ${comp.id}:`, err.message);
        }
      }
    }

    logs.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));

    return NextResponse.json({
      success: true,
      logs: logs.slice(0, limit)
    });
  } catch (error) {
    return NextResponse.json(
      { success: false, error: 'Failed loading activity logs: ' + error.message },
      { status: 500 }
    );
  }
}

