// "A new user working in under two minutes", measured: a fresh project with a
// .env, `pst init --yes`, then the first `pst exec` (which builds the template
// and clones the database). npm install time is not included.
import fs from 'node:fs';
import path from 'node:path';
import { PG_URL, REDIS_URL, pst, makeRepo, resetLab, suite } from '../test/helpers.js';

await resetLab();
const r = makeRepo();
fs.rmSync(path.join(r.main, 'pst.config.json'));
fs.writeFileSync(path.join(r.main, 'package.json'), JSON.stringify({ scripts: { test: 'node suite.cjs', migrate: 'node migrate.cjs' } }, null, 2));
fs.writeFileSync(path.join(r.main, '.env'), `DATABASE_URL=${PG_URL}\nREDIS_URL=${REDIS_URL}\n`);
const t0 = Date.now();
const i = await pst(r.main, ['init', '--yes']);
process.stdout.write(i.stdout);
// No preset found, so init proposed `npm run migrate`, which this project has.
const t1 = Date.now();
const x = await pst(r.main, ['exec', '--', ...suite]);
const t2 = Date.now();
process.stdout.write(`\n$ pst exec -- node suite.cjs\n${x.stderr}${x.stdout}exit ${x.code}\n`);
process.stdout.write(`\ninit: ${((t1 - t0) / 1000).toFixed(1)} s; first run (template + clone + suite): ${((t2 - t1) / 1000).toFixed(1)} s\n`);
await r.cleanup();
