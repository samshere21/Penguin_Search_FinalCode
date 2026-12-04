const pool = require('../db');

async function checkDatabase() {
  try {
    const { rows } = await pool.query(`
      SELECT
        current_database() AS database_name,
        current_user AS database_user,
        (SELECT count(*) FROM public.app_users) AS users_count,
        (SELECT count(*) FROM public.listings) AS listings_count,
        (SELECT count(*) FROM public.listing_images) AS images_count,
        (SELECT count(*) FROM public.claims) AS claims_count
    `);

    console.table(rows);

    const connection = rows[0];

    if (
      connection.database_name !== 'penguin_search_setup_check' ||
      connection.database_user !== 'penguin_app'
    ) {
      console.error(
        'Expected penguin_search_setup_check using penguin_app.',
      );
      process.exitCode = 1;
      return;
    }

    console.log(
      'PASS: Backend connection and all four table reads succeeded.',
    );
  } catch (error) {
    console.error(
      'Database check failed. Code:',
      error.code || 'UNKNOWN_ERROR',
    );
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

checkDatabase().catch((error) => {
  console.error(
    'Could not finish database check. Code:',
    error.code || 'UNKNOWN_ERROR',
  );
  process.exitCode = 1;
});