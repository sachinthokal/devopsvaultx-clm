import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiClient,
  clearToken,
  getDefaultApiUrl,
  getStoredToken,
  saveApiUrl,
  saveToken,
} from './api';
import {
  DEVICE_ID_REGEX,
  PLAN_META,
  PLANS,
  type ClientInstallationRecord,
  type DashboardStats,
  type InstallationSummary,
  type LicenseEventRecord,
  type LicensePlan,
  type LicenseRecord,
  type PlanAccentColor,
  type PlanRecord,
  type VerifyResponse,
} from './types';

function buildFallbackPlans(): PlanRecord[] {
  const accents: Record<string, PlanAccentColor> = {
    TRIAL_14D: 'cyan',
    SHORT_30D: 'emerald',
    ANNUAL_1Y: 'indigo',
    BIENNIAL_2Y: 'amber',
    LONG_3Y: 'rose',
  };
  return PLANS.map((p, idx) => ({
    id: idx + 1,
    plan_id: p,
    label: PLAN_META[p]?.label ?? p,
    days: PLAN_META[p]?.days ?? 365,
    price_inr: Number((PLAN_META[p]?.priceInr ?? '0').replace(/[^0-9]/g, '')) || 0,
    discount_percent: 0,
    offer_tag: p === 'ANNUAL_1Y' ? 'POPULAR' : null,
    accent_color: accents[p] ?? 'indigo',
    note: PLAN_META[p]?.note ?? '',
    is_popular: p === 'ANNUAL_1Y' ? 1 : 0,
    is_active: 1,
    sort_order: (idx + 1) * 10,
  }));
}

function formatInr(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}

function formatRelativeTime(isoStr: string): string {
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return isoStr;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

function isRecentlyOnline(isoStr: string): boolean {
  const ms = Date.parse(isoStr);
  return Number.isFinite(ms) && Date.now() - ms <= 15 * 60 * 1000;
}

function formatShortDate(isoStr: string | null): string {
  if (!isoStr) return '—';
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return isoStr;
  return new Date(ms).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatDaysRemaining(expiryIso: string | null): {
  label: string;
  cls: 'days-ok' | 'days-warn' | 'days-expired';
} | null {
  if (!expiryIso) return null;
  const ms = Date.parse(expiryIso);
  if (!Number.isFinite(ms)) return null;
  const days = Math.ceil((ms - Date.now()) / (24 * 60 * 60 * 1000));
  if (days < 0) return { label: 'Expired', cls: 'days-expired' };
  if (days <= 14) return { label: `${days}d left`, cls: 'days-warn' };
  return { label: `${days}d left`, cls: 'days-ok' };
}

function formatOsLabel(os: string | null): string {
  if (!os) return '';
  const lower = os.toLowerCase();
  if (lower.includes('wsl')) return 'Linux (WSL2)';
  if (lower.includes('windows 11')) return 'Windows 11';
  if (lower.includes('windows 10')) return 'Windows 10';
  if (lower.includes('windows')) return 'Windows';
  if (lower.includes('darwin') || lower.includes('mac')) return 'macOS';
  if (lower.includes('linux')) return 'Linux';
  return os;
}

function formatEventLabel(ev: string | null): string {
  if (!ev) return '—';
  const map: Record<string, string> = {
    LICENSE_ACTIVATED: 'Activated',
    APP_HEARTBEAT: 'Heartbeat',
    APP_LAUNCHED: 'Launched',
    HEARTBEAT: 'Heartbeat',
    LICENSE_RENEWED: 'Renewed',
    LICENSE_EXPIRED: 'Expired',
  };
  return (
    map[ev.toUpperCase()] ??
    ev
      .toLowerCase()
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
    setTimeout(() => setStatus('idle'), 1600);
  };
  return (
    <button type="button" className="btn btn-sm" onClick={handleCopy}>
      {status === 'copied' ? 'Copied!' : status === 'failed' ? 'Copy failed' : label}
    </button>
  );
}

function getEffectiveStatus(lic: LicenseRecord): 'ACTIVE' | 'EXPIRED' | 'REVOKED' {
  if (lic.status === 'REVOKED') return 'REVOKED';
  if (Date.parse(lic.exp) < Date.now()) return 'EXPIRED';
  return 'ACTIVE';
}

function downloadBundleFile(license: LicenseRecord) {
  const bundleJson = JSON.stringify({
    payload: license.payload,
    sig: license.sig,
  });
  const blob = new Blob([bundleJson], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${license.lid}.lic.json`;
  a.click();
  URL.revokeObjectURL(url);
}

function buildClientReply(license: LicenseRecord) {
  const bundleJson = JSON.stringify({
    payload: license.payload,
    sig: license.sig,
  });
  const planLabel = PLAN_META[license.plan]?.label ?? license.plan;
  const expDateReadable = new Date(license.exp).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    timeZone: 'UTC',
  });
  const isRevoked = license.status === 'REVOKED';
  const emailSubject = isRevoked
    ? `[Notice] DVX-CLM License Revoked — ${license.lid} (${license.cust})`
    : `✅ Software License Activated — ${license.lid} (${license.cust})`;

  const clientReplyText = [
    `Hello ${license.cust},`,
    '',
    isRevoked
      ? '⚠️ This is a notification that your DevOpsVaultX (DVX-CLM) software license has been REVOKED.'
      : '🎉 Great news! Your DevOpsVaultX (DVX-CLM) software license has been issued and is ready for activation.',
    '',
    '━━━━━━━━━━━━━━━━━━━━━━',
    '📋 LICENSE SUMMARY',
    '━━━━━━━━━━━━━━━━━━━━━━',
    `• License ID : ${license.lid}`,
    `• Application: ${license.app}`,
    `• Device ID  : ${license.dev}`,
    `• Plan       : ${planLabel} (${license.plan})`,
    `• Valid Until: ${expDateReadable} (${license.exp})`,
    `• Status     : ${license.status}`,
    '',
    ...(isRevoked
      ? []
      : [
          '━━━━━━━━━━━━━━━━━━━━━━',
          '🚀 HOW TO ACTIVATE (1-STEP)',
          '━━━━━━━━━━━━━━━━━━━━━━',
          '1. Open your application and go to Activate / Renew License.',
          `2. Enter your License Key below and click "Activate":`,
          '',
          `▶ LICENSE KEY: ${license.lid}`,
          '',
        ]),
    '━━━━━━━━━━━━━━━━━━━━━━',
    'Need help? Just reply to this message and we will assist you right away.',
    '',
    'Best regards,',
    'DevOpsVaultX Licensing Team',
    'https://devopsvaultx.com',
  ].join('\n');

  return {
    bundleJson,
    clientReplyText,
    mailtoHref: `mailto:${encodeURIComponent(license.email ?? '')}?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(clientReplyText)}`,
    gmailHref: `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(license.email ?? '')}&su=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(clientReplyText)}`,
    whatsappHref: `https://wa.me/?text=${encodeURIComponent(clientReplyText)}`,
  };
}

