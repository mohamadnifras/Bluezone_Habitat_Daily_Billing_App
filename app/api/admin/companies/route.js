import { NextResponse } from 'next/server';
const companiesLib = require('../../../../lib/companies');
const registryStore = require('../../../../lib/registry-store');
const security = require('../../../../lib/security');

function toAdminCompany(c) {
  return {
    ...companiesLib.toPublicCompany(c, true),
    sheetId: c.sheetId || '',
    createdAt: c.createdAt || '',
    updatedAt: c.updatedAt || ''
  };
}

export async function GET(request) {
  const auth = await companiesLib.authorizeSuperAdmin(request);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  try {
    const reg = await registryStore.loadRegistry(true);
    return NextResponse.json({
      success: true,
      storageMode: registryStore.isRemoteRegistryEnabled() ? 'google_sheets' : 'local_file',
      companies: (reg.companies || []).map(toAdminCompany)
    });
  } catch (error) {
    return NextResponse.json(
      { success: false, error: 'Failed loading companies: ' + error.message },
      { status: 500 }
    );
  }
}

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
    const name = String(body?.name || '').trim();
    if (!name) {
      return NextResponse.json({ success: false, error: 'Company name is required.' }, { status: 400 });
    }

    const logo = security.validateLogoDataUrl(body?.logo || '');
    const id = registryStore.slugify(body?.id || name);
    const now = new Date().toISOString();

    const created = await registryStore.saveRegistry(reg => {
      if ((reg.companies || []).some(c => c.id === id)) {
        const err = new Error(`Company ID "${id}" already exists.`);
        err.statusCode = 409;
        throw err;
      }

      const comp = registryStore.normalizeCompany({
        id,
        name,
        shortCode: body?.shortCode,
        subtitle: body?.subtitle || 'Accounts Studio',
        iconText: body?.iconText,
        logo,
        docPrefix: body?.docPrefix,
        costCentre: body?.costCentre,
        defaultRequestedBy: body?.defaultRequestedBy ?? '',
        footerText: body?.footerText,
        sheetId: body?.sheetId || '',
        active: body?.active === undefined ? true : Boolean(body.active),
        createdAt: now,
        updatedAt: now
      });

      reg.companies.push(comp);
      return comp;
    });

    await registryStore.appendSystemLog({
      action: 'COMPANY_CREATED',
      actor: auth.actor,
      role: 'super_admin',
      companyId: created.id,
      target: created.name,
      details: `Created company "${created.name}" (${created.id})`
    });

    const reg = await registryStore.loadRegistry();
    return NextResponse.json({
      success: true,
      company: toAdminCompany(created),
      companies: (reg.companies || []).map(toAdminCompany)
    }, { status: 201 });
  } catch (error) {
    const status = error?.statusCode || (error.message?.includes('Logo') ? 400 : 500);
    return NextResponse.json({ success: false, error: error.message }, { status });
  }
}

export async function PATCH(request) {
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
    const id = String(body?.id || '').trim();
    if (!id) {
      return NextResponse.json({ success: false, error: 'Company id is required.' }, { status: 400 });
    }

    const logo = body?.logo !== undefined ? security.validateLogoDataUrl(body.logo) : undefined;
    const now = new Date().toISOString();

    const updated = await registryStore.saveRegistry(reg => {
      const idx = (reg.companies || []).findIndex(c => c.id === id);
      if (idx === -1) {
        const err = new Error(`Company "${id}" not found.`);
        err.statusCode = 404;
        throw err;
      }

      const prev = reg.companies[idx];
      const next = registryStore.normalizeCompany({
        ...prev,
        name: body?.name !== undefined ? String(body.name).trim() || prev.name : prev.name,
        shortCode: body?.shortCode !== undefined ? body.shortCode : prev.shortCode,
        subtitle: body?.subtitle !== undefined ? body.subtitle : prev.subtitle,
        iconText: body?.iconText !== undefined ? body.iconText : prev.iconText,
        logo: logo !== undefined ? logo : prev.logo,
        docPrefix: body?.docPrefix !== undefined ? body.docPrefix : prev.docPrefix,
        costCentre: body?.costCentre !== undefined ? body.costCentre : prev.costCentre,
        defaultRequestedBy: body?.defaultRequestedBy !== undefined ? body.defaultRequestedBy : prev.defaultRequestedBy,
        footerText: body?.footerText !== undefined ? body.footerText : prev.footerText,
        sheetId: body?.sheetId !== undefined ? String(body.sheetId).trim() : prev.sheetId,
        active: body?.active !== undefined ? Boolean(body.active) : prev.active,
        createdAt: prev.createdAt || now,
        updatedAt: now
      });

      reg.companies[idx] = next;
      return { prev, next };
    });

    const statusChanged = updated.prev.active !== updated.next.active;
    const action = statusChanged
      ? (updated.next.active ? 'COMPANY_ACTIVATED' : 'COMPANY_DEACTIVATED')
      : 'COMPANY_UPDATED';

    await registryStore.appendSystemLog({
      action,
      actor: auth.actor,
      role: 'super_admin',
      companyId: updated.next.id,
      target: updated.next.name,
      details: `${action.replace('_', ' ')} (${updated.next.id})`
    });

    const reg = await registryStore.loadRegistry();
    return NextResponse.json({
      success: true,
      company: toAdminCompany(updated.next),
      companies: (reg.companies || []).map(toAdminCompany)
    });
  } catch (error) {
    const status = error?.statusCode || (error.message?.includes('Logo') ? 400 : 500);
    return NextResponse.json({ success: false, error: error.message }, { status });
  }
}

