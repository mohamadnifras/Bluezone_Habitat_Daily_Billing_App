const fs = require('fs');
const path = require('path');
const security = require('./security');
const googleSheets = require('./google-sheets');

const CACHE_TTL_MS = 5000;
const VALID_ROLES = new Set(['super_admin', 'company_admin', 'employee']);

let cachedRegistry = null;
let cacheLoadedAt = 0;

function getLocalRegistryPath() {
  if (process.env.REGISTRY_DATA_PATH?.trim()) {
    return path.resolve(process.env.REGISTRY_DATA_PATH.trim());
  }
  return path.join(process.cwd(), 'data', 'registry.json');
}

function getRegistrySheetId() {
  const explicit = process.env.REGISTRY_GOOGLE_SHEET_ID?.trim();
  if (explicit && explicit !== 'your_google_sheet_id_here') return explicit;
  const fallback = process.env.GOOGLE_SHEET_ID?.trim();
  if (fallback && fallback !== 'your_google_sheet_id_here') return fallback;
  return '';
}

function isRemoteRegistryEnabled() {
  const sheetId = getRegistrySheetId();
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  const key = process.env.GOOGLE_PRIVATE_KEY?.trim();
  return Boolean(sheetId && email && key);
}

function slugify(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'company';
}

function makeShortCode(name, explicitCode) {
  if (explicitCode && String(explicitCode).trim()) {
    return String(explicitCode).trim().toUpperCase().slice(0, 8);
  }
  const words = String(name || 'CO').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return words.map(w => w[0]).join('').toUpperCase().slice(0, 5);
  }
  return String(name || 'CO').trim().slice(0, 3).toUpperCase();
}

function normalizeCompany(raw = {}, index = 0) {
  const name = String(raw.name || raw.companyName || `Company ${index + 1}`).trim();
  const id = slugify(raw.id || name || `company-${index + 1}`);
  const shortCode = makeShortCode(name, raw.shortCode);
  const sheetId = String(raw.sheetId || raw.googleSheetId || '').trim();
  const now = new Date().toISOString();

  return {
    id,
    name,
    shortCode,
    subtitle: String(raw.subtitle || 'Accounts Studio').trim(),
    iconText: String(raw.iconText || shortCode[0] || 'B').trim().slice(0, 2).toUpperCase(),
    logo: String(raw.logo || raw.logoUrl || '').trim(),
    docPrefix: String(raw.docPrefix || `${shortCode}/ACC/PA/01`).trim(),
    costCentre: String(raw.costCentre || name.toUpperCase()).trim(),
    defaultRequestedBy: String(raw.defaultRequestedBy ?? '').trim(),
    footerText: String(raw.footerText || `${name} | Internal accounts control document`).trim(),
    sheetId,
    active: raw.active === undefined ? true : Boolean(raw.active),
    createdAt: String(raw.createdAt || now),
    updatedAt: String(raw.updatedAt || now)
  };
}

