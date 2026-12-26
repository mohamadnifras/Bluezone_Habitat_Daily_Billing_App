'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';

const EMPTY_COMPANY_FORM = {
  id: '',
  name: '',
  shortCode: '',
  subtitle: 'Accounts Studio',
  iconText: '',
  logo: '',
  docPrefix: '',
  costCentre: '',
  defaultRequestedBy: '',
  footerText: '',
  sheetId: '',
  active: true
};

const EMPTY_USER_FORM = {
  id: '',
  username: '',
  displayName: '',
  password: '',
  role: 'employee',
  companyIds: [],
  active: true
};

function compressLogoFile(file) {
  return new Promise((resolve, reject) => {
    const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
    if (!allowed.includes(file.type)) {
      reject(new Error('Please select a PNG, JPEG, WebP, or GIF image.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.onload = () => {
        const maxDim = 160;
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round((img.width || 1) * scale));
        const h = Math.max(1, Math.round((img.height || 1) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);

        let dataUrl = canvas.toDataURL('image/png');
        if (dataUrl.length > 42000) {
          dataUrl = canvas.toDataURL('image/webp', 0.82);
        }
        if (dataUrl.length > 45000) {
          reject(new Error('Compressed logo is still too large. Please use a simpler/smaller image.'));
          return;
        }
        resolve(dataUrl);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export default function SuperAdminDashboard() {
  const [authLoaded, setAuthLoaded] = useState(false);
  const [currentUser, setCurrentUser] = useState(null);
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [tab, setTab] = useState('companies'); // 'companies' | 'users' | 'logs'
  const [storageMode, setStorageMode] = useState('local_file');
  const [companies, setCompanies] = useState([]);
  const [users, setUsers] = useState([]);
  const [logs, setLogs] = useState([]);

  // Company editor state
  const [companyForm, setCompanyForm] = useState(EMPTY_COMPANY_FORM);
  const [editingCompanyId, setEditingCompanyId] = useState(null);
  const [savingCompany, setSavingCompany] = useState(false);
  const [sheetTestStatus, setSheetTestStatus] = useState(null);
  const [testingSheet, setTestingSheet] = useState(false);

  // User editor state
  const [userForm, setUserForm] = useState(EMPTY_USER_FORM);
  const [editingUserId, setEditingUserId] = useState(null);
  const [savingUser, setSavingUser] = useState(false);
  const [resetTargetUser, setResetTargetUser] = useState(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');

  // Logs filter state
  const [logCompanyFilter, setLogCompanyFilter] = useState('all');
  const [logSearch, setLogSearch] = useState('');
  const [loadingLogs, setLoadingLogs] = useState(false);

  // Toast
  const [toastMsg, setToastMsg] = useState('');
  const [toastShow, setToastShow] = useState(false);
  const toastTimerRef = useRef(null);
  const logoInputRef = useRef(null);

  const showToast = (msg) => {
    setToastMsg(msg);
    setToastShow(true);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastShow(false), 3600);
  };

  const loadAdminData = useCallback(async () => {
    const [compRes, usrRes] = await Promise.all([
      fetch('/api/admin/companies'),
      fetch('/api/admin/users')
    ]);
    const compData = await compRes.json();
    const usrData = await usrRes.json();

    if (compData.success) {
      setCompanies(compData.companies || []);
      setStorageMode(compData.storageMode || 'local_file');
    }
    if (usrData.success) {
      setUsers(usrData.users || []);
    }
  }, []);

  const loadLogs = useCallback(async (companyFilter = logCompanyFilter) => {
    setLoadingLogs(true);
    try {
      const res = await fetch(`/api/admin/logs?companyId=${encodeURIComponent(companyFilter)}`);
      const data = await res.json();
      if (data.success) {
        setLogs(data.logs || []);
      } else {
        showToast(data.error || 'Failed loading logs.');
      }
    } catch (err) {
      showToast('Failed loading logs: ' + err.message);
    } finally {
      setLoadingLogs(false);
    }
  }, [logCompanyFilter]);

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      try {
        const res = await fetch('/api/auth');
        const data = await res.json();
        if (cancelled) return;

        if (data.success && data.authenticated && data.user) {
          setCurrentUser(data.user);
          if (data.user.role === 'super_admin') {
            await loadAdminData();
          }
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setAuthLoaded(true);
      }
    };
    init();
    return () => { cancelled = true; };
  }, [loadAdminData]);

  useEffect(() => {
    document.title = 'Super Admin | Multi-Company Billing';
  }, []);

  const handleLogin = async (e) => {
    e.preventDefault();
    if (isLoggingIn) return;
    setIsLoggingIn(true);
    setLoginError('');
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: loginUsername.trim(), password: loginPassword })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setLoginError(data.error || 'Invalid credentials');
        return;
      }
      if (data.user?.role !== 'super_admin') {
        setLoginError('Super Admin role is required to access this dashboard.');
        return;
      }
      setCurrentUser(data.user);
      setLoginPassword('');
      setLoginUsername('');
      await loadAdminData();
      showToast('Signed in as Super Admin.');
    } catch (err) {
      setLoginError(err.message || 'Sign in failed');
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleSignOut = async () => {
    await fetch('/api/auth', { method: 'DELETE' }).catch(() => {});
    setCurrentUser(null);
    setCompanies([]);
    setUsers([]);
    setLogs([]);
  };

  const handleLogoFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressLogoFile(file);
      setCompanyForm(prev => ({ ...prev, logo: compressed }));
      showToast('Logo ready. Save company to apply.');
    } catch (err) {
      showToast('❌ ' + err.message);
    } finally {
      e.target.value = '';
    }
  };

  const handleTestSheet = async () => {
    if (!companyForm.sheetId.trim()) {
      showToast('Enter a Google Sheet ID first.');
      return;
    }
    setTestingSheet(true);
    setSheetTestStatus(null);
    try {
      const res = await fetch('/api/admin/test-sheet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId: editingCompanyId || companyForm.id,
          name: companyForm.name,
          sheetId: companyForm.sheetId.trim()
        })
      });
      const data = await res.json();
      setSheetTestStatus(data);
    } catch (err) {
      setSheetTestStatus({ connected: false, error: err.message });
    } finally {
      setTestingSheet(false);
    }
  };

  const handleSaveCompany = async (e) => {
    e.preventDefault();
    if (savingCompany) return;
    setSavingCompany(true);
    try {
      const isEdit = Boolean(editingCompanyId);
      const res = await fetch('/api/admin/companies', {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(isEdit ? { ...companyForm, id: editingCompanyId } : companyForm)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save company');
      }
      setCompanies(data.companies || []);
      setEditingCompanyId(null);
      setCompanyForm(EMPTY_COMPANY_FORM);
      setSheetTestStatus(null);
      showToast(isEdit ? '✓ Company updated.' : '✓ Company created.');
    } catch (err) {
      showToast('❌ ' + err.message);
    } finally {
      setSavingCompany(false);
    }
  };

  const handleToggleCompanyActive = async (company) => {
    try {
      const res = await fetch('/api/admin/companies', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: company.id, active: !company.active })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Update failed');
      setCompanies(data.companies || []);
      showToast(`Company ${company.active ? 'deactivated' : 'activated'}.`);
    } catch (err) {
      showToast('❌ ' + err.message);
    }
  };

  const handleSwitchToBilling = async (company) => {
    if (!company.active) {
      showToast('Activate the company before opening its billing workspace.');
      return;
    }
    try {
      const res = await fetch('/api/auth', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId: company.id })
      });
      if (res.ok) {
        try { localStorage.setItem('billing_active_company_id', company.id); } catch {}
        window.location.href = '/';
      }
    } catch {
      window.location.href = '/';
    }
  };

  const handleSaveUser = async (e) => {
    e.preventDefault();
    if (savingUser) return;
    setSavingUser(true);
    try {
      const isEdit = Boolean(editingUserId);
      const payload = isEdit
        ? {
            id: editingUserId,
            displayName: userForm.displayName,
            role: userForm.role,
            companyIds: userForm.companyIds,
            active: userForm.active
          }
        : userForm;

      const res = await fetch('/api/admin/users', {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to save user');
      setUsers(data.users || []);
      setEditingUserId(null);
      setUserForm(EMPTY_USER_FORM);
      showToast(isEdit ? '✓ User permissions updated.' : '✓ User created.');
    } catch (err) {
      showToast('❌ ' + err.message);
    } finally {
      setSavingUser(false);
    }
  };

  const handleToggleUserActive = async (user) => {
    try {
      const res = await fetch('/api/admin/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: user.id, active: !user.active })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed');
      setUsers(data.users || []);
      showToast(`User ${user.active ? 'deactivated' : 'activated'}.`);
    } catch (err) {
      showToast('❌ ' + err.message);
    }
  };

  const handleResetPasswordSubmit = async (e) => {
    e.preventDefault();
    if (!resetTargetUser || !resetPasswordVal) return;
    try {
      const res = await fetch('/api/admin/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: resetTargetUser.id, newPassword: resetPasswordVal })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Reset failed');
      setUsers(data.users || []);
      setResetTargetUser(null);
      setResetPasswordVal('');
      showToast(`✓ Password reset for ${resetTargetUser.username}.`);
    } catch (err) {
      showToast('❌ ' + err.message);
    }
  };

  const toggleCompanyAssignment = (cid) => {
    setUserForm(prev => {
      const exists = prev.companyIds.includes(cid);
      return {
        ...prev,
        companyIds: exists ? prev.companyIds.filter(x => x !== cid) : [...prev.companyIds, cid]
      };
    });
  };

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter(l =>
      [l.action, l.actor, l.companyId, l.companyName, l.requestNo, l.target, l.details]
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }, [logs, logSearch]);

  if (!authLoaded) {
    return (
      <div className="auth-overlay">
        <div className="auth-card">
          <h2 className="auth-card-title">Loading Super Admin...</h2>
        </div>
      </div>
    );
  }

  if (!currentUser || currentUser.role !== 'super_admin') {
    return (
      <div className="auth-overlay">
        <form className="auth-card" onSubmit={handleLogin}>
          <div className="auth-card-head">
            <div className="brand-icon">SA</div>
            <div>
              <h2 className="auth-card-title">Super Admin Sign In</h2>
              <p className="auth-card-sub">
                {currentUser
                  ? `Signed in as ${currentUser.username} (${currentUser.role}). Super Admin access required.`
                  : 'Enter Super Admin credentials to manage companies & access'}
              </p>
            </div>
          </div>

          <div style={{ marginBottom: '12px' }}>
            <label htmlFor="saUsername">Username</label>
            <input
              id="saUsername"
              type="text"
              required
              autoComplete="username"
              value={loginUsername}
              onChange={(e) => setLoginUsername(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="saPassword">Password</label>
            <input
              id="saPassword"
              type="password"
              required
              autoComplete="current-password"
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
            />
          </div>

          {loginError && <div className="auth-error">{loginError}</div>}

          <div className="auth-actions">
            <a href="/" className="btn">Back to Billing</a>
            <button type="submit" className="btn primary" disabled={isLoggingIn}>
              {isLoggingIn ? 'Signing in...' : 'Sign in'}
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="app">
      <aside>
        <div className="brand">
          <div className="brand-icon">SA</div>
          <div>
            <div className="brand-title">SUPER<br />ADMIN</div>
            <div className="brand-sub">Control Center</div>
          </div>
        </div>

        <div className="company-switcher">
          <div className="company-auth-row">
            <span>{currentUser.username}</span>
            <button type="button" className="company-signout-btn" onClick={handleSignOut}>
              Sign out
            </button>
          </div>
        </div>

        <div className="sidebar-nav">
          <div className="nav-label">Management</div>
          <button
            type="button"
            className={`nav-btn ${tab === 'companies' ? 'active' : ''}`}
            onClick={() => setTab('companies')}
          >
            <span className="nav-ico">▤</span> Companies
          </button>
          <button
            type="button"
            className={`nav-btn ${tab === 'users' ? 'active' : ''}`}
            onClick={() => setTab('users')}
          >
            <span className="nav-ico">◎</span> Users &amp; Roles
          </button>
          <button
            type="button"
            className={`nav-btn ${tab === 'logs' ? 'active' : ''}`}
            onClick={() => {
              setTab('logs');
              loadLogs(logCompanyFilter);
            }}
          >
            <span className="nav-ico">▣</span> Activity Logs
          </button>
          <div className="nav-label">Billing</div>
          <a href="/" className="nav-btn" style={{ textDecoration: 'none' }}>
            <span className="nav-ico">↗</span> Billing Studio
          </a>
        </div>

        <div className="sidebar-footer">
          <span className="secure">
            ● Registry: {storageMode === 'google_sheets' ? 'Google Sheets' : 'Local Persistent'}
          </span>
          <p>Changes apply immediately without server restarts or redeployment.</p>
        </div>
      </aside>

      <main>
        <header className="topbar">
          <div>
            <div className="eyebrow">Multi-Company Administration</div>
            <h1>
              {tab === 'companies'
                ? 'Companies & Google Sheets'
                : tab === 'users'
                  ? 'User Accounts & Permissions'
                  : 'System & Company Activity Logs'}
            </h1>
            <p className="subheading">
              {tab === 'companies'
                ? 'Create, edit, brand, activate/deactivate companies and verify Sheet connections.'
                : tab === 'users'
                  ? 'Manage company admins, employees, roles, password resets, and tenant access.'
                  : 'Audit trail across company logins, bills, backups, exports, and admin actions.'}
            </p>
          </div>
          <div className="actions">
            <a href="/" className="btn">↗ Open Billing Studio</a>
          </div>
        </header>

        <div className="content">
          <div className="metrics">
            <div className="metric">
              <div>
                <div className="cap">Total companies</div>
                <strong>{companies.length}</strong>
              </div>
              <div className="metric-icon">▤</div>
            </div>
            <div className="metric">
              <div>
                <div className="cap">Active companies</div>
                <strong>{companies.filter(c => c.active).length}</strong>
              </div>
              <div className="metric-icon">✓</div>
            </div>
            <div className="metric">
              <div>
                <div className="cap">User accounts</div>
                <strong>{users.length}</strong>
              </div>
              <div className="metric-icon">◎</div>
            </div>
          </div>

          {tab === 'companies' && (
            <div className="workarea">
              <div className="editor">
                <section className="panel">
                  <div className="panel-h">
                    <div className="panel-title">
                      <span className="step">{editingCompanyId ? '✎' : '＋'}</span>
                      {editingCompanyId ? `Edit company (${editingCompanyId})` : 'Add new company'}
                    </div>
                    {editingCompanyId && (
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => {
                          setEditingCompanyId(null);
                          setCompanyForm(EMPTY_COMPANY_FORM);
                          setSheetTestStatus(null);
                        }}
                      >
                        Cancel edit
                      </button>
                    )}
                  </div>
                  <div className="panel-body">
                    <form onSubmit={handleSaveCompany}>
                      <div className="fields">
                        <div>
                          <label htmlFor="compName">Company name *</label>
                          <input
                            id="compName"
                            required
                            placeholder="e.g. Alpha Builders"
                            value={companyForm.name}
                            onChange={(e) => setCompanyForm(p => ({ ...p, name: e.target.value }))}
                          />
                        </div>
                        <div>
                          <label htmlFor="compId">Company ID (slug)</label>
                          <input
                            id="compId"
                            placeholder="auto-generated if blank"
                            disabled={Boolean(editingCompanyId)}
                            value={companyForm.id}
                            onChange={(e) => setCompanyForm(p => ({ ...p, id: e.target.value }))}
                          />
                        </div>
                        <div>
                          <label htmlFor="compShort">Short code</label>
                          <input
                            id="compShort"
                            maxLength={8}
                            placeholder="e.g. ALP"
                            value={companyForm.shortCode}
                            onChange={(e) => setCompanyForm(p => ({ ...p, shortCode: e.target.value }))}
                          />
                        </div>
                        <div>
                          <label htmlFor="compDocPrefix">Document no. prefix</label>
                          <input
                            id="compDocPrefix"
                            placeholder="e.g. ALP/ACC/PA/01"
                            value={companyForm.docPrefix}
                            onChange={(e) => setCompanyForm(p => ({ ...p, docPrefix: e.target.value }))}
                          />
                        </div>
                        <div>
                          <label htmlFor="compCostCentre">Cost centre / project</label>
                          <input
                            id="compCostCentre"
                            placeholder="Defaults to company name"
                            value={companyForm.costCentre}
                            onChange={(e) => setCompanyForm(p => ({ ...p, costCentre: e.target.value }))}
                          />
                        </div>
                        <div>
                          <label htmlFor="compReqBy">Default requested by</label>
                          <input
                            id="compReqBy"
                            placeholder="Optional default name"
                            value={companyForm.defaultRequestedBy}
                            onChange={(e) => setCompanyForm(p => ({ ...p, defaultRequestedBy: e.target.value }))}
                          />
                        </div>
                        <div>
                          <label htmlFor="compSubtitle">Sidebar subtitle</label>
                          <input
                            id="compSubtitle"
                            placeholder="Accounts Studio"
                            value={companyForm.subtitle}
                            onChange={(e) => setCompanyForm(p => ({ ...p, subtitle: e.target.value }))}
                          />
                        </div>
                        <div>
                          <label htmlFor="compIconText">Fallback monogram (1-2 chars)</label>
                          <input
                            id="compIconText"
                            maxLength={2}
                            placeholder="e.g. A"
                            value={companyForm.iconText}
                            onChange={(e) => setCompanyForm(p => ({ ...p, iconText: e.target.value }))}
                          />
                        </div>
                        <div className="field-full">
                          <label htmlFor="compFooter">PDF / Sheet footer text</label>
                          <input
                            id="compFooter"
                            placeholder="Company Name | Internal accounts control document"
                            value={companyForm.footerText}
                            onChange={(e) => setCompanyForm(p => ({ ...p, footerText: e.target.value }))}
                          />
                        </div>
                        <div className="field-full">
                          <label htmlFor="compSheetId">Google Sheet ID</label>
                          <div className="admin-inline-row">
                            <input
                              id="compSheetId"
                              placeholder="Spreadsheet ID from docs.google.com/spreadsheets/d/<ID>/edit"
                              value={companyForm.sheetId}
                              onChange={(e) => {
                                setCompanyForm(p => ({ ...p, sheetId: e.target.value }));
                                setSheetTestStatus(null);
                              }}
                            />
                            <button
                              type="button"
                              className="btn"
                              onClick={handleTestSheet}
                              disabled={testingSheet}
                            >
                              {testingSheet ? 'Testing...' : 'Test Sheet'}
                            </button>
                          </div>
                          {sheetTestStatus && (
                            <div className={`admin-status-note ${sheetTestStatus.connected ? 'ok' : 'err'}`}>
                              {sheetTestStatus.connected
                                ? `✓ Connected: "${sheetTestStatus.sheetTitle}"`
                                : `✕ ${sheetTestStatus.error || sheetTestStatus.message}`}
                            </div>
                          )}
                        </div>
                        <div className="field-full">
                          <label>Company Logo (PNG / JPG / WebP)</label>
                          <div className="admin-logo-row">
                            <div className="admin-logo-preview">
                              {companyForm.logo ? (
                                <img src={companyForm.logo} alt="Logo preview" />
                              ) : (
                                <span>{companyForm.iconText || companyForm.name?.[0]?.toUpperCase() || 'L'}</span>
                              )}
                            </div>
                            <input
                              ref={logoInputRef}
                              type="file"
                              accept="image/png,image/jpeg,image/webp,image/gif"
                              className="hidden"
                              onChange={handleLogoFileChange}
                            />
                            <button
                              type="button"
                              className="btn small"
                              onClick={() => logoInputRef.current?.click()}
                            >
                              Upload logo
                            </button>
                            {companyForm.logo && (
                              <button
                                type="button"
                                className="btn small danger"
                                onClick={() => setCompanyForm(p => ({ ...p, logo: '' }))}
                              >
                                Remove logo
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="backup-actions" style={{ marginTop: '16px' }}>
                        <button type="submit" className="btn primary" disabled={savingCompany}>
                          {savingCompany ? 'Saving...' : (editingCompanyId ? '✓ Save company changes' : '＋ Create company')}
                        </button>
                      </div>
                    </form>
                  </div>
                </section>
              </div>

              <div>
                <section className="history">
                  <div className="history-head">
                    <div>
                      <h2>Configured Companies</h2>
                      <p className="subheading">Click Edit to update branding/sheet, or Open to bill for that company.</p>
                    </div>
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table className="history-table">
                      <thead>
                        <tr>
                          <th>Company</th>
                          <th>Sheet</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {companies.map(c => (
                          <tr key={c.id}>
                            <td>
                              <div className="admin-company-cell">
                                <div className="admin-logo-mini">
                                  {c.logo ? <img src={c.logo} alt={c.name} /> : c.iconText}
                                </div>
                                <div>
                                  <strong>{c.name}</strong>
                                  <div className="muted">{c.id} · {c.docPrefix}</div>
                                </div>
                              </div>
                            </td>
                            <td>
                              <span className={`pill ${c.sheetConfigured ? '' : 'pill-warn'}`}>
                                {c.sheetConfigured ? 'Configured' : 'Not set'}
                              </span>
                            </td>
                            <td>
                              <span className={`pill ${c.active ? '' : 'pill-off'}`}>
                                {c.active ? 'Active' : 'Inactive'}
                              </span>
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <button
                                type="button"
                                className="btn small"
                                onClick={() => {
                                  setEditingCompanyId(c.id);
                                  setCompanyForm({
                                    id: c.id,
                                    name: c.name,
                                    shortCode: c.shortCode,
                                    subtitle: c.subtitle,
                                    iconText: c.iconText,
                                    logo: c.logo || '',
                                    docPrefix: c.docPrefix,
                                    costCentre: c.costCentre,
                                    defaultRequestedBy: c.defaultRequestedBy || '',
                                    footerText: c.footerText,
                                    sheetId: c.sheetId || '',
                                    active: c.active
                                  });
                                  setSheetTestStatus(null);
                                }}
                              >
                                Edit
                              </button>{' '}
                              <button
                                type="button"
                                className="btn small"
                                onClick={() => handleToggleCompanyActive(c)}
                              >
                                {c.active ? 'Deactivate' : 'Activate'}
                              </button>{' '}
                              {c.active && (
                                <button
                                  type="button"
                                  className="btn small primary"
                                  onClick={() => handleSwitchToBilling(c)}
                                >
                                  Open
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            </div>
          )}

          {tab === 'users' && (
            <div className="workarea">
              <div className="editor">
                <section className="panel">
                  <div className="panel-h">
                    <div className="panel-title">
                      <span className="step">{editingUserId ? '✎' : '＋'}</span>
                      {editingUserId ? `Edit user (${userForm.username})` : 'Create user account'}
                    </div>
                    {editingUserId && (
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => {
                          setEditingUserId(null);
                          setUserForm(EMPTY_USER_FORM);
                        }}
                      >
                        Cancel edit
                      </button>
                    )}
                  </div>
                  <div className="panel-body">
                    <form onSubmit={handleSaveUser}>
                      <div className="fields">
                        <div>
                          <label htmlFor="usrUsername">Username *</label>
                          <input
                            id="usrUsername"
                            required
                            disabled={Boolean(editingUserId)}
                            placeholder="e.g. alpha_admin"
                            value={userForm.username}
                            onChange={(e) => setUserForm(p => ({ ...p, username: e.target.value }))}
                          />
                        </div>
                        <div>
                          <label htmlFor="usrDisplay">Display name</label>
                          <input
                            id="usrDisplay"
                            placeholder="e.g. Rahul (Accounts)"
                            value={userForm.displayName}
                            onChange={(e) => setUserForm(p => ({ ...p, displayName: e.target.value }))}
                          />
                        </div>
                        {!editingUserId && (
                          <div>
                            <label htmlFor="usrPassword">Password (min 6 chars) *</label>
                            <input
                              id="usrPassword"
                              type="password"
                              required
                              minLength={6}
                              value={userForm.password}
                              onChange={(e) => setUserForm(p => ({ ...p, password: e.target.value }))}
                            />
                          </div>
                        )}
                        <div>
                          <label htmlFor="usrRole">Role *</label>
                          <select
                            id="usrRole"
                            value={userForm.role}
                            onChange={(e) => setUserForm(p => ({ ...p, role: e.target.value }))}
                          >
                            <option value="employee">Employee (Create/Edit/Export)</option>
                            <option value="company_admin">Company Admin (Full Company Control)</option>
                            <option value="super_admin">Super Admin (All Companies &amp; Settings)</option>
                          </select>
                        </div>

                        {userForm.role !== 'super_admin' && (
                          <div className="field-full">
                            <label>Assigned Companies *</label>
                            <div className="admin-checkbox-grid">
                              {companies.map(c => (
                                <label key={c.id} className="admin-checkbox-item">
                                  <input
                                    type="checkbox"
                                    checked={userForm.companyIds.includes(c.id)}
                                    onChange={() => toggleCompanyAssignment(c.id)}
                                  />
                                  <span>{c.name} {!c.active ? '(Inactive)' : ''}</span>
                                </label>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="backup-actions" style={{ marginTop: '16px' }}>
                        <button type="submit" className="btn primary" disabled={savingUser}>
                          {savingUser ? 'Saving...' : (editingUserId ? '✓ Update user' : '＋ Create user')}
                        </button>
                      </div>
                    </form>
                  </div>
                </section>
              </div>

              <div>
                <section className="history">
                  <div className="history-head">
                    <div>
                      <h2>Registered Accounts</h2>
                      <p className="subheading">Manage roles, company permissions, active status, and password resets.</p>
                    </div>
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table className="history-table">
                      <thead>
                        <tr>
                          <th>User</th>
                          <th>Role</th>
                          <th>Companies</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {users.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="nohistory" style={{ padding: '28px' }}>
                              No registered users yet. Create company admins and employees on the left.
                            </td>
                          </tr>
                        ) : (
                          users.map(u => (
                            <tr key={u.id}>
                              <td>
                                <strong>{u.username}</strong>
                                <div className="muted">{u.displayName}</div>
                              </td>
                              <td>
                                <span className="pill">{u.role.replace('_', ' ')}</span>
                              </td>
                              <td>
                                {u.role === 'super_admin'
                                  ? 'All companies'
                                  : (u.companyIds || []).join(', ') || 'None'}
                              </td>
                              <td>
                                <span className={`pill ${u.active ? '' : 'pill-off'}`}>
                                  {u.active ? 'Active' : 'Disabled'}
                                </span>
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <button
                                  type="button"
                                  className="btn small"
                                  onClick={() => {
                                    setEditingUserId(u.id);
                                    setUserForm({
                                      id: u.id,
                                      username: u.username,
                                      displayName: u.displayName,
                                      password: '',
                                      role: u.role,
                                      companyIds: u.companyIds || [],
                                      active: u.active
                                    });
                                  }}
                                >
                                  Edit
                                </button>{' '}
                                <button
                                  type="button"
                                  className="btn small"
                                  onClick={() => {
                                    setResetTargetUser(u);
                                    setResetPasswordVal('');
                                  }}
                                >
                                  Reset PW
                                </button>{' '}
                                <button
                                  type="button"
                                  className="btn small"
                                  onClick={() => handleToggleUserActive(u)}
                                >
                                  {u.active ? 'Disable' : 'Enable'}
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            </div>
          )}

          {tab === 'logs' && (
            <section className="history">
              <div className="history-head">
                <div>
                  <h2>Activity Logs</h2>
                  <p className="subheading">System-wide admin events and company Google Sheet audit entries.</p>
                </div>
                <div className="admin-inline-row" style={{ minWidth: '340px' }}>
                  <select
                    aria-label="Filter logs by company"
                    value={logCompanyFilter}
                    onChange={(e) => {
                      setLogCompanyFilter(e.target.value);
                      loadLogs(e.target.value);
                    }}
                  >
                    <option value="all">All Logs (System + Companies)</option>
                    <option value="system">System &amp; Admin Events Only</option>
                    {companies.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                  <input
                    type="search"
                    placeholder="Search action, actor..."
                    value={logSearch}
                    onChange={(e) => setLogSearch(e.target.value)}
                  />
                  <button type="button" className="btn" onClick={() => loadLogs(logCompanyFilter)}>
                    {loadingLogs ? '...' : 'Refresh'}
                  </button>
                </div>
              </div>

              <div style={{ overflowX: 'auto' }}>
                <table className="history-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Action</th>
                      <th>Actor</th>
                      <th>Company</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLogs.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="nohistory" style={{ padding: '32px' }}>
                          {loadingLogs ? 'Loading logs...' : 'No activity logs found for this filter.'}
                        </td>
                      </tr>
                    ) : (
                      filteredLogs.map((l, idx) => (
                        <tr key={idx}>
                          <td style={{ whiteSpace: 'nowrap', fontSize: '11px' }}>
                            {l.timestamp ? new Date(l.timestamp).toLocaleString() : '—'}
                          </td>
                          <td><span className="pill">{l.action}</span></td>
                          <td>{l.actor || '—'}</td>
                          <td>{l.companyName || l.companyId || 'System'}</td>
                          <td>{l.details || (l.requestNo ? `Request #${l.requestNo}` : '—')}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      </main>

      {resetTargetUser && (
        <div className="auth-overlay" role="dialog" aria-modal="true">
          <form className="auth-card" onSubmit={handleResetPasswordSubmit}>
            <div className="auth-card-head">
              <div className="brand-icon">PW</div>
              <div>
                <h2 className="auth-card-title">Reset Password</h2>
                <p className="auth-card-sub">Set a new password for {resetTargetUser.username}</p>
              </div>
            </div>
            <div>
              <label htmlFor="resetPwInput">New password (min 6 chars)</label>
              <input
                id="resetPwInput"
                type="password"
                required
                minLength={6}
                value={resetPasswordVal}
                onChange={(e) => setResetPasswordVal(e.target.value)}
              />
            </div>
            <div className="auth-actions">
              <button type="button" className="btn" onClick={() => setResetTargetUser(null)}>Cancel</button>
              <button type="submit" className="btn primary">Save password</button>
            </div>
          </form>
        </div>
      )}

      <div className={`toast ${toastShow ? 'show' : ''}`} role="status" aria-live="polite">
        {toastMsg}
      </div>
    </div>
  );
}

