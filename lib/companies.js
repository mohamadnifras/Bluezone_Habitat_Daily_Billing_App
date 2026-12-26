const crypto = require('crypto');
const registryStore = require('./registry-store');
const security = require('./security');

const SESSION_COOKIE_NAME = 'billing_company_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

function getEnvSuperAdminConfig() {
  const password = (process.env.SUPER_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD || '').trim();
  const username = (process.env.SUPER_ADMIN_USERNAME || process.env.ADMIN_USERNAME || 'superadmin').trim().toLowerCase();
  if (!password) return null;
  return {
    id: 'env-super-admin',
    username,
    displayName: 'Super Admin',
    role: 'super_admin',
    companyIds: ['*'],
    active: true,
    isEnvSuperAdmin: true,
    password
  };
}

function getAuthSecret() {
  if (process.env.AUTH_SECRET?.trim()) {
    return process.env.AUTH_SECRET.trim();
  }
  const seed = process.env.GOOGLE_PRIVATE_KEY || process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || process.env.SUPER_ADMIN_PASSWORD || 'local-dev-billing-secret';
  return crypto.createHash('sha256').update(seed).digest('hex');
}

function signSession(payload) {
  const exp = payload.exp || (Date.now() + SESSION_TTL_MS);
  const fullPayload = { ...payload, exp };
  const data = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getAuthSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    return null;
  }
  const [data, sig] = token.split('.');
  if (!data || !sig) return null;

  const expectedSig = crypto.createHmac('sha256', getAuthSecret()).update(data).digest('base64url');
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCookiesFromHeader(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  cookieHeader.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  });
  return cookies;
}

function getSessionFromRequest(request) {
  const cookieHeader = request?.headers?.get ? request.headers.get('cookie') : '';
  const cookies = parseCookiesFromHeader(cookieHeader);
  return verifySessionToken(cookies[SESSION_COOKIE_NAME]);
}

function toPublicCompany(company, includeSheetConfig = true) {
  if (!company) return null;
  return {
    id: company.id,
    name: company.name,
    shortCode: company.shortCode,
    subtitle: company.subtitle,
    iconText: company.iconText,
    logo: company.logo,
    docPrefix: company.docPrefix,
    costCentre: company.costCentre,
    defaultRequestedBy: company.defaultRequestedBy,
    footerText: company.footerText,
    active: company.active !== false,
    ...(includeSheetConfig
      ? { sheetConfigured: Boolean(company.sheetId && company.sheetId !== 'your_google_sheet_id_here') }
      : {})
  };
}

function toPublicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    companyIds: user.companyIds || [],
    active: user.active !== false,
    createdAt: user.createdAt || '',
    updatedAt: user.updatedAt || '',
    lastLoginAt: user.lastLoginAt || ''
  };
}

async function isAuthEnabled() {
  const reg = await registryStore.loadRegistry();
  const hasActiveUsers = (reg.users || []).some(u => u.active !== false && u.passwordHash);
  const hasEnvAdmin = Boolean(getEnvSuperAdminConfig());
  return hasActiveUsers || hasEnvAdmin;
}

async function resolveLiveSessionUser(session) {
  if (!session || !session.userId) return null;

  const envAdmin = getEnvSuperAdminConfig();
  if (session.userId === 'env-super-admin') {
    if (!envAdmin) return null;
    return {
      id: envAdmin.id,
      username: envAdmin.username,
      displayName: envAdmin.displayName,
      role: 'super_admin',
      companyIds: ['*'],
      active: true
    };
  }

  const reg = await registryStore.loadRegistry();
  const user = (reg.users || []).find(u => u.id === session.userId);
  if (!user || user.active === false) {
    return null;
  }
  return user;
}

function userCanAccessCompany(user, company) {
  if (!company || company.active === false) return false;
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  return Array.isArray(user.companyIds) && user.companyIds.includes(company.id);
}

function getRequestedCompanyId(request) {
  try {
    const url = new URL(request.url);
    const qId = url.searchParams.get('companyId');
    if (qId) return qId.trim();
  } catch {
    // ignore
  }
  const headerId = request?.headers?.get ? request.headers.get('x-company-id') : null;
  return headerId ? headerId.trim() : null;
}

