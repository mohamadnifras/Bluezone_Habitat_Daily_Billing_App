import { NextResponse } from 'next/server';
const companiesLib = require('../../../lib/companies');
const registryStore = require('../../../lib/registry-store');
const googleSheets = require('../../../lib/google-sheets');
const security = require('../../../lib/security');

async function buildAuthPayload(session) {
  const reg = await registryStore.loadRegistry();
  const authEnabled = await companiesLib.isAuthEnabled();
  const allActive = (reg.companies || []).filter(c => c.active !== false);

  if (!authEnabled) {
    const publicList = allActive.map(c => ({
      ...companiesLib.toPublicCompany(c),
      unlocked: true
    }));
    const activeCompanyId = session?.activeCompanyId && publicList.some(c => c.id === session.activeCompanyId)
      ? session.activeCompanyId
      : (publicList[0]?.id || null);

    return {
      success: true,
      authEnabled: false,
      authenticated: true,
      user: {
        id: 'local-open',
        username: 'local',
        displayName: 'Local Workspace',
        role: 'company_admin',
        companyIds: publicList.map(c => c.id)
      },
      activeCompanyId,
      companies: publicList
    };
  }

  const liveUser = await companiesLib.resolveLiveSessionUser(session);
  if (!liveUser) {
    return {
      success: true,
      authEnabled: true,
      authenticated: false,
      user: null,
      activeCompanyId: null,
      companies: []
    };
  }

  const accessible = allActive
    .filter(c => companiesLib.userCanAccessCompany(liveUser, c))
    .map(c => ({
      ...companiesLib.toPublicCompany(c),
      unlocked: true
    }));

  const activeCompanyId = session?.activeCompanyId && accessible.some(c => c.id === session.activeCompanyId)
    ? session.activeCompanyId
    : (accessible[0]?.id || null);

  return {
    success: true,
    authEnabled: true,
    authenticated: true,
    user: companiesLib.toPublicUser(liveUser),
    activeCompanyId,
    companies: accessible
  };
}

function setSessionCookie(response, sessionPayload) {
  const token = companiesLib.signSession(sessionPayload);
  response.cookies.set(companiesLib.SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(companiesLib.SESSION_TTL_MS / 1000),
    secure: process.env.NODE_ENV === 'production'
  });
}

