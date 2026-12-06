// process.env wins; otherwise read KEY=VALUE lines from .env in the cwd.
// If TEST_DATABASE_NAME is set (the variable werksfeer writes), DATABASE_URL points at it.
const fs = require('fs');
function raw(key) {
  if (key in process.env) return process.env[key] || undefined;
  try {
    for (const line of fs.readFileSync('.env', 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
      if (m && m[1] === key) return m[2];
    }
  } catch {}
  return undefined;
}
module.exports = function env(key) {
  const v = raw(key);
  if (key === 'DATABASE_URL' && v && raw('TEST_DATABASE_NAME')) {
    const u = new URL(v); u.pathname = '/' + raw('TEST_DATABASE_NAME'); return u.toString();
  }
  return v;
};
