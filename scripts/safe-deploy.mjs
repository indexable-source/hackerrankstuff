// Safe Cloudflare deploy/secret guard for ResQLink.
// Protects any existing personal `wrangler login` session by REFUSING to run unless BOTH
// CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are explicitly set (via env or .env.cf.local).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_LOCAL_PATH = path.join(ROOT_DIR, '.env.cf.local');
const WRANGLER_CONFIG = 'worker/wrangler.toml';

const CONFLICTING_CF_VARS = [
  'CLOUDFLARE_API_KEY',
  'CLOUDFLARE_EMAIL',
  'CF_API_TOKEN',
  'CF_API_KEY',
  'CF_EMAIL',
  'CF_ACCOUNT_ID',
  'WRANGLER_API_TOKEN'
];

function parseDotEnv(content) {
  const out = {};
  const lines = String(content || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const stripped = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eq = stripped.indexOf('=');
    if (eq <= 0) continue;
    const key = stripped.slice(0, eq).trim();
    let val = stripped.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function loadIsolatedEnv() {
  const fileVars = fs.existsSync(ENV_LOCAL_PATH)
    ? parseDotEnv(fs.readFileSync(ENV_LOCAL_PATH, 'utf8'))
    : {};

  const getVar = (name) => {
    const fromProc = typeof process.env[name] === 'string' ? process.env[name].trim() : '';
    if (fromProc) return fromProc;
    const fromFile = typeof fileVars[name] === 'string' ? fileVars[name].trim() : '';
    return fromFile;
  };

  const apiToken = getVar('CLOUDFLARE_API_TOKEN');
  const accountId = getVar('CLOUDFLARE_ACCOUNT_ID');

  const missing = [];
  if (!apiToken) missing.push('CLOUDFLARE_API_TOKEN');
  if (!accountId) missing.push('CLOUDFLARE_ACCOUNT_ID');

  if (missing.length > 0) {
    console.error('SAFE-DEPLOY GUARD BLOCKED EXECUTION');
    console.error(`Missing required variable(s): ${missing.join(', ')}`);
    console.error(
      'Refusing to fall back to your personal `wrangler login` session. Set BOTH CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in your environment or in a gitignored `.env.cf.local` file at the repo root.'
    );
    console.error('See docs/SETUP_SEPARATE_CLOUDFLARE.md for step-by-step instructions.');
    process.exit(1);
  }

  const childEnv = { ...process.env };
  for (const k of CONFLICTING_CF_VARS) {
    delete childEnv[k];
  }
  for (const [k, v] of Object.entries(fileVars)) {
    if (CONFLICTING_CF_VARS.includes(k)) continue;
    if (!childEnv[k] && v) childEnv[k] = v;
  }
  childEnv.CLOUDFLARE_API_TOKEN = apiToken;
  childEnv.CLOUDFLARE_ACCOUNT_ID = accountId;

  return childEnv;
}

function runWrangler(args, childEnv, inputValue) {
  const isWin = process.platform === 'win32';
  const cmd = isWin ? 'npx.cmd' : 'npx';
  const opts = {
    cwd: ROOT_DIR,
    env: childEnv,
    shell: isWin
  };

  if (typeof inputValue === 'string') {
    opts.input = inputValue.endsWith('\n') ? inputValue : `${inputValue}\n`;
    opts.stdio = ['pipe', 'inherit', 'inherit'];
  } else {
    opts.stdio = 'inherit';
  }

  const res = spawnSync(cmd, ['wrangler', ...args], opts);
  if (res.error) {
    console.error(`Failed to execute wrangler: ${res.error.message}`);
    process.exit(1);
  }
  process.exit(typeof res.status === 'number' ? res.status : 1);
}

function main() {
  const [subcmd, ...rest] = process.argv.slice(2);

  if (subcmd !== 'deploy' && subcmd !== 'secret') {
    console.error('Usage:');
    console.error('  node scripts/safe-deploy.mjs deploy [wrangler args...]');
    console.error('  node scripts/safe-deploy.mjs secret <SECRET_NAME> [VALUE]');
    process.exit(1);
  }

  const childEnv = loadIsolatedEnv();

  if (subcmd === 'deploy') {
    runWrangler(['deploy', '--config', WRANGLER_CONFIG, ...rest], childEnv);
    return;
  }

  const [secretName, secretValue] = rest;
  if (!secretName || !/^[A-Za-z0-9_]+$/.test(secretName)) {
    console.error('Usage: node scripts/safe-deploy.mjs secret <SECRET_NAME> [VALUE]');
    process.exit(1);
  }

  runWrangler(['secret', 'put', secretName, '--config', WRANGLER_CONFIG], childEnv, secretValue);
}

main();