function normalizeUser(raw = {}) {
  const role = VALID_ROLES.has(raw.role) ? raw.role : 'employee';
  const username = String(raw.username || '').trim().toLowerCase();
  const companyIds = Array.isArray(raw.companyIds)
    ? Array.from(new Set(raw.companyIds.map(x => String(x).trim()).filter(Boolean)))
    : [];
  const now = new Date().toISOString();

  return {
    id: String(raw.id || `usr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
    username,
    displayName: String(raw.displayName || raw.username || 'User').trim(),
    passwordHash: String(raw.passwordHash || ''),
    role,
    companyIds: role === 'super_admin' ? ['*'] : companyIds,
    active: raw.active === undefined ? true : Boolean(raw.active),
    createdAt: String(raw.createdAt || now),
    updatedAt: String(raw.updatedAt || now),
    lastLoginAt: String(raw.lastLoginAt || '')
  };
}

function buildSeedRegistryFromLegacy() {
  let rawCompanies = null;

  const envConfig = process.env.COMPANIES_CONFIG?.trim();
  if (envConfig) {
    try {
      const parsed = JSON.parse(envConfig);
      if (Array.isArray(parsed) && parsed.length > 0) rawCompanies = parsed;
    } catch {
      // ignore invalid JSON
    }
  }

  if (!rawCompanies) {
    try {
      const configPath = path.join(process.cwd(), 'companies.json');
      if (fs.existsSync(configPath)) {
        const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (Array.isArray(parsed) && parsed.length > 0) rawCompanies = parsed;
      }
    } catch {
      // ignore
    }
  }

  if (!rawCompanies) {
    rawCompanies = [{
      id: process.env.DEFAULT_COMPANY_ID || 'bluezone-habitat',
      name: process.env.DEFAULT_COMPANY_NAME || 'Bluezone Habitat',
      shortCode: process.env.DEFAULT_COMPANY_CODE || 'BZH',
      subtitle: process.env.DEFAULT_COMPANY_SUBTITLE || 'Accounts Studio',
      logo: process.env.DEFAULT_COMPANY_LOGO || '',
      docPrefix: process.env.DEFAULT_DOC_PREFIX || 'BZH/ACC/PA/01',
      defaultRequestedBy: process.env.DEFAULT_REQUESTED_BY || 'AMAL',
      sheetId: process.env.GOOGLE_SHEET_ID || '',
      username: process.env.DEFAULT_COMPANY_USERNAME || '',
      password: process.env.DEFAULT_COMPANY_PASSWORD || ''
    }];
  }

  const companies = [];
  const users = [];
  const seenIds = new Set();

  rawCompanies.forEach((raw, idx) => {
    const comp = normalizeCompany(raw, idx);
    if (seenIds.has(comp.id)) return;
    seenIds.add(comp.id);
    companies.push(comp);

    const legacyPass = raw.password ? String(raw.password) : '';
    const legacyUser = raw.username ? String(raw.username).trim().toLowerCase() : comp.id;
    if (legacyPass) {
      users.push(normalizeUser({
        id: `usr-${comp.id}-admin`,
        username: legacyUser,
        displayName: `${comp.name} Admin`,
        passwordHash: security.hashPassword(legacyPass),
        role: 'company_admin',
        companyIds: [comp.id],
        active: true
      }));
    }
  });

  return { companies, users, logs: [] };
}

function readLocalRegistryFile() {
  const filePath = getLocalRegistryPath();
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (raw && Array.isArray(raw.companies)) {
      return {
        companies: raw.companies.map((c, i) => normalizeCompany(c, i)),
        users: Array.isArray(raw.users) ? raw.users.map(normalizeUser) : [],
        logs: Array.isArray(raw.logs) ? raw.logs : []
      };
    }
  } catch (err) {
    console.error('Failed to read local registry:', err.message);
  }
  return null;
}

function writeLocalRegistryFile(registry) {
  const filePath = getLocalRegistryPath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify({
    companies: registry.companies,
    users: registry.users,
    logs: (registry.logs || []).slice(-500)
  }, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

const verifiedRegistrySheets = new Set();

async function ensureRegistrySheetsExist(accessToken, spreadsheetId) {
  if (verifiedRegistrySheets.has(spreadsheetId)) return;

  const metaRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!metaRes.ok) {
    const errText = await metaRes.text();
    throw new Error(`Registry Google Sheet error (${metaRes.status}): ${errText}`);
  }

  const meta = await metaRes.json();
  const titles = (meta.sheets || []).map(s => s.properties?.title);
  const requests = [];

  for (const tab of ['Registry_Companies', 'Registry_Users', 'System_Activity_Logs']) {
    if (!titles.includes(tab)) {
      requests.push({ addSheet: { properties: { title: tab } } });
    }
  }

  if (requests.length > 0) {
    const batchRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ requests })
    });
    if (!batchRes.ok) {
      throw new Error(`Failed creating registry tabs (${batchRes.status})`);
    }
  }

  const hdrRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchGet?ranges=Registry_Companies!A1:N1&ranges=Registry_Users!A1:J1&ranges=System_Activity_Logs!A1:G1`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const hdrData = await hdrRes.json();
  const vr = hdrData.valueRanges || [];
  const headerUpdates = [];

  if (!vr[0]?.values?.length) {
    headerUpdates.push({
      range: 'Registry_Companies!A1:N1',
      values: [[
        'ID', 'Name', 'Short Code', 'Subtitle', 'Icon Text', 'Logo',
        'Doc Prefix', 'Cost Centre', 'Default Requested By', 'Footer Text',
        'Sheet ID', 'Active', 'Created At', 'Updated At'
      ]]
    });
  }
  if (!vr[1]?.values?.length) {
    headerUpdates.push({
      range: 'Registry_Users!A1:J1',
      values: [[
        'ID', 'Username', 'Display Name', 'Password Hash', 'Role',
        'Company IDs JSON', 'Active', 'Created At', 'Updated At', 'Last Login At'
      ]]
    });
  }
  if (!vr[2]?.values?.length) {
    headerUpdates.push({
      range: 'System_Activity_Logs!A1:G1',
      values: [[
        'Timestamp', 'Action', 'Actor', 'Role', 'Company ID', 'Target', 'Details'
      ]]
    });
  }

  if (headerUpdates.length > 0) {
    await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ valueInputOption: 'RAW', data: headerUpdates })
    });
  }

  verifiedRegistrySheets.add(spreadsheetId);
}

