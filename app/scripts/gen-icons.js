'use strict';
// 零依赖生成 app/build/icon.{png,ico,icns} (机械键盘极简图标)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// CRC32 for PNG chunks
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tb = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0);
  return Buffer.concat([len, tb, data, crcBuf]);
}

function encodePng(size, rgba) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    const rowOff = y * (1 + size * 4);
    raw[rowOff] = 0; // filter None
    rgba.copy(raw, rowOff + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

// Signed distance to rounded rectangle (normalized coordinates)
function sdRoundRect(px, py, x, y, w, h, r) {
  const cx = x + w / 2, cy = y + h / 2;
  const dx = Math.abs(px - cx) - (w / 2 - r);
  const dy = Math.abs(py - cy) - (h / 2 - r);
  const ox = Math.max(dx, 0), oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - r;
}

function blendPixel(buf, idx, r, g, b, a) {
  if (a <= 0) return;
  const sa = a / 255;
  const da = buf[idx + 3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * sa + buf[idx] * da * (1 - sa)) / outA);
  buf[idx + 1] = Math.round((g * sa + buf[idx + 1] * da * (1 - sa)) / outA);
  buf[idx + 2] = Math.round((b * sa + buf[idx + 2] * da * (1 - sa)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function fillRoundRect(buf, size, rx, ry, rw, rh, rr, color) {
  const pxScale = 1 / size;
  const x0 = Math.max(0, Math.floor((rx - 0.02) * size));
  const x1 = Math.min(size - 1, Math.ceil((rx + rw + 0.02) * size));
  const y0 = Math.max(0, Math.floor((ry - 0.02) * size));
  const y1 = Math.min(size - 1, Math.ceil((ry + rh + 0.02) * size));
  for (let py = y0; py <= y1; py++) {
    const ny = (py + 0.5) / size;
    for (let px = x0; px <= x1; px++) {
      const nx = (px + 0.5) / size;
      const d = sdRoundRect(nx, ny, rx, ry, rw, rh, rr);
      const cov = Math.max(0, Math.min(1, 0.5 - d / (pxScale * 1.2)));
      if (cov > 0) blendPixel(buf, (py * size + px) * 4, color[0], color[1], color[2], Math.round((color[3] ?? 255) * cov));
    }
  }
}

function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  // 1. Dark slate rounded tile background + subtle inner border
  fillRoundRect(buf, size, 0.04, 0.04, 0.92, 0.92, 0.20, [38, 48, 66, 255]);
  fillRoundRect(buf, size, 0.06, 0.06, 0.88, 0.88, 0.18, [18, 22, 31, 255]);

  // 2. Keyboard chassis
  fillRoundRect(buf, size, 0.12, 0.25, 0.76, 0.50, 0.075, [45, 56, 74, 255]);
  fillRoundRect(buf, size, 0.135, 0.265, 0.73, 0.47, 0.065, [28, 34, 46, 255]);

  // 3. Keycaps (3 rows): blue highlight Esc & Enter/Ctrl accent + crisp light keycaps
  const key = (x, y, w, h, col) => fillRoundRect(buf, size, x, y, w, h, 0.022, col);
  const kc = [214, 222, 236, 255];
  const kcBlue = [79, 140, 255, 255];
  const kcCyan = [52, 211, 153, 255];

  // Row 1
  key(0.165, 0.305, 0.085, 0.095, kcBlue);
  for (let i = 0; i < 5; i++) key(0.268 + i * 0.103, 0.305, 0.085, 0.095, kc);
  key(0.783, 0.305, 0.052, 0.095, kc);

  // Row 2
  key(0.165, 0.422, 0.125, 0.095, kc);
  for (let i = 0; i < 4; i++) key(0.308 + i * 0.103, 0.422, 0.085, 0.095, kc);
  key(0.720, 0.422, 0.115, 0.095, kcCyan);

  // Row 3 (bottom row with spacebar)
  key(0.165, 0.539, 0.105, 0.11, kc);
  key(0.288, 0.539, 0.095, 0.11, kcBlue);
  key(0.401, 0.539, 0.220, 0.11, kc);
  key(0.639, 0.539, 0.095, 0.11, kc);
  key(0.752, 0.539, 0.083, 0.11, kc);

  return encodePng(size, buf);
}

function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(entries.length * 16);
  let offset = 6 + dir.length;
  entries.forEach(({ size, png }, i) => {
    const off = i * 16;
    dir[off] = size >= 256 ? 0 : size;
    dir[off + 1] = size >= 256 ? 0 : size;
    dir[off + 2] = 0;
    dir[off + 3] = 0;
    dir.writeUInt16LE(1, off + 4);
    dir.writeUInt16LE(32, off + 6);
    dir.writeUInt32LE(png.length, off + 8);
    dir.writeUInt32LE(offset, off + 12);
    offset += png.length;
  });
  return Buffer.concat([header, dir, ...entries.map(e => e.png)]);
}

function buildIcns(entries) {
  // entries: [{ type: 'ic07'|'ic08'|'ic09', png }]
  const chunks = entries.map(({ type, png }) => {
    const h = Buffer.alloc(8);
    h.write(type, 0, 4, 'ascii');
    h.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([h, png]);
  });
  const total = 8 + chunks.reduce((n, c) => n + c.length, 0);
  const hdr = Buffer.alloc(8);
  hdr.write('icns', 0, 4, 'ascii');
  hdr.writeUInt32BE(total, 4);
  return Buffer.concat([hdr, ...chunks]);
}

const outDir = path.join(__dirname, '..', 'build');
fs.mkdirSync(outDir, { recursive: true });

const png16 = renderIcon(16);
const png32 = renderIcon(32);
const png48 = renderIcon(48);
const png64 = renderIcon(64);
const png128 = renderIcon(128);
const png256 = renderIcon(256);
const png512 = renderIcon(512);

fs.writeFileSync(path.join(outDir, 'icon.png'), png512);
fs.writeFileSync(path.join(outDir, 'icon.ico'), buildIco([
  { size: 16, png: png16 },
  { size: 32, png: png32 },
  { size: 48, png: png48 },
  { size: 64, png: png64 },
  { size: 256, png: png256 }
]));
fs.writeFileSync(path.join(outDir, 'icon.icns'), buildIcns([
  { type: 'ic07', png: png128 },
  { type: 'ic08', png: png256 },
  { type: 'ic09', png: png512 }
]));
console.log('Generated icons in', outDir);
