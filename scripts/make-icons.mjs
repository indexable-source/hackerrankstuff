// Pure Node zero-dependency PNG generator for ResQLink Reporter (crimson) & Responder (cobalt) launcher icons.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crcBuf]);
}

function makePng(size, painter) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = painter(x, y, size);
      const off = y * stride + 1 + x * 4;
      raw[off] = r; raw[off + 1] = g; raw[off + 2] = b; raw[off + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

function insideRoundedRect(x, y, s, r) {
  const dx = Math.max(r - x, 0, x - (s - 1 - r));
  const dy = Math.max(r - y, 0, y - (s - 1 - r));
  return dx * dx + dy * dy <= r * r;
}

function paintReporter(x, y, s) {
  if (!insideRoundedRect(x, y, s, s * 0.22)) return [0, 0, 0, 0];
  const cx = s / 2, cy = s / 2;
  const d = Math.hypot(x - cx, y - cy);
  // Subtle concentric signal ring
  if (Math.abs(d - s * 0.37) < s * 0.025) return [254, 215, 215, 255];
  // Bold white medical cross
  const armW = s * 0.11, armL = s * 0.27;
  if ((Math.abs(x - cx) <= armW && Math.abs(y - cy) <= armL) ||
      (Math.abs(y - cy) <= armW && Math.abs(x - cx) <= armL)) {
    return [255, 255, 255, 255];
  }
  return [200, 30, 30, 255]; // Signal Crimson #c81e1e
}

function paintResponder(x, y, s) {
  if (!insideRoundedRect(x, y, s, s * 0.22)) return [0, 0, 0, 0];
  const cx = s / 2, cy = s / 2;
  const nx = (x - cx) / (s * 0.5);
  const ny = (y - cy) / (s * 0.5);
  // Bold white navigation chevron + emerald dot at bottom
  const inChevron = Math.abs(nx) < 0.42 && ny > -0.45 && ny < 0.30 &&
    (ny > Math.abs(nx) * 1.15 - 0.48) && (ny < Math.abs(nx) * 1.15 - 0.14);
  if (inChevron) return [255, 255, 255, 255];
  if (Math.hypot(nx, ny - 0.46) < 0.13) return [45, 212, 191, 255];
  return [29, 78, 216, 255]; // Dispatch Cobalt #1d4ed8
}

const rootDir = path.resolve(__dirname, '..');
const outDirs = [
  path.join(rootDir, 'web', 'icons'),
  path.join(rootDir, 'android', 'reporter', 'res', 'drawable-xxxhdpi'),
  path.join(rootDir, 'android', 'responder', 'res', 'drawable-xxxhdpi')
];
for (const d of outDirs) fs.mkdirSync(d, { recursive: true });

const repPng = makePng(192, paintReporter);
const resPng = makePng(192, paintResponder);

fs.writeFileSync(path.join(rootDir, 'web', 'icons', 'icon-reporter-192.png'), repPng);
fs.writeFileSync(path.join(rootDir, 'web', 'icons', 'icon-responder-192.png'), resPng);
fs.writeFileSync(path.join(rootDir, 'android', 'reporter', 'res', 'drawable-xxxhdpi', 'icon.png'), repPng);
fs.writeFileSync(path.join(rootDir, 'android', 'responder', 'res', 'drawable-xxxhdpi', 'icon.png'), resPng);
console.log('Generated Reporter & Responder 192x192 PNG icons.');
