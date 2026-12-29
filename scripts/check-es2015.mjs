#!/usr/bin/env node
// Verifies strict ES2015 / Android 8.1 (Chrome 61 WebView) compatibility for shared + Responder assets.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const JS_FILES = [
  'web/shared/core.js',
  'web/shared/routes-cache.js',
  'web/js/sync.js',
  'web/js/responder.js'
];

const CSS_FILES = [
  'web/css/responder.css'
];

// Strip comments and string/template literals so syntax checks inspect executable JS code only.
function stripJsCommentsAndStrings(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    // Single or double quoted string
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += '""';
      i++;
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function stripCssComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

function findLine(src, index) {
  return src.slice(0, index).split('\n').length;
}

const JS_FORBIDDEN = [
  { name: 'optional chaining (?.)', re: /\?\.(?!\d)/g },
  { name: 'nullish coalescing (??)', re: /\?\?/g },
  { name: 'async keyword', re: /\basync\s+(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)/g },
  { name: 'await keyword', re: /\bawait\b/g },
  { name: 'Object.fromEntries', re: /\bObject\.fromEntries\b/g },
  { name: 'String.prototype.replaceAll', re: /\.replaceAll\s*\(/g }
];

const CSS_FORBIDDEN = [
  { name: 'color-mix()', re: /\bcolor-mix\s*\(/gi },
  { name: ':has() pseudo-class', re: /:has\s*\(/gi },
  { name: 'CSS gap property (unsupported on flex in Chrome 61)', re: /(?:^|[{;\s])(?:row-|column-)?gap\s*:/gim }
];

let failed = false;

for (const rel of JS_FILES) {
  const full = path.resolve(rel);
  if (!fs.existsSync(full)) {
    console.error(`[check-es2015] MISSING file: ${rel}`);
    failed = true;
    continue;
  }
  const src = fs.readFileSync(full, 'utf8');

  // 1. Parse and validate with esbuild targeting ES2015
  try {
    const result = esbuild.transformSync(src, {
      loader: 'js',
      target: 'es2015',
      sourcefile: rel
    });
    if (result.warnings && result.warnings.length > 0) {
      for (const w of result.warnings) {
        console.error(`[check-es2015] esbuild warning in ${rel}: ${w.text}`);
      }
      failed = true;
    }
  } catch (err) {
    console.error(`[check-es2015] esbuild parse error in ${rel}: ${err.message}`);
    failed = true;
    continue;
  }

  // 2. Reject ES2017+/ES2020+ syntax that Chrome 61 (Android 8.1 WebView) cannot run natively
  const codeOnly = stripJsCommentsAndStrings(src);
  for (const rule of JS_FORBIDDEN) {
    rule.re.lastIndex = 0;
    const m = rule.re.exec(codeOnly);
    if (m) {
      const line = findLine(codeOnly, m.index);
      console.error(`[check-es2015] FAIL ${rel}:${line} — forbidden ${rule.name} found`);
      failed = true;
    }
  }
}

for (const rel of CSS_FILES) {
  const full = path.resolve(rel);
  if (!fs.existsSync(full)) {
    console.error(`[check-es2015] MISSING CSS file: ${rel}`);
    failed = true;
    continue;
  }
  const src = fs.readFileSync(full, 'utf8');

  try {
    const result = esbuild.transformSync(src, {
      loader: 'css',
      target: 'chrome61',
      sourcefile: rel
    });
    if (result.warnings && result.warnings.length > 0) {
      for (const w of result.warnings) {
        console.error(`[check-es2015] esbuild CSS warning in ${rel}: ${w.text}`);
      }
      failed = true;
    }
  } catch (err) {
    console.error(`[check-es2015] esbuild CSS parse error in ${rel}: ${err.message}`);
    failed = true;
    continue;
  }

  const cssOnly = stripCssComments(src);
  for (const rule of CSS_FORBIDDEN) {
    rule.re.lastIndex = 0;
    const m = rule.re.exec(cssOnly);
    if (m) {
      const line = findLine(cssOnly, m.index);
      console.error(`[check-es2015] FAIL ${rel}:${line} — forbidden ${rule.name} found`);
      failed = true;
    }
  }
}

if (failed) {
  process.exit(1);
}

console.log(`[check-es2015] OK — ${JS_FILES.length} JS files & ${CSS_FILES.length} CSS file verified Android 8.1 (ES2015 / Chrome 61) safe.`);
