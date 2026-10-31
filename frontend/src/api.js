// Talks to the real backend (../backend). No more static seed arrays —
// every function here hits an actual Express route backed by Postgres.
// Set VITE_API_BASE_URL if the backend isn't on localhost:3000.

const API_BASE = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:3000')
  .trim()
  .replace(/\/+$/, '');

function authHeaders() {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function getJson(path) {
  const res = await fetch(`${API_BASE}${path}`, { headers: authHeaders() });
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}`);
  return res.json();
}

async function postJson(path, body) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `${path} → HTTP ${res.status}`);
  return data;
}

const TOKEN_KEY = 'tlg_token';
const OWN_KEY_STORAGE = 'tlg_own_raw_key';

export function saveToken(token) { localStorage.setItem(TOKEN_KEY, token); }
export function clearToken() { localStorage.removeItem(TOKEN_KEY); }
export function getToken() { return localStorage.getItem(TOKEN_KEY); }

// A member's own raw API key is only ever returned once, at signup (or
// re-provisioning) — same guarantee as every key in this project. It's
// kept in localStorage purely so their own browser can keep using it
// across page reloads; nothing server-side can recover it if lost.
export function saveOwnKey(rawKey) { localStorage.setItem(OWN_KEY_STORAGE, rawKey); }
export function getOwnKey() { return localStorage.getItem(OWN_KEY_STORAGE); }
export function clearOwnKey() { localStorage.removeItem(OWN_KEY_STORAGE); }

/** Real signup — creates a row in the users table, links to a department,
 * auto-provisions that member's own API key, and returns a JWT plus the
 * raw key (shown once). */
export function signup(name, email, password, departmentId, role = 'employee', companyCode = '') {
  return postJson('/api/v1/auth/signup', { name, email, password, departmentId, role, companyCode });
}

/** Real login — checks bcrypt hash in Postgres, returns a JWT. */
export function login(email, password) {
  return postJson('/api/v1/auth/login', { email, password });
}

/** Verifies a stored token is still valid, used to restore a session on page load. */
export async function getMe(token) {
  const res = await fetch(`${API_BASE}/api/v1/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error('session_expired');
  return res.json();
}

/** Fires an actual request through the real gateway using a member's own
 * key — the same endpoint any real client would call. This is what makes
 * "My Console" interactive rather than read-only: the person sees their
 * own request get allowed or blocked against their department's real,
 * live budget and rate limit. */
export async function sendGatewayRequest(rawKey, prompt) {
  const res = await fetch(`${API_BASE}/api/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': rawKey },
    body: JSON.stringify({ prompt }),
  });
  const data = await res.json();
  return { status: res.status, ok: res.ok, data };
}

export function getOverview() {
  return getJson('/api/v1/overview');
}

export function getDepartments(warningThresholdPct = 80) {
  return getJson('/api/v1/departments').then(({ departments }) =>
    departments.map(department => normalizeDepartment(department, warningThresholdPct))
  );
}

/** Flattens every department's full keys array — needed now that a
 * department can have more than one key (normalizeDepartment only
 * keeps the first, which is fine for the Ledger cards but not enough
 * for a real Keys table). */
export async function getAllKeys() {
  const { departments } = await getJson('/api/v1/departments');
  const keys = [];
  departments.forEach(d => {
    (d.keys || []).forEach(k => {
      keys.push({
        keyId: k.key_id,
        departmentId: d.department_id,
        departmentName: d.name,
        keyHash: k.key_hash,
        label: k.label,
        tier: k.tier,
        revoked: k.revoked,
        createdAt: k.created_at,
      });
    });
  });
  return keys;
}

/**
 * Backend rows use DB column names (monthly_cost_limit, current_spend,
 * etc). This maps them onto the shape the UI already expects
 * (limitUSD, spendUSD, keyHash, tier, ...) so the rest of the app
 * doesn't need to know it's now talking to a real API.
 */
function normalizeDepartment(d, warningThresholdPct = 80) {
  const limitUSD = Number(d.monthly_cost_limit);
  const spendUSD = Number(d.current_spend);
  const burnPct = limitUSD > 0 ? Math.round((spendUSD / limitUSD) * 10000) / 100 : 0;
  const status = burnPct >= 100 ? 'over' : burnPct >= warningThresholdPct ? 'warn' : 'nominal';
  const primaryKey = (d.keys && d.keys[0]) || {};
  return {
    id: d.department_id,
    name: d.name,
    tier: primaryKey.tier || 'standard',
    limitUSD,
    spendUSD,
    tokenBudget: Number(d.monthly_token_budget),
    tokensUsed: Number(d.current_tokens_used),
    keyId: primaryKey.key_id,
    keyHash: primaryKey.key_hash || '—',
    revoked: !!primaryKey.revoked,
    burnPct,
    status,
  };
}

export async function getSettings() {
  return getJson('/api/v1/settings');
}

export async function updateSettings(settings) {
  const res = await fetch(`${API_BASE}/api/v1/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(settings),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `update settings → HTTP ${res.status}`);
  return data;
}

export function getLogs({ search = '', status = '' } = {}) {
  const params = new URLSearchParams();
  if (search) params.set('search', search);
  if (status) params.set('status', status);
  const qs = params.toString();
  return getJson(`/api/v1/logs${qs ? `?${qs}` : ''}`);
}

export function getAlerts() {
  return getJson('/api/v1/alerts');
}

export async function createDepartment(name, monthlyTokenBudget, monthlyCostLimit) {
  const res = await fetch(`${API_BASE}/api/v1/departments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ name, monthlyTokenBudget, monthlyCostLimit }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `create department → HTTP ${res.status}`);
  return data.department;
}

export async function updateDepartmentBudget(departmentId, { monthlyTokenBudget, monthlyCostLimit }) {
  const res = await fetch(`${API_BASE}/api/v1/departments/${departmentId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ monthlyTokenBudget, monthlyCostLimit }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `update budget → HTTP ${res.status}`);
  return data.department;
}

export async function createKey(departmentId, tier, label) {
  const res = await fetch(`${API_BASE}/api/v1/departments/${departmentId}/keys`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ tier, label }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `create key → HTTP ${res.status}`);
  return data; // { key, rawKey } — rawKey only ever appears in this one response
}

export async function revokeKey(keyId) {
  const res = await fetch(`${API_BASE}/api/v1/keys/${keyId}/revoke`, {
    method: 'PATCH',
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error(`revoke → HTTP ${res.status}`);
  return res.json();
}

/**
 * Subscribes to the backend's Server-Sent Events stream. `onEvent` is
 * called once per gateway_events notification — i.e. once per request
 * the gateway actually logged, pushed the instant Postgres commits it.
 * Returns an unsubscribe function.
 */
export function subscribeToLiveEvents(onEvent) {
  const source = new EventSource(`${API_BASE}/api/v1/stream`);
  source.onmessage = (msg) => {
    try {
      const payload = JSON.parse(msg.data);
      onEvent(payload);
    } catch {
      // ignore malformed/keep-alive frames
    }
  };
  source.onerror = () => {
    // EventSource auto-reconnects on its own; nothing to do here beyond
    // not crashing the app if the backend is briefly unreachable.
  };
  return () => source.close();
}

export { API_BASE };
