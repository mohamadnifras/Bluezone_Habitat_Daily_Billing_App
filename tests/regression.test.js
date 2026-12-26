const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

// Isolate test registry in OS temp directory so production files and sheets are never touched
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bzh-billing-test-'));
process.env.REGISTRY_DATA_PATH = path.join(tmpDir, 'registry.json');
process.env.AUTH_SECRET = 'test-auth-secret-key-for-regression-suite';
process.env.SUPER_ADMIN_USERNAME = 'superadmin';
process.env.SUPER_ADMIN_PASSWORD = 'SuperStrongPassword!123';

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = 'test-sa@example.iam.gserviceaccount.com';
process.env.GOOGLE_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
delete process.env.GOOGLE_SHEET_ID;
delete process.env.REGISTRY_GOOGLE_SHEET_ID;

const security = require('../lib/security');
const registryStore = require('../lib/registry-store');
const companiesLib = require('../lib/companies');
const googleSheets = require('../lib/google-sheets');
const excelDb = require('../lib/excel-db');

function installMockGoogleSheetsFetch() {
  const spreadsheets = new Map();
  const ensureBook = (id) => {
    if (!spreadsheets.has(id)) {
      spreadsheets.set(id, {
        title: `Mock Sheet ${id}`,
        sheets: new Map([['Sheet1', []]])
      });
    }
    return spreadsheets.get(id);
  };
  ensureBook('TEST_SHEET_A');
  ensureBook('TEST_SHEET_B');

  const parseRange = (rangeStr) => {
    const [tab, cells] = rangeStr.split('!');
    return { tab, cells: cells || 'A1:Z' };
  };

  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    const method = String(opts.method || 'GET').toUpperCase();

    if (u.startsWith('https://oauth2.googleapis.com/token')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'mock-access-token', expires_in: 3600 })
      };
    }

    const sheetMatch = u.match(/^https:\/\/sheets\.googleapis\.com\/v4\/spreadsheets\/([^/?:]+)(.*)$/);
    if (!sheetMatch) {
      throw new Error('Unexpected fetch URL in isolated test: ' + u);
    }

    const spreadsheetId = decodeURIComponent(sheetMatch[1]);
    const suffix = sheetMatch[2] || '';
    if (!spreadsheets.has(spreadsheetId)) {
      return { ok: false, status: 404, text: async () => 'Not found' };
    }
    const book = spreadsheets.get(spreadsheetId);

    if (method === 'GET' && suffix.startsWith('?fields=')) {
      if (suffix.includes('properties.title')) {
        return { ok: true, status: 200, json: async () => ({ properties: { title: book.title } }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sheets: Array.from(book.sheets.keys()).map(title => ({ properties: { title } }))
        })
      };
    }

    if (method === 'POST' && suffix === ':batchUpdate') {
      const body = JSON.parse(opts.body || '{}');
      for (const req of body.requests || []) {
        if (req.addSheet?.properties?.title) {
          const title = req.addSheet.properties.title;
          if (!book.sheets.has(title)) book.sheets.set(title, []);
        }
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }

    if (method === 'GET' && suffix.startsWith('/values:batchGet')) {
      const urlObj = new URL(u);
      const ranges = urlObj.searchParams.getAll('ranges');
      const valueRanges = ranges.map(r => {
        const { tab, cells } = parseRange(r);
        const rows = book.sheets.get(tab) || [];
        const startRow = cells.includes('A2') ? 1 : 0;
        const endHeaderOnly = cells.endsWith('1') && !cells.endsWith('11');
        const sliced = endHeaderOnly ? rows.slice(0, 1) : rows.slice(startRow);
        return { range: r, values: sliced };
      });
      return { ok: true, status: 200, json: async () => ({ valueRanges }) };
    }

    if (method === 'POST' && suffix === '/values:batchClear') {
      const body = JSON.parse(opts.body || '{}');
      for (const r of body.ranges || []) {
        const { tab } = parseRange(r);
        const existing = book.sheets.get(tab) || [];
        book.sheets.set(tab, existing.slice(0, 1));
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }

    if (method === 'POST' && suffix === '/values:batchUpdate') {
      const body = JSON.parse(opts.body || '{}');
      for (const item of body.data || []) {
        const { tab, cells } = parseRange(item.range);
        if (!book.sheets.has(tab)) book.sheets.set(tab, []);
        const rows = book.sheets.get(tab);
        if (cells.includes('A1:')) {
          rows[0] = item.values[0];
        } else {
          const header = rows[0] || [];
          book.sheets.set(tab, [header, ...(item.values || [])]);
        }
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }

    if (method === 'POST' && suffix.includes(':append')) {
      const tabMatch = suffix.match(/^\/values\/([^!]+)!/);
      const tab = tabMatch ? decodeURIComponent(tabMatch[1]) : 'Activity_Logs';
      if (!book.sheets.has(tab)) book.sheets.set(tab, []);
      const body = JSON.parse(opts.body || '{}');
      const rows = book.sheets.get(tab);
      for (const row of body.values || []) {
        rows.push(row);
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }

    if (method === 'GET' && suffix.startsWith('/values/')) {
      const tabMatch = suffix.match(/^\/values\/([^!]+)!/);
      const tab = tabMatch ? decodeURIComponent(tabMatch[1]) : '';
      const rows = book.sheets.get(tab) || [];
      return { ok: true, status: 200, json: async () => ({ values: rows.slice(1) }) };
    }

    return { ok: false, status: 400, text: async () => 'Unhandled mock route: ' + u };
  };

  return spreadsheets;
}

function makeMockRequest({ method = 'GET', url = 'http://localhost:3000/api/bills', cookie = '', headers = {} } = {}) {
  const hdrs = new Map();
  if (cookie) hdrs.set('cookie', cookie);
  for (const [k, v] of Object.entries(headers)) {
    hdrs.set(k.toLowerCase(), v);
  }
  return {
    method,
    url,
    headers: {
      get: (name) => hdrs.get(String(name).toLowerCase()) || null
    }
  };
}

async function runTests() {
  const mockBooks = installMockGoogleSheetsFetch();
  console.log('Running isolated multi-company & security regression tests...');

  // 1. Password hashing & verification
  const hash = security.hashPassword('MySecretPass#1');
  assert(hash.startsWith('scrypt$'));
  assert.strictEqual(security.verifyPassword('MySecretPass#1', hash), true);
  assert.strictEqual(security.verifyPassword('WrongPass', hash), false);

  // 2. CSRF protection
  assert.strictEqual(
    security.verifyCsrfOrigin(makeMockRequest({ method: 'POST', headers: { host: 'localhost:3000', origin: 'http://localhost:3000' } })).ok,
    true
  );
  assert.strictEqual(
    security.verifyCsrfOrigin(makeMockRequest({ method: 'POST', headers: { host: 'localhost:3000', origin: 'https://evil.example' } })).ok,
    false
  );
  assert.strictEqual(
    security.verifyCsrfOrigin(makeMockRequest({ method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } })).ok,
    false
  );

  // 3. Logo validation (PNG allowed, SVG blocked)
  const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  assert.strictEqual(security.validateLogoDataUrl(validPng), validPng);
  assert.throws(() => security.validateLogoDataUrl('data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4='), /PNG, JPEG/);

  // 4. Rate limiting
  security.resetAllRateLimits();
  const rlReq = makeMockRequest({ method: 'POST', headers: { 'x-forwarded-for': '10.0.0.5' } });
  for (let i = 0; i < 7; i++) {
    assert.strictEqual(security.checkRateLimit(rlReq, 'alice').allowed, true);
    security.recordLoginFailure(rlReq, 'alice');
  }
  assert.strictEqual(security.checkRateLimit(rlReq, 'alice').allowed, false);
  security.clearLoginFailures(rlReq, 'alice');
  assert.strictEqual(security.checkRateLimit(rlReq, 'alice').allowed, true);

  // 5. Persistent Registry & seed preservation
  const initialReg = await registryStore.loadRegistry(true);
  assert(initialReg.companies.some(c => c.id === 'bluezone-habitat'));

  await registryStore.saveRegistry(reg => {
    reg.companies.push(registryStore.normalizeCompany({
      id: 'alpha-co',
      name: 'Alpha Co',
      shortCode: 'ALP',
      docPrefix: 'ALP/ACC/PA/01',
      logo: validPng,
      sheetId: 'TEST_SHEET_A',
      active: true
    }));
    reg.companies.push(registryStore.normalizeCompany({
      id: 'beta-co',
      name: 'Beta Co',
      shortCode: 'BET',
      docPrefix: 'BET/ACC/PA/01',
      sheetId: 'TEST_SHEET_B',
      active: true
    }));
    reg.users.push(registryStore.normalizeUser({
      id: 'usr-alpha-admin',
      username: 'alpha_admin',
      displayName: 'Alpha Admin',
      passwordHash: security.hashPassword('AlphaPass123'),
      role: 'company_admin',
      companyIds: ['alpha-co'],
      active: true
    }));
    reg.users.push(registryStore.normalizeUser({
      id: 'usr-alpha-emp',
      username: 'alpha_emp',
      displayName: 'Alpha Employee',
      passwordHash: security.hashPassword('EmpPass123'),
      role: 'employee',
      companyIds: ['alpha-co'],
      active: true
    }));
  });

  registryStore.clearRegistryCache();
  const reloaded = await registryStore.loadRegistry();
  assert(reloaded.companies.some(c => c.id === 'alpha-co' && c.logo === validPng));
  assert(reloaded.companies.some(c => c.id === 'beta-co'));

  // 6. Auth, RBAC, Tenant Isolation & Session Expiry
  const saAuth = await companiesLib.authenticateCredentials('superadmin', 'SuperStrongPassword!123');
  assert.strictEqual(saAuth.ok, true);
  assert.strictEqual(saAuth.user.role, 'super_admin');

  const alphaAdminAuth = await companiesLib.authenticateCredentials('alpha_admin', 'AlphaPass123');
  assert.strictEqual(alphaAdminAuth.ok, true);

  const empAuth = await companiesLib.authenticateCredentials('alpha_emp', 'EmpPass123');
  assert.strictEqual(empAuth.ok, true);

  const alphaToken = companiesLib.signSession({
    userId: alphaAdminAuth.user.id,
    username: 'alpha_admin',
    role: 'company_admin',
    activeCompanyId: 'alpha-co'
  });
  const alphaCookie = `${companiesLib.SESSION_COOKIE_NAME}=${alphaToken}`;

  assert.strictEqual(
    (await companiesLib.authorizeCompanyRequest(
      makeMockRequest({ url: 'http://localhost:3000/api/bills?companyId=alpha-co', cookie: alphaCookie })
    )).ok,
    true
  );
  assert.strictEqual(
    (await companiesLib.authorizeCompanyRequest(
      makeMockRequest({ url: 'http://localhost:3000/api/bills?companyId=beta-co', cookie: alphaCookie })
    )).status,
    403
  );
  assert.strictEqual(
    (await companiesLib.authorizeSuperAdmin(makeMockRequest({ cookie: alphaCookie }))).status,
    403
  );

  const empToken = companiesLib.signSession({
    userId: empAuth.user.id,
    username: 'alpha_emp',
    role: 'employee',
    activeCompanyId: 'alpha-co'
  });
  const empCookie = `${companiesLib.SESSION_COOKIE_NAME}=${empToken}`;
  assert.strictEqual(
    (await companiesLib.authorizeCompanyRequest(
      makeMockRequest({ url: 'http://localhost:3000/api/bills?companyId=alpha-co', cookie: empCookie }),
      null,
      ['super_admin', 'company_admin', 'employee']
    )).ok,
    true
  );
  assert.strictEqual(
    (await companiesLib.authorizeCompanyRequest(
      makeMockRequest({ url: 'http://localhost:3000/api/bills?companyId=alpha-co', cookie: empCookie }),
      null,
      ['super_admin', 'company_admin']
    )).status,
    403
  );

  const expiredToken = companiesLib.signSession({
    userId: alphaAdminAuth.user.id,
    username: 'alpha_admin',
    role: 'company_admin',
    exp: Date.now() - 1000
  });
  assert.strictEqual(companiesLib.verifySessionToken(expiredToken), null);

  await registryStore.saveRegistry(reg => {
    reg.companies.find(x => x.id === 'alpha-co').active = false;
  });
  assert.strictEqual(
    (await companiesLib.authorizeCompanyRequest(
      makeMockRequest({ url: 'http://localhost:3000/api/bills?companyId=alpha-co', cookie: alphaCookie })
    )).status,
    403
  );
  await registryStore.saveRegistry(reg => {
    reg.companies.find(x => x.id === 'alpha-co').active = true;
  });

  // 7. Isolated Google Sheets CRUD, Concurrent Writes, Duplicate Prevention, Activity Logs & Excel Export
  const alphaComp = reloaded.companies.find(c => c.id === 'alpha-co');
  const betaComp = reloaded.companies.find(c => c.id === 'beta-co');

  const connA = await googleSheets.testGoogleSheetsConnection(alphaComp);
  assert.strictEqual(connA.connected, true);

  const [res1, res2] = await Promise.all([
    googleSheets.upsertBillInGoogleSheets({
      form: { requestNumber: '101', requestDate: '2026-12-25', requestedBy: 'UserA', taxAmount: '10' },
      items: [{ desc: 'Cement', date: '2026-12-25', amount: 500 }]
    }, alphaComp),
    googleSheets.upsertBillInGoogleSheets({
      form: { requestNumber: '102', requestDate: '2026-12-25', requestedBy: 'UserB', taxAmount: '0' },
      items: [{ desc: 'Sand', date: '2026-12-25', amount: 300 }]
    }, alphaComp)
  ]);
  assert(res1.savedBill.id && res2.savedBill.id);

  const alphaBills = await googleSheets.fetchBillsFromGoogleSheets(alphaComp);
  assert.strictEqual(alphaBills.length, 2);

  let duplicateRejected = false;
  try {
    await googleSheets.upsertBillInGoogleSheets({
      form: { requestNumber: '101', requestDate: '2026-12-25', requestedBy: 'DupUser' },
      items: [{ desc: 'Dup', date: '2026-12-25', amount: 100 }]
    }, alphaComp);
  } catch (err) {
    if (err.statusCode === 409) duplicateRejected = true;
  }
  assert.strictEqual(duplicateRejected, true);

  await googleSheets.upsertBillInGoogleSheets({
    form: { requestNumber: '101', requestDate: '2026-12-25', requestedBy: 'BetaUser' },
    items: [{ desc: 'Steel', date: '2026-12-25', amount: 900 }]
  }, betaComp);
  assert.strictEqual((await googleSheets.fetchBillsFromGoogleSheets(betaComp)).length, 1);
  assert.strictEqual((await googleSheets.fetchBillsFromGoogleSheets(alphaComp)).length, 2);

  await googleSheets.appendActivityLog(alphaComp, {
    action: 'CREATE_BILL',
    billId: res1.savedBill.id,
    requestNo: '101',
    actor: 'alpha_admin',
    netPayable: 510,
    details: 'Regression test bill'
  });
  assert.strictEqual((await googleSheets.fetchActivityLogs(alphaComp, 50)).length, 1);
  assert.strictEqual((await googleSheets.fetchActivityLogs(betaComp, 50)).length, 0);

  const xlsxBuf = excelDb.generateExcelBuffer(alphaBills, alphaComp);
  assert(Buffer.isBuffer(xlsxBuf) && xlsxBuf.length > 5000);

  const delRes = await googleSheets.deleteBillFromGoogleSheets(res2.savedBill.id, alphaComp);
  assert.strictEqual(delRes.deleted, true);
  assert.strictEqual(delRes.allBills.length, 1);

  assert(mockBooks.get('TEST_SHEET_A').sheets.has('Activity_Logs'));
  assert(mockBooks.get('TEST_SHEET_B').sheets.has('Bills_Master'));

  // 8. Verify draft/cache isolation & A4 print/preview structure in app/page.jsx
  const pageSrc = fs.readFileSync(path.join(__dirname, '..', 'app', 'page.jsx'), 'utf8');
  assert(pageSrc.includes('billing_bills_${companyId'), 'localStorage bills key must be company-scoped');
  assert(pageSrc.includes('billing_draft_${companyId'), 'localStorage draft key must be company-scoped');
  assert(pageSrc.includes('print-pages-container'), 'Dedicated A4 print container must remain intact');
  assert(pageSrc.includes('id="printView"'), 'Live document preview must remain intact');

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log('ALL ISOLATED REGRESSION TESTS PASSED (100% PASS).');
}

runTests().catch(err => {
  console.error('REGRESSION TEST FAILED:', err);
  process.exit(1);
});

