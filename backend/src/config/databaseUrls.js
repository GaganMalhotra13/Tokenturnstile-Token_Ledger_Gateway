function getPooledDatabaseUrl(env = process.env) {
  return env.DATABASE_URL_POOLED || env.DATABASE_URL || null;
}

function getDirectDatabaseUrl(env = process.env) {
  if (env.DATABASE_URL_POOLED) return env.DATABASE_URL || null;
  return env.DATABASE_URL_UNPOOLED || env.DATABASE_URL || null;
}

function assertProductionDatabaseUrls(env = process.env) {
  if (env.NODE_ENV === 'production' && (!env.DATABASE_URL || !env.DATABASE_URL_POOLED)) {
    throw new Error('Production requires DATABASE_URL (direct) and DATABASE_URL_POOLED (pooled)');
  }
}

module.exports = { getPooledDatabaseUrl, getDirectDatabaseUrl, assertProductionDatabaseUrls };
