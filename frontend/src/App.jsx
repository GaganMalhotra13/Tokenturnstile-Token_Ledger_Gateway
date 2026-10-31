import React, { useState, useEffect, useCallback } from 'react';
import {
  LogIn, UserPlus, ArrowRight, ShieldCheck, Database, KeyRound,
  ListChecks, BellRing, LogOut, Search, Lock, Mail, User as UserIcon,
  AlertTriangle, CheckCircle2, Activity, Wifi, WifiOff, SlidersHorizontal,
} from 'lucide-react';
import * as api from './api.js';

/* =====================================================================
   TokenTurnstile console.

   Everything below talks to the real backend through ./api.js
   (REST + a Server-Sent Events stream fed by Postgres LISTEN/NOTIFY).
   The FALLBACK_* data further down is only used when the backend is
   unreachable, so the UI still renders something instead of a blank
   screen. Costs are tracked in USD internally and displayed with ₹ as
   the primary currency and $ in brackets.
   ===================================================================== */

const FX_RATE = 83.0;

function Cur({ usd }) {
  const inr = Math.round(usd * FX_RATE);
  const inrStr = new Intl.NumberFormat('en-IN').format(inr);
  const usdStr = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(usd);
  return (
    <span className="cur">
      ₹{inrStr}
      <span className="fx">(${usdStr})</span>
    </span>
  );
}

function plainCur(usd) {
  const inr = Math.round(usd * FX_RATE);
  return `₹${new Intl.NumberFormat('en-IN').format(inr)} ($${usd.toFixed(2)})`;
}

const DEFAULT_RATE_LIMITS = {
  free: { maxRequestsPerWindow: 10, windowSeconds: 60 },
  standard: { maxRequestsPerWindow: 60, windowSeconds: 60 },
  enterprise: { maxRequestsPerWindow: 300, windowSeconds: 60 },
};

const RATE_TIER_NAMES = { free: 'Tier 3 · Free', standard: 'Tier 2 · Standard', enterprise: 'Tier 1 · Enterprise' };

// =====================================================================
// FALLBACK DEMO DATA — used only if the backend at API_BASE (see
// api.js) is unreachable. When the backend responds, everything below
// is replaced by live fetches in the App component. This exists so the
// UI still renders something sensible if you open the frontend without
// the backend running, rather than showing a blank/broken screen.
// =====================================================================

const FALLBACK_DEPARTMENTS = [
  { id: 1, name: 'Research',     tier: 'free',       limitUSD: 800.00,  spendUSD: 612.40, tokenBudget: 5000000, tokensUsed: 3820000, keyHash: '4a82d171008bb792244a...', revoked: false },
  { id: 2, name: 'Growth',       tier: 'enterprise', limitUSD: 300.00,  spendUSD: 274.85, tokenBudget: 2000000, tokensUsed: 1830000, keyHash: '429a1049c31ec7068147...', revoked: false },
  { id: 3, name: 'Support Bot',  tier: 'free',       limitUSD: 1200.00, spendUSD: 331.12, tokenBudget: 8000000, tokensUsed: 2210000, keyHash: '57feeedef703ca7ae4d8...', revoked: false },
  { id: 4, name: 'Data Science', tier: 'standard',   limitUSD: 150.00,  spendUSD: 148.62, tokenBudget: 1000000, tokensUsed: 958000,  keyHash: 'c0701844c2a3aba8f309...', revoked: false },
].map(d => {
  const burnPct = Math.round((d.spendUSD / d.limitUSD) * 10000) / 100;
  const status = burnPct >= 100 ? 'over' : burnPct >= 80 ? 'warn' : 'nominal';
  return { ...d, burnPct, status };
});

const FALLBACK_TRAFFIC = [
  { status: 'allowed', total: 49280, pct: 88.0 },
  { status: 'blocked_rate', total: 3920, pct: 7.0 },
  { status: 'blocked_budget', total: 2800, pct: 5.0 },
];

function generateFallbackRpmBuckets() {
  const now = new Date();
  const rows = [];
  for (let i = 0; i < 12; i++) {
    const t = new Date(now.getTime() - i * 60000);
    const total = 28 + Math.floor(Math.sin(i / 2) * 8 + Math.random() * 10);
    const blocked = Math.floor(total * (0.08 + Math.random() * 0.06));
    rows.push({ time: t, total, allowed: total - blocked, blocked });
  }
  return rows;
}
const FALLBACK_RPM_BUCKETS = generateFallbackRpmBuckets();

function generateFallbackLogs() {
  const now = new Date();
  const pattern = [
    ['allowed', null], ['allowed', null], ['allowed', null],
    ['blocked_budget', 'Data Science'], ['allowed', null],
    ['blocked_rate', 'Research'], ['allowed', null], ['allowed', null],
    ['blocked_budget', 'Data Science'], ['allowed', null],
  ];
  return pattern.map((p, i) => {
    const dept = p[1] ? FALLBACK_DEPARTMENTS.find(d => d.name === p[1]) : FALLBACK_DEPARTMENTS[i % FALLBACK_DEPARTMENTS.length];
    const cost = p[0] === 'allowed' ? Math.random() * 0.15 : 0;
    return {
      time: new Date(now.getTime() - i * 47000),
      status: p[0],
      dept: dept.name,
      keyHash: dept.keyHash,
      costUSD: cost,
    };
  });
}
const FALLBACK_LOGS = generateFallbackLogs();

const REMEDIATION_STEPS = [
  'Confirm the BEFORE INSERT trigger fired correctly — check for a P0001/P0002 exception in the Postgres log for this department_id.',
  'Review whether monthly_cost_limit needs a one-time manual adjustment via an authorized admin transaction, or if the department should wait for period rollover.',
  'If the pattern looks automated/runaway rather than organic, revoke the offending key and issue a replacement with a tighter tier.',
];

const DB_TECHNIQUES = [
  { title: 'Sliding-Window Rate Limiting', tag: 'FR-1 / FR-2', body: 'Per-key request velocity checked in-memory against a rolling window before anything touches the database.' },
  { title: 'Trigger-Enforced Budgets', tag: 'FR-5 / FR-6', body: 'A BEFORE INSERT trigger on token_ledger blocks overspend at the database layer, even if application logic is bypassed.' },
  { title: 'Row-Level Locking', tag: 'FR-5', body: 'SELECT ... FOR UPDATE on the department row makes the estimate-and-reserve step atomic under concurrent requests.' },
  { title: 'Range-Partitioned Audit Trail', tag: 'FR-8 / FR-9', body: 'api_request_logs is partitioned by day, with proven partition pruning on every date-scoped read.' },
];

// Shared between the desktop top nav and the mobile bottom nav so both
// stay in sync automatically — adding a tab means editing one array.
const NAV_ITEMS = [
  { key: 'overview', label: 'Overview', Icon: Activity },
  { key: 'ledger', label: 'Ledger', Icon: Database },
  { key: 'keys', label: 'Keys', Icon: KeyRound },
  { key: 'logs', label: 'Logs', Icon: ListChecks },
  { key: 'alerts', label: 'Alerts', Icon: BellRing },
  { key: 'settings', label: 'Policies', Icon: SlidersHorizontal },
];

function fmtInt(n) { return n.toLocaleString(); }
function fmtTime(d) {
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export default function App() {
  const [view, setView] = useState('landing');
  const [user, setUser] = useState(null);

  const [departments, setDepartments] = useState(FALLBACK_DEPARTMENTS);
  const [traffic, setTraffic] = useState(FALLBACK_TRAFFIC);
  const [rpmBuckets, setRpmBuckets] = useState(FALLBACK_RPM_BUCKETS);
  const [logs, setLogs] = useState(FALLBACK_LOGS);
  const [allKeys, setAllKeys] = useState([]);
  const [warningThresholdPct, setWarningThresholdPct] = useState(80);
  const [rateLimits, setRateLimits] = useState(DEFAULT_RATE_LIMITS);
  const [settingsDraft, setSettingsDraft] = useState({
    warningThresholdPct: 80,
    rateLimits: DEFAULT_RATE_LIMITS,
  });
  const [settingsError, setSettingsError] = useState('');
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [dataSource, setDataSource] = useState('loading'); // 'loading' | 'live' | 'demo'
  const [lastLiveEventAt, setLastLiveEventAt] = useState(null);

  const [logSearch, setLogSearch] = useState('');
  const [logStatusFilter, setLogStatusFilter] = useState('');
  const [openRemediation, setOpenRemediation] = useState({});

  const [loginEmail, setLoginEmail] = useState('demo@tokenturnstile.dev');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  const [signupName, setSignupName] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [signupConfirm, setSignupConfirm] = useState('');
  const [signupRole, setSignupRole] = useState('employee');
  const [signupCompanyCode, setSignupCompanyCode] = useState('');
  const [signupDeptId, setSignupDeptId] = useState('');
  const [signupError, setSignupError] = useState('');
  const [signupBusy, setSignupBusy] = useState(false);

  // ---- "My Console" (member) interactive state ----
  const [justProvisionedKey, setJustProvisionedKey] = useState(null); // shown once, right after signup
  const [ownKey, setOwnKey] = useState(null);
  const [testPrompt, setTestPrompt] = useState('');
  const [testBusy, setTestBusy] = useState(false);
  const [sessionActivity, setSessionActivity] = useState([]); // requests fired this browser session
  const [regenKeyBusy, setRegenKeyBusy] = useState(false);
  const [regenKeyError, setRegenKeyError] = useState('');

  useEffect(() => {
    setOwnKey(api.getOwnKey());
  }, [view]);

  async function handleSendTestRequest(e) {
    e.preventDefault();
    if (!testPrompt.trim() || !ownKey) return;
    setTestBusy(true);
    try {
      const { data } = await api.sendGatewayRequest(ownKey, testPrompt.trim());
      setSessionActivity(prev => [{ time: new Date(), prompt: testPrompt.trim(), result: data }, ...prev].slice(0, 10));
      setTestPrompt('');
    } catch (err) {
      setSessionActivity(prev => [{ time: new Date(), prompt: testPrompt.trim(), result: { error: err.message } }, ...prev].slice(0, 10));
    } finally {
      setTestBusy(false);
    }
  }

  async function handleRegenerateOwnKey() {
    if (!user || !user.departmentId) return;
    setRegenKeyBusy(true);
    setRegenKeyError('');
    try {
      const { rawKey } = await api.createKey(user.departmentId, 'standard', `${user.name}'s key (regenerated)`);
      api.saveOwnKey(rawKey);
      setOwnKey(rawKey);
      setJustProvisionedKey(rawKey);
    } catch (err) {
      setRegenKeyError(err.message || 'Failed to generate a key.');
    } finally {
      setRegenKeyBusy(false);
    }
  }

  // Restore a session on page load. The stored token is re-verified
  // against the backend (GET /auth/me), not just trusted.
  useEffect(() => {
    const token = api.getToken();
    if (!token) return;

    api.getMe(token)
      .then(({ user: me }) => {
        setUser({
          name: me.name,
          initials: initialsOf(me.name),
          role: me.role,
          departmentId: me.departmentId,
        });
        setView(me.role === 'System Admin' ? 'hero' : 'my-console');
      })
      .catch(() => api.clearToken());
  }, []);

  // ---- Live data fetching ----
  // Tries the real backend first; falls back to the static demo arrays
  // (defined above) if it's unreachable, so the UI never shows a blank
  // screen. dataSource tells the console which mode it's actually in.
  const loadOverview = useCallback(async () => {
    try {
      const overview = await api.getOverview();
      const threshold = Number(overview.warningThresholdPct);
      const deptRows = await api.getDepartments(threshold);
      setTraffic(overview.traffic.map(t => ({ status: t.status, total: Number(t.total), pct: Number(t.pct_of_total) })));
      setRpmBuckets(overview.requestsPerMinute.map(r => ({
        time: new Date(r.minute_bucket),
        total: Number(r.request_count),
        allowed: Number(r.allowed_count),
        blocked: Number(r.blocked_count),
      })).reverse());
      setDepartments(deptRows);
      setWarningThresholdPct(threshold);
      setDataSource('live');
    } catch (err) {
      console.warn('Backend unreachable, using fallback demo data:', err.message);
      setDataSource('demo');
    }
  }, []);

  const loadLogs = useCallback(async () => {
    if (dataSource !== 'live') return; // fallback logs already in state
    try {
      const { logs: rows } = await api.getLogs({ search: logSearch, status: logStatusFilter });
      setLogs(rows.map(l => ({
        time: new Date(l.created_at),
        status: l.status,
        dept: l.department_name,
        keyHash: l.key_hash,
        costUSD: l.status === 'allowed' ? Number(l.tokens_actual || 0) * 0.000002 : 0,
      })));
    } catch (err) {
      console.warn('Log fetch failed:', err.message);
    }
  }, [dataSource, logSearch, logStatusFilter]);

  const loadKeys = useCallback(async () => {
    if (dataSource !== 'live') return;
    try {
      const keys = await api.getAllKeys();
      setAllKeys(keys);
    } catch (err) {
      console.warn('Key list fetch failed:', err.message);
    }
  }, [dataSource]);

  const loadSettings = useCallback(async () => {
    if (dataSource !== 'live' || !user || user.role !== 'System Admin') return;
    setSettingsError('');
    try {
      const settings = await api.getSettings();
      const nextLimits = Object.fromEntries(settings.rateLimits.map(limit => [
        limit.tier,
        { maxRequestsPerWindow: limit.maxRequestsPerWindow, windowSeconds: limit.windowSeconds },
      ]));
      setWarningThresholdPct(settings.warningThresholdPct);
      setRateLimits(nextLimits);
      setSettingsDraft({
        warningThresholdPct: settings.warningThresholdPct,
        rateLimits: nextLimits,
      });
      setSettingsLoaded(true);
    } catch (err) {
      setSettingsError(err.message || 'Failed to load policy settings.');
    }
  }, [dataSource, user]);

  function rateTierLabel(tier) {
    const config = rateLimits[tier] || DEFAULT_RATE_LIMITS[tier];
    return `${RATE_TIER_NAMES[tier] || tier} (${config.maxRequestsPerWindow} req/${config.windowSeconds}s)`;
  }

  function updateRateLimitDraft(tier, field, value) {
    setSettingsDraft(current => ({
      ...current,
      rateLimits: {
        ...current.rateLimits,
        [tier]: { ...current.rateLimits[tier], [field]: value },
      },
    }));
  }

  async function handleSaveSettings(e) {
    e.preventDefault();
    setSettingsBusy(true);
    setSettingsError('');
    try {
      const saved = await api.updateSettings({
        warningThresholdPct: Number(settingsDraft.warningThresholdPct),
        rateLimits: Object.entries(settingsDraft.rateLimits).map(([tier, limit]) => ({
          tier,
          maxRequestsPerWindow: Number(limit.maxRequestsPerWindow),
          windowSeconds: Number(limit.windowSeconds),
        })),
      });
      const nextLimits = Object.fromEntries(saved.rateLimits.map(limit => [
        limit.tier,
        { maxRequestsPerWindow: limit.maxRequestsPerWindow, windowSeconds: limit.windowSeconds },
      ]));
      setWarningThresholdPct(saved.warningThresholdPct);
      setRateLimits(nextLimits);
      setSettingsDraft({ warningThresholdPct: saved.warningThresholdPct, rateLimits: nextLimits });
      await loadOverview();
    } catch (err) {
      setSettingsError(err.message || 'Failed to save policy settings.');
    } finally {
      setSettingsBusy(false);
    }
  }

  // Initial load once we reach the welcome page or the console area
  const isConsoleView = ['overview', 'ledger', 'keys', 'logs', 'alerts', 'settings'].includes(view);
  useEffect(() => {
    if (isConsoleView || view === 'hero' || view === 'my-console') loadOverview();
  }, [isConsoleView, view, loadOverview]);

  useEffect(() => {
    if (view === 'logs') loadLogs();
    if (view === 'keys') loadKeys();
    if (view === 'settings') loadSettings();
  }, [view, loadLogs, loadKeys, loadSettings]);

  // ---- Real-time push via the backend's SSE stream (LISTEN/NOTIFY under the hood) ----
  // No polling interval anywhere here — this effect just opens one
  // connection and reacts whenever Postgres actually commits a new
  // request log row.
  useEffect(() => {
    if (!isConsoleView) return undefined;
    const unsubscribe = api.subscribeToLiveEvents((event) => {
      if (event.type !== 'request_log') return;
      setLastLiveEventAt(new Date());
      // A new row landed — refresh the views that could have changed.
      loadOverview();
      if (view === 'logs') loadLogs();
    });
    return unsubscribe;
  }, [isConsoleView, loadOverview, loadLogs, view]);

  function toggleRemediation(key) {
    setOpenRemediation(prev => ({ ...prev, [key]: !prev[key] }));
  }

  // ---- Add Department form ----
  const [showAddDeptForm, setShowAddDeptForm] = useState(false);
  const [newDeptName, setNewDeptName] = useState('');
  const [newDeptTokenBudget, setNewDeptTokenBudget] = useState('');
  const [newDeptCostLimit, setNewDeptCostLimit] = useState('');
  const [addDeptError, setAddDeptError] = useState('');
  const [addDeptBusy, setAddDeptBusy] = useState(false);

  async function handleAddDepartment(e) {
    e.preventDefault();
    if (!newDeptName.trim() || !newDeptTokenBudget || !newDeptCostLimit) {
      setAddDeptError('Fill in all three fields.');
      return;
    }
    setAddDeptError('');
    setAddDeptBusy(true);
    try {
      await api.createDepartment(newDeptName.trim(), Number(newDeptTokenBudget), Number(newDeptCostLimit));
      setNewDeptName(''); setNewDeptTokenBudget(''); setNewDeptCostLimit('');
      setShowAddDeptForm(false);
      await loadOverview();
    } catch (err) {
      setAddDeptError(err.message || 'Failed to create department.');
    } finally {
      setAddDeptBusy(false);
    }
  }

  // ---- Inline budget editing ----
  const [editingBudgetId, setEditingBudgetId] = useState(null);
  const [editTokenBudget, setEditTokenBudget] = useState('');
  const [editCostLimit, setEditCostLimit] = useState('');
  const [editBudgetError, setEditBudgetError] = useState('');
  const [editBudgetBusy, setEditBudgetBusy] = useState(false);

  function startEditingBudget(dept) {
    setEditingBudgetId(dept.id);
    setEditTokenBudget(String(dept.tokenBudget));
    setEditCostLimit(String(dept.limitUSD));
    setEditBudgetError('');
  }

  async function handleSaveBudget(deptId) {
    setEditBudgetBusy(true);
    setEditBudgetError('');
    try {
      await api.updateDepartmentBudget(deptId, {
        monthlyTokenBudget: Number(editTokenBudget),
        monthlyCostLimit: Number(editCostLimit),
      });
      setEditingBudgetId(null);
      await loadOverview();
    } catch (err) {
      setEditBudgetError(err.message || 'Failed to update budget.');
    } finally {
      setEditBudgetBusy(false);
    }
  }

  // ---- Provision New Key form ----
  const [showAddKeyForm, setShowAddKeyForm] = useState(false);
  const [newKeyDeptId, setNewKeyDeptId] = useState('');
  const [newKeyTier, setNewKeyTier] = useState('standard');
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [addKeyError, setAddKeyError] = useState('');
  const [addKeyBusy, setAddKeyBusy] = useState(false);
  const [justCreatedKey, setJustCreatedKey] = useState(null); // { rawKey, departmentName } — shown once

  async function handleCreateKey(e) {
    e.preventDefault();
    if (!newKeyDeptId) {
      setAddKeyError('Choose a department.');
      return;
    }
    setAddKeyError('');
    setAddKeyBusy(true);
    try {
      const { rawKey } = await api.createKey(newKeyDeptId, newKeyTier, newKeyLabel.trim() || undefined);
      const dept = departments.find(d => String(d.id) === String(newKeyDeptId));
      setJustCreatedKey({ rawKey, departmentName: dept ? dept.name : 'department' });
      setNewKeyDeptId(''); setNewKeyLabel(''); setNewKeyTier('standard');
      setShowAddKeyForm(false);
      await loadOverview();
      await loadKeys();
    } catch (err) {
      setAddKeyError(err.message || 'Failed to create key.');
    } finally {
      setAddKeyBusy(false);
    }
  }

  async function handleRevokeKeyById(keyId) {
    // Optimistic update so the UI feels instant, then confirmed against the database.
    setAllKeys(prev => prev.map(k => (k.keyId === keyId ? { ...k, revoked: true } : k)));
    setDepartments(prev => prev.map(d => (d.keyId === keyId ? { ...d, revoked: true } : d)));
    if (dataSource === 'live') {
      try {
        await api.revokeKey(keyId);
      } catch (err) {
        console.warn('Revoke failed, reloading to resync:', err.message);
        loadKeys();
      }
    }
  }

  function initialsOf(name) {
    return name.trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
  }

  // Real login: bcrypt check in Postgres, signed JWT back, kept in localStorage.
  async function handleLogin(e) {
    e.preventDefault();
    if (!loginEmail.trim() || !loginPassword.trim()) {
      setLoginError('Enter both an email and a password to continue.');
      return;
    }
    setLoginError('');
    setLoginBusy(true);

    try {
      const { token, user: me } = await api.login(loginEmail.trim(), loginPassword);
      api.saveToken(token);
      setUser({ name: me.name, initials: initialsOf(me.name), role: me.role, departmentId: me.departmentId });
      setView(me.role === 'System Admin' ? 'hero' : 'my-console');
    } catch (err) {
      setLoginError(err.message || 'Login failed.');
    } finally {
      setLoginBusy(false);
    }
  }

  // Real signup. The server decides what the role/code combination is
  // allowed to create: an employee needs the company code and a
  // department; an admin needs the admin invite code.
  async function handleSignup(e) {
    e.preventDefault();
    if (!signupName.trim() || !signupEmail.trim() || !signupPassword.trim() || !signupCompanyCode.trim()) {
      setSignupError('Fill in every field to create an account.');
      return;
    }
    if (signupRole === 'employee' && !signupDeptId) {
      setSignupError('Choose which department you\'re joining.');
      return;
    }
    if (signupPassword !== signupConfirm) {
      setSignupError('Passwords do not match.');
      return;
    }

    setSignupError('');
    setSignupBusy(true);

    try {
      const { token, user: me, rawKey } = await api.signup(
        signupName.trim(),
        signupEmail.trim(),
        signupPassword,
        signupRole === 'employee' ? signupDeptId : null,
        signupRole,
        signupCompanyCode.trim()
      );
      api.saveToken(token);
      if (rawKey) api.saveOwnKey(rawKey);
      else api.clearOwnKey();
      setUser({ name: me.name, initials: initialsOf(me.name), role: me.role, departmentId: me.departmentId });
      setJustProvisionedKey(rawKey);
      setView(me.role === 'System Admin' ? 'hero' : 'my-console');
    } catch (err) {
      setSignupError(err.message || 'Signup failed.');
    } finally {
      setSignupBusy(false);
    }
  }

  function logOut() {
    api.clearToken();
    api.clearOwnKey();
    setUser(null);
    setOwnKey(null);
    setSessionActivity([]);
    setJustProvisionedKey(null);
    setLoginEmail('demo@tokenturnstile.dev');
    setLoginPassword('');
    setSignupName('');
    setSignupEmail('');
    setSignupPassword('');
    setSignupConfirm('');
    setSignupRole('employee');
    setSignupCompanyCode('');
    setSignupDeptId('');
    setView('landing');
  }

  const totalReq = traffic.reduce((s, t) => s + t.total, 0);
  const totalSpendUSD = departments.reduce((s, d) => s + d.spendUSD, 0);
  // Only requests the gateway actually refused count as enforcement.
  // Internal 'error' rows are failures, not policy decisions.
  const blockedTotal = traffic.filter(t => t.status.startsWith('blocked')).reduce((s, t) => s + t.total, 0);

  return (
    <div className="tlg-root">

      {/* ===================== LANDING ===================== */}
      {view === 'landing' && (
        <div>
          <div className="landing-header">
            <div className="landing-brand">
              <img className="brand-mark" src="/logo.png" alt="" />
              <span className="name">TokenTurnstile</span>
            </div>
            <div className="landing-header-actions">
              <button className="btn ghost" onClick={() => setView('login')}>Log In</button>
              <button className="btn primary" onClick={() => setView('signup')}>Sign Up</button>
            </div>
          </div>

          <div className="hero-section">
            <span className="hero-kicker"><Database size={13} /> Built on PostgreSQL 16 · Node.js/Express</span>
            <h1>Stop budget overrun and<br /><span className="accented">API velocity abuse</span> at the source.</h1>
            <p className="lede">
              A real-time gateway that checks rate limits and department budgets atomically,
              using the database itself as the source of truth — before a single request
              reaches your LLM provider.
            </p>
            <div className="hero-ctas">
              <button className="btn primary large" onClick={() => setView('signup')}>
                Create an account <ArrowRight size={15} />
              </button>
              <button className="btn large" onClick={() => setView('login')}>Log In</button>
            </div>
            <div className="hero-note">Front-end demo on seeded data — the enforcement logic runs in PostgreSQL.</div>
          </div>

          <div className="trust-strip">
            <span>Row-level locking</span>
            <span>Trigger-enforced budgets</span>
            <span>Range-partitioned audit trail</span>
            <span>Append-only ledger</span>
          </div>

          <div className="feature-grid">
            {DB_TECHNIQUES.map(f => (
              <div className="feature-card" key={f.title}>
                <h3>{f.title}</h3>
                <p>{f.body}</p>
                <span className="tag">{f.tag}</span>
              </div>
            ))}
          </div>

          <div className="landing-footer">
            <span>TokenTurnstile — internal governance console</span>
            <span>Maintained by Gagan Malhotra</span>
          </div>
        </div>
      )}

      {/* ===================== LOGIN ===================== */}
      {view === 'login' && (
        <div className="auth-shell">
          <div className="auth-card">
            <div className="auth-card-head">
              <div className="icon-badge"><LogIn size={20} /></div>
              <h2>Log in to your console</h2>
              <p>TokenTurnstile</p>
            </div>
            <div className="demo-hint">
              Demo account — <strong>demo@tokenturnstile.dev</strong> / <strong>demo1234</strong>
            </div>

            <form onSubmit={handleLogin}>
              <div className="field">
                <label htmlFor="login-email">Email</label>
                <div className="field-input">
                  <Mail size={15} />
                  <input id="login-email" type="email" placeholder="you@company.com" value={loginEmail} onChange={e => setLoginEmail(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="login-password">Password</label>
                <div className="field-input">
                  <Lock size={15} />
                  <input id="login-password" type="password" placeholder="••••••••" value={loginPassword} onChange={e => setLoginPassword(e.target.value)} />
                </div>
              </div>
              {loginError && <div className="field-error">{loginError}</div>}
              <button
                type="submit"
                className="btn primary full"
                style={{ marginTop: 6 }}
                disabled={loginBusy}
              >
                {loginBusy ? 'Logging in…' : 'Log In'}
              </button>
            </form>

            <div className="auth-switch">
              Don&apos;t have an account? <a onClick={() => setView('signup')}>Sign up</a>
            </div>
          </div>
        </div>
      )}

      {/* ===================== SIGNUP ===================== */}
      {view === 'signup' && (
        <div className="auth-shell">
          <div className="auth-card">
            <div className="auth-card-head">
              <div className="icon-badge"><UserPlus size={20} /></div>
              <h2>Create your account</h2>
              <p>Provision access to TokenTurnstile</p>
            </div>
            <form onSubmit={handleSignup}>
              <div className="field">
                <label htmlFor="signup-name">Full name</label>
                <div className="field-input">
                  <UserIcon size={15} />
                  <input id="signup-name" type="text" placeholder="Your name" value={signupName} onChange={e => setSignupName(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="signup-email">Email</label>
                <div className="field-input">
                  <Mail size={15} />
                  <input id="signup-email" type="email" placeholder="you@company.com" value={signupEmail} onChange={e => setSignupEmail(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="signup-role">Account type</label>
                <select
                  id="signup-role"
                  value={signupRole}
                  onChange={e => setSignupRole(e.target.value)}
                  style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--radius)', border: '1px solid var(--border-strong)', background: 'var(--bg)', fontFamily: 'var(--font-ui)', fontSize: 14 }}
                >
                  <option value="employee">Employee</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="signup-company-code">{signupRole === 'admin' ? 'Admin invite code' : 'Company code'}</label>
                <div className="field-input">
                  <Lock size={15} />
                  <input id="signup-company-code" type="password" autoComplete="off" placeholder="Enter your code" value={signupCompanyCode} onChange={e => setSignupCompanyCode(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="signup-password">Password</label>
                <div className="field-input">
                  <Lock size={15} />
                  <input id="signup-password" type="password" placeholder="••••••••" value={signupPassword} onChange={e => setSignupPassword(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="signup-confirm">Confirm password</label>
                <div className="field-input">
                  <Lock size={15} />
                  <input id="signup-confirm" type="password" placeholder="••••••••" value={signupConfirm} onChange={e => setSignupConfirm(e.target.value)} />
                </div>
              </div>
              {signupRole === 'employee' && (
                <div className="field">
                  <label htmlFor="signup-dept">Which department are you joining?</label>
                  <select
                    id="signup-dept"
                    value={signupDeptId}
                    onChange={e => setSignupDeptId(e.target.value)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--radius)', border: '1px solid var(--border-strong)', background: 'var(--bg)', fontFamily: 'var(--font-ui)', fontSize: 14 }}
                  >
                    <option value="">Choose a department…</option>
                    {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </div>
              )}
              {signupError && <div className="field-error">{signupError}</div>}
              <button
                type="submit"
                className="btn primary full"
                style={{ marginTop: 6 }}
                disabled={signupBusy}
              >
                {signupBusy ? 'Creating account…' : 'Create Account'}
              </button>
            </form>
            <div className="auth-switch">
              Already have an account? <a onClick={() => setView('login')}>Log in</a>
            </div>
          </div>
        </div>
      )}

      {/* ===================== HERO (post-auth welcome) ===================== */}
      {view === 'hero' && user && (
        <div>
          <div className="post-topbar">
            <div className="post-topbar-inner">
              <div className="landing-brand">
                <img className="brand-mark" src="/logo.png" alt="" />
                <span className="name">TokenTurnstile</span>
              </div>
              <button className="btn ghost" onClick={logOut}><LogOut size={14} /> Log out</button>
            </div>
          </div>

          <div className="welcome-shell">
            <div className="welcome-eyebrow">
              {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
            </div>
            <h1>Welcome back, {user.name.split(' ')[0]}</h1>
            <p className="sub">Here&apos;s where things stand across departments before you head into the console.</p>

            <div className="welcome-kpis">
              <div className="welcome-kpi">
                <div className="label">24H API Velocity</div>
                <div className="value">{fmtInt(totalReq)} req</div>
              </div>
              <div className="welcome-kpi">
                <div className="label">Global AI Spend (MTD)</div>
                <div className="value">{plainCur(totalSpendUSD)}</div>
              </div>
              <div className="welcome-kpi">
                <div className="label">Enforcement Triggers</div>
                <div className="value">{fmtInt(blockedTotal)}</div>
              </div>
            </div>

            <div style={{ marginBottom: 32 }}>
              <button className="btn primary large" onClick={() => setView('overview')}>
                Go to Console <ArrowRight size={15} />
              </button>
            </div>

            <div className="db-note">
              <ShieldCheck size={18} />
              <span>
                Every number above is read from PostgreSQL views (v_department_burn, v_traffic_summary) backed by a
                BEFORE INSERT trigger and row-level locking — the frontend only renders what the database already enforces.
              </span>
            </div>
          </div>
        </div>
      )}

      {/* ===================== MY CONSOLE (member, not admin) ===================== */}
      {view === 'my-console' && user && (
        <div>
          <div className="post-topbar">
            <div className="post-topbar-inner">
              <div className="landing-brand">
                <img className="brand-mark" src="/logo.png" alt="" />
                <span className="name">TokenTurnstile</span>
              </div>
              <button className="btn ghost" onClick={logOut}><LogOut size={14} /> Log out</button>
            </div>
          </div>

          <main className="console" style={{ maxWidth: 780 }}>
            {(() => {
              const myDept = departments.find(d => String(d.id) === String(user.departmentId));
              return (
                <>
                  <div className="page-header">
                    <h1>Welcome, {user.name.split(' ')[0]}</h1>
                    <p>{myDept ? `Member of ${myDept.name}` : 'Your department'} — fire a real request through the gateway below and watch it get checked live.</p>
                  </div>

                  {myDept && (
                    <div className="panel">
                      <div className="panel-header"><h2>{myDept.name} — budget status</h2><span className="meta">live from Postgres</span></div>
                      <div className="panel-body padded">
                        <div className="dept-spend-row">
                          <span className="spend"><Cur usd={myDept.spendUSD} /></span>
                          <span className={`burn-pct ${myDept.status === 'over' ? 'over' : ''}`}>{myDept.burnPct}% burn</span>
                        </div>
                        <div className="burn-track"><div className={`burn-fill ${myDept.status}`} style={{ width: `${Math.min(myDept.burnPct, 100)}%` }} /></div>
                        <div className="dept-limit-note">Limit: {plainCur(myDept.limitUSD)} · {fmtInt(myDept.tokensUsed)} / {fmtInt(myDept.tokenBudget)} tokens · {rateTierLabel(myDept.tier)}</div>
                      </div>
                    </div>
                  )}

                  {justProvisionedKey && (
                    <div className="panel" style={{ borderColor: 'var(--positive)' }}>
                      <div className="panel-body padded">
                        <strong>Your API key — copy it now, it won&apos;t be shown again:</strong>
                        <div className="field-input" style={{ marginTop: 10 }}>
                          <input readOnly value={justProvisionedKey} onFocus={e => e.target.select()} style={{ fontFamily: 'var(--font-mono)' }} />
                        </div>
                        <button className="btn" style={{ marginTop: 10 }} onClick={() => setJustProvisionedKey(null)}>Dismiss</button>
                      </div>
                    </div>
                  )}

                  <div className="panel">
                    <div className="panel-header"><h2>Send a live request</h2><span className="meta">POST /api/v1/chat/completions</span></div>
                    <div className="panel-body padded">
                      {!ownKey ? (
                        <div>
                          <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
                            No API key found on this device. Generate one for your own use — it&apos;s tied to your department&apos;s real budget and rate limit.
                          </p>
                          {regenKeyError && <div className="field-error" style={{ marginBottom: 10 }}>{regenKeyError}</div>}
                          <button className="btn primary" onClick={handleRegenerateOwnKey} disabled={regenKeyBusy}>
                            {regenKeyBusy ? 'Generating…' : 'Generate my API key'}
                          </button>
                        </div>
                      ) : (
                        <form onSubmit={handleSendTestRequest}>
                          <div className="field">
                            <label htmlFor="test-prompt">Prompt</label>
                            <div className="field-input">
                              <input id="test-prompt" value={testPrompt} onChange={e => setTestPrompt(e.target.value)} placeholder="Type anything — this goes through the real gateway" />
                            </div>
                          </div>
                          <button type="submit" className="btn primary" disabled={testBusy || !testPrompt.trim()}>
                            {testBusy ? 'Sending…' : 'Send request'}
                          </button>
                        </form>
                      )}
                    </div>
                  </div>

                  {sessionActivity.length > 0 && (
                    <div className="panel">
                      <div className="panel-header"><h2>Your activity this session</h2><span className="meta">{sessionActivity.length} request{sessionActivity.length === 1 ? '' : 's'}</span></div>
                      <div className="panel-body">
                        <div className="table-scroll">
                          <table>
                            <thead><tr><th>Time</th><th>Prompt</th><th>Result</th><th className="num">Detail</th></tr></thead>
                            <tbody>
                              {sessionActivity.map((a, i) => {
                                const hasError = a.result && a.result.error;
                                const allowed = a.result && !hasError && a.result.requestId;
                                const status = allowed
                                  ? 'allowed'
                                  : a.result?.error === 'rate_limit_exceeded'
                                    ? 'blocked_rate'
                                    : a.result?.error === 'budget_exceeded'
                                      ? 'blocked_budget'
                                      : 'error';
                                return (
                                  <tr key={i}>
                                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text-muted)' }}>{a.time.toLocaleTimeString()}</td>
                                    <td style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.prompt}</td>
                                    <td><span className={`badge ${status}`}>{status.replace('_', ' ')}</span></td>
                                    <td className="num" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                                      {allowed ? <Cur usd={a.result.cost} /> : (a.result?.error || 'unknown error')}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              );
            })()}
          </main>
        </div>
      )}

      {/* ===================== CONSOLE ===================== */}
      {isConsoleView && user && (
        <div>
          <header className="topbar">
            <div className="topbar-inner">
              <div className="brand" onClick={() => setView('hero')}>
                <img className="brand-mark" src="/logo.png" alt="" />
                <div className="brand-text">
                  <span className="name">TokenTurnstile</span>
                  <span className="tagline">Real-Time Rate & Budget Gate</span>
                </div>
              </div>
              <nav className="top-nav">
                {NAV_ITEMS.map(({ key, label, Icon }) => (
                  <button key={key} className={view === key ? 'active' : ''} onClick={() => setView(key)}>
                    <Icon size={14} /> {label === 'Ledger' ? 'Department Ledger' : label === 'Keys' ? 'API Keys' : label === 'Logs' ? 'Audit Logs' : label}
                  </button>
                ))}
              </nav>
              <div className="topbar-right">
                <span className={`live-indicator ${dataSource}`} title={
                  dataSource === 'live'
                    ? (lastLiveEventAt ? `Last event: ${lastLiveEventAt.toLocaleTimeString()}` : 'Connected to live backend')
                    : dataSource === 'demo'
                      ? 'Backend unreachable — showing demo data'
                      : 'Connecting…'
                }>
                  {dataSource === 'live' ? <Wifi size={12} /> : <WifiOff size={12} />}
                  {dataSource === 'live' ? 'Live' : dataSource === 'demo' ? 'Demo data' : 'Connecting'}
                </span>
                <div className="user-info">
                  <span className="user-name">{user.name}</span>
                  <span className="user-role">{user.role}</span>
                </div>
                <div className="avatar">{user.initials}</div>
                <button className="btn ghost" onClick={logOut} aria-label="Log out"><LogOut size={14} /></button>
              </div>
            </div>
          </header>

          <main className="console">

            {view === 'overview' && (
              <section>
                <div className="page-header">
                  <h1>Gateway Overview</h1>
                  <p>Live metrics across PostgreSQL rate limits and budget enforcement.</p>
                </div>

                <div className="kpi-row">
                  <div className="kpi-card">
                    <div className="kpi-label">24H API Velocity</div>
                    <div className="kpi-value">{fmtInt(totalReq)} <span className="unit">req</span></div>
                  </div>
                  <div className="kpi-card">
                    <div className="kpi-label">Global AI Spend (MTD)</div>
                    <div className="kpi-value"><Cur usd={totalSpendUSD} /></div>
                  </div>
                  <div className="kpi-card danger">
                    <div className="kpi-label">Enforcement Triggers</div>
                    <div className="kpi-value">{fmtInt(blockedTotal)}</div>
                  </div>
                </div>

                <div className="panel">
                  <div className="panel-header"><h2>Budget burn by department</h2><span className="meta">v_department_burn</span></div>
                  <div className="panel-body">
                    <div className="table-scroll">
                      <table>
                        <thead><tr><th>Department</th><th>Burn</th><th className="num">% of limit</th><th className="num">Spend</th><th className="num">Limit</th></tr></thead>
                        <tbody>
                          {departments.slice().sort((a, b) => b.burnPct - a.burnPct).map(d => (
                            <tr key={d.id}>
                              <td><a onClick={() => setView('ledger')}>{d.name}</a></td>
                              <td style={{ width: 140 }}>
                                <div className="burn-track"><div className={`burn-fill ${d.status}`} style={{ width: `${Math.min(d.burnPct, 100)}%` }} /></div>
                              </td>
                              <td className="num">{d.burnPct}%</td>
                              <td className="num"><Cur usd={d.spendUSD} /></td>
                              <td className="num"><Cur usd={d.limitUSD} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>

                <div className="panel">
                  <div className="panel-header"><h2>Blocked vs. allowed ratio</h2><span className="meta">v_traffic_summary</span></div>
                  <div className="panel-body">
                    <div className="table-scroll">
                      <table>
                        <thead><tr><th>Status</th><th className="num">Count</th><th className="num">% of total</th></tr></thead>
                        <tbody>
                          {traffic.map(t => (
                            <tr key={t.status}>
                              <td><span className={`badge ${t.status}`}>{t.status.replace('_', ' ')}</span></td>
                              <td className="num">{fmtInt(t.total)}</td>
                              <td className="num">{t.pct}%</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>

                <div className="panel">
                  <div className="panel-header"><h2>Requests per minute — last 12 buckets</h2><span className="meta">api_request_logs</span></div>
                  <div className="panel-body">
                    {(() => {
                      const max = Math.max(1, ...rpmBuckets.map(x => x.total));
                      return rpmBuckets.map((r, i) => {
                        const allowedPct = (r.allowed / max) * 100;
                        const blockedPct = (r.blocked / max) * 100;
                        return (
                          <div className="rpm-row" key={i}>
                            <span className="rpm-time">{r.time.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}</span>
                            <div className="rpm-bar-track">
                              <div className="rpm-bar-allowed" style={{ width: `${allowedPct}%` }} />
                              <div className="rpm-bar-blocked" style={{ left: `${allowedPct}%`, width: `${blockedPct}%` }} />
                            </div>
                            <span className="rpm-total">{r.total}</span>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </div>
              </section>
            )}

            {view === 'ledger' && (
              <section>
                <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
                  <div>
                    <h1>Department Ledger</h1>
                    <p>Real-time budget exhaustion tracking, enforced by a BEFORE INSERT trigger on token_ledger.</p>
                  </div>
                  <button className="btn primary" onClick={() => setShowAddDeptForm(s => !s)}>
                    {showAddDeptForm ? 'Cancel' : '+ Add Department'}
                  </button>
                </div>

                {showAddDeptForm && (
                  <div className="panel">
                    <div className="panel-body padded">
                      <form onSubmit={handleAddDepartment} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                        <div className="field" style={{ marginBottom: 0, flex: '1 1 180px' }}>
                          <label>Name</label>
                          <div className="field-input"><input value={newDeptName} onChange={e => setNewDeptName(e.target.value)} placeholder="e.g. Legal" /></div>
                        </div>
                        <div className="field" style={{ marginBottom: 0, flex: '1 1 160px' }}>
                          <label>Monthly token budget</label>
                          <div className="field-input"><input type="number" value={newDeptTokenBudget} onChange={e => setNewDeptTokenBudget(e.target.value)} placeholder="500000" /></div>
                        </div>
                        <div className="field" style={{ marginBottom: 0, flex: '1 1 160px' }}>
                          <label>Monthly cost limit (USD)</label>
                          <div className="field-input"><input type="number" step="0.01" value={newDeptCostLimit} onChange={e => setNewDeptCostLimit(e.target.value)} placeholder="200.00" /></div>
                        </div>
                        <button type="submit" className="btn primary" disabled={addDeptBusy}>{addDeptBusy ? 'Creating…' : 'Create'}</button>
                      </form>
                      {addDeptError && <div className="field-error" style={{ marginTop: 12 }}>{addDeptError}</div>}
                    </div>
                  </div>
                )}

                <div className="dept-grid">
                  {departments.map(d => {
                    const remKey = `ledger-${d.id}`;
                    const isEditing = editingBudgetId === d.id;
                    return (
                      <div className={`dept-card ${d.status === 'over' ? 'over' : ''}`} key={d.id}>
                        <div className="dept-card-top">
                          <div>
                            <h3>{d.name}</h3>
                            <div className="tier">{rateTierLabel(d.tier)}</div>
                          </div>
                          <span className={`badge ${d.status}`}>
                            {d.status === 'over' ? 'DB lock active' : d.status === 'warn' ? `Warning · ${warningThresholdPct}%+` : 'Nominal'}
                          </span>
                        </div>
                        <div className="dept-spend-row">
                          <span className="spend"><Cur usd={d.spendUSD} /></span>
                          <span className={`burn-pct ${d.status === 'over' ? 'over' : ''}`}>{d.burnPct}% burn</span>
                        </div>
                        <div className="burn-track"><div className={`burn-fill ${d.status}`} style={{ width: `${Math.min(d.burnPct, 100)}%` }} /></div>

                        {!isEditing ? (
                          <div className="dept-limit-note" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span>Limit: {plainCur(d.limitUSD)} · {fmtInt(d.tokensUsed)} / {fmtInt(d.tokenBudget)} tokens</span>
                            <a onClick={() => startEditingBudget(d)} style={{ fontSize: 11 }}>Edit</a>
                          </div>
                        ) : (
                          <div style={{ marginTop: 10, padding: 12, background: 'var(--surface-muted)', borderRadius: 'var(--radius)', border: '1px solid var(--border)' }}>
                            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                              <div className="field-input" style={{ flex: 1 }}>
                                <input type="number" value={editTokenBudget} onChange={e => setEditTokenBudget(e.target.value)} placeholder="Token budget" />
                              </div>
                              <div className="field-input" style={{ flex: 1 }}>
                                <input type="number" step="0.01" value={editCostLimit} onChange={e => setEditCostLimit(e.target.value)} placeholder="Cost limit" />
                              </div>
                            </div>
                            {editBudgetError && <div className="field-error" style={{ marginBottom: 8 }}>{editBudgetError}</div>}
                            <div style={{ display: 'flex', gap: 8 }}>
                              <button className="btn primary" style={{ flex: 1, padding: '7px 10px', fontSize: 11.5 }} onClick={() => handleSaveBudget(d.id)} disabled={editBudgetBusy}>
                                {editBudgetBusy ? 'Saving…' : 'Save'}
                              </button>
                              <button className="btn" style={{ flex: 1, padding: '7px 10px', fontSize: 11.5 }} onClick={() => setEditingBudgetId(null)}>Cancel</button>
                            </div>
                          </div>
                        )}

                        {d.status === 'over' && (
                          <>
                            <div className="dept-action">
                              <button className="btn danger" onClick={() => toggleRemediation(remKey)}>Investigate database lock</button>
                            </div>
                            {openRemediation[remKey] && (
                              <div className="remediation">
                                <strong>Recommended remediation:</strong>
                                <ul>{REMEDIATION_STEPS.map((s, i) => <li key={i}>{s}</li>)}</ul>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {view === 'keys' && (
              <section>
                <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
                  <div>
                    <h1>API Key Provisioning</h1>
                    <p>Hashed at rest — the raw key is only ever shown once, at creation.</p>
                  </div>
                  <button className="btn primary" onClick={() => setShowAddKeyForm(s => !s)}>
                    {showAddKeyForm ? 'Cancel' : '+ Provision New Key'}
                  </button>
                </div>

                {justCreatedKey && (
                  <div className="panel" style={{ borderColor: 'var(--positive)' }}>
                    <div className="panel-body padded">
                      <strong>New key created for {justCreatedKey.departmentName} — copy it now, it won&apos;t be shown again:</strong>
                      <div className="field-input" style={{ marginTop: 10 }}>
                        <input readOnly value={justCreatedKey.rawKey} onFocus={e => e.target.select()} style={{ fontFamily: 'var(--font-mono)' }} />
                      </div>
                      <button className="btn" style={{ marginTop: 10 }} onClick={() => setJustCreatedKey(null)}>Dismiss</button>
                    </div>
                  </div>
                )}

                {showAddKeyForm && (
                  <div className="panel">
                    <div className="panel-body padded">
                      <form onSubmit={handleCreateKey} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                        <div className="field" style={{ marginBottom: 0, flex: '1 1 180px' }}>
                          <label>Department</label>
                          <select value={newKeyDeptId} onChange={e => setNewKeyDeptId(e.target.value)} style={{ width: '100%', padding: '9px 10px', borderRadius: 'var(--radius)', border: '1px solid var(--border-strong)' }}>
                            <option value="">Choose…</option>
                            {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                          </select>
                        </div>
                        <div className="field" style={{ marginBottom: 0, flex: '1 1 140px' }}>
                          <label>Tier</label>
                          <select value={newKeyTier} onChange={e => setNewKeyTier(e.target.value)} style={{ width: '100%', padding: '9px 10px', borderRadius: 'var(--radius)', border: '1px solid var(--border-strong)' }}>
                            <option value="free">Free</option>
                            <option value="standard">Standard</option>
                            <option value="enterprise">Enterprise</option>
                          </select>
                        </div>
                        <div className="field" style={{ marginBottom: 0, flex: '1 1 180px' }}>
                          <label>Label (optional)</label>
                          <div className="field-input"><input value={newKeyLabel} onChange={e => setNewKeyLabel(e.target.value)} placeholder="e.g. Backup key" /></div>
                        </div>
                        <button type="submit" className="btn primary" disabled={addKeyBusy}>{addKeyBusy ? 'Creating…' : 'Create Key'}</button>
                      </form>
                      {addKeyError && <div className="field-error" style={{ marginTop: 12 }}>{addKeyError}</div>}
                    </div>
                  </div>
                )}

                <div className="panel">
                  <div className="panel-body">
                    <div className="table-scroll">
                      <table>
                        <thead><tr><th>Key Hash (SHA-256)</th><th>Label</th><th>Department</th><th>Rate Tier</th><th>Status</th><th className="num">Actions</th></tr></thead>
                        <tbody>
                          {(dataSource === 'live' ? allKeys : departments.map(d => ({
                            keyId: d.keyId, departmentName: d.name, keyHash: d.keyHash, label: '—', tier: d.tier, revoked: d.revoked,
                          }))).map(k => (
                            <tr key={k.keyId}>
                              <td style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{k.keyHash}</td>
                              <td>{k.label || '—'}</td>
                              <td>{k.departmentName}</td>
                              <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, color: 'var(--text-muted)' }}>{rateTierLabel(k.tier)}</td>
                              <td><span className={`badge ${k.revoked ? 'revoked' : 'active'}`}>{k.revoked ? 'Revoked' : 'Active'}</span></td>
                              <td className="num">
                                {k.revoked
                                  ? <span style={{ color: 'var(--text-faint)' }}>—</span>
                                  : <a onClick={() => handleRevokeKeyById(k.keyId)} style={{ color: 'var(--danger-dark)' }}>Revoke</a>}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </section>
            )}

            {view === 'logs' && (
              <section>
                <div className="page-header">
                  <h1>Gateway Audit Logs</h1>
                  <p>Partitioned api_request_logs, range-partitioned by day.</p>
                </div>
                <div className="panel">
                  <div className="filter-bar">
                    <Search size={15} style={{ color: 'var(--text-faint)' }} />
                    <input type="text" placeholder="Search hash or department…" value={logSearch} onChange={e => setLogSearch(e.target.value)} />
                    <select value={logStatusFilter} onChange={e => setLogStatusFilter(e.target.value)}>
                      <option value="">All statuses</option>
                      <option value="allowed">Allowed</option>
                      <option value="blocked_budget">Blocked — budget</option>
                      <option value="blocked_rate">Blocked — rate</option>
                    </select>
                  </div>
                  <div className="panel-body">
                    <div className="table-scroll">
                      <table>
                        <thead><tr><th>Timestamp</th><th>Key hash</th><th>Department</th><th className="num">Cost</th><th>Status</th></tr></thead>
                        <tbody>
                          {(() => {
                            // When live, the backend already filtered server-side (loadLogs
                            // passes logSearch/logStatusFilter as query params). This client
                            // filter re-applies the same rules so fallback demo mode — where
                            // the backend isn't available to filter for us — still works.
                            const search = logSearch.toLowerCase();
                            const filtered = logs.filter(l => {
                              const matchesSearch = !search || l.dept.toLowerCase().includes(search) || l.keyHash.toLowerCase().includes(search);
                              const matchesStatus = !logStatusFilter || l.status === logStatusFilter;
                              return matchesSearch && matchesStatus;
                            });
                            if (filtered.length === 0) {
                              return <tr><td colSpan={5} className="empty-state">No log entries match this filter.</td></tr>;
                            }
                            return filtered.map((l, i) => (
                              <tr key={i}>
                                <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text-muted)' }}>{fmtTime(l.time)}</td>
                                <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{l.keyHash}</td>
                                <td>{l.dept}</td>
                                <td className="num">{l.status === 'allowed' ? <Cur usd={l.costUSD} /> : <span style={{ color: 'var(--text-faint)' }}>—</span>}</td>
                                <td><span className={`badge ${l.status}`}>{l.status.replace('_', ' ')}</span></td>
                              </tr>
                            ));
                          })()}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </section>
            )}

            {view === 'alerts' && (
              <section>
                <div className="page-header">
                  <h1>Threshold Alerts</h1>
                  <p>Departments crossing {warningThresholdPct}% of their monthly cost limit.</p>
                </div>

                <div className="panel">
                  <div className="panel-header"><h2>Alert rules</h2><span className="meta">rate_limit_config · departments</span></div>
                  <div className="alert-rules-row">
                    <div className="alert-rule">
                      <span className="rule-label">Warning threshold</span>
                      <span className="rule-value">{warningThresholdPct}% of monthly_cost_limit</span>
                      <span className="rule-note">Surfaced here, no hard block yet</span>
                    </div>
                    <div className="alert-rule">
                      <span className="rule-label">Hard block</span>
                      <span className="rule-value">100% of monthly_cost_limit</span>
                      <span className="rule-note">Enforced by trg_enforce_budget</span>
                    </div>
                    <div className="alert-rule">
                      <span className="rule-label">Check frequency</span>
                      <span className="rule-value">Every insert, real-time</span>
                      <span className="rule-note">No polling interval — atomic per request</span>
                    </div>
                  </div>
                </div>

                <div className="panel">
                  <div className="panel-header">
                    <h2>Active alerts</h2>
                    <span className="meta">{departments.filter(d => d.status !== 'nominal').length} flagged</span>
                  </div>
                  <div className="panel-body padded">
                    {(() => {
                      const flagged = departments.filter(d => d.status !== 'nominal').sort((a, b) => b.burnPct - a.burnPct);
                      if (flagged.length === 0) {
                        return (
                          <div className="empty-state">
                            <CheckCircle2 size={18} style={{ marginBottom: 6 }} />
                            <br />All departments are within safe thresholds.
                          </div>
                        );
                      }
                      const daysElapsed = Math.max(1, new Date().getDate());
                      return flagged.map(d => {
                        const dailyRate = d.spendUSD / daysElapsed;
                        const remaining = d.limitUSD - d.spendUSD;
                        const etaText = remaining <= 0
                          ? 'Limit already exceeded'
                          : `~${Math.max(1, Math.round(remaining / dailyRate))} days to exhaustion at current pace`;
                        const key = `alert-${d.id}`;
                        return (
                          <div key={d.id}>
                            <div className={`alert-card ${d.status}`}>
                              <div className="alert-main">
                                <div className="top-row">
                                  <h3>{d.name}</h3>
                                  <span className={`badge ${d.status}`}>
                                    <AlertTriangle size={11} /> {d.status === 'over' ? 'Critical' : 'Warning'}
                                  </span>
                                </div>
                                <div className="detail">{d.burnPct}% of {plainCur(d.limitUSD)} spent — {rateTierLabel(d.tier)}</div>
                              </div>
                              <span className="alert-eta">{etaText}</span>
                              <button className={`btn ${d.status === 'over' ? 'danger' : ''}`} onClick={() => toggleRemediation(key)}>View remediation</button>
                            </div>
                            {openRemediation[key] && (
                              <div className="remediation" style={{ marginTop: -4, marginBottom: 14 }}>
                                <strong>Recommended remediation:</strong>
                                <ul>{REMEDIATION_STEPS.map((s, i) => <li key={i}>{s}</li>)}</ul>
                              </div>
                            )}
                          </div>
                        );
                      });
                    })()}
                  </div>
                </div>
              </section>
            )}

            {view === 'settings' && (
              <section>
                <div className="page-header">
                  <h1>Policy Settings</h1>
                  <p>Configure per-key request rates and department warning alerts. Changes are saved to PostgreSQL and rate limits apply immediately.</p>
                </div>

                <div className="kpi-row">
                  <div className="kpi-card">
                    <div className="kpi-label">WARNING ALERT</div>
                    <div className="kpi-value">{warningThresholdPct}<span className="unit">%</span></div>
                  </div>
                  <div className="kpi-card">
                    <div className="kpi-label">HARD BUDGET BLOCK</div>
                    <div className="kpi-value">100<span className="unit">%</span></div>
                  </div>
                  <div className="kpi-card">
                    <div className="kpi-label">RATE LIMIT TIERS</div>
                    <div className="kpi-value">{Object.keys(rateLimits).length}<span className="unit"> active</span></div>
                  </div>
                </div>

                <form onSubmit={handleSaveSettings}>
                  <div className="panel">
                    <div className="panel-header">
                      <h2>Budget warning threshold</h2>
                      <span className="meta">department monthly cost limit</span>
                    </div>
                    <div className="panel-body padded">
                      <p style={{ marginTop: 0, color: 'var(--text-muted)', fontSize: 13 }}>
                        Alert the admin when a department reaches this share of its monthly cost limit. The database still blocks requests at 100%.
                      </p>
                      <div className="field" style={{ maxWidth: 280 }}>
                        <label htmlFor="warning-threshold">Warn at percentage</label>
                        <div className="field-input">
                          <input
                            id="warning-threshold"
                            type="number"
                            min="1"
                            max="99.99"
                            step="0.01"
                            required
                            value={settingsDraft.warningThresholdPct}
                            onChange={e => setSettingsDraft(current => ({ ...current, warningThresholdPct: e.target.value }))}
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="panel">
                    <div className="panel-header">
                      <h2>API request rate tiers</h2>
                      <span className="meta">rolling window · per API key</span>
                    </div>
                    <div className="panel-body">
                      <div className="table-scroll">
                        <table>
                          <thead>
                            <tr><th>Tier</th><th>Maximum requests</th><th>Window duration</th><th>Current policy</th></tr>
                          </thead>
                          <tbody>
                            {['free', 'standard', 'enterprise'].map(tier => {
                              const draft = settingsDraft.rateLimits[tier] || DEFAULT_RATE_LIMITS[tier];
                              const active = rateLimits[tier] || DEFAULT_RATE_LIMITS[tier];
                              return (
                                <tr key={tier}>
                                  <td><strong>{RATE_TIER_NAMES[tier]}</strong></td>
                                  <td>
                                    <input
                                      aria-label={`${tier} maximum requests`}
                                      type="number"
                                      min="1"
                                      step="1"
                                      required
                                      value={draft.maxRequestsPerWindow}
                                      onChange={e => updateRateLimitDraft(tier, 'maxRequestsPerWindow', e.target.value)}
                                    />
                                  </td>
                                  <td>
                                    <input
                                      aria-label={`${tier} window seconds`}
                                      type="number"
                                      min="1"
                                      step="1"
                                      required
                                      value={draft.windowSeconds}
                                      onChange={e => updateRateLimitDraft(tier, 'windowSeconds', e.target.value)}
                                    />
                                  </td>
                                  <td style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                                    {active.maxRequestsPerWindow} req / {active.windowSeconds}s
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      <div className="panel-body padded">
                        <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 12 }}>
                          Changes take effect for new rate checks immediately. Keys keep their tier; existing timestamps in each rolling window are retained.
                        </p>
                      </div>
                    </div>
                  </div>

                  {settingsError && <div className="field-error" role="alert" style={{ marginBottom: 14 }}>{settingsError}</div>}
                  {!settingsLoaded && !settingsError && (
                    <div className="panel"><div className="panel-body padded">Loading settings from PostgreSQL…</div></div>
                  )}
                  <button type="submit" className="btn primary" disabled={settingsBusy || !settingsLoaded}>
                    {settingsBusy ? 'Saving policies…' : 'Save policy settings'}
                  </button>
                </form>

                <div className="panel" style={{ marginTop: 20 }}>
                  <div className="panel-header"><h2>Enforcement behavior</h2><span className="meta">live policy summary</span></div>
                  <div className="alert-rules-row">
                    <div className="alert-rule">
                      <span className="rule-label">Budget warning</span>
                      <span className="rule-value">{warningThresholdPct}% of monthly spend</span>
                      <span className="rule-note">Configurable above; notification only</span>
                    </div>
                    <div className="alert-rule">
                      <span className="rule-label">Budget hard stop</span>
                      <span className="rule-value">100% of cost or token budget</span>
                      <span className="rule-note">Enforced by PostgreSQL before ledger insert</span>
                    </div>
                    <div className="alert-rule">
                      <span className="rule-label">Rate checks</span>
                      <span className="rule-value">Every request, rolling window</span>
                      <span className="rule-note">Applied according to the API key tier</span>
                    </div>
                  </div>
                </div>
              </section>
            )}

          </main>

          {/* Fixed bottom tab bar — visible only under the phone breakpoint (see styles.css) */}
          <nav className="bottom-nav">
            {NAV_ITEMS.map(({ key, label, Icon }) => (
              <button key={key} className={view === key ? 'active' : ''} onClick={() => setView(key)}>
                <Icon size={18} />
                {label}
              </button>
            ))}
          </nav>
        </div>
      )}
    </div>
  );
}