# SR&C INTEX app

Web app for Solomon Rise & Care Association: public site, admin site, offline-first field app (PWA). See README.md for setup and commands.

If the local folder `project-instructions/` exists (it is gitignored), read it before building features: `CLIENT-INSTRUCTIONS.md` (the brief), `decisions.md` (team decisions for this build; follow them over `build-principles.md` and this file where they conflict), `build-principles.md` (how to build), `DB/design-decisions.md` (database decisions), and `Page Mock-ups/` (designs and colors).

## Rules

- Stack: Node 24, Express 5, server-rendered EJS, plain CSS, vanilla browser JS, Knex + `pg`, PostgreSQL. CommonJS modules. No front-end framework or build step.
- Structure: Express setup in `src/app.js`, listening in `src/server.js`, routes in `src/routes/`, queries in `src/db/`, templates in `views/`, partials in `views/partials/`, static files in `public/`.
- Config comes from `src/config.js` only. Do not read `process.env` elsewhere. Secrets live in `.env`, never in Git, views, browser code or logs.
- Use the one Knex instance from `src/db/knex.js`. Bind parameters; never build SQL from user input.
- Tables live in schemas `core`, `field`, `crm`, `cms`, `uni`, `report`; the Knex `searchPath` covers them, so use bare table names. Lookup tables have a stable `code` column: refer to codes, never numeric ids.
- `db/srandc_database.sql` is the schema baseline. Later schema changes are Knex migrations in `src/db/migrations/`. `npm run db:setup` wipes the shared dev database, so ask before running it.
- Colors and spacing come from `public/css/tokens.css`. No hex colors in other stylesheets.
- Forms work without JavaScript: ordinary links and forms, POST/Redirect/GET, server-side validation on every write, escaped EJS output (`<%= %>`). Exception: the field app under `/app/` needs JavaScript to work offline (see `project-instructions/decisions.md`). Server-side validation still applies to everything it sends.
- Comment code to explain decisions (IS 403 requirement).
- Pages used in the Solomon Islands stay under 1 MB on first load and target WCAG 2.2 AA.