async function authenticateCredentials(username, password) {
  const cleanUser = String(username || '').trim().toLowerCase();
  const plainPass = String(password ?? '');

  if (!cleanUser || !plainPass) {
    return { ok: false, error: 'Username and password are required.' };
  }

  const reg = await registryStore.loadRegistry();
  const dbUser = (reg.users || []).find(u => u.username === cleanUser);
  if (dbUser) {
    if (dbUser.active === false) {
      return { ok: false, error: 'This user account is deactivated.' };
    }
    if (!security.verifyPassword(plainPass, dbUser.passwordHash)) {
      return { ok: false, error: 'Invalid username or password.' };
    }
    return { ok: true, user: dbUser, source: 'registry' };
  }

  const envAdmin = getEnvSuperAdminConfig();
  if (envAdmin && cleanUser === envAdmin.username) {
    if (security.constantTimeEqual(plainPass, envAdmin.password)) {
      return {
        ok: true,
        user: {
          id: envAdmin.id,
          username: envAdmin.username,
          displayName: envAdmin.displayName,
          role: 'super_admin',
          companyIds: ['*'],
          active: true
        },
        source: 'env'
      };
    }
    return { ok: false, error: 'Invalid username or password.' };
  }

  return { ok: false, error: 'Invalid username or password.' };
}

async function authorizeCompanyRequest(request, explicitCompanyId = null, allowedRoles = null) {
  const reg = await registryStore.loadRegistry();
  const companies = reg.companies || [];
  if (!companies.length) {
    return { ok: false, status: 500, error: 'No companies configured.' };
  }

  const authRequired = await isAuthEnabled();
  const session = getSessionFromRequest(request);
  const requestedId = explicitCompanyId || getRequestedCompanyId(request);

  if (!authRequired) {
    const activeCompanies = companies.filter(c => c.active !== false);
    const company = requestedId
      ? activeCompanies.find(c => c.id === requestedId)
      : (activeCompanies[0] || companies[0]);

    if (!company || company.active === false) {
      return { ok: false, status: 403, error: 'Company not found or deactivated.' };
    }

    return {
      ok: true,
      company,
      user: { id: 'local-open', username: 'local', displayName: 'Local User', role: 'company_admin', companyIds: [company.id] },
      role: 'company_admin',
      actor: company.name,
      authRequired: false
    };
  }

  const liveUser = await resolveLiveSessionUser(session);
  if (!liveUser) {
    return {
      ok: false,
      status: 401,
      requiresAuth: true,
      error: 'Authentication required. Please sign in.'
    };
  }

  if (Array.isArray(allowedRoles) && !allowedRoles.includes(liveUser.role)) {
    await registryStore.appendSystemLog({
      action: 'RBAC_DENIED',
      actor: liveUser.username,
      role: liveUser.role,
      companyId: requestedId || session?.activeCompanyId || '',
      details: `Role ${liveUser.role} denied access`
    });
    return {
      ok: false,
      status: 403,
      error: 'Insufficient permissions for this action.'
    };
  }

  const activeCompanies = companies.filter(c => c.active !== false);
  const accessible = activeCompanies.filter(c => userCanAccessCompany(liveUser, c));

  if (accessible.length === 0 && liveUser.role !== 'super_admin') {
    return {
      ok: false,
      status: 403,
      error: 'No active companies assigned to your account.'
    };
  }

  const targetId = requestedId || session?.activeCompanyId || accessible[0]?.id;
  const company = companies.find(c => c.id === targetId) || null;

  if (!company) {
    return { ok: false, status: 404, error: `Company "${targetId}" not found.` };
  }

  if (company.active === false) {
    return { ok: false, status: 403, error: `Company "${company.name}" is deactivated.` };
  }

  if (!userCanAccessCompany(liveUser, company)) {
    await registryStore.appendSystemLog({
      action: 'UNAUTHORIZED_COMPANY_ACCESS',
      actor: liveUser.username,
      role: liveUser.role,
      companyId: company.id,
      details: `Blocked cross-tenant access attempt to ${company.id}`
    });
    return {
      ok: false,
      status: 403,
      error: `Access denied for company "${company.name}".`
    };
  }

  return {
    ok: true,
    company,
    user: liveUser,
    role: liveUser.role,
    actor: liveUser.username,
    authRequired: true
  };
}

async function authorizeSuperAdmin(request) {
  const session = getSessionFromRequest(request);
  const liveUser = await resolveLiveSessionUser(session);
  if (!liveUser) {
    return { ok: false, status: 401, requiresAuth: true, error: 'Super Admin sign-in required.' };
  }
  if (liveUser.role !== 'super_admin') {
    await registryStore.appendSystemLog({
      action: 'UNAUTHORIZED_ADMIN_ACCESS',
      actor: liveUser.username,
      role: liveUser.role,
      details: 'Non-super-admin attempted access to Super Admin API'
    });
    return { ok: false, status: 403, error: 'Forbidden: Super Admin access required.' };
  }
  return { ok: true, user: liveUser, actor: liveUser.username };
}

module.exports = {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  getEnvSuperAdminConfig,
  signSession,
  verifySessionToken,
  getSessionFromRequest,
  toPublicCompany,
  toPublicUser,
  isAuthEnabled,
  resolveLiveSessionUser,
  userCanAccessCompany,
  getRequestedCompanyId,
  authenticateCredentials,
  authorizeCompanyRequest,
  authorizeSuperAdmin
};
