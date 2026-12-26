const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const PORT = 3199;
const BASE = `http://127.0.0.1:${PORT}`;

function extractCookie(res) {
  const raw = res.headers.get('set-cookie') || '';
  const match = raw.match(/billing_company_session=([^;]+)/);
  return match ? `billing_company_session=${match[1]}` : '';
}

async function waitForServer(timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/auth`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise(r => setTimeout(r, 300));
  }
  throw new Error('Timed out waiting for Next.js server on port ' + PORT);
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bzh-http-e2e-'));
  const regPath = path.join(tmpDir, 'registry.json');

  const env = {
    ...process.env,
    NODE_ENV: 'test',
    PORT: String(PORT),
    REGISTRY_DATA_PATH: regPath,
    AUTH_SECRET: 'e2e-test-auth-secret-value-123456',
    SUPER_ADMIN_USERNAME: 'superadmin',
    SUPER_ADMIN_PASSWORD: 'SuperSecretAdminPassword#99',
    GOOGLE_SHEET_ID: '',
    REGISTRY_GOOGLE_SHEET_ID: '',
    GOOGLE_SERVICE_ACCOUNT_EMAIL: '',
    GOOGLE_PRIVATE_KEY: ''
  };

  const nextBin = path.join(process.cwd(), 'node_modules', 'next', 'dist', 'bin', 'next');
  const server = spawn(process.execPath, [nextBin, 'start', '-p', String(PORT), '-H', '127.0.0.1'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let serverLogs = '';
  server.stdout.on('data', d => { serverLogs += d.toString(); });
  server.stderr.on('data', d => { serverLogs += d.toString(); });

  try {
    await waitForServer();

    // 1. Pages load
    assert.strictEqual((await fetch(`${BASE}/`)).status, 200);
    assert.strictEqual((await fetch(`${BASE}/admin`)).status, 200);

    // 2. Unauthenticated state hides tenant companies & blocks protected APIs
    const authInit = await (await fetch(`${BASE}/api/auth`)).json();
    assert.strictEqual(authInit.authEnabled, true);
    assert.strictEqual(authInit.authenticated, false);
    assert.deepStrictEqual(authInit.companies, []);
    assert.strictEqual((await fetch(`${BASE}/api/bills`)).status, 401);
    assert.strictEqual((await fetch(`${BASE}/api/admin/companies`)).status, 401);

    // 3. Super Admin sign in
    const saLoginRes = await fetch(`${BASE}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'superadmin', password: 'SuperSecretAdminPassword#99' })
    });
    assert.strictEqual(saLoginRes.status, 200);
    const saCookie = extractCookie(saLoginRes);
    assert(saCookie, 'Expected signed session cookie');
    assert.strictEqual((await saLoginRes.json()).user.role, 'super_admin');

    // 4. Create, edit, deactivate & reactivate companies via Super Admin API
    const pngLogo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    assert.strictEqual((await fetch(`${BASE}/api/admin/companies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: saCookie },
      body: JSON.stringify({
        id: 'test-corp',
        name: 'Test Corp',
        shortCode: 'TSC',
        docPrefix: 'TSC/ACC/PA/01',
        costCentre: 'TEST CORP HQ',
        defaultRequestedBy: 'RAHUL',
        logo: pngLogo,
        sheetId: 'MOCK_SHEET_1'
      })
    })).status, 201);

    assert.strictEqual((await fetch(`${BASE}/api/admin/companies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: saCookie },
      body: JSON.stringify({
        id: 'second-corp',
        name: 'Second Corp',
        shortCode: 'SEC',
        sheetId: 'MOCK_SHEET_2'
      })
    })).status, 201);

    assert.strictEqual((await fetch(`${BASE}/api/admin/companies`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: saCookie },
      body: JSON.stringify({ id: 'second-corp', active: false })
    })).status, 200);
    assert.strictEqual((await fetch(`${BASE}/api/admin/companies`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: saCookie },
      body: JSON.stringify({ id: 'second-corp', active: true })
    })).status, 200);

    // 5. Super Admin switches company
    const switchRes = await fetch(`${BASE}/api/auth`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: saCookie },
      body: JSON.stringify({ companyId: 'test-corp' })
    });
    assert.strictEqual(switchRes.status, 200);
    assert.strictEqual((await switchRes.json()).activeCompanyId, 'test-corp');

    // 6. Create Company Admin & Employee + Reset Password
    assert.strictEqual((await fetch(`${BASE}/api/admin/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: saCookie },
      body: JSON.stringify({
        username: 'tc_admin',
        displayName: 'Test Corp Admin',
        password: 'CompanyAdminPass#1',
        role: 'company_admin',
        companyIds: ['test-corp']
      })
    })).status, 201);

    const u2Res = await fetch(`${BASE}/api/admin/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: saCookie },
      body: JSON.stringify({
        username: 'tc_emp',
        displayName: 'Test Corp Employee',
        password: 'EmployeePass#1',
        role: 'employee',
        companyIds: ['test-corp']
      })
    });
    assert.strictEqual(u2Res.status, 201);
    const u2Json = await u2Res.json();

    assert.strictEqual((await fetch(`${BASE}/api/admin/users`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: saCookie },
      body: JSON.stringify({ id: u2Json.user.id, newPassword: 'EmployeePass#2' })
    })).status, 200);

    // 7. Company Admin login & strict cross-company isolation
    const caLoginRes = await fetch(`${BASE}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'tc_admin', password: 'CompanyAdminPass#1' })
    });
    assert.strictEqual(caLoginRes.status, 200);
    const caCookie = extractCookie(caLoginRes);
    assert.deepStrictEqual((await caLoginRes.json()).companies.map(c => c.id), ['test-corp']);

    // Cross-company bills, Excel, backup, logs, and switch must return 403
    assert.strictEqual((await fetch(`${BASE}/api/bills?companyId=second-corp`, { headers: { Cookie: caCookie } })).status, 403);
    assert.strictEqual((await fetch(`${BASE}/api/export-excel?companyId=second-corp`, { headers: { Cookie: caCookie } })).status, 403);
    assert.strictEqual((await fetch(`${BASE}/api/backup?companyId=second-corp`, { headers: { Cookie: caCookie } })).status, 403);
    assert.strictEqual((await fetch(`${BASE}/api/admin/companies`, { headers: { Cookie: caCookie } })).status, 403);
    assert.strictEqual((await fetch(`${BASE}/api/admin/logs`, { headers: { Cookie: caCookie } })).status, 403);
    assert.strictEqual((await fetch(`${BASE}/api/auth`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: caCookie },
      body: JSON.stringify({ companyId: 'second-corp' })
    })).status, 403);

    // Cross-company backup restore mismatch must be rejected (400)
    assert.strictEqual((await fetch(`${BASE}/api/backup?companyId=test-corp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: caCookie },
      body: JSON.stringify({ companyId: 'test-corp', sourceCompanyId: 'second-corp', bills: [] })
    })).status, 400);

    // Allowed company Excel & Backup export
    const excelRes = await fetch(`${BASE}/api/export-excel?companyId=test-corp`, { headers: { Cookie: caCookie } });
    assert.strictEqual(excelRes.status, 200);
    assert(excelRes.headers.get('content-disposition').includes('Test_Corp_Daily_Billing_Database.xlsx'));
    const backupRes = await fetch(`${BASE}/api/backup?companyId=test-corp`, { headers: { Cookie: caCookie } });
    assert.strictEqual(backupRes.status, 200);
    assert.strictEqual((await backupRes.json()).companyId, 'test-corp');

    // 8. Employee login with reset password & RBAC restrictions
    const empLoginRes = await fetch(`${BASE}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'tc_emp', password: 'EmployeePass#2' })
    });
    assert.strictEqual(empLoginRes.status, 200);
    const empCookie = extractCookie(empLoginRes);

    assert.strictEqual((await fetch(`${BASE}/api/bills?id=x&companyId=test-corp`, {
      method: 'DELETE',
      headers: { Cookie: empCookie }
    })).status, 403);
    assert.strictEqual((await fetch(`${BASE}/api/backup?companyId=test-corp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: empCookie },
      body: JSON.stringify({ companyId: 'test-corp', bills: [] })
    })).status, 403);
    assert.strictEqual((await fetch(`${BASE}/api/admin/logs`, { headers: { Cookie: empCookie } })).status, 403);

    // 9. CSRF rejection on mismatched Origin
    assert.strictEqual((await fetch(`${BASE}/api/bills`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: caCookie, Origin: 'https://evil.example' },
      body: JSON.stringify({ companyId: 'test-corp', form: {}, items: [] })
    })).status, 403);

    // 10. Rate limit check on repeated failed logins
    let got429 = false;
    for (let i = 0; i < 8; i++) {
      const r = await fetch(`${BASE}/api/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'ratelimit_user', password: 'bad' })
      });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.strictEqual(got429, true);

    // 11. Super Admin Activity Logs verification
    const logsRes = await fetch(`${BASE}/api/admin/logs?companyId=system`, { headers: { Cookie: saCookie } });
    assert.strictEqual(logsRes.status, 200);
    const actions = new Set(((await logsRes.json()).logs || []).map(l => l.action));
    assert(actions.has('COMPANY_CREATED'));
    assert(actions.has('USER_CREATED'));
    assert(actions.has('PASSWORD_RESET'));
    assert(actions.has('UNAUTHORIZED_COMPANY_ACCESS'));
    assert(actions.has('UNAUTHORIZED_ADMIN_ACCESS'));

    console.log('ALL HTTP E2E REGRESSION TESTS PASSED (100% PASS).');
  } catch (err) {
    console.error('HTTP E2E FAILED:', err);
    console.error('Server logs:\n', serverLogs);
    process.exitCode = 1;
  } finally {
    server.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run();

