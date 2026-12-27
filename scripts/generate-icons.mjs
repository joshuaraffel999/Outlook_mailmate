import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { resolve } from 'node:path';

// Pure-Node PNG encoder generating a clean rounded-square envelope icon in MailMate brand blue.
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const radius = size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;

      // Rounded rect mask
      const dx = Math.max(radius - x - 0.5, 0, x + 0.5 - (size - radius));
      const dy = Math.max(radius - y - 0.5, 0, y + 0.5 - (size - radius));
      const dist = Math.hypot(dx, dy);
      if (dist > radius) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
        continue;
      }

      // Brand blue gradient (#1d4ed8 -> #0ea5e9)
      let r = Math.round(29 + (14 - 29) * ny);
      let g = Math.round(78 + (165 - 78) * ny);
      let b = Math.round(216 + (233 - 216) * ny);
      const a = 255;

      // White envelope outline + flap
      const inBox = nx >= 0.18 && nx <= 0.82 && ny >= 0.27 && ny <= 0.73;
      const border = Math.max(0.06, 1.5 / size);
      const onBoxEdge =
        inBox &&
        (nx <= 0.18 + border ||
          nx >= 0.82 - border ||
          ny <= 0.27 + border ||
          ny >= 0.73 - border);

      // V-flap line from (0.18, 0.29) -> (0.50, 0.53) -> (0.82, 0.29)
      const flapY = 0.29 + (0.53 - 0.29) * (1 - Math.abs(nx - 0.5) / 0.32);
      const onFlap = inBox && ny <= 0.56 && Math.abs(ny - flapY) <= border * 0.72;

      if (onBoxEdge || onFlap) {
        r = 255;
        g = 255;
        b = 255;
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function ensureIcons(outDir) {
  mkdirSync(outDir, { recursive: true });
  for (const size of [16, 32, 48, 128]) {
    writeFileSync(resolve(outDir, `icon${size}.png`), createIconPng(size));
  }
}

if (process.argv[1] && process.argv[1].endsWith('generate-icons.mjs')) {
  ensureIcons(resolve(process.cwd(), 'public/icons'));
  console.log('Generated PNG icons in public/icons');
}
