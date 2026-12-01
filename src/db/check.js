// Read-only report of what exists in the database: tables and views per
// schema plus row counts for a few starter tables. Safe to run any time.
//
// Usage: npm run db:check

const knex = require('./knex');

const SCHEMAS = ['core', 'field', 'crm', 'cms', 'uni', 'report'];
const STARTER_TABLES = ['role', 'staff_user', 'pillar', 'province', 'project_type', 'page', 'rubric_criterion'];

async function main() {
  const { rows } = await knex.raw(
    `select table_schema as schema,
            count(*) filter (where table_type = 'BASE TABLE')::int as tables,
            count(*) filter (where table_type = 'VIEW')::int as views
       from information_schema.tables
      where table_schema = any(?)
      group by table_schema
      order by table_schema`,
    [SCHEMAS]
  );

  if (rows.length === 0) {
    console.log('No SR&C schemas found. Run: npm run db:setup');
    return;
  }

  console.table(rows);
  const total = rows.reduce((sum, r) => ({ tables: sum.tables + r.tables, views: sum.views + r.views }), { tables: 0, views: 0 });
  console.log(`Total: ${total.tables} tables, ${total.views} views in ${rows.length} schemas`);

  const counts = [];
  for (const table of STARTER_TABLES) {
    // Bare table names resolve through the searchPath set in db/config.js.
    const [{ count }] = await knex(table).count();
    counts.push({ table, rows: Number(count) });
  }
  console.table(counts);
}

main()
  .catch((err) => {
    console.error(`Database check failed: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => knex.destroy());
