const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'demo-only-secret-change-me';

function requireAuth(req, res, next) {
  const authHeader = req.header('Authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: 'missing_token' });
  }

  try {
    req.authUser = jwt.verify(token, JWT_SECRET);
    return next();
  } catch {
    return res.status(401).json({ error: 'invalid_or_expired_token' });
  }
}

function requireAdmin(req, res, next) {
  if (req.authUser && req.authUser.role === 'System Admin') {
    return next();
  }
  return res.status(403).json({ error: 'admin_required' });
}

module.exports = { requireAuth, requireAdmin };
