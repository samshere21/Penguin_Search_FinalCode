const { Pool } = require('pg');

const pool = new Pool({
  max: 5,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30000,
});

pool.on('error', (error) => {
  console.error(
    'Database connection error:',
    error.code || 'UNKNOWN_ERROR',
  );
});

module.exports = pool;