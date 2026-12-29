// Usage: node .github/app-json.mjs [v1.0.0] > web/app.json
// Emits page version, release tag, and file/size/sha256 metadata for both APKs when present in web/.
import fs from 'node:fs';
import { createHash } from 'node:crypto';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const rawTag = (process.argv[2] || '').trim();
const release = rawTag.replace(/^v/, '');

const out = {
  page: pkg.version,
  release: release || pkg.version,
  apks: {}
};

const targets = [
  { key: 'reporter', file: 'ResQLink-Reporter.apk', path: 'web/ResQLink-Reporter.apk' },
  { key: 'responder', file: 'ResQLink-Responder.apk', path: 'web/ResQLink-Responder.apk' }
];

for (const t of targets) {
  if (fs.existsSync(t.path)) {
    const buf = fs.readFileSync(t.path);
    out.apks[t.key] = {
      file: t.file,
      size: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex')
    };
  }
}

console.log(JSON.stringify(out, null, 2));