export default function App() {
  const [apiUrl, setApiUrl] = useState(getDefaultApiUrl);
  const [token, setToken] = useState<string | null>(getStoredToken);
  const [remember, setRemember] = useState(false);
  const [loginTokenInput, setLoginTokenInput] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginLoading, setLoginLoading] = useState(false);

  const client = useMemo(
    () => (token ? new ApiClient(apiUrl, token) : null),
    [apiUrl, token],
  );

  // Navigation tab
  const [activeTab, setActiveTab] = useState<'licenses' | 'installations'>('licenses');

  // Dashboard state
  const [plans, setPlans] = useState<PlanRecord[]>(buildFallbackPlans);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [licenses, setLicenses] = useState<LicenseRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Filters & Pagination (10 per page)
  const PAGE_SIZE = 10;
  const [installOffset, setInstallOffset] = useState(0);
  const [installations, setInstallations] = useState<ClientInstallationRecord[]>([]);
  const [installSummary, setInstallSummary] = useState<InstallationSummary | null>(null);
  const [installTotal, setInstallTotal] = useState(0);
  const [installLoading, setInstallLoading] = useState(false);
  const [installSearch, setInstallSearch] = useState('');
  const [debouncedInstallSearch, setDebouncedInstallSearch] = useState('');
  const [installStatusFilter, setInstallStatusFilter] = useState('');

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [planFilter, setPlanFilter] = useState('');
  const [offset, setOffset] = useState(0);

  // Modals
  const [showIssueModal, setShowIssueModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [issueInitialPlan, setIssueInitialPlan] =
    useState<LicensePlan>('ANNUAL_1Y');
  const [showPlansModal, setShowPlansModal] = useState(false);
  const [detailData, setDetailData] = useState<{
    license: LicenseRecord;
    events: LicenseEventRecord[];
  } | null>(null);
  const [installDetail, setInstallDetail] =
    useState<ClientInstallationRecord | null>(null);
  const [renewTarget, setRenewTarget] = useState<LicenseRecord | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<LicenseRecord | null>(null);
  const [reactivateTarget, setReactivateTarget] =
    useState<LicenseRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LicenseRecord | null>(null);
  const [showVerifyModal, setShowVerifyModal] = useState(false);
  const [publicKeyInfo, setPublicKeyInfo] = useState<{
    spkiBase64: string;
    pem: string;
  } | null>(null);

  const handleLogout = useCallback(() => {
    clearToken();
    setToken(null);
    setStats(null);
    setLicenses([]);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const loadStats = useCallback(async () => {
    if (!client) return;
    try {
      const statsRes = await client.getStats();
      setStats(statsRes);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load stats';
      if (msg.includes('401') || msg.toLowerCase().includes('unauthorized')) {
        handleLogout();
        setLoginError('Session expired or invalid ADMIN_TOKEN.');
      } else {
        setBannerError(msg);
      }
    }
  }, [client, handleLogout]);

  const loadLicenses = useCallback(async () => {
    if (!client) return;
    setLoading(true);
    setBannerError(null);
    try {
      const listRes = await client.listLicenses({
        q: debouncedSearch || undefined,
        status: statusFilter || undefined,
        plan: planFilter || undefined,
        limit: PAGE_SIZE,
        offset,
      });
      setLicenses(listRes.items);
      setTotal(listRes.total);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load data';
      if (msg.includes('401') || msg.toLowerCase().includes('unauthorized')) {
        handleLogout();
        setLoginError('Session expired or invalid ADMIN_TOKEN.');
      } else {
        setBannerError(msg);
      }
    } finally {
      setLoading(false);
    }
  }, [client, debouncedSearch, statusFilter, planFilter, offset, handleLogout]);

  const loadDashboard = useCallback(async () => {
    await Promise.all([loadStats(), loadLicenses()]);
  }, [loadStats, loadLicenses]);

  useEffect(() => {
    if (client) {
      void loadStats();
    }
  }, [client, loadStats]);

  useEffect(() => {
    if (client) {
      void loadLicenses();
    }
  }, [client, loadLicenses]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedInstallSearch(installSearch.trim());
      setInstallOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [installSearch]);

  const loadPlans = useCallback(async () => {
    if (!client) return;
    try {
      const res = await client.listPlans();
      if (Array.isArray(res.items) && res.items.length > 0) {
        setPlans(res.items);
      }
    } catch {
      // Keep fallback plans if endpoint unavailable
    }
  }, [client]);

  useEffect(() => {
    if (client) {
      void loadPlans();
    }
  }, [client, loadPlans]);

  const loadInstallations = useCallback(async () => {
    if (!client) return;
    setInstallLoading(true);
    setBannerError(null);
    try {
      const res = await client.listInstallations({
        q: debouncedInstallSearch || undefined,
        status: installStatusFilter || undefined,
        limit: PAGE_SIZE,
        offset: installOffset,
      });
      setInstallations(res.items);
      setInstallTotal(res.total);
      setInstallSummary(res.summary);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load installations';
      if (msg.includes('401') || msg.toLowerCase().includes('unauthorized')) {
        handleLogout();
        setLoginError('Session expired or invalid ADMIN_TOKEN.');
      } else {
        setBannerError(msg);
      }
    } finally {
      setInstallLoading(false);
    }
  }, [
    client,
    debouncedInstallSearch,
    installStatusFilter,
    installOffset,
    handleLogout,
  ]);

  useEffect(() => {
    if (client) {
      void loadInstallations();
    }
  }, [client, loadInstallations]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoginLoading(true);
    try {
      const cleanUrl = saveApiUrl(apiUrl);
      const cleanToken = loginTokenInput.trim();
      if (!cleanToken) {
        throw new Error('Please enter your ADMIN_TOKEN.');
      }
      const testClient = new ApiClient(cleanUrl, cleanToken);
      await testClient.checkAuth();
      saveToken(cleanToken, remember);
      setApiUrl(cleanUrl);
      setToken(cleanToken);
      setLoginTokenInput('');
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoginLoading(false);
    }
  };

  const openDetail = async (lid: string) => {
    if (!client) return;
    try {
      const res = await client.getLicense(lid);
      setDetailData({ license: res.license, events: res.events });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to load license');
    }
  };

  const openPublicKey = async () => {
    try {
      const c = client ?? new ApiClient(apiUrl, '');
      const res = await c.getPublicKey();
      setPublicKeyInfo({ spkiBase64: res.spkiBase64, pem: res.pem });
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : 'Failed to fetch public key',
      );
    }
  };

  if (!token) {
    return (
      <div className="login-wrap">
        <form className="login-card" onSubmit={handleLoginSubmit}>
          <div className="brand" style={{ marginBottom: 20 }}>
            <div className="brand-badge">DVX</div>
            <div>
              <h1>DVX-CLM Admin Portal</h1>
              <p>DevOpsVaultX Central License Manager</p>
            </div>
          </div>

          {loginError && <div className="alert alert-error">{loginError}</div>}

          <div className="field">
            <label htmlFor="api-url">Worker API Base URL</label>
            <input
              id="api-url"
              className="input mono"
              type="url"
              required
              placeholder="https://dvx-clm-worker.<subdomain>.workers.dev"
              value={apiUrl}
              onChange={(e) => setApiUrl(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="admin-token">Admin Bearer Token</label>
            <input
              id="admin-token"
              className="input mono"
              type="password"
              required
              placeholder="Enter ADMIN_TOKEN"
              value={loginTokenInput}
              onChange={(e) => setLoginTokenInput(e.target.value)}
            />
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            Remember token in localStorage (otherwise sessionStorage)
          </label>

          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: '100%' }}
            disabled={loginLoading}
          >
            {loginLoading ? 'Verifying...' : 'Sign In'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-badge">DVX</div>
            <div>
              <div className="brand-title-row">
                <h1>DVX-CLM Admin Portal</h1>
                <span
                  className={`env-pill ${
                    apiUrl.includes('localhost') || apiUrl.includes('127.0.0.1')
                      ? 'env-local'
                      : 'env-live'
                  }`}
                >
                  {apiUrl.includes('localhost') || apiUrl.includes('127.0.0.1')
                    ? 'Local'
                    : 'Production'}
                </span>
              </div>
              <div className="brand-sub mono">{apiUrl}</div>
            </div>
          </div>

          <div className="actions-row">
            <button
              type="button"
              className="btn"
              onClick={() => setShowPlansModal(true)}
            >
              Plans
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setShowVerifyModal(true)}
            >
              Verify License
            </button>
            <button type="button" className="btn" onClick={openPublicKey}>
              Public Key
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setShowImportModal(true)}
            >
              Import .lic.json
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setIssueInitialPlan('ANNUAL_1Y');
                setShowIssueModal(true);
              }}
            >
              + Issue License
            </button>
            <button type="button" className="btn" onClick={handleLogout}>
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="main-shell">
        {bannerError && <div className="alert alert-error">{bannerError}</div>}

        <div className="tab-bar">
          <button
            type="button"
            className={`tab-btn${activeTab === 'licenses' ? ' active' : ''}`}
            onClick={() => setActiveTab('licenses')}
          >
            Licenses
            <span className="tab-count">{stats?.total ?? total}</span>
          </button>
          <button
            type="button"
            className={`tab-btn${activeTab === 'installations' ? ' active' : ''}`}
            onClick={() => setActiveTab('installations')}
          >
            Client Installations
            <span className="tab-count">
              {installSummary?.totalDevices ?? installTotal}
            </span>
          </button>
        </div>

        {activeTab === 'installations' ? (
          <>
            <section className="kpi-grid">
              <div className="kpi-card">
                <div className="kpi-top">
                  <span className="kpi-label">Installed Devices</span>
                  <span className="kpi-tag">Total</span>
                </div>
                <div className="kpi-value">{installSummary?.totalDevices ?? '—'}</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-top">
                  <span className="kpi-label">Active Licenses</span>
                  <span className="kpi-tag">Live</span>
                </div>
                <div className="kpi-value" style={{ color: '#6ee7b7' }}>
                  {installSummary?.activeLicenses ?? '—'}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-top">
                  <span className="kpi-label">Trials</span>
                  <span className="kpi-tag">14D</span>
                </div>
                <div className="kpi-value" style={{ color: '#93c5fd' }}>
                  {installSummary?.trials ?? '—'}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-top">
                  <span className="kpi-label">Expired / Unactivated</span>
                  <span className="kpi-tag">Attention</span>
                </div>
                <div className="kpi-value" style={{ color: '#fcd34d' }}>
                  {installSummary?.expiredOrUnactivated ?? '—'}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-top">
                  <span className="kpi-label">Active Last 24h</span>
                  <span className="kpi-tag">Pulse</span>
                </div>
                <div className="kpi-value" style={{ color: '#a5b4fc' }}>
                  {installSummary?.activeLast24h ?? '—'}
                </div>
              </div>
            </section>

            <section className="panel">
              <div className="toolbar">
                <input
                  className="input search-input"
                  placeholder="Search by Shop, App, Device ID, License ID, Plan, OS..."
                  value={installSearch}
                  onChange={(e) => setInstallSearch(e.target.value)}
                />
                <select
                  className="select"
                  value={installStatusFilter}
                  onChange={(e) => {
                    setInstallStatusFilter(e.target.value);
                    setInstallOffset(0);
                  }}
                >
                  <option value="">All Statuses</option>
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="EXPIRED">EXPIRED</option>
                  <option value="REVOKED">REVOKED</option>
                  <option value="UNACTIVATED">UNACTIVATED</option>
                </select>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void loadInstallations()}
                  disabled={installLoading}
                >
                  {installLoading ? 'Refreshing...' : 'Refresh'}
                </button>
              </div>

              <div className="table-wrap">
                <table className="responsive-table">
                  <thead>
                    <tr>
                      <th>Shop / App</th>
                      <th>Device ID</th>
                      <th>Plan</th>
                      <th>Status</th>
                      <th>Validity</th>
                      <th>Last Seen</th>
                    </tr>
                  </thead>
                  <tbody>
                    {installLoading && installations.length === 0 ? (
                      [1, 2, 3].map((idx) => (
                        <tr key={idx}>
                          <td colSpan={6}>
                            <div className="skeleton-line" style={{ width: '100%' }} />
                          </td>
                        </tr>
                      ))
                    ) : installations.length === 0 ? (
                      <tr>
                        <td colSpan={6} style={{ textAlign: 'center', padding: 36 }}>
                          <span className="muted">
                            No client installations recorded yet.
                          </span>
                        </td>
                      </tr>
                    ) : (
                      installations.map((inst) => {
                        const statusUpper = (inst.status || 'UNACTIVATED').toUpperCase();
                        const badgeClass =
                          statusUpper === 'ACTIVE'
                            ? 'badge-active'
                            : statusUpper === 'EXPIRED'
                              ? 'badge-expired'
                              : 'badge-revoked';
                        const daysLeft = formatDaysRemaining(inst.expiry_date);
                        const online = isRecentlyOnline(inst.last_seen_at);
                        return (
                          <tr
                            key={`${inst.app_id}:${inst.device_id}`}
                            className="clickable-row"
                            onClick={() => setInstallDetail(inst)}
                          >
                            <td data-label="Shop / App">
                              <div>
                                <div className="cell-title">
                                  {inst.shop_name || (
                                    <span className="muted">Unnamed Shop</span>
                                  )}
                                </div>
                                <div className="tags-row">
                                  <span className="tag tag-app">{inst.app_id}</span>
                                </div>
                              </div>
                            </td>
                            <td data-label="Device ID" className="mono nowrap">
                              {inst.device_id}
                            </td>
                            <td data-label="Plan" className="nowrap">
                              {inst.plan ? (
                                <span className="badge badge-plan">{inst.plan}</span>
                              ) : (
                                <span className="muted">—</span>
                              )}
                            </td>
                            <td data-label="Status" className="nowrap">
                              <span className={`badge ${badgeClass}`}>
                                {statusUpper}
                              </span>
                            </td>
                            <td
                              data-label="Validity"
                              title={`Activated: ${inst.activated_at || '—'}\nExpires: ${inst.expiry_date || '—'}`}
                            >
                              <div className="expiry-stack">
                                <span>{formatShortDate(inst.expiry_date)}</span>
                                {daysLeft && (
                                  <span className={`days-pill ${daysLeft.cls}`}>
                                    {daysLeft.label}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td
                              data-label="Last Seen"
                              className="nowrap"
                              title={inst.last_seen_at}
                            >
                              <span className="live-status">
                                <span
                                  className={online ? 'live-dot' : 'live-dot-muted'}
                                />
                                {formatRelativeTime(inst.last_seen_at)}
                              </span>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
              <div className="panel-footer">
                <span>
                  Showing{' '}
                  {installations.length === 0 ? 0 : installOffset + 1}–
                  {installOffset + installations.length} of {installTotal}{' '}
                  installations
                </span>
                <div className="pagination-controls">
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={installOffset === 0 || installLoading}
                    onClick={() =>
                      setInstallOffset((prev) => Math.max(0, prev - PAGE_SIZE))
                    }
                  >
                    Back
                  </button>
                  <span>
                    Page {Math.floor(installOffset / PAGE_SIZE) + 1} /{' '}
                    {Math.max(1, Math.ceil(installTotal / PAGE_SIZE))}
                  </span>
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={
                      installOffset + PAGE_SIZE >= installTotal ||
                      installLoading
                    }
                    onClick={() => setInstallOffset((prev) => prev + PAGE_SIZE)}
                  >
                    Next
                  </button>
                </div>
              </div>
            </section>
          </>
        ) : (
          <>
            <section className="kpi-grid">
              <div className="kpi-card">
                <div className="kpi-top">
                  <span className="kpi-label">Total Licenses</span>
                  <span className="kpi-tag">All</span>
                </div>
                <div className="kpi-value">{stats?.total ?? '—'}</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-top">
                  <span className="kpi-label">Active</span>
                  <span className="kpi-tag">Valid</span>
                </div>
                <div className="kpi-value" style={{ color: '#6ee7b7' }}>
                  {stats?.active ?? '—'}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-top">
                  <span className="kpi-label">Expiring ≤ 30d</span>
                  <span className="kpi-tag">Soon</span>
                </div>
                <div className="kpi-value" style={{ color: '#fcd34d' }}>
                  {stats?.expiringSoon ?? '—'}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-top">
                  <span className="kpi-label">Expired</span>
                  <span className="kpi-tag">Past</span>
                </div>
                <div className="kpi-value" style={{ color: '#fbbf24' }}>
                  {stats?.expired ?? '—'}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-top">
                  <span className="kpi-label">Revoked</span>
                  <span className="kpi-tag">Blocked</span>
                </div>
                <div className="kpi-value" style={{ color: '#fda4af' }}>
                  {stats?.revoked ?? '—'}
                </div>
              </div>
            </section>

      <section className="panel">
        <div className="toolbar">
          <input
            className="input search-input"
            placeholder="Search by License ID, Customer, Email, Device ID, App, Plan, Notes..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            className="select"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">All Statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="EXPIRED">Expired</option>
            <option value="REVOKED">Revoked</option>
          </select>
          <select
            className="select"
            value={planFilter}
            onChange={(e) => {
              setPlanFilter(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">All Plans</option>
            {plans.map((p) => (
              <option key={p.plan_id} value={p.plan_id}>
                {p.plan_id} ({p.days}d)
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn"
            onClick={() => void loadDashboard()}
            disabled={loading}
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>

        <div className="table-wrap">
          <table className="responsive-table">
            <thead>
              <tr>
                <th>License ID</th>
                <th>Customer</th>
                <th>App</th>
                <th>Plan</th>
                <th>Expires</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {licenses.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 32 }}>
                    <span className="muted">
                      {loading ? 'Loading licenses...' : 'No licenses found.'}
                    </span>
                  </td>
                </tr>
              ) : (
                licenses.map((lic) => {
                  const eff = getEffectiveStatus(lic);
                  const daysLeft = formatDaysRemaining(lic.exp);
                  return (
                    <tr
                      key={lic.lid}
                      className="clickable-row"
                      onClick={() => void openDetail(lic.lid)}
                    >
                      <td data-label="License ID" className="mono nowrap">
                        {lic.lid}
                      </td>
                      <td data-label="Customer">
                        <div className="cell-title">{lic.cust}</div>
                      </td>
                      <td data-label="App" className="nowrap">
                        <span className="tag tag-app">{lic.app}</span>
                      </td>
                      <td data-label="Plan" className="nowrap">
                        <span className="badge badge-plan">{lic.plan}</span>
                      </td>
                      <td data-label="Expires" className="nowrap" title={lic.exp}>
                        <div className="expiry-stack">
                          <span>{formatShortDate(lic.exp)}</span>
                          {eff !== 'REVOKED' && daysLeft && (
                            <span className={`days-pill ${daysLeft.cls}`}>
                              {daysLeft.label}
                            </span>
                          )}
                        </div>
                      </td>
                      <td data-label="Status" className="nowrap">
                        <span
                          className={`badge ${
                            eff === 'ACTIVE'
                              ? 'badge-active'
                              : eff === 'EXPIRED'
                                ? 'badge-expired'
                                : 'badge-revoked'
                          }`}
                        >
                          {eff}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <div className="panel-footer">
          <span>
            Showing {licenses.length === 0 ? 0 : offset + 1}–{offset + licenses.length} of {total} licenses
          </span>
          <div className="pagination-controls">
            <button
              type="button"
              className="btn btn-xs"
              disabled={offset === 0 || loading}
              onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
            >
              Back
            </button>
            <span>
              Page {Math.floor(offset / PAGE_SIZE) + 1} / {Math.max(1, Math.ceil(total / PAGE_SIZE))}
            </span>
            <button
              type="button"
              className="btn btn-xs"
              disabled={offset + PAGE_SIZE >= total || loading}
              onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
            >
              Next
            </button>
          </div>
        </div>
      </section>
        </>
      )}
      </main>

      {showIssueModal && client && (
        <IssueLicenseModal
          client={client}
          plans={plans}
          initialPlan={issueInitialPlan}
          onClose={() => setShowIssueModal(false)}
          onIssued={(created) => {
            setShowIssueModal(false);
            void loadDashboard();
            void openDetail(created.lid);
          }}
        />
      )}

      {showImportModal && client && (
        <ImportLicenseModal
          client={client}
          onClose={() => setShowImportModal(false)}
          onImported={(imported) => {
            setShowImportModal(false);
            void loadDashboard();
            void openDetail(imported.lid);
          }}
        />
      )}

      {showPlansModal && client && (
        <PlansModal
          client={client}
          plans={plans}
          onClose={() => setShowPlansModal(false)}
          onPlansChanged={() => {
            void loadPlans();
          }}
          onSelectPlan={(selectedPlan) => {
            setShowPlansModal(false);
            setIssueInitialPlan(selectedPlan);
            setShowIssueModal(true);
          }}
        />
      )}

      {renewTarget && client && (
        <RenewLicenseModal
          client={client}
          plans={plans}
          license={renewTarget}
          onClose={() => setRenewTarget(null)}
          onRenewed={(updated) => {
            setRenewTarget(null);
            void loadDashboard();
            void openDetail(updated.lid);
          }}
        />
      )}

      {revokeTarget && client && (
        <RevokeLicenseModal
          client={client}
          license={revokeTarget}
          onClose={() => setRevokeTarget(null)}
          onRevoked={() => {
            setRevokeTarget(null);
            void loadDashboard();
          }}
        />
      )}

      {reactivateTarget && client && (
        <ConfirmActionModal
          title={`Reactivate ${reactivateTarget.lid}?`}
          message={`This will restore ACTIVE status for ${reactivateTarget.cust} (${reactivateTarget.dev}).`}
          confirmLabel="Reactivate License"
          confirmVariant="primary"
          onClose={() => setReactivateTarget(null)}
          onConfirm={async () => {
            await client.reactivateLicense(reactivateTarget.lid);
            setReactivateTarget(null);
            await loadDashboard();
          }}
        />
      )}

      {deleteTarget && client && (
        <ConfirmActionModal
          title={`Delete ${deleteTarget.lid}?`}
          message={`Permanently delete revoked license for ${deleteTarget.cust} and its audit history from D1? This cannot be undone.`}
          confirmLabel="Delete Permanently"
          confirmVariant="danger"
          onClose={() => setDeleteTarget(null)}
          onConfirm={async () => {
            await client.deleteLicense(deleteTarget.lid);
            setDeleteTarget(null);
            await loadDashboard();
          }}
        />
      )}

      {detailData && (
        <LicenseDetailModal
          license={detailData.license}
          events={detailData.events}
          onClose={() => setDetailData(null)}
          onRenew={() => {
            const target = detailData.license;
            setDetailData(null);
            setRenewTarget(target);
          }}
          onRevoke={() => {
            const target = detailData.license;
            setDetailData(null);
            setRevokeTarget(target);
          }}
          onReactivate={() => {
            const target = detailData.license;
            setDetailData(null);
            setReactivateTarget(target);
          }}
          onDelete={() => {
            const target = detailData.license;
            setDetailData(null);
            setDeleteTarget(target);
          }}
        />
      )}

      {installDetail && (
        <InstallationDetailModal
          installation={installDetail}
          onClose={() => setInstallDetail(null)}
        />
      )}

      {showVerifyModal && (
        <VerifyLicenseModal
          client={client ?? new ApiClient(apiUrl, '')}
          onClose={() => setShowVerifyModal(false)}
        />
      )}

      {publicKeyInfo && (
        <div className="modal-backdrop" onClick={() => setPublicKeyInfo(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Ed25519 Verification Public Key</h2>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setPublicKeyInfo(null)}
              >
                Close
              </button>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>
              Embed this public key in your client applications to verify DVX-CLM
              licenses offline.
            </p>
            <div className="field">
              <div className="code-header">
                <span>SPKI Base64</span>
                <CopyButton text={publicKeyInfo.spkiBase64} />
              </div>
              <div className="code-box">{publicKeyInfo.spkiBase64}</div>
            </div>
            <div className="field">
              <div className="code-header">
                <span>PEM Format</span>
                <CopyButton text={publicKeyInfo.pem} />
              </div>
              <div className="code-box">{publicKeyInfo.pem}</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function IssueLicenseModal({
  client,
  plans,
  initialPlan = 'ANNUAL_1Y',
  onClose,
  onIssued,
}: {
  client: ApiClient;
  plans: PlanRecord[];
  initialPlan?: LicensePlan;
  onClose: () => void;
  onIssued: (lic: LicenseRecord) => void;
}) {
  const [app, setApp] = useState('retail-pos');
  const [dev, setDev] = useState('');
  const [allowWildcard, setAllowWildcard] = useState(false);
  const [plan, setPlan] = useState<LicensePlan>(initialPlan);
  const [cust, setCust] = useState('');
  const [email, setEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [customLid, setCustomLid] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const normalizedDev = dev.trim().toUpperCase();
  const isAutoBind = normalizedDev === '' || normalizedDev === 'AUTO_BIND';
  const isDevValid =
    isAutoBind ||
    (normalizedDev === '*' && allowWildcard) ||
    DEVICE_ID_REGEX.test(normalizedDev);
  const selectedPlanObj = plans.find((p) => p.plan_id === plan);
  const effectivePrice = selectedPlanObj
    ? selectedPlanObj.discount_percent > 0
      ? Math.round(
          selectedPlanObj.price_inr * (1 - selectedPlanObj.discount_percent / 100),
        )
      : selectedPlanObj.price_inr
    : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!isDevValid) {
      setError(
        allowWildcard
          ? 'Device ID must match DVXCLM-XXX-XXXX or *.'
          : 'Device ID must match DVXCLM-XXX-XXXX (e.g. DVXCLM-A1B-2C3D).',
      );
      return;
    }
    setSubmitting(true);
    try {
      const res = await client.issueLicense({
        lid: customLid.trim() || undefined,
        app: app.trim().toLowerCase(),
        dev: isAutoBind ? 'AUTO_BIND' : normalizedDev,
        plan,
        cust: cust.trim(),
        email: email.trim() || undefined,
        notes: notes.trim() || undefined,
        allowWildcard,
      });
      onIssued(res.license);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to issue license');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="brand-title-row">
            <h2>Issue New License</h2>
            <span className="badge badge-plan">Ed25519 Signed</span>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="modal-section-card">
            <div className="modal-section-title">
              <span>Application & Device Binding</span>
              <span className={`badge ${isDevValid ? 'badge-active' : 'badge-revoked'}`}>
                {isAutoBind
                  ? 'Auto-Bind on 1st PC'
                  : isDevValid
                    ? 'Device ID Valid'
                    : 'Expected DVXCLM-XXX-XXXX'}
              </span>
            </div>

            <div className="grid-2">
              <div className="field">
                <label>App Identifier *</label>
                <input
                  className="input mono"
                  required
                  placeholder="retail-pos"
                  value={app}
                  onChange={(e) => setApp(e.target.value)}
                />
              </div>

              <div className="field">
                <label>Plan *</label>
                <select
                  className="select"
                  value={plan}
                  onChange={(e) => setPlan(e.target.value as LicensePlan)}
                >
                  {plans.map((p) => (
                    <option key={p.plan_id} value={p.plan_id}>
                      {p.plan_id} — {p.label} ({p.days}d)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {selectedPlanObj && (
              <div className="plan-preview-bar">
                <div className="actions-row" style={{ gap: 6 }}>
                  <span className="badge badge-plan">{selectedPlanObj.days} Days</span>
                  {selectedPlanObj.offer_tag && (
                    <span className="offer-badge">{selectedPlanObj.offer_tag}</span>
                  )}
                </div>
                <div className="actions-row" style={{ gap: 8 }}>
                  {effectivePrice !== null && (
                    <strong>{formatInr(effectivePrice)}</strong>
                  )}
                  {selectedPlanObj.discount_percent > 0 && (
                    <span className="plan-discount-pill">
                      {selectedPlanObj.discount_percent}% OFF
                    </span>
                  )}
                </div>
              </div>
            )}

            <div className="field">
              <label>Client Device ID (optional — auto-binds on 1st activation)</label>
              <input
                className="input mono"
                placeholder="Leave blank for Auto-Bind, or DVXCLM-A1B-2C3D"
                value={dev}
                onChange={(e) => setDev(e.target.value)}
              />
            </div>

            <label className="toggle-card" style={{ marginBottom: 0 }}>
              <input
                type="checkbox"
                checked={allowWildcard}
                onChange={(e) => setAllowWildcard(e.target.checked)}
              />
              <span>
                Allow wildcard device <span className="tag mono">*</span> (unchecked by
                default for hardware binding)
              </span>
            </label>
          </div>

          <div className="modal-section-card" style={{ marginBottom: 16 }}>
            <div className="modal-section-title">
              <span>Customer & Metadata</span>
            </div>

            <div className="grid-2">
              <div className="field">
                <label>Customer / Organization *</label>
                <input
                  className="input"
                  required
                  placeholder="Om Sai Brand Home"
                  value={cust}
                  onChange={(e) => setCust(e.target.value)}
                />
              </div>

              <div className="field">
                <label>Customer Email (optional)</label>
                <input
                  className="input"
                  type="email"
                  placeholder="owner@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </div>

            <div className="grid-2">
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Custom License ID (optional)</label>
                <input
                  className="input mono"
                  placeholder="Auto (LIC-YYYY-NNNN)"
                  value={customLid}
                  onChange={(e) => setCustomLid(e.target.value)}
                />
              </div>

              <div className="field" style={{ marginBottom: 0 }}>
                <label>Internal Notes (optional)</label>
                <input
                  className="input"
                  placeholder="Invoice # / POS terminal info"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="actions-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Signing & Issuing...' : 'Issue & Sign License'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function RenewLicenseModal({
  client,
  plans,
  license,
  onClose,
  onRenewed,
}: {
  client: ApiClient;
  plans: PlanRecord[];
  license: LicenseRecord;
  onClose: () => void;
  onRenewed: (lic: LicenseRecord) => void;
}) {
  const [plan, setPlan] = useState<LicensePlan>(license.plan);
  const [dev, setDev] = useState(license.dev);
  const [allowWildcard, setAllowWildcard] = useState(license.dev === '*');
  const [extendFromCurrent, setExtendFromCurrent] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await client.renewLicense(license.lid, {
        plan,
        dev: dev.trim().toUpperCase(),
        allowWildcard,
        extendFromCurrent,
      });
      onRenewed(res.license);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to renew license');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Renew {license.lid}</h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label>Renewal Plan</label>
            <select
              className="select"
              value={plan}
              onChange={(e) => setPlan(e.target.value as LicensePlan)}
            >
              {plans.map((p) => (
                <option key={p.plan_id} value={p.plan_id}>
                  {p.plan_id} — {p.label} ({p.days}d)
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label>Device ID</label>
            <input
              className="input mono"
              required
              value={dev}
              onChange={(e) => setDev(e.target.value)}
            />
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={allowWildcard}
              onChange={(e) => setAllowWildcard(e.target.checked)}
            />
            Allow wildcard device (`*`)
          </label>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={extendFromCurrent}
              onChange={(e) => setExtendFromCurrent(e.target.checked)}
            />
            Extend from current expiry ({license.exp}) if not yet expired
          </label>

          <div className="actions-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Renewing...' : 'Renew & Re-Sign'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function LicenseDetailModal({
  license,
  events,
  onClose,
  onRenew,
  onRevoke,
  onReactivate,
  onDelete,
}: {
  license: LicenseRecord;
  events: LicenseEventRecord[];
  onClose: () => void;
  onRenew: () => void;
  onRevoke: () => void;
  onReactivate: () => void;
  onDelete: () => void;
}) {
  const [modalTab, setModalTab] = useState<'overview' | 'bundle' | 'audit'>(
    'overview',
  );
  const { bundleJson, clientReplyText, gmailHref, whatsappHref } =
    buildClientReply(license);
  const eff = getEffectiveStatus(license);
  const daysLeft = formatDaysRemaining(license.exp);
  const isExpPassed = Date.parse(license.exp) < Date.now();

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="brand-title-row">
            <h2>
              <span className="mono">{license.lid}</span> — {license.cust}
            </h2>
            <span
              className={`badge ${
                eff === 'ACTIVE'
                  ? 'badge-active'
                  : eff === 'EXPIRED'
                    ? 'badge-expired'
                    : 'badge-revoked'
              }`}
            >
              {eff}
            </span>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="modal-tabs">
          <button
            type="button"
            className={`modal-tab-btn${modalTab === 'overview' ? ' active' : ''}`}
            onClick={() => setModalTab('overview')}
          >
            Overview & Actions
          </button>
          <button
            type="button"
            className={`modal-tab-btn${modalTab === 'bundle' ? ' active' : ''}`}
            onClick={() => setModalTab('bundle')}
          >
            Bundle & Crypto
          </button>
          <button
            type="button"
            className={`modal-tab-btn${modalTab === 'audit' ? ' active' : ''}`}
            onClick={() => setModalTab('audit')}
          >
            Audit Trail
            <span className="tab-count">{events.length}</span>
          </button>
        </div>

        {modalTab === 'overview' && (
          <>
            <div className="detail-grid">
              <div>
                <div className="detail-item-label">Application</div>
                <div className="detail-item-value" style={{ marginTop: 4 }}>
                  <span className="tag tag-app">{license.app}</span>
                </div>
              </div>
              <div>
                <div className="detail-item-label">Device ID</div>
                <div className="detail-item-value mono">{license.dev}</div>
              </div>
              <div>
                <div className="detail-item-label">Plan</div>
                <div className="detail-item-value" style={{ marginTop: 4 }}>
                  <span className="badge badge-plan">{license.plan}</span>
                </div>
              </div>
              <div>
                <div className="detail-item-label">Validity</div>
                <div className="detail-item-value">
                  <div>
                    {formatShortDate(license.iat)} → {formatShortDate(license.exp)}
                  </div>
                  {eff !== 'REVOKED' && daysLeft && (
                    <span
                      className={`days-pill ${daysLeft.cls}`}
                      style={{ marginTop: 4 }}
                    >
                      {daysLeft.label}
                    </span>
                  )}
                </div>
              </div>
              {license.email && (
                <div>
                  <div className="detail-item-label">Customer Email</div>
                  <div className="detail-item-value">{license.email}</div>
                </div>
              )}
              {license.notes && (
                <div>
                  <div className="detail-item-label">Notes</div>
                  <div className="detail-item-value">{license.notes}</div>
                </div>
              )}
              {license.revoke_reason && (
                <div>
                  <div className="detail-item-label">Revoke Reason</div>
                  <div className="detail-item-value">{license.revoke_reason}</div>
                </div>
              )}
            </div>

            <div className="modal-section-card">
              <div className="modal-section-title">
                <span>License Lifecycle</span>
                {license.status === 'REVOKED' && isExpPassed && (
                  <span className="muted" style={{ textTransform: 'none', fontWeight: 500 }}>
                    Expired — renew to restore access
                  </span>
                )}
              </div>
              <div className="actions-row">
                <button
                  type="button"
                  className={`btn btn-sm${license.status === 'REVOKED' && isExpPassed ? ' btn-primary' : ''}`}
                  onClick={onRenew}
                >
                  Renew
                </button>
                {license.status === 'ACTIVE' ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={onRevoke}
                  >
                    Revoke
                  </button>
                ) : (
                  <>
                    {!isExpPassed && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={onReactivate}
                      >
                        Reactivate
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={onDelete}
                    >
                      Delete
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="modal-section-card" style={{ marginBottom: 0 }}>
              <div className="modal-section-title">
                <span>1-Code License Key & Delivery</span>
                <div className="actions-row" style={{ gap: 6 }}>
                  <CopyButton text={license.lid} label="Copy Key" />
                  <CopyButton text={clientReplyText} label="Copy Message" />
                </div>
              </div>
              <div
                className="plan-preview-bar"
                style={{ marginBottom: 12, justifyContent: 'space-between' }}
              >
                <span className="muted">License Key</span>
                <strong className="mono" style={{ fontSize: '0.96rem', letterSpacing: '0.03em' }}>
                  {license.lid}
                </strong>
              </div>
              <div className="actions-row">
                <a
                  className="btn btn-primary btn-sm"
                  href={gmailHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ textDecoration: 'none' }}
                >
                  Send via Gmail
                </a>
                <a
                  className="btn btn-sm btn-whatsapp"
                  href={whatsappHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ textDecoration: 'none' }}
                >
                  Send via WhatsApp
                </a>
              </div>
            </div>
          </>
        )}

        {modalTab === 'bundle' && (
          <>
            <div className="field">
              <div className="code-header">
                <span>Combined Bundle JSON (1-Paste Format)</span>
                <div className="actions-row">
                  <CopyButton text={bundleJson} label="Copy Bundle" />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => downloadBundleFile(license)}
                  >
                    Download .lic.json
                  </button>
                </div>
              </div>
              <div className="code-box">{bundleJson}</div>
            </div>

            <div className="field">
              <div className="code-header">
                <span>Compact Payload (UTF-8 Minified JSON)</span>
                <CopyButton text={license.payload} label="Copy Payload" />
              </div>
              <div className="code-box">{license.payload}</div>
            </div>

            <div className="field" style={{ marginBottom: 0 }}>
              <div className="code-header">
                <span>Ed25519 Signature (Base64)</span>
                <CopyButton text={license.sig} label="Copy Sig" />
              </div>
              <div className="code-box">{license.sig}</div>
            </div>
          </>
        )}

        {modalTab === 'audit' && (
          <div className="timeline-list">
            {events.length === 0 ? (
              <div className="muted" style={{ textAlign: 'center', padding: 20 }}>
                No audit events recorded yet.
              </div>
            ) : (
              events.map((ev) => (
                <div key={ev.id} className="timeline-item">
                  <div className="timeline-head">
                    <span
                      className={`badge ${
                        ev.event_type === 'REVOKED'
                          ? 'badge-revoked'
                          : ev.event_type === 'ISSUED' ||
                              ev.event_type === 'REACTIVATED'
                            ? 'badge-active'
                            : 'badge-plan'
                      }`}
                    >
                      {ev.event_type}
                    </span>
                    <span className="muted mono" style={{ fontSize: '0.74rem' }}>
                      {ev.created_at}
                    </span>
                  </div>
                  {ev.details && (
                    <div className="timeline-details mono">{ev.details}</div>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function InstallationDetailModal({
  installation,
  onClose,
}: {
  installation: ClientInstallationRecord;
  onClose: () => void;
}) {
  const statusUpper = (installation.status || 'UNACTIVATED').toUpperCase();
  const osLabel = formatOsLabel(installation.os);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>{installation.shop_name || 'Client Installation'}</h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="detail-grid">
          <div>
            <div className="detail-item-label">App ID</div>
            <div className="detail-item-value mono">{installation.app_id}</div>
          </div>
          <div>
            <div className="detail-item-label">Device ID</div>
            <div className="detail-item-value mono">{installation.device_id}</div>
          </div>
          <div>
            <div className="detail-item-label">License ID</div>
            <div className="detail-item-value mono">
              {installation.license_id || '—'}
            </div>
          </div>
          <div>
            <div className="detail-item-label">Plan / Status</div>
            <div className="detail-item-value">
              {installation.plan || '—'} • {statusUpper}
            </div>
          </div>
          <div>
            <div className="detail-item-label">App Version</div>
            <div className="detail-item-value mono">
              {installation.app_version ? `v${installation.app_version}` : '—'}
            </div>
          </div>
          <div>
            <div className="detail-item-label">Last Event</div>
            <div className="detail-item-value">
              {formatEventLabel(installation.last_event)}
            </div>
          </div>
          <div>
            <div className="detail-item-label">Activated → Expires</div>
            <div className="detail-item-value">
              {formatShortDate(installation.activated_at)} →{' '}
              {formatShortDate(installation.expiry_date)}
            </div>
          </div>
          <div>
            <div className="detail-item-label">OS</div>
            <div className="detail-item-value" title={installation.os ?? undefined}>
              {osLabel || '—'}
            </div>
          </div>
          <div>
            <div className="detail-item-label">Last Seen</div>
            <div
              className="detail-item-value"
              title={installation.last_seen_at}
            >
              {formatRelativeTime(installation.last_seen_at)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ImportLicenseModal({
  client,
  onClose,
  onImported,
}: {
  client: ApiClient;
  onClose: () => void;
  onImported: (lic: LicenseRecord) => void;
}) {
  const [bundleText, setBundleText] = useState('');
  const [email, setEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const preview = useMemo(() => {
    const trimmed = bundleText.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed) as { payload?: string; sig?: string };
      if (!parsed.payload || !parsed.sig) return null;
      const decoded = JSON.parse(parsed.payload) as {
        lid?: string;
        app?: string;
        dev?: string;
        plan?: string;
        cust?: string;
        exp?: string;
      };
      if (!decoded.lid) return null;
      return decoded;
    } catch {
      return null;
    }
  }, [bundleText]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      setBundleText(text.trim());
    } catch {
      setError('Failed to read selected file.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!bundleText.trim()) {
      setError('Upload a .lic.json file or paste the Combined Bundle JSON.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await client.importLicense({
        bundle: bundleText.trim(),
        email: email.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      onImported(res.license);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import license');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="brand-title-row">
            <h2>Import Offline .lic.json</h2>
            <span className="badge badge-plan">Signature Verified</span>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <p className="muted" style={{ marginTop: 0 }}>
          Upload a `.lic.json` file issued offline to verify its Ed25519 signature
          and track it in the live database.
        </p>

        {error && <div className="alert alert-error">{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label>Upload .lic.json File</label>
            <input
              className="input"
              type="file"
              accept=".json,.lic.json,application/json"
              onChange={(e) => void handleFileChange(e)}
            />
          </div>

          <div className="field">
            <label>Or Paste Combined Bundle JSON *</label>
            <textarea
              className="textarea mono"
              rows={3}
              required
              placeholder='{"payload":"...","sig":"..."}'
              value={bundleText}
              onChange={(e) => setBundleText(e.target.value)}
            />
          </div>

          {preview && (
            <div className="detail-grid">
              <div>
                <div className="detail-item-label">License ID</div>
                <div className="detail-item-value mono">{preview.lid}</div>
              </div>
              <div>
                <div className="detail-item-label">Customer</div>
                <div className="detail-item-value">{preview.cust}</div>
              </div>
              <div>
                <div className="detail-item-label">App / Plan</div>
                <div className="detail-item-value mono">
                  {preview.app} • {preview.plan}
                </div>
              </div>
              <div>
                <div className="detail-item-label">Device / Expires</div>
                <div className="detail-item-value mono">
                  {preview.dev} • {formatShortDate(preview.exp ?? null)}
                </div>
              </div>
            </div>
          )}

          <div className="grid-2">
            <div className="field">
              <label>Customer Email (optional)</label>
              <input
                className="input"
                type="email"
                placeholder="owner@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="field">
              <label>Notes (optional)</label>
              <input
                className="input"
                placeholder="Imported from offline issue"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
          </div>

          <div className="actions-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Verifying & Importing...' : 'Import & Track License'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function VerifyLicenseModal({
  client,
  onClose,
}: {
  client: ApiClient;
  onClose: () => void;
}) {
  const [bundleInput, setBundleInput] = useState('');
  const [payloadInput, setPayloadInput] = useState('');
  const [sigInput, setSigInput] = useState('');
  const [result, setResult] = useState<VerifyResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);
    setLoading(true);
    try {
      const res = await client.verifyLicense(
        bundleInput.trim()
          ? { bundle: bundleInput.trim() }
          : { payload: payloadInput.trim(), sig: sigInput.trim() },
      );
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Verify License Payload / Bundle</h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        <form onSubmit={handleVerify}>
          <div className="field">
            <label>Combined Bundle JSON (optional if payload + sig provided)</label>
            <textarea
              className="textarea mono"
              rows={3}
              placeholder='{"payload":"...","sig":"..."}'
              value={bundleInput}
              onChange={(e) => setBundleInput(e.target.value)}
            />
          </div>

          <div className="field">
            <label>OR Separate Payload</label>
            <textarea
              className="textarea mono"
              rows={2}
              placeholder='{"lid":"LIC-2026-0001",...}'
              value={payloadInput}
              onChange={(e) => setPayloadInput(e.target.value)}
            />
          </div>

          <div className="field">
            <label>Separate Ed25519 Signature (Base64)</label>
            <input
              className="input mono"
              placeholder="Base64 signature"
              value={sigInput}
              onChange={(e) => setSigInput(e.target.value)}
            />
          </div>

          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? 'Verifying...' : 'Verify Signature & Status'}
          </button>
        </form>

        {result && (
          <div style={{ marginTop: 16 }}>
            <div
              className={`alert ${result.valid ? 'alert-success' : 'alert-error'}`}
            >
              <strong>{result.valid ? 'VALID LICENSE' : 'INVALID / INACTIVE'}</strong>{' '}
              — Signature: {result.signatureValid ? 'OK' : 'FAILED'} | Expired:{' '}
              {result.isExpired ? 'YES' : 'NO'} | DB Status: {result.dbStatus}
            </div>
            {result.decoded && (
              <div className="code-box">
                {JSON.stringify(result.decoded, null, 2)}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function RevokeLicenseModal({
  client,
  license,
  onClose,
  onRevoked,
}: {
  client: ApiClient;
  license: LicenseRecord;
  onClose: () => void;
  onRevoked: () => void;
}) {
  const [reason, setReason] = useState('Revoked by administrator');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await client.revokeLicense(license.lid, reason.trim());
      onRevoked();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke license');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Revoke {license.lid}</h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <p className="muted" style={{ marginTop: 0 }}>
          Revoking license for <strong>{license.cust}</strong> (
          <span className="mono">{license.dev}</span>). Once revoked, you can
          reactivate or permanently delete it.
        </p>

        {error && <div className="alert alert-error">{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="revoke-reason">Revocation Reason (optional)</label>
            <input
              id="revoke-reason"
              className="input"
              placeholder="Revoked by administrator"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>

          <div className="actions-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-danger"
              disabled={submitting}
            >
              {submitting ? 'Revoking...' : 'Confirm Revoke'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ConfirmActionModal({
  title,
  message,
  confirmLabel,
  confirmVariant,
  onClose,
  onConfirm,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  confirmVariant: 'primary' | 'danger';
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await onConfirm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>{title}</h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <p className="muted" style={{ marginTop: 0 }}>
          {message}
        </p>

        {error && <div className="alert alert-error">{error}</div>}

        <div className="actions-row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${confirmVariant === 'danger' ? 'btn-danger' : 'btn-primary'}`}
            disabled={submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function PlansModal({
  client,
  plans,
  onClose,
  onPlansChanged,
  onSelectPlan,
}: {
  client: ApiClient;
  plans: PlanRecord[];
  onClose: () => void;
  onPlansChanged: () => void;
  onSelectPlan: (plan: LicensePlan) => void;
}) {
  const [editingPlan, setEditingPlan] = useState<PlanRecord | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [slideIndex, setSlideIndex] = useState(0);
  const [cardsPerSlide, setCardsPerSlide] = useState(() => {
    if (typeof window === 'undefined') return 4;
    if (window.innerWidth <= 640) return 1;
    if (window.innerWidth <= 1023) return 2;
    return 4;
  });

  useEffect(() => {
    const updateCount = () => {
      const next =
        window.innerWidth <= 640 ? 1 : window.innerWidth <= 1023 ? 2 : 4;
      setCardsPerSlide(next);
    };
    window.addEventListener('resize', updateCount);
    return () => window.removeEventListener('resize', updateCount);
  }, []);

  const totalSlides = Math.max(1, Math.ceil(plans.length / cardsPerSlide));
  const safeSlideIndex = Math.min(slideIndex, totalSlides - 1);
  const visiblePlans = plans.slice(
    safeSlideIndex * cardsPerSlide,
    safeSlideIndex * cardsPerSlide + cardsPerSlide,
  );

  const [planId, setPlanId] = useState('');
  const [label, setLabel] = useState('');
  const [days, setDays] = useState('365');
  const [priceInr, setPriceInr] = useState('10000');
  const [discountPercent, setDiscountPercent] = useState('0');
  const [offerTag, setOfferTag] = useState('');
  const [accentColor, setAccentColor] = useState<PlanAccentColor>('indigo');
  const [note, setNote] = useState('');
  const [isPopular, setIsPopular] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const openCreate = () => {
    setEditingPlan(null);
    setIsCreating(true);
    setPlanId('');
    setLabel('');
    setDays('365');
    setPriceInr('10000');
    setDiscountPercent('0');
    setOfferTag('NEW PLAN');
    setAccentColor('indigo');
    setNote('');
    setIsPopular(false);
    setFormError(null);
  };

  const openEdit = (p: PlanRecord) => {
    setIsCreating(false);
    setEditingPlan(p);
    setPlanId(p.plan_id);
    setLabel(p.label);
    setDays(String(p.days));
    setPriceInr(String(p.price_inr));
    setDiscountPercent(String(p.discount_percent));
    setOfferTag(p.offer_tag ?? '');
    setAccentColor(p.accent_color || 'indigo');
    setNote(p.note ?? '');
    setIsPopular(Boolean(p.is_popular));
    setFormError(null);
  };

  const applyPreset = (
    preset: 'new_plan' | 'launch_app' | 'new_offer' | 'festival_offer',
  ) => {
    if (preset === 'new_plan') {
      if (isCreating) setPlanId('PRO_6M');
      setLabel('6 Months Pro');
      setDays('180');
      setPriceInr('6000');
      setDiscountPercent('0');
      setOfferTag('NEW PLAN');
      setAccentColor('cyan');
      setNote('Half-yearly business plan');
      setIsPopular(false);
    } else if (preset === 'launch_app') {
      if (isCreating) setPlanId('LAUNCH_1Y');
      setLabel('Launch Special 1Y');
      setDays('365');
      setPriceInr('10000');
      setDiscountPercent('30');
      setOfferTag('LAUNCH APP');
      setAccentColor('emerald');
      setNote('Early-bird new app launch offer');
      setIsPopular(true);
    } else if (preset === 'new_offer') {
      if (isCreating) setPlanId('SALE_1Y');
      setLabel('Flash Sale 1Y');
      setDays('365');
      setPriceInr('10000');
      setDiscountPercent('20');
      setOfferTag('LIMITED OFFER');
      setAccentColor('rose');
      setNote('Limited-time promotional discount');
      setIsPopular(true);
    } else if (preset === 'festival_offer') {
      if (isCreating) setPlanId('FESTIVAL_1Y');
      setLabel('Festival Special');
      setDays('365');
      setPriceInr('10000');
      setDiscountPercent('25');
      setOfferTag('FESTIVAL OFFER');
      setAccentColor('amber');
      setNote('Special festive season pricing');
      setIsPopular(true);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const payload = {
        label: label.trim(),
        days: Number.parseInt(days, 10),
        priceInr: Number.parseInt(priceInr, 10),
        discountPercent: Number.parseInt(discountPercent || '0', 10),
        offerTag: offerTag.trim() || null,
        accentColor,
        note: note.trim() || null,
        isPopular,
      };
      if (isCreating) {
        await client.createPlan({
          planId: planId.trim().toUpperCase(),
          ...payload,
        });
      } else if (editingPlan) {
        await client.updatePlan(editingPlan.plan_id, payload);
      }
      setIsCreating(false);
      setEditingPlan(null);
      onPlansChanged();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save plan');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingPlan) return;
    setFormError(null);
    setSaving(true);
    try {
      await client.deletePlan(editingPlan.plan_id);
      setEditingPlan(null);
      onPlansChanged();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to delete plan');
    } finally {
      setSaving(false);
    }
  };

  const showForm = isCreating || editingPlan !== null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-lg" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>
            {showForm
              ? isCreating
                ? 'Create New Plan / Offer'
                : `Edit ${editingPlan?.plan_id}`
              : 'DVX-CLM License Plans & Offers'}
          </h2>
          <div className="actions-row">
            {!showForm ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={openCreate}
              >
                + New Plan / Offer
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setIsCreating(false);
                  setEditingPlan(null);
                }}
              >
                Back to Plans
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        {showForm ? (
          <form onSubmit={handleSave}>
            {formError && <div className="alert alert-error">{formError}</div>}

            <div className="preset-chips">
              <button
                type="button"
                className="preset-chip"
                onClick={() => applyPreset('new_plan')}
              >
                + New Plan
              </button>
              <button
                type="button"
                className="preset-chip"
                onClick={() => applyPreset('launch_app')}
              >
                + New Launch App
              </button>
              <button
                type="button"
                className="preset-chip"
                onClick={() => applyPreset('new_offer')}
              >
                + New Offer (Sale)
              </button>
              <button
                type="button"
                className="preset-chip"
                onClick={() => applyPreset('festival_offer')}
              >
                + Festival Offer
              </button>
            </div>

            <div className="grid-2">
              <div className="field">
                <label>Plan ID (A-Z, 0-9, _) *</label>
                <input
                  className="input mono"
                  required
                  disabled={!isCreating}
                  placeholder="FESTIVAL_DIWALI"
                  value={planId}
                  onChange={(e) => setPlanId(e.target.value.toUpperCase())}
                />
              </div>
              <div className="field">
                <label>Display Label *</label>
                <input
                  className="input"
                  required
                  placeholder="Diwali Special 1Y"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </div>
            </div>

            <div className="grid-2">
              <div className="field">
                <label>Validity Days *</label>
                <input
                  className="input mono"
                  type="number"
                  min={1}
                  max={36500}
                  required
                  value={days}
                  onChange={(e) => setDays(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Base Price (₹ INR) *</label>
                <input
                  className="input mono"
                  type="number"
                  min={0}
                  required
                  value={priceInr}
                  onChange={(e) => setPriceInr(e.target.value)}
                />
              </div>
            </div>

            <div className="grid-2">
              <div className="field">
                <label>Discount (% Off, 0–95)</label>
                <input
                  className="input mono"
                  type="number"
                  min={0}
                  max={95}
                  value={discountPercent}
                  onChange={(e) => setDiscountPercent(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Offer / Highlight Tag (optional)</label>
                <input
                  className="input"
                  placeholder="FESTIVAL OFFER / LAUNCH APP / POPULAR"
                  value={offerTag}
                  onChange={(e) => setOfferTag(e.target.value)}
                />
              </div>
            </div>

            <div className="grid-2">
              <div className="field">
                <label>Card Gradient Color</label>
                <select
                  className="select"
                  value={accentColor}
                  onChange={(e) =>
                    setAccentColor(e.target.value as PlanAccentColor)
                  }
                >
                  <option value="indigo">Indigo Glow</option>
                  <option value="emerald">Emerald Green</option>
                  <option value="cyan">Cyan Blue</option>
                  <option value="amber">Amber Gold (Festival)</option>
                  <option value="rose">Rose Red (Sale)</option>
                </select>
              </div>
              <div className="field">
                <label>Description / Note</label>
                <input
                  className="input"
                  placeholder="Short plan description"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={isPopular}
                onChange={(e) => setIsPopular(e.target.checked)}
              />
              Highlight card with focused glow border
            </label>

            <div
              className="actions-row"
              style={{ justifyContent: 'space-between', marginTop: 8 }}
            >
              <div>
                {editingPlan && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={saving}
                    onClick={() => void handleDelete()}
                  >
                    Delete Plan
                  </button>
                )}
              </div>
              <div className="actions-row">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setIsCreating(false);
                    setEditingPlan(null);
                  }}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={saving}>
                  {saving ? 'Saving...' : 'Save Plan'}
                </button>
              </div>
            </div>
          </form>
        ) : (
          <>
            <div key={safeSlideIndex} className="plans-carousel-grid">
              {visiblePlans.map((p) => {
                const hasDiscount = p.discount_percent > 0;
                const finalPrice = hasDiscount
                  ? Math.round(p.price_inr * (1 - p.discount_percent / 100))
                  : p.price_inr;
                const isHighlighted = Boolean(p.is_popular) || hasDiscount;
                return (
                  <div
                    key={p.plan_id}
                    className={`plan-card plan-accent-${p.accent_color || 'indigo'}${isHighlighted ? ' popular' : ''}`}
                  >
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span className="badge badge-plan">{p.plan_id}</span>
                        <div className="actions-row" style={{ gap: 4 }}>
                          {p.offer_tag && (
                            <span className="offer-badge">{p.offer_tag}</span>
                          )}
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() => openEdit(p)}
                          >
                            Edit
                          </button>
                        </div>
                      </div>
                      <h3 style={{ margin: '12px 0 2px', fontSize: '1.05rem' }}>
                        {p.label}
                      </h3>
                      <div className="plan-price-row">
                        <span className="plan-price">{formatInr(finalPrice)}</span>
                        {hasDiscount && (
                          <>
                            <span className="plan-price-old">
                              {formatInr(p.price_inr)}
                            </span>
                            <span className="plan-discount-pill">
                              {p.discount_percent}% OFF
                            </span>
                          </>
                        )}
                      </div>
                      <p className="muted" style={{ margin: 0 }}>
                        {p.days} Days{p.note ? ` • ${p.note}` : ''}
                      </p>
                    </div>

                    <button
                      type="button"
                      className={`btn btn-sm ${isHighlighted ? 'btn-primary' : ''}`}
                      style={{ width: '100%', textTransform: 'uppercase' }}
                      onClick={() => onSelectPlan(p.plan_id)}
                    >
                      Issue This Plan
                    </button>
                  </div>
                );
              })}
            </div>

            {totalSlides > 1 && (
              <div className="plans-slider-bar">
                <span className="muted">
                  Showing {safeSlideIndex * cardsPerSlide + 1}–
                  {Math.min(
                    (safeSlideIndex + 1) * cardsPerSlide,
                    plans.length,
                  )}{' '}
                  of {plans.length} plans
                </span>
                <div className="slider-dots">
                  {Array.from({ length: totalSlides }).map((_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      aria-label={`Slide ${idx + 1}`}
                      className={`slider-dot${idx === safeSlideIndex ? ' active' : ''}`}
                      onClick={() => setSlideIndex(idx)}
                    />
                  ))}
                </div>
                <div className="actions-row">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={safeSlideIndex === 0}
                    onClick={() =>
                      setSlideIndex((prev) => Math.max(0, prev - 1))
                    }
                  >
                    ‹ Prev
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={safeSlideIndex >= totalSlides - 1}
                    onClick={() =>
                      setSlideIndex((prev) =>
                        Math.min(totalSlides - 1, prev + 1),
                      )
                    }
                  >
                    Next ›
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