export async function GET(request) {
  try {
    const session = companiesLib.getSessionFromRequest(request);
    const payload = await buildAuthPayload(session);
    return NextResponse.json(payload);
  } catch (error) {
    return NextResponse.json(
      { success: false, error: 'Failed to check auth state: ' + error.message },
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
    const username = String(body?.username || '').trim().toLowerCase();
    const password = String(body?.password ?? '');

    const rl = security.checkRateLimit(request, username);
    if (!rl.allowed) {
      return NextResponse.json(
        { success: false, error: `Too many failed login attempts. Try again in ${rl.retryAfterSec}s.` },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
      );
    }

    const authResult = await companiesLib.authenticateCredentials(username, password);
    if (!authResult.ok) {
      security.recordLoginFailure(request, username);
      await registryStore.appendSystemLog({
        action: 'LOGIN_FAILED',
        actor: username || 'unknown',
        details: authResult.error
      });
      return NextResponse.json(
        { success: false, error: authResult.error },
        { status: 401 }
      );
    }

    security.clearLoginFailures(request, username);
    const user = authResult.user;

    const reg = await registryStore.loadRegistry();
    const activeCompanies = (reg.companies || []).filter(c => c.active !== false);
    const accessible = activeCompanies.filter(c => companiesLib.userCanAccessCompany(user, c));

    if (accessible.length === 0 && user.role !== 'super_admin') {
      return NextResponse.json(
        { success: false, error: 'No active companies are assigned to your account.' },
        { status: 403 }
      );
    }

    const requestedCompanyId = String(body?.companyId || '').trim();
    const targetCompany = (requestedCompanyId && accessible.find(c => c.id === requestedCompanyId))
      || accessible[0]
      || null;

    if (authResult.source === 'registry') {
      await registryStore.saveRegistry(r => {
        const u = (r.users || []).find(item => item.id === user.id);
        if (u) u.lastLoginAt = new Date().toISOString();
      });
    }

    const nextSession = {
      userId: user.id,
      username: user.username,
      role: user.role,
      activeCompanyId: targetCompany?.id || null,
      exp: Date.now() + companiesLib.SESSION_TTL_MS
    };

    await registryStore.appendSystemLog({
      action: 'LOGIN_SUCCESS',
      actor: user.username,
      role: user.role,
      companyId: targetCompany?.id || '',
      details: `Signed in (${user.role})`
    });

    if (targetCompany && googleSheets.isGoogleSheetsConfigured(targetCompany)) {
      await googleSheets.appendActivityLog(targetCompany, {
        action: 'LOGIN_SUCCESS',
        actor: user.username,
        details: `Signed in (${user.role})`
      });
    }

    const payload = await buildAuthPayload(nextSession);
    const res = NextResponse.json(payload);
    setSessionCookie(res, nextSession);
    return res;
  } catch (error) {
    return NextResponse.json(
      { success: false, error: 'Authentication failed: ' + error.message },
      { status: 500 }
    );
  }
}

export async function PATCH(request) {
  const csrf = security.verifyCsrfOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ success: false, error: csrf.error }, { status: 403 });
  }

  try {
    const body = await request.json();
    const companyId = String(body?.companyId || '').trim();
    if (!companyId) {
      return NextResponse.json({ success: false, error: 'Missing companyId' }, { status: 400 });
    }

    const auth = await companiesLib.authorizeCompanyRequest(request, companyId);
    if (!auth.ok) {
      return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
    }

    const existingSession = companiesLib.getSessionFromRequest(request);
    if (!auth.authRequired) {
      const payload = await buildAuthPayload({ activeCompanyId: auth.company.id });
      return NextResponse.json(payload);
    }

    const nextSession = {
      ...existingSession,
      userId: auth.user.id,
      username: auth.user.username,
      role: auth.user.role,
      activeCompanyId: auth.company.id,
      exp: existingSession?.exp || (Date.now() + companiesLib.SESSION_TTL_MS)
    };

    const payload = await buildAuthPayload(nextSession);
    const res = NextResponse.json(payload);
    setSessionCookie(res, nextSession);
    return res;
  } catch (error) {
    return NextResponse.json(
      { success: false, error: 'Failed switching company: ' + error.message },
      { status: 500 }
    );
  }
}

export async function DELETE(request) {
  const csrf = security.verifyCsrfOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ success: false, error: csrf.error }, { status: 403 });
  }

  try {
    const session = companiesLib.getSessionFromRequest(request);
    const liveUser = await companiesLib.resolveLiveSessionUser(session);
    const activeId = companiesLib.getRequestedCompanyId(request) || session?.activeCompanyId;

    if (liveUser) {
      await registryStore.appendSystemLog({
        action: 'LOGOUT',
        actor: liveUser.username,
        role: liveUser.role,
        companyId: activeId || '',
        details: 'Signed out'
      });
    }

    if (activeId) {
      const reg = await registryStore.loadRegistry();
      const company = (reg.companies || []).find(c => c.id === activeId);
      if (company && googleSheets.isGoogleSheetsConfigured(company)) {
        await googleSheets.appendActivityLog(company, {
          action: 'LOGOUT',
          actor: liveUser?.username || company.name,
          details: 'Signed out'
        });
      }
    }

    const payload = await buildAuthPayload(null);
    const res = NextResponse.json(payload);
    res.cookies.set(companiesLib.SESSION_COOKIE_NAME, '', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
      secure: process.env.NODE_ENV === 'production'
    });
    return res;
  } catch (error) {
    return NextResponse.json(
      { success: false, error: 'Logout failed: ' + error.message },
      { status: 500 }
    );
  }
}