async function readRemoteRegistry(spreadsheetId) {
  const accessToken = await googleSheets.getAccessToken();
  await ensureRegistrySheetsExist(accessToken, spreadsheetId);

  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchGet?ranges=Registry_Companies!A2:N&ranges=Registry_Users!A2:J`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    throw new Error(`Failed reading remote registry (${res.status})`);
  }

  const data = await res.json();
  const compRows = data.valueRanges?.[0]?.values || [];
  const userRows = data.valueRanges?.[1]?.values || [];

  const companies = compRows
    .filter(r => r && r[0])
    .map((r, i) => normalizeCompany({
      id: r[0],
      name: r[1],
      shortCode: r[2],
      subtitle: r[3],
      iconText: r[4],
      logo: r[5],
      docPrefix: r[6],
      costCentre: r[7],
      defaultRequestedBy: r[8],
      footerText: r[9],
      sheetId: r[10],
      active: String(r[11] ?? 'true').toLowerCase() !== 'false',
      createdAt: r[12],
      updatedAt: r[13]
    }, i));

  const users = userRows
    .filter(r => r && r[0] && r[1])
    .map(r => {
      let companyIds = [];
      try {
        companyIds = JSON.parse(r[5] || '[]');
      } catch {
        companyIds = [];
      }
      return normalizeUser({
        id: r[0],
        username: r[1],
        displayName: r[2],
        passwordHash: r[3],
        role: r[4],
        companyIds,
        active: String(r[6] ?? 'true').toLowerCase() !== 'false',
        createdAt: r[7],
        updatedAt: r[8],
        lastLoginAt: r[9]
      });
    });

  return { companies, users, logs: [] };
}

async function writeRemoteRegistry(spreadsheetId, registry) {
  const accessToken = await googleSheets.getAccessToken();
  await ensureRegistrySheetsExist(accessToken, spreadsheetId);

  const clearRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchClear`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      ranges: ['Registry_Companies!A2:N', 'Registry_Users!A2:J']
    })
  });
  if (!clearRes.ok) {
    throw new Error(`Failed clearing remote registry (${clearRes.status})`);
  }

  const compRows = (registry.companies || []).map(c => [
    c.id, c.name, c.shortCode, c.subtitle, c.iconText, c.logo || '',
    c.docPrefix, c.costCentre, c.defaultRequestedBy || '', c.footerText,
    c.sheetId || '', c.active ? 'true' : 'false', c.createdAt || '', c.updatedAt || ''
  ]);

  const userRows = (registry.users || []).map(u => [
    u.id, u.username, u.displayName, u.passwordHash, u.role,
    JSON.stringify(u.companyIds || []), u.active ? 'true' : 'false',
    u.createdAt || '', u.updatedAt || '', u.lastLoginAt || ''
  ]);

  const updateData = [];
  if (compRows.length > 0) {
    updateData.push({ range: `Registry_Companies!A2:N${compRows.length + 1}`, values: compRows });
  }
  if (userRows.length > 0) {
    updateData.push({ range: `Registry_Users!A2:J${userRows.length + 1}`, values: userRows });
  }

  if (updateData.length > 0) {
    const updRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ valueInputOption: 'RAW', data: updateData })
    });
    if (!updRes.ok) {
      throw new Error(`Failed writing remote registry (${updRes.status})`);
    }
  }
}

