// GDK pixel checks — dependency-free PNG decode + frame analysis shared by
// the web render smoke and the Godot Movie Maker render proof.
// Supports 8-bit non-interlaced RGB (type 2) and RGBA (type 6) PNGs — the
// formats Chromium screenshots and Godot Movie Writer emit.
const zlib = require('node:zlib');

function decodePng(buf) {
  const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== SIG[i]) throw new Error('not a PNG file');
  }
  let off = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let bitDepth = 0;
  let interlace = 0;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) {
    throw new Error(`unsupported PNG variant (depth=${bitDepth} color=${colorType} interlace=${interlace})`);
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8ClampedArray(width * height * 4);
  const prev = new Uint8Array(stride);
  const row = new Uint8Array(stride);
  let p = 0;
  const paeth = (a, b, c) => {
    const pa = Math.abs(b - c);
    const pb = Math.abs(a - c);
    const pc = Math.abs(a + b - 2 * c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[p++];
    for (let x = 0; x < stride; x++) {
      const f = raw[p++];
      const a = x >= channels ? row[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v;
      if (filter === 0) v = f;
      else if (filter === 1) v = f + a;
      else if (filter === 2) v = f + b;
      else if (filter === 3) v = f + ((a + b) >> 1);
      else v = f + paeth(a, b, c);
      row[x] = v & 0xff;
    }
    prev.set(row);
    const o = y * width * 4;
    if (channels === 4) {
      for (let x = 0; x < width; x++) {
        out[o + x * 4] = row[x * 4];
        out[o + x * 4 + 1] = row[x * 4 + 1];
        out[o + x * 4 + 2] = row[x * 4 + 2];
        out[o + x * 4 + 3] = row[x * 4 + 3];
      }
    } else {
      for (let x = 0; x < width; x++) {
        out[o + x * 4] = row[x * 3];
        out[o + x * 4 + 1] = row[x * 3 + 1];
        out[o + x * 4 + 2] = row[x * 3 + 2];
        out[o + x * 4 + 3] = 255;
      }
    }
  }
  return { width, height, pixels: out };
}

// Frame analysis: luminance, uniform-color dominance, 3x3 region stats.
// All thresholds live with the caller; these are pure measurements.
function analyzeFrame(decoded) {
  const { width, height, pixels } = decoded;
  const n = width * height;
  let lumSum = 0;
  const colorCounts = new Map();
  for (let i = 0; i < n; i++) {
    const r = pixels[i * 4];
    const g = pixels[i * 4 + 1];
    const b = pixels[i * 4 + 2];
    lumSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const key = (r << 16) | (g << 8) | b;
    colorCounts.set(key, (colorCounts.get(key) ?? 0) + 1);
  }
  let maxColorCount = 0;
  for (const c of colorCounts.values()) {
    if (c > maxColorCount) maxColorCount = c;
  }
  // 3x3 grid luminance stddev per region
  const regions = [];
  for (let gy = 0; gy < 3; gy++) {
    for (let gx = 0; gx < 3; gx++) {
      const x0 = Math.floor((width * gx) / 3);
      const x1 = Math.floor((width * (gx + 1)) / 3);
      const y0 = Math.floor((height * gy) / 3);
      const y1 = Math.floor((height * (gy + 1)) / 3);
      let s = 0;
      let s2 = 0;
      let cnt = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * width + x) * 4;
          const l = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
          s += l;
          s2 += l * l;
          cnt++;
        }
      }
      const mean = s / cnt;
      regions.push(Math.round(Math.sqrt(Math.max(0, s2 / cnt - mean * mean)) * 100) / 100);
    }
  }
  return {
    width,
    height,
    luminanceMean: Math.round((lumSum / n) * 100) / 100,
    dominantColorRatio: Math.round((maxColorCount / n) * 10000) / 10000,
    distinctColors: colorCounts.size,
    regionStdDev: regions,
  };
}

// Fraction of pixels whose channels differ by more than tol between two frames,
// over the full frame and over the center half (DOM/HUD chrome lives in
// strips around the edges; the game world fills the center — a frozen 3D
// canvas under a live HUD must not pass as motion).
function changedRatio(a, b, tol = 8) {
  if (a.length !== b.length) return { full: 1, center: 1 };
  return changedRatioRegion(a, b, 0, 0, 0, 0, tol); // 0 dims = whole frame
}

function changedRatioRegion(a, b, width, height, tol = 8) {
  if (a.length !== b.length) return { full: 1, center: 1 };
  const n = a.length / 4;
  const w = width || Math.round(Math.sqrt(n));
  const h = height || Math.round(n / w);
  const x0 = Math.round(w / 4);
  const x1 = Math.round((w * 3) / 4);
  const y0 = Math.round(h / 4);
  const y1 = Math.round((h * 3) / 4);
  let fullChanged = 0;
  let centerChanged = 0;
  let centerTotal = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const diff = Math.abs(a[i] - b[i]) > tol || Math.abs(a[i + 1] - b[i + 1]) > tol || Math.abs(a[i + 2] - b[i + 2]) > tol;
      if (diff) fullChanged++;
      if (x >= x0 && x < x1 && y >= y0 && y < y1) {
        centerTotal++;
        if (diff) centerChanged++;
      }
    }
  }
  return {
    full: Math.round((fullChanged / n) * 10000) / 10000,
    center: Math.round((centerChanged / Math.max(1, centerTotal)) * 10000) / 10000,
  };
}

module.exports = { decodePng, analyzeFrame, changedRatio, changedRatioRegion };
