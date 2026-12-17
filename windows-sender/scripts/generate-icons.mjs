import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, "../build");

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function encodePng(size, rgba) {
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function inRoundedRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = x < x0 + r ? x0 + r : x > x1 - r ? x1 - r : x;
  const cy = y < y0 + r ? y0 + r : y > y1 - r ? y1 - r : y;
  return (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r;
}

function inTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = size >= 512 ? 2 : 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rSum = 0, gSum = 0, bSum = 0, aSum = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;
          if (!inRoundedRect(u, v, 0.04, 0.04, 0.96, 0.96, 0.24)) continue;
          let r = 26, g = 30, b = 55;
          if (!inRoundedRect(u, v, 0.075, 0.075, 0.925, 0.925, 0.21)) {
            r = 63; g = 71; b = 132;
          } else if (inRoundedRect(u, v, 0.14, 0.14, 0.86, 0.86, 0.18)) {
            const t = Math.min(1, Math.max(0, (u + v) * 0.5));
            r = Math.round(122 * (1 - t) + 89 * t);
            g = Math.round(135 * (1 - t) + 102 * t);
            b = Math.round(255 * (1 - t) + 229 * t);
            if (inTriangle(u, v, 0.40, 0.30, 0.40, 0.70, 0.70, 0.50)) {
              r = 255; g = 255; b = 255;
            }
          }
          rSum += r; gSum += g; bSum += b; aSum += 255;
        }
      }
      const n = ss * ss;
      const idx = (y * size + x) * 4;
      if (aSum > 0) {
        const samples = aSum / 255;
        rgba[idx] = Math.round(rSum / samples);
        rgba[idx + 1] = Math.round(gSum / samples);
        rgba[idx + 2] = Math.round(bSum / samples);
        rgba[idx + 3] = Math.round(aSum / n);
      }
    }
  }
  return encodePng(size, rgba);
}

fs.mkdirSync(outDir, { recursive: true });
const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = sizes.map((size) => ({ size, data: renderIcon(size) }));
fs.writeFileSync(path.join(outDir, "icon.png"), renderIcon(512));

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(pngs.length, 4);
const entries = [];
let offset = 6 + pngs.length * 16;
for (const item of pngs) {
  const entry = Buffer.alloc(16);
  entry[0] = item.size >= 256 ? 0 : item.size;
  entry[1] = item.size >= 256 ? 0 : item.size;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(item.data.length, 8);
  entry.writeUInt32LE(offset, 12);
  offset += item.data.length;
  entries.push(entry);
}
fs.writeFileSync(path.join(outDir, "icon.ico"), Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]));