async function loadRegistry(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedRegistry && (now - cacheLoadedAt < CACHE_TTL_MS)) {
    return cachedRegistry;
  }

  return googleSheets.withSheetLock('__registry__', async () => {
    const innerNow = Date.now();
    if (!forceRefresh && cachedRegistry && (innerNow - cacheLoadedAt < CACHE_TTL_MS)) {
      return cachedRegistry;
    }

    const remoteSheetId = getRegistrySheetId();
    if (isRemoteRegistryEnabled() && remoteSheetId) {
      try {
        const remote = await readRemoteRegistry(remoteSheetId);
        if (remote.companies.length === 0) {
          const localOrSeed = readLocalRegistryFile() || buildSeedRegistryFromLegacy();
          await writeRemoteRegistry(remoteSheetId, localOrSeed);
          cachedRegistry = localOrSeed;
        } else {
          cachedRegistry = remote;
        }
        cacheLoadedAt = Date.now();
        return cachedRegistry;
      } catch (err) {
        console.error('Remote registry read error, falling back to local:', err.message);
      }
    }

    let local = readLocalRegistryFile();
    if (!local || local.companies.length === 0) {
      local = buildSeedRegistryFromLegacy();
      writeLocalRegistryFile(local);
    }
    cachedRegistry = local;
    cacheLoadedAt = Date.now();
    return cachedRegistry;
  });
}

async function saveRegistry(mutatorFn) {
  return googleSheets.withSheetLock('__registry__', async () => {
    const remoteSheetId = getRegistrySheetId();
    let current = null;

    if (isRemoteRegistryEnabled() && remoteSheetId) {
      current = await readRemoteRegistry(remoteSheetId);
      if (current.companies.length === 0) {
        current = readLocalRegistryFile() || buildSeedRegistryFromLegacy();
      }
    } else {
      current = readLocalRegistryFile() || buildSeedRegistryFromLegacy();
    }

    const clone = {
      companies: [...(current.companies || [])],
      users: [...(current.users || [])],
      logs: [...(current.logs || [])]
    };

    const result = await mutatorFn(clone);

    if (isRemoteRegistryEnabled() && remoteSheetId) {
      await writeRemoteRegistry(remoteSheetId, clone);
    } else {
      writeLocalRegistryFile(clone);
    }

    cachedRegistry = clone;
    cacheLoadedAt = Date.now();
    return result;
  });
}

function clearRegistryCache() {
  cachedRegistry = null;
  cacheLoadedAt = 0;
  verifiedRegistrySheets.clear();
}

async function appendSystemLog(entry = {}) {
  const row = {
    timestamp: new Date().toISOString(),
    action: String(entry.action || 'SYSTEM_EVENT'),
    actor: String(entry.actor || 'System'),
    role: String(entry.role || ''),
    companyId: String(entry.companyId || ''),
    target: String(entry.target || ''),
    details: String(entry.details || '')
  };

  try {
    const remoteSheetId = getRegistrySheetId();
    if (isRemoteRegistryEnabled() && remoteSheetId) {
      const accessToken = await googleSheets.getAccessToken();
      await ensureRegistrySheetsExist(accessToken, remoteSheetId);
      await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${remoteSheetId}/values/System_Activity_Logs!A:G:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            values: [[row.timestamp, row.action, row.actor, row.role, row.companyId, row.target, row.details]]
          })
        }
      );
      return true;
    }

    await saveRegistry(reg => {
      reg.logs = [...(reg.logs || []), row].slice(-500);
    });
    return true;
  } catch (err) {
    console.error('Failed to write system activity log:', err.message);
    return false;
  }
}

async function fetchSystemLogs(limit = 200) {
  try {
    const remoteSheetId = getRegistrySheetId();
    if (isRemoteRegistryEnabled() && remoteSheetId) {
      const accessToken = await googleSheets.getAccessToken();
      await ensureRegistrySheetsExist(accessToken, remoteSheetId);
      const res = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${remoteSheetId}/values/System_Activity_Logs!A2:G`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!res.ok) return [];
      const data = await res.json();
      const rows = data.values || [];
      return rows
        .map(r => ({
          timestamp: r[0] || '',
          action: r[1] || '',
          actor: r[2] || '',
          role: r[3] || '',
          companyId: r[4] || '',
          target: r[5] || '',
          details: r[6] || '',
          source: 'system'
        }))
        .reverse()
        .slice(0, limit);
    }

    const reg = await loadRegistry();
    return [...(reg.logs || [])]
      .reverse()
      .slice(0, limit)
      .map(l => ({ ...l, source: 'system' }));
  } catch (err) {
    console.error('Failed reading system logs:', err.message);
    return [];
  }
}

module.exports = {
  VALID_ROLES,
  slugify,
  makeShortCode,
  normalizeCompany,
  normalizeUser,
  getLocalRegistryPath,
  getRegistrySheetId,
  isRemoteRegistryEnabled,
  loadRegistry,
  saveRegistry,
  clearRegistryCache,
  appendSystemLog,
  fetchSystemLogs
};

