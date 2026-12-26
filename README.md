# Multi-Company Daily Accounts Approval Application

A Next.js 16 application with REST API endpoints, real-time live preview, A4 print-to-PDF formatting, **Super Admin Dashboard**, **persistent multi-company & RBAC registry**, **per-company Google Sheets databases**, and **automatic Activity Logs**.

---

## 🌟 Multi-Company & Super Admin Features

- **Super Admin Dashboard (`/admin`)**:
  - Create, edit, activate, and deactivate companies with zero code changes or server restarts.
  - Upload and preview company logos (PNG, JPEG, WebP, GIF), configure document prefixes, cost centres, footer text, and default requester names.
  - Configure each company's Google Sheet ID and test the live connection directly from the dashboard.
  - Create and manage **Company Admin**, **Employee**, and **Super Admin** accounts, assign company permissions, reset passwords, and disable/enable users.
  - View **System & Company Activity Logs**.
- **Persistent Registry Storage**:
  - When Google Sheets is configured (`REGISTRY_GOOGLE_SHEET_ID` or `GOOGLE_SHEET_ID`), company configs, hashed user credentials (`scrypt`), and system logs persist directly in `Registry_Companies`, `Registry_Users`, and `System_Activity_Logs` tabs—compatible with both local Node and serverless deployments.
  - When Google Sheets is not yet configured, it persists atomically to `data/registry.json` and automatically seeds from any existing `companies.json`, `COMPANIES_CONFIG`, or `GOOGLE_SHEET_ID`.
- **Security & Tenant Isolation**:
  - Salted `scrypt` password hashing, HTTP-only HMAC-signed expiring session cookies, login rate limiting, CSRF origin verification, role-based access control (`super_admin`, `company_admin`, `employee`), and server-side tenant isolation on every API route.
- **Per-Company Google Sheets & Concurrency Safety**:
  - Each company uses its own `sheetId` with serialized per-sheet write locks, duplicate request number prevention (`409 Conflict`), and an automatic `Activity_Logs` tab.

---

## 📋 Setup & Deployment Steps

1. **Create Google Sheets & Service Account**:
   - Create a master Google Sheet (for the registry / primary company) and one Google Sheet per company.
   - Enable **Google Sheets API** in Google Cloud Console, create a Service Account + JSON key, and share every Google Sheet with the Service Account email as **Editor**.
2. **Configure Environment Variables (`.env.local` or deployment secrets)**:
   - Copy [.env.example](file:///c:/Users/LOQ/OneDrive/Desktop/Bluezone_Habitat_Daily_Billing_App/.env.example) to `.env.local` and set:
     - `GOOGLE_SERVICE_ACCOUNT_EMAIL`
     - `GOOGLE_PRIVATE_KEY`
     - `GOOGLE_SHEET_ID` (and optionally `REGISTRY_GOOGLE_SHEET_ID`)
     - `AUTH_SECRET`
     - `SUPER_ADMIN_USERNAME` and `SUPER_ADMIN_PASSWORD`
3. **Run & Onboard Companies**:
   - Run `npm run dev` (or `npm run build && npm start`).
   - Open `/admin`, sign in with your Super Admin credentials, create/configure companies, upload logos, test Google Sheet connections, and create Company Admin / Employee logins.
