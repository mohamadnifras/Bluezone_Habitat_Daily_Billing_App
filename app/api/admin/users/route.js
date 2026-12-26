import { NextResponse } from 'next/server';
const companiesLib = require('../../../../lib/companies');
const registryStore = require('../../../../lib/registry-store');
const security = require('../../../../lib/security');

export async function GET(request) {
  const auth = await companiesLib.authorizeSuperAdmin(request);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  try {
    const reg = await registryStore.loadRegistry(true);
    return NextResponse.json({
      success: true,
      users: (reg.users || []).map(companiesLib.toPublicUser)
    });
  } catch (error) {
    return NextResponse.json(
      { success: false, error: 'Failed loading users: ' + error.message },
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
    const username = String(body?.username || '').trim().toLowerCase();
    const password = String(body?.password || '');
    const role = String(body?.role || 'employee').trim();
    const displayName = String(body?.displayName || username).trim();
    const companyIds = Array.isArray(body?.companyIds) ? body.companyIds : [];

    if (!username || username.length < 2) {
      return NextResponse.json({ success: false, error: 'Username must be at least 2 characters.' }, { status: 400 });
    }
    if (!password || password.length < 6) {
      return NextResponse.json({ success: false, error: 'Password must be at least 6 characters.' }, { status: 400 });
    }
    if (!registryStore.VALID_ROLES.has(role)) {
      return NextResponse.json({ success: false, error: 'Invalid role.' }, { status: 400 });
    }
    if (role !== 'super_admin' && companyIds.length === 0) {
      return NextResponse.json({ success: false, error: 'Assign at least one company to this user.' }, { status: 400 });
    }

    const passwordHash = security.hashPassword(password);
    const now = new Date().toISOString();

    const created = await registryStore.saveRegistry(reg => {
      if ((reg.users || []).some(u => u.username === username)) {
        const err = new Error(`Username "${username}" already exists.`);
        err.statusCode = 409;
        throw err;
      }

      const validCompanyIds = companyIds.filter(cid =>
        (reg.companies || []).some(c => c.id === cid)
      );
      if (role !== 'super_admin' && validCompanyIds.length === 0) {
        const err = new Error('Selected companies do not exist.');
        err.statusCode = 400;
        throw err;
      }

      const user = registryStore.normalizeUser({
        id: `usr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        username,
        displayName,
        passwordHash,
        role,
        companyIds: role === 'super_admin' ? ['*'] : validCompanyIds,
        active: body?.active === undefined ? true : Boolean(body.active),
        createdAt: now,
        updatedAt: now
      });

      reg.users.push(user);
      return user;
    });

    await registryStore.appendSystemLog({
      action: 'USER_CREATED',
      actor: auth.actor,
      role: 'super_admin',
      companyId: created.companyIds.join(','),
      target: created.username,
      details: `Created ${created.role} account "${created.username}"`
    });

    const reg = await registryStore.loadRegistry();
    return NextResponse.json({
      success: true,
      user: companiesLib.toPublicUser(created),
      users: (reg.users || []).map(companiesLib.toPublicUser)
    }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { success: false, error: error.message },
      { status: error?.statusCode || 500 }
    );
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
      return NextResponse.json({ success: false, error: 'User id is required.' }, { status: 400 });
    }

    if (id === auth.user.id && body?.active === false) {
      return NextResponse.json({ success: false, error: 'You cannot deactivate your own active session account.' }, { status: 400 });
    }

    if (body?.newPassword !== undefined && body.newPassword !== '') {
      if (String(body.newPassword).length < 6) {
        return NextResponse.json({ success: false, error: 'New password must be at least 6 characters.' }, { status: 400 });
      }
    }

    if (body?.role !== undefined && !registryStore.VALID_ROLES.has(body.role)) {
      return NextResponse.json({ success: false, error: 'Invalid role.' }, { status: 400 });
    }

    const now = new Date().toISOString();
    const result = await registryStore.saveRegistry(reg => {
      const idx = (reg.users || []).findIndex(u => u.id === id);
      if (idx === -1) {
        const err = new Error('User not found.');
        err.statusCode = 404;
        throw err;
      }

      const prev = reg.users[idx];
      const nextRole = body?.role !== undefined ? body.role : prev.role;
      let nextCompanyIds = prev.companyIds;
      if (Array.isArray(body?.companyIds)) {
        nextCompanyIds = body.companyIds.filter(cid =>
          (reg.companies || []).some(c => c.id === cid)
        );
      }

      const nextPasswordHash = (body?.newPassword !== undefined && body.newPassword !== '')
        ? security.hashPassword(String(body.newPassword))
        : prev.passwordHash;

      const next = registryStore.normalizeUser({
        ...prev,
        displayName: body?.displayName !== undefined ? String(body.displayName).trim() : prev.displayName,
        role: nextRole,
        companyIds: nextRole === 'super_admin' ? ['*'] : nextCompanyIds,
        active: body?.active !== undefined ? Boolean(body.active) : prev.active,
        passwordHash: nextPasswordHash,
        updatedAt: now
      });

      reg.users[idx] = next;
      return { prev, next, passwordReset: Boolean(body?.newPassword) };
    });

    const action = result.passwordReset ? 'PASSWORD_RESET' : 'USER_UPDATED';
    await registryStore.appendSystemLog({
      action,
      actor: auth.actor,
      role: 'super_admin',
      companyId: result.next.companyIds.join(','),
      target: result.next.username,
      details: result.passwordReset
        ? `Reset password for "${result.next.username}"`
        : `Updated user "${result.next.username}" (role=${result.next.role}, active=${result.next.active})`
    });

    const reg = await registryStore.loadRegistry();
    return NextResponse.json({
      success: true,
      user: companiesLib.toPublicUser(result.next),
      users: (reg.users || []).map(companiesLib.toPublicUser)
    });
  } catch (error) {
    return NextResponse.json(
      { success: false, error: error.message },
      { status: error?.statusCode || 500 }
    );
  }
}

