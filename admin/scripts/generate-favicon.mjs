// Gera favicon.png, apple-touch-icon.png e favicon.ico a partir do mesmo desenho do favicon.svg.
// Uso: node scripts/generate-favicon.mjs  (rodar de dentro de admin/)
import zlib from 'node:zlib';
import { writeFileSync } from 'node:fs';

const BG = [0x06, 0x4e, 0x3b]; // emerald-900
const GOLD = [0xfb, 0xbf, 0x24]; // amber-400
const SPOT = [0xb4, 0x53, 0x09]; // amber-700

// --- geometria (espaço 64x64, igual ao SVG) ---
const EARS = [
  [[16, 27], [20, 9], [33, 21]],
  [[48, 27], [44, 9], [31, 21]],
];
const EAR_JOIN = 2.5; // stroke 5 / 2
const HEAD = { cx: 32, cy: 38, rx: 20, ry: 18 };
const SPOTS = [
  { cx: 32, cy: 27, rx: 1.8, ry: 1.8 },
  { cx: 23, cy: 30, rx: 1.4, ry: 1.4 },
  { cx: 41, cy: 30, rx: 1.4, ry: 1.4 },
  { cx: 18, cy: 44, rx: 1.5, ry: 1.5 },
  { cx: 46, cy: 44, rx: 1.5, ry: 1.5 },
];
const DARK = [
  { cx: 24, cy: 39, rx: 2.6, ry: 2.6 }, // olho
  { cx: 40, cy: 39, rx: 2.6, ry: 2.6 }, // olho
  { cx: 32, cy: 48, rx: 2.4, ry: 1.8 }, // nariz
];

const inEllipse = (x, y, e) => ((x - e.cx) / e.rx) ** 2 + ((y - e.cy) / e.ry) ** 2 <= 1;

const inTri = (x, y, [a, b, c]) => {
  const d = (p1, p2) => (p2[0] - p1[0]) * (y - p1[1]) - (x - p1[0]) * (p2[1] - p1[1]);
  const s1 = d(a, b), s2 = d(b, c), s3 = d(c, a);
  const neg = (s1 < 0) || (s2 < 0) || (s3 < 0);
  const pos = (s1 > 0) || (s2 > 0) || (s3 > 0);
  return !(neg && pos);
};

const distSeg = (x, y, [ax, ay], [bx, by]) => {
  const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
  return Math.hypot(x - (ax + t * (bx - ax)), y - (ay + t * (by - ay)));
};

const inEar = (x, y, tri) =>
  inTri(x, y, tri) ||
  [0, 1, 2].some((i) => distSeg(x, y, tri[i], tri[(i + 1) % 3]) <= EAR_JOIN);

function sample(x, y, bgRadius) {
  // cantos arredondados do fundo
  const r = bgRadius;
  if (r > 0 && (x < r || x > 64 - r) && (y < r || y > 64 - r)) {
    const cx = x < 32 ? r : 64 - r, cy = y < 32 ? r : 64 - r;
    if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) return null;
  }
  if (DARK.some((e) => inEllipse(x, y, e))) return inEarOrHead(x, y) ? BG : null;
  if (SPOTS.some((e) => inEllipse(x, y, e))) return inEarOrHead(x, y) ? SPOT : null;
  if (inEarOrHead(x, y)) return GOLD;
  return BG;
}
const inEarOrHead = (x, y) => inEllipse(x, y, HEAD) || EARS.some((t) => inEar(x, y, t));

function render(size, bgRadius) {
  const SS = 4;
  const out = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const dx = (px + (sx + 0.5) / SS) * (64 / size);
          const dy = (py + (sy + 0.5) / SS) * (64 / size);
          const c = sample(dx, dy, bgRadius);
          if (c) { r += c[0]; g += c[1]; b += c[2]; a += 255; }
        }
      }
      const n = SS * SS;
      const i = (py * size + px) * 4;
      out[i] = Math.round(r / n);
      out[i + 1] = Math.round(g / n);
      out[i + 2] = Math.round(b / n);
      out[i + 3] = Math.round(a / n);
    }
  }
  return out;
}

// --- PNG encoder mínimo ---
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => ~buf.reduce((c, b) => crcTable[(c ^ b) & 0xff] ^ (c >>> 8), -1) >>> 0;

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function toPng(size, rgba) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.writeUInt8(8, 8); // bit depth
  ihdr.writeUInt8(6, 9); // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function toIco(pngBuf, size) {
  const head = Buffer.alloc(6 + 16);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4);
  head.writeUInt8(size >= 256 ? 0 : size, 6); head.writeUInt8(size >= 256 ? 0 : size, 7);
  head.writeUInt8(0, 8); head.writeUInt8(0, 9);
  head.writeUInt16LE(1, 10); head.writeUInt16LE(32, 12);
  head.writeUInt32LE(pngBuf.length, 14); head.writeUInt32LE(22, 18);
  return Buffer.concat([head, pngBuf]);
}

const png32 = toPng(32, render(32, 7)); // 14 * 32/64
writeFileSync('public/favicon.png', png32);
writeFileSync('public/favicon.ico', toIco(png32, 32));
writeFileSync('public/apple-touch-icon.png', toPng(180, render(180, 0))); // iOS já arredonda
console.log('favicon.png, favicon.ico, apple-touch-icon.png gerados em public/');
