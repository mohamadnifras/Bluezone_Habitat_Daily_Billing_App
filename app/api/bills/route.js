import { NextResponse } from 'next/server';
const googleSheets = require('../../../lib/google-sheets');
const db = require('../../../lib/excel-db');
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

    const { company } = auth;
    if (!googleSheets.isGoogleSheetsConfigured(company)) {
      return NextResponse.json(
        { success: false, error: `Google Sheets is not configured for ${company.name}.` },
        { status: 500 }
      );
    }

    const bills = await googleSheets.fetchBillsFromGoogleSheets(company);

    const totalAmount = bills.reduce((sum, b) => {
      const totals = db.calculateBillTotals(b);
      return sum + totals.netPayable;
    }, 0);

    return NextResponse.json({
      success: true,
      source: 'google_sheets',
      companyId: company.id,
      bills,
      stats: {
        totalBills: bills.length,
        totalAmount: Math.round(totalAmount * 100) / 100
      }
    });
  } catch (error) {
    console.error('Error fetching bills from Google Sheets:', error);
    return NextResponse.json(
      { success: false, error: 'Google Sheets fetch failed: ' + error.message },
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
    const body = await request.json();
    const explicitCompanyId = body?.companyId ? String(body.companyId).trim() : null;
    const auth = await companiesLib.authorizeCompanyRequest(
      request,
      explicitCompanyId,
      ['super_admin', 'company_admin', 'employee']
    );
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.error, requiresAuth: Boolean(auth.requiresAuth) },
        { status: auth.status }
      );
    }

    if (!body || !body.form || !Array.isArray(body.items)) {
      return NextResponse.json(
        { success: false, error: 'Invalid bill payload format' },
        { status: 400 }
      );
    }

    const { company, actor } = auth;
    if (!googleSheets.isGoogleSheetsConfigured(company)) {
      return NextResponse.json(
        { success: false, error: `Google Sheets is not configured for ${company.name}.` },
        { status: 500 }
      );
    }

    const { savedBill, allBills, isUpdate } = await googleSheets.upsertBillInGoogleSheets(body, company);
    const savedTotals = db.calculateBillTotals(savedBill);

    await googleSheets.appendActivityLog(company, {
      action: isUpdate ? 'UPDATE_BILL' : 'CREATE_BILL',
      billId: savedBill.id,
      requestNo: savedBill.form?.requestNumber || '',
      actor: `${actor} (${savedBill.form?.requestedBy || ''})`.trim(),
      netPayable: savedTotals.netPayable,
      details: `${isUpdate ? 'Updated' : 'Created'} bill with ${savedBill.items.length} item(s)`
    });

    const totalAmount = allBills.reduce((sum, b) => {
      const totals = db.calculateBillTotals(b);
      return sum + totals.netPayable;
    }, 0);

    return NextResponse.json({
      success: true,
      googleSheetsSynced: true,
      companyId: company.id,
      bill: savedBill,
      bills: allBills,
      stats: {
        totalBills: allBills.length,
        totalAmount: Math.round(totalAmount * 100) / 100
      }
    });
  } catch (error) {
    const status = error?.statusCode === 409 ? 409 : 500;
    if (status === 500) {
      console.error('Error saving bill to Google Sheets:', error);
    }
    return NextResponse.json(
      { success: false, error: status === 409 ? error.message : 'Google Sheets save failed: ' + error.message },
      { status }
    );
  }
}

export async function DELETE(request) {
  const csrf = security.verifyCsrfOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ success: false, error: csrf.error }, { status: 403 });
  }

  try {
    const auth = await companiesLib.authorizeCompanyRequest(
      request,
      null,
      ['super_admin', 'company_admin']
    );
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.error, requiresAuth: Boolean(auth.requiresAuth) },
        { status: auth.status }
      );
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { success: false, error: 'Missing bill id' },
        { status: 400 }
      );
    }

    const { company, actor } = auth;
    if (!googleSheets.isGoogleSheetsConfigured(company)) {
      return NextResponse.json(
        { success: false, error: `Google Sheets is not configured for ${company.name}.` },
        { status: 500 }
      );
    }

    const { deleted, deletedBill, allBills } = await googleSheets.deleteBillFromGoogleSheets(id, company);

    if (deleted && deletedBill) {
      const deletedTotals = db.calculateBillTotals(deletedBill);
      await googleSheets.appendActivityLog(company, {
        action: 'DELETE_BILL',
        billId: deletedBill.id,
        requestNo: deletedBill.form?.requestNumber || '',
        actor,
        netPayable: deletedTotals.netPayable,
        details: `Deleted bill #${deletedBill.form?.requestNumber || deletedBill.id}`
      });
    }

    const totalAmount = allBills.reduce((sum, b) => {
      const totals = db.calculateBillTotals(b);
      return sum + totals.netPayable;
    }, 0);

    return NextResponse.json({
      success: true,
      companyId: company.id,
      deleted,
      bills: allBills,
      stats: {
        totalBills: allBills.length,
        totalAmount: Math.round(totalAmount * 100) / 100
      }
    });
  } catch (error) {
    console.error('Error deleting bill from Google Sheets:', error);
    return NextResponse.json(
      { success: false, error: 'Google Sheets delete failed: ' + error.message },
      { status: 500 }
    );
  }
}
