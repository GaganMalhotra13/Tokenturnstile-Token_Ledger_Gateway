require('./loadEnv');

const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  throw new Error('JWT_SECRET must be set to start the authentication service');
}

module.exports = jwtSecret;
