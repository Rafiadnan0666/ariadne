const sharp = require('sharp');
const fs = require('fs');

const svg = fs.readFileSync('logo/ariadne-solved-dark.svg');

const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngBuffers = [];

(async () => {
  for (const size of sizes) {
    const png = await sharp(svg)
      .resize(size, size)
      .png()
      .toBuffer();
    pngBuffers.push(png);
    await sharp(png).toFile(`build/icon-${size}.png`);
  }
  // Also create main icon.png at 256x256
  await sharp(svg).resize(256, 256).png().toFile('build/icon.png');
  console.log('PNGs generated');

  // Create ICO from PNG buffers
  const icoHeader = Buffer.alloc(6);
  icoHeader.writeUInt16LE(0, 0); // reserved
  icoHeader.writeUInt16LE(1, 2); // type 1 = ICO
  icoHeader.writeUInt16LE(sizes.length, 4); // count

  const icoDirEntries = Buffer.alloc(sizes.length * 16);
  let offset = 6 + sizes.length * 16;

  for (let i = 0; i < sizes.length; i++) {
    const buf = pngBuffers[i];
    const size = sizes[i];
    const entry = icoDirEntries.slice(i * 16, (i + 1) * 16);
    entry.writeUInt8(size === 256 ? 0 : size, 0); // width (0 = 256)
    entry.writeUInt8(size === 256 ? 0 : size, 1); // height (0 = 256)
    entry.writeUInt8(0, 2); // color count
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bit count
    entry.writeUInt32LE(buf.length, 8); // size
    entry.writeUInt32LE(offset, 12); // offset
    offset += buf.length;
  }

  const ico = Buffer.concat([icoHeader, icoDirEntries, ...pngBuffers]);
  fs.writeFileSync('build/icon.ico', ico);
  console.log('ICO created');
})();