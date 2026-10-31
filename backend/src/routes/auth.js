const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const pool = require('../config/db');

// Demo-only fallback secret -- set JWT_SECRET in .env for anything real.
const JWT_SECRET = process.env.JWT_SECRET || 'demo-only-secret-change-me';
const TOKEN_EXPIRY = '7d';

function issueToken(user) {
  return jwt.sign(
    { userId: user.user_id, email: user.email, name: user.name, role: user.role, departmentId: user.department_id },
    JWT_SECRET,
    { expiresIn: TOKEN_EXPIRY }
  );
}

function publicUser(user) {
  return { id: user.user_id, email: user.email, name: user.name, role: user.role, departmentId: user.department_id };
}

const SIGNUP_TYPES = {
  employee: { role: 'member', codeEnv: 'COMPANY_CODE', label: 'company code' },
  admin: { role: 'System Admin', codeEnv: 'ADMIN_INVITE_CODE', label: 'admin invite code' },
};

function codeMatches(provided, expected) {
  const a = crypto.createHash('sha256').update(String(provided)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * POST /api/v1/auth/signup
 * Body: { name, email, password, departmentId, role, companyCode }
 *
 * Employee and admin signups use separate invite codes. Admin role is
 * never accepted without the server-side admin code.
 */
router.post('/signup', async (req, res) => {
  const { name, email, password, departmentId, role = 'employee', companyCode } = req.body || {};

  if (typeof role !== 'string' || !Object.prototype.hasOwnProperty.call(SIGNUP_TYPES, role)) {
    return res.status(400).json({ error: "role must be 'employee' or 'admin'" });
  }
  const type = SIGNUP_TYPES[role];

  if ([name, email, password, companyCode].some((v) => typeof v !== 'string' || !v.trim())) {
    return res.status(400).json({ error: 'name, email, password, and a company/invite code are required' });
  }
  if (type.role === 'member' && !Number.isInteger(Number(departmentId))) {
    return res.status(400).json({ error: 'employees must choose a department' });
  }

  const expected = process.env[type.codeEnv] || (type.codeEnv === 'ADMIN_INVITE_CODE' ? process.env.ADMIN_SIGNUP_CODE : process.env.COMPANY_CODE);
  if (!expected) {
    return res.status(503).json({ error: `${role} signup is not configured on this server` });
  }
  if (!codeMatches(companyCode, expected)) {
    return res.status(403).json({ error: `Invalid ${type.label}` });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'password must be at least 6 characters' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existing = await client.query('SELECT user_id FROM users WHERE email = $1', [email.toLowerCase()]);
    if (existing.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'An account with that email already exists' });
    }

    let deptId = null;
    let deptName = null;
    if (type.role === 'member') {
      const deptCheck = await client.query('SELECT name FROM departments WHERE department_id = $1', [Number(departmentId)]);
      if (deptCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'That department does not exist' });
      }
      deptId = Number(departmentId);
      deptName = deptCheck.rows[0].name;
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const { rows: userRows } = await client.query(
      `INSERT INTO users (email, password_hash, name, role, department_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING user_id, email, name, role, department_id`,
      [email.toLowerCase(), passwordHash, name.trim(), type.role, deptId]
    );
    const user = userRows[0];

    let rawKey = null;
    if (deptId) {
      rawKey = `sk-live-${crypto.randomBytes(20).toString('hex')}`;
      const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
      await client.query(
        `INSERT INTO api_keys (department_id, key_hash, label, tier)
         VALUES ($1, $2, $3, 'standard')`,
        [deptId, keyHash, `${name.trim()}'s key`]
      );
    }

    await client.query('COMMIT');
    res.status(201).json({ token: issueToken(user), user: publicUser(user), rawKey, departmentName: deptName });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      return res.status(409).json({ error: 'An account with that email already exists' });
    }
    console.error('Signup failed:', err);
    res.status(500).json({ error: 'internal_error' });
  } finally {
    client.release();
  }
});

// POST /api/v1/auth/login
router.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: 'email and password are required' });
  }

  try {
    const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    const user = rows[0];
    const matches = await bcrypt.compare(password, user.password_hash);
    if (!matches) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    res.json({ token: issueToken(user), user: publicUser(user) });
  } catch (err) {
    console.error('Login failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/v1/auth/me -- verifies a token, used to restore a session on page reload
router.get('/me', async (req, res) => {
  const authHeader = req.header('Authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: 'missing_token' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    res.json({ user: { id: decoded.userId, email: decoded.email, name: decoded.name, role: decoded.role, departmentId: decoded.departmentId } });
  } catch (err) {
    res.status(401).json({ error: 'invalid_or_expired_token' });
  }
});

module.exports = router;
