const { readFileSync } = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

async function install() {
  process.stdin.setEncoding('utf8');
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  let password;
  try {
    password = JSON.parse(input);
  } catch {
    throw new Error('Run prepareReportModeration.ps1 to enter the database password.');
  }
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Enter the local PostgreSQL postgres password.');
  }
  const client = new Client({
    user: 'postgres',
    password,
    database: process.env.PGDATABASE || 'penguin_search_setup_check',
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    const sqlPath = path.join(__dirname, '../../database/migrations/015_report_moderation.sql');
    await client.query(readFileSync(sqlPath, 'utf8'));
    console.log('Report moderation is ready.');
  } finally {
    await client.end();
  }
}

install().catch(error => {
  if (error.code === '28P01') {
    console.error('PostgreSQL rejected the postgres password.');
  } else {
    console.error('Report moderation setup failed.', error.code || '', error.message);
  }
  process.exitCode = 1;
});
