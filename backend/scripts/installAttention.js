const { Client } = require('pg');
const fs = require('node:fs');
const path = require('node:path');

async function run(mode) {
  if (!['--check', '--apply'].includes(mode)) {
    throw new Error('Use --check with your backend settings or --apply with the postgres migration password.');
  }
  const applying = mode === '--apply';
  const options = { database: process.env.PGDATABASE || 'penguin_search_setup_check', connectionTimeoutMillis: 5000 };
  if (applying) {
    options.user = 'postgres';
    options.password = process.env.PENGUIN_MIGRATION_PASSWORD;
    if (!options.password) throw new Error('Enter the postgres password for this migration.');
  }
  const client = new Client(options);
  await client.connect();
  try {
    if (applying) {
      const file = path.join(__dirname, '../../database/migrations/013_message_read_receipts.sql');
      await client.query(fs.readFileSync(file, 'utf8'));
    }
    const { rows } = await client.query(`
      SELECT EXISTS (
        SELECT FROM pg_attribute
        WHERE attrelid = 'public.claim_messages'::regclass AND attname = 'recipient_read_at'
          AND atttypid = 'timestamptz'::regtype AND NOT attisdropped
          AND has_column_privilege('penguin_app', attrelid, attnum, 'UPDATE')
      ) AS ready`);
    if (rows[0].ready) {
      console.log('Notification badges database is ready.');
    } else {
      console.log('Notification badges need database migration 013.');
      process.exitCode = 2;
    }
  } finally {
    await client.end();
  }
}

run(process.argv[2]).catch(error => {
  console.error('Notification database setup failed:', error.message);
  process.exitCode = 1;
});
