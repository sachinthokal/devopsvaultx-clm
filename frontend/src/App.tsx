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
          '🚀 HOW TO ACTIVATE (DVX-ONE-CODE)',
          '━━━━━━━━━━━━━━━━━━━━━━',
          '1. Open your application and go to Activate / Renew License.',
          `2. Enter your DVX-ONE-CODE below and click "Activate":`,
          '',
          `▶ DVX-ONE-CODE: ${license.lid}`,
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
              className="btn btn-primary"
              onClick={() => {
                setIssueInitialPlan('ANNUAL_1Y');
                setShowIssueModal(true);
              }}
            >
              + New DVX-ONE-CODE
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
                      <th>Shop Name</th>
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
                            <td data-label="Shop Name">
                              <div className="cell-title" style={{ textTransform: 'uppercase' }}>
                                {inst.shop_name || (
                                  <span className="muted">Unnamed Shop</span>
                                )}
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
                              className="nowrap"
                              title={`Activated: ${inst.activated_at || '—'}\nExpires: ${inst.expiry_date || '—'}`}
                            >
                              <div className="actions-row" style={{ gap: 8 }}>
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
            placeholder="Search by License ID, Device ID, Customer, Email, App, Plan, Labels..."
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
                {p.label}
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
                <th>Labels</th>
                <th>License ID</th>
                <th>Device ID</th>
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
                  <td colSpan={8} style={{ textAlign: 'center', padding: 32 }}>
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
                      <td data-label="Labels">
                        {parseLabels(lic.labels).length === 0 ? (
                          <span className="muted">—</span>
                        ) : (
                          <div className="labels-list">
                            {parseLabels(lic.labels).map((tag) => (
                              <span key={tag} className="label-chip">
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td data-label="License ID" className="mono nowrap">
                        {lic.lid}
                      </td>
                      <td data-label="Device ID" className="mono nowrap">
                        {lic.dev}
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
                        <div className="actions-row" style={{ gap: 8 }}>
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

      {detailData && client && (
        <LicenseDetailModal
          client={client}
          license={detailData.license}
          events={detailData.events}
          onClose={() => setDetailData(null)}
          onLabelsUpdated={(updated) => {
            setDetailData((prev) =>
              prev ? { ...prev, license: updated } : prev,
            );
            setLicenses((prev) =>
              prev.map((item) => (item.lid === updated.lid ? updated : item)),
            );
          }}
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
  const [plan, setPlan] = useState<LicensePlan>(initialPlan);
  const [cust, setCust] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const normalizedDev = dev.trim().toUpperCase();
  const isDevValid = DEVICE_ID_REGEX.test(normalizedDev);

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
      setError('Device ID must match DVXCLM-XXX-XXXX (e.g. DVXCLM-A1B-2C3D).');
      return;
    }
    setSubmitting(true);
    try {
      const res = await client.issueLicense({
        app: app.trim().toLowerCase(),
        dev: normalizedDev,
        plan,
        cust: cust.trim(),
        email: email.trim() || undefined,
      });
      onIssued(res.license);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate code');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="brand-title-row">
            <h2>New Activation Code</h2>
            <span className="badge badge-plan">DVX-ONE-CODE</span>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label>App ID *</label>
            <input
              className="input mono"
              required
              placeholder="retail-pos"
              value={app}
              onChange={(e) => setApp(e.target.value)}
            />
          </div>

          <div className="field">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <label>Device ID *</label>
              {dev.trim().length > 0 && (
                <span className={`badge ${isDevValid ? 'badge-active' : 'badge-revoked'}`}>
                  {isDevValid ? 'Valid' : 'DVXCLM-XXX-XXXX'}
                </span>
              )}
            </div>
            <input
              className="input mono"
              required
              placeholder="DVXCLM-A1B-2C3D"
              value={dev}
              onChange={(e) => setDev(e.target.value)}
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
                  {p.label}
                </option>
              ))}
            </select>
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
                  <strong>{effectivePrice === 0 ? 'FREE' : formatInr(effectivePrice)}</strong>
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
            <label>Customer / Shop Name *</label>
            <input
              className="input"
              required
              placeholder="Om Sai Brand Home"
              value={cust}
              onChange={(e) => setCust(e.target.value)}
            />
          </div>

          <div className="field" style={{ marginBottom: 18 }}>
            <label>Customer Email (optional)</label>
            <input
              className="input"
              type="email"
              placeholder="owner@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: '100%', padding: '11px 16px', fontSize: '0.9rem' }}
            disabled={submitting}
          >
            {submitting ? 'Generating...' : 'Generate Activation Code'}
          </button>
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
      <div className="modal modal-compact" onClick={(e) => e.stopPropagation()}>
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
                  {p.label}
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

function parseLabels(raw?: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function LicenseDetailModal({
  client,
  license,
  events,
  onClose,
  onLabelsUpdated,
  onRenew,
  onRevoke,
  onReactivate,
  onDelete,
}: {
  client: ApiClient;
  license: LicenseRecord;
  events: LicenseEventRecord[];
  onClose: () => void;
  onLabelsUpdated: (updated: LicenseRecord) => void;
  onRenew: () => void;
  onRevoke: () => void;
  onReactivate: () => void;
  onDelete: () => void;
}) {
  const [modalTab, setModalTab] = useState<'overview' | 'audit'>('overview');
  const [labelInput, setLabelInput] = useState('');
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [labelsSaving, setLabelsSaving] = useState(false);
  const [labelsError, setLabelsError] = useState<string | null>(null);
  const currentLabels = parseLabels(license.labels);
  const { clientReplyText, gmailHref, whatsappHref } =
    buildClientReply(license);
  const eff = getEffectiveStatus(license);
  const daysLeft = formatDaysRemaining(license.exp);
  const isExpPassed = Date.parse(license.exp) < Date.now();

  async function persistLabels(nextLabels: string[]) {
    setLabelsSaving(true);
    setLabelsError(null);
    try {
      const res = await client.updateLicenseLabels(license.lid, nextLabels);
      onLabelsUpdated(res.license);
      setLabelInput('');
      setEditingIndex(null);
    } catch (err) {
      setLabelsError(err instanceof Error ? err.message : 'Failed to update labels');
    } finally {
      setLabelsSaving(false);
    }
  }

  function handleSaveLabel() {
    const clean = labelInput.trim();
    if (!clean) return;
    if (editingIndex !== null) {
      const next = currentLabels.map((item, idx) =>
        idx === editingIndex ? clean : item,
      );
      void persistLabels(next);
    } else {
      const exists = currentLabels.some(
        (item) => item.toLowerCase() === clean.toLowerCase(),
      );
      if (exists) {
        setLabelInput('');
        return;
      }
      void persistLabels([...currentLabels, clean]);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-compact" onClick={(e) => e.stopPropagation()}>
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
            Overview & Key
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
                <div className="detail-item-value actions-row" style={{ gap: 8 }}>
                  <span>
                    {formatShortDate(license.iat)} → {formatShortDate(license.exp)}
                  </span>
                  {eff !== 'REVOKED' && daysLeft && (
                    <span className={`days-pill ${daysLeft.cls}`}>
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

            <div className="modal-two-col">
              <div className="modal-section-card" style={{ marginBottom: 0 }}>
                <div className="modal-section-title">
                  <span>License Lifecycle</span>
                  {license.status === 'REVOKED' && isExpPassed && (
                    <span className="muted" style={{ textTransform: 'none', fontWeight: 500 }}>
                      Expired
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
                  <span>Labels</span>
                  {currentLabels.length > 0 && (
                    <span className="muted" style={{ textTransform: 'none', fontWeight: 500 }}>
                      Click to edit
                    </span>
                  )}
                </div>
                {currentLabels.length > 0 && (
                  <div className="labels-list" style={{ marginBottom: 6 }}>
                    {currentLabels.map((tag, idx) => (
                      <span key={tag} className="label-chip">
                        <button
                          type="button"
                          className="label-chip-btn"
                          title="Edit label"
                          disabled={labelsSaving}
                          onClick={() => {
                            setEditingIndex(idx);
                            setLabelInput(tag);
                          }}
                        >
                          {tag}
                        </button>
                        <button
                          type="button"
                          className="label-chip-remove"
                          title="Remove label"
                          disabled={labelsSaving}
                          onClick={() => {
                            const next = currentLabels.filter((_, i) => i !== idx);
                            void persistLabels(next);
                          }}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="label-input-row" style={{ marginTop: 0 }}>
                  <input
                    type="text"
                    maxLength={24}
                    value={labelInput}
                    disabled={labelsSaving}
                    onChange={(e) => setLabelInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleSaveLabel();
                      }
                    }}
                    placeholder="Add label (VIP, Paid)..."
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={labelsSaving || !labelInput.trim()}
                    onClick={handleSaveLabel}
                  >
                    {editingIndex !== null ? 'Save' : 'Add'}
                  </button>
                  {editingIndex !== null && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={labelsSaving}
                      onClick={() => {
                        setEditingIndex(null);
                        setLabelInput('');
                      }}
                    >
                      Cancel
                    </button>
                  )}
                </div>
                {labelsError && (
                  <div className="alert-error" style={{ marginTop: 6 }}>
                    {labelsError}
                  </div>
                )}
              </div>
            </div>

            <div className="modal-section-card" style={{ marginBottom: 0 }}>
              <div className="modal-section-title">
                <span>DVX-ONE-CODE & Delivery</span>
                <div className="actions-row" style={{ gap: 6 }}>
                  <CopyButton text={license.lid} label="Copy DVX-ONE-CODE" />
                  <CopyButton text={clientReplyText} label="Copy Message" />
                </div>
              </div>
              <div
                className="plan-preview-bar"
                style={{ marginBottom: 12, justifyContent: 'space-between' }}
              >
                <span className="muted">DVX-ONE-CODE</span>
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
  const badgeClass =
    statusUpper === 'ACTIVE'
      ? 'badge-active'
      : statusUpper === 'EXPIRED'
        ? 'badge-expired'
        : 'badge-revoked';
  const osLabel = formatOsLabel(installation.os);
  const daysLeft = formatDaysRemaining(installation.expiry_date);
  const online = isRecentlyOnline(installation.last_seen_at);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal modal-compact"
        style={{ maxWidth: 760 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="brand-title-row">
            <h2 style={{ textTransform: 'uppercase' }}>
              {installation.shop_name || 'Client Installation'}
            </h2>
            <span className={`badge ${badgeClass}`}>{statusUpper}</span>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div
          className="plan-preview-bar"
          style={{ marginBottom: 14, justifyContent: 'space-between' }}
        >
          <span className="muted">DVX-ONE-CODE</span>
          <div className="actions-row" style={{ gap: 8 }}>
            <strong className="mono" style={{ fontSize: '0.88rem' }}>
              {installation.license_id || 'Not Activated'}
            </strong>
            {installation.license_id && (
              <CopyButton text={installation.license_id} label="Copy" />
            )}
          </div>
        </div>

        <div className="detail-grid install-detail-grid">
          <div className="install-detail-cell">
            <div className="detail-item-label">App ID</div>
            <div className="detail-item-value">
              <span className="tag tag-app">{installation.app_id}</span>
            </div>
          </div>
          <div className="install-detail-cell">
            <div className="detail-item-label">Device ID</div>
            <div className="detail-item-value">
              <span className="tag tag-version mono">{installation.device_id}</span>
            </div>
          </div>
          <div className="install-detail-cell">
            <div className="detail-item-label">Plan</div>
            <div className="detail-item-value">
              {installation.plan ? (
                <span className="badge badge-plan">{installation.plan}</span>
              ) : (
                <span className="muted">—</span>
              )}
            </div>
          </div>
          <div className="install-detail-cell">
            <div className="detail-item-label">App Version</div>
            <div className="detail-item-value">
              {installation.app_version ? (
                <span className="tag tag-version">v{installation.app_version}</span>
              ) : (
                <span className="muted">—</span>
              )}
            </div>
          </div>
          <div className="install-detail-cell">
            <div className="detail-item-label">Operating System</div>
            <div
              className="detail-item-value"
              title={installation.os ?? undefined}
            >
              {osLabel ? (
                <span className="tag tag-os">{osLabel}</span>
              ) : (
                <span className="muted">—</span>
              )}
            </div>
          </div>
          <div className="install-detail-cell">
            <div className="detail-item-label">Last Event</div>
            <div className="detail-item-value">
              <span className="tag tag-event">
                {formatEventLabel(installation.last_event)}
              </span>
            </div>
          </div>
          <div className="install-detail-cell install-validity-cell">
            <div className="detail-item-label">Validity</div>
            <div className="detail-item-value actions-row nowrap" style={{ gap: 8 }}>
              <span>
                {formatShortDate(installation.activated_at)} →{' '}
                {formatShortDate(installation.expiry_date)}
              </span>
              {daysLeft && statusUpper !== 'REVOKED' && (
                <span className={`days-pill ${daysLeft.cls}`}>
                  {daysLeft.label}
                </span>
              )}
            </div>
          </div>
          <div className="install-detail-cell">
            <div className="detail-item-label">Last Seen</div>
            <div
              className="detail-item-value"
              style={{ marginTop: 4 }}
              title={installation.last_seen_at}
            >
              <span className="live-status">
                <span className={online ? 'live-dot' : 'live-dot-muted'} />
                {formatRelativeTime(installation.last_seen_at)}
              </span>
            </div>
          </div>
        </div>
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
        await client.updatePlan(editingPlan.plan_id, {
          planId: planId.trim().toUpperCase(),
          ...payload,
        });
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
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 6,
                  }}
                >
                  <label style={{ marginBottom: 0 }}>Base Price (₹ INR) *</label>
                  <button
                    type="button"
                    className="btn btn-xs"
                    style={{
                      padding: '2px 8px',
                      fontSize: '0.68rem',
                      color: Number(priceInr) === 0 ? '#6ee7b7' : undefined,
                      borderColor:
                        Number(priceInr) === 0
                          ? 'rgba(16, 185, 129, 0.45)'
                          : undefined,
                    }}
                    onClick={() => {
                      setPriceInr('0');
                      setDiscountPercent('0');
                      if (!offerTag.trim()) setOfferTag('FREE');
                    }}
                  >
                    {Number(priceInr) === 0 ? 'FREE (₹0) ✓' : 'Make Free (₹0)'}
                  </button>
                </div>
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
                <label>Discount (% Off, 0–100)</label>
                <input
                  className="input mono"
                  type="number"
                  min={0}
                  max={100}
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
          <div className="plans-carousel-grid">
            {plans.map((p) => {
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
                    <h3 style={{ margin: '8px 0 2px', fontSize: '0.94rem' }}>
                      {p.label}
                    </h3>
                    <div className="plan-price-row">
                      <span className="plan-price">
                        {finalPrice === 0 ? 'FREE' : formatInr(finalPrice)}
                      </span>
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
                    <p className="muted" style={{ margin: 0, fontSize: '0.74rem' }}>
                      {p.days} Days{p.note ? ` • ${p.note}` : ''}
                    </p>
                  </div>

                  <button
                    type="button"
                    className={`btn btn-xs ${isHighlighted ? 'btn-primary' : ''}`}
                    style={{ width: '100%', padding: '7px 10px', textTransform: 'uppercase' }}
                    onClick={() => onSelectPlan(p.plan_id)}
                  >
                    Issue Plan
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
