import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const buildDir = path.join(projectRoot, 'build');

/**
 * Monochrome VS Command Center app icon SVG (512x512).
 * High-contrast black/white geometric mark readable from 16px taskbar to 512px installer.
 */
const ICON_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect x="20" y="20" width="472" height="472" rx="104" fill="#09090b"/>
  <rect x="34" y="34" width="444" height="444" rx="90" fill="none" stroke="#ffffff" stroke-opacity="0.18" stroke-width="10"/>
  <!-- Geometric VS monogram -->
  <path d="M118 156 L170 156 L218 308 L266 156 L316 156 L242 360 L192 360 Z" fill="#ffffff"/>
  <path d="M394 202 C394 172 368 152 332 152 C298 152 276 172 276 198 C276 226 298 240 330 248 L352 254 C368 258 376 266 376 278 C376 294 362 304 340 304 C318 304 304 294 300 278 L262 288 C270 326 298 346 342 346 C386 346 414 322 414 282 C414 252 396 232 362 222 L338 216 C322 212 314 206 314 196 C314 186 322 180 336 180 C350 180 358 188 360 200 Z" fill="#e4e4e7"/>
  <!-- Minimal studio command bar accent -->
  <rect x="118" y="384" width="276" height="14" rx="7" fill="#ffffff" fill-opacity="0.9"/>
</svg>
`.trim();

/**
 * Encodes a raw RGBA pixel buffer into a Windows 32-bit DIB BMP frame (BITMAPINFOHEADER + BGRA bottom-up + AND mask)
 * for maximum compatibility with Windows Explorer, rcedit, and NSIS (makensis).
 */
function encodeBmpIcoFrame(rgbaBuffer, width, height) {
  const headerSize = 40;
  const xorSize = width * height * 4;
  const andRowBytes = Math.ceil(width / 32) * 4;
  const andSize = andRowBytes * height;
  const buf = Buffer.alloc(headerSize + xorSize + andSize);

  // BITMAPINFOHEADER
  buf.writeUInt32LE(headerSize, 0); // biSize
  buf.writeInt32LE(width, 4); // biWidth
  buf.writeInt32LE(height * 2, 8); // biHeight (doubled for XOR + AND masks in ICO)
  buf.writeUInt16LE(1, 12); // biPlanes
  buf.writeUInt16LE(32, 14); // biBitCount
  buf.writeUInt32LE(0, 16); // biCompression (BI_RGB)
  buf.writeUInt32LE(xorSize + andSize, 20); // biSizeImage
  buf.writeInt32LE(0, 24);
  buf.writeInt32LE(0, 28);
  buf.writeUInt32LE(0, 32);
  buf.writeUInt32LE(0, 36);

  // Pixel data: bottom-up BGRA
  let offset = headerSize;
  for (let y = height - 1; y >= 0; y--) {
    for (let x = 0; x < width; x++) {
      const srcIdx = (y * width + x) * 4;
      buf[offset++] = rgbaBuffer[srcIdx + 2]; // B
      buf[offset++] = rgbaBuffer[srcIdx + 1]; // G
      buf[offset++] = rgbaBuffer[srcIdx + 0]; // R
      buf[offset++] = rgbaBuffer[srcIdx + 3]; // A
    }
  }

  // AND mask (1 bit per pixel, bottom-up, 1 = transparent)
  const andBase = headerSize + xorSize;
  for (let y = height - 1; y >= 0; y--) {
    const rowOff = andBase + (height - 1 - y) * andRowBytes;
    for (let x = 0; x < width; x++) {
      const alpha = rgbaBuffer[(y * width + x) * 4 + 3];
      if (alpha < 128) {
        buf[rowOff + (x >> 3)] |= 1 << (7 - (x & 7));
      }
    }
  }

  return buf;
}

/**
 * Packs multiple image frames into a valid Windows .ico container.
 */
function buildIcoBuffer(frames) {
  const count = frames.length;
  const dirSize = 6 + count * 16;
  const totalPayload = frames.reduce((sum, f) => sum + f.data.length, 0);
  const out = Buffer.alloc(dirSize + totalPayload);

  // ICONDIR
  out.writeUInt16LE(0, 0); // reserved
  out.writeUInt16LE(1, 2); // type = 1 (ICO)
  out.writeUInt16LE(count, 4);

  let dataOffset = dirSize;
  for (let i = 0; i < count; i++) {
    const {size, data} = frames[i];
    const entryOffset = 6 + i * 16;
    out[entryOffset + 0] = size >= 256 ? 0 : size; // width (0 = 256)
    out[entryOffset + 1] = size >= 256 ? 0 : size; // height (0 = 256)
    out[entryOffset + 2] = 0; // color palette
    out[entryOffset + 3] = 0; // reserved
    out.writeUInt16LE(1, entryOffset + 4); // planes
    out.writeUInt16LE(32, entryOffset + 6); // bpp
    out.writeUInt32LE(data.length, entryOffset + 8); // bytes in res
    out.writeUInt32LE(dataOffset, entryOffset + 12); // image offset

    data.copy(out, dataOffset);
    dataOffset += data.length;
  }

  return out;
}

export async function ensureIcons({force = false} = {}) {
  await fsp.mkdir(buildDir, {recursive: true});

  const pngPath = path.join(buildDir, 'icon.png');
  const icoPath = path.join(buildDir, 'icon.ico');

  if (!force && fs.existsSync(pngPath) && fs.existsSync(icoPath)) {
    const [pngStat, icoStat] = await Promise.all([fsp.stat(pngPath), fsp.stat(icoPath)]);
    if (pngStat.size > 1024 && icoStat.size > 1024) {
      return {pngPath, icoPath, generated: false};
    }
  }

  const svgBuf = Buffer.from(ICON_SVG, 'utf8');

  // High-res 512x512 PNG for Linux/macOS/BrowserWindow
  await sharp(svgBuf)
    .resize(512, 512)
    .png({compressionLevel: 9})
    .toFile(pngPath);

  // Multi-resolution Windows ICO: BMP DIB for <= 64px (NSIS & legacy compatibility), PNG for 128 & 256px
  const bmpSizes = [16, 24, 32, 48, 64];
  const pngSizes = [128, 256];
  const frames = [];

  for (const size of bmpSizes) {
    const raw = await sharp(svgBuf)
      .resize(size, size)
      .ensureAlpha()
      .raw()
      .toBuffer();
    frames.push({size, data: encodeBmpIcoFrame(raw, size, size)});
  }

  for (const size of pngSizes) {
    const png = await sharp(svgBuf)
      .resize(size, size)
      .png({compressionLevel: 9})
      .toBuffer();
    frames.push({size, data: png});
  }

  const icoBuffer = buildIcoBuffer(frames);
  await fsp.writeFile(icoPath, icoBuffer);

  console.log(`[electron-icons] Generated ${path.relative(projectRoot, pngPath)} and ${path.relative(projectRoot, icoPath)} (${icoBuffer.length} bytes)`);
  return {pngPath, icoPath, generated: true};
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  ensureIcons({force: process.argv.includes('--force')}).catch((err) => {
    console.error('[electron-icons] Failed:', err);
    process.exit(1);
  });
}
