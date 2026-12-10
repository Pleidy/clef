/** Original geometric PNG, generated without an image service or extra dependency. */
import { deflateSync } from 'node:zlib';
export function geometryPng(width = 320, height = 200) {
  const crc = bytes => { let n = 0xffffffff; for (const b of bytes) { n ^= b; for (let j = 0; j < 8; j++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0); } return (n ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out; };
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const circle = (x - width * .32) ** 2 + (y - height * .48) ** 2 < (height * .27) ** 2;
    const square = x > width * .55 && x < width * .82 && y > height * .28 && y < height * .72;
    const rgb = circle ? [54, 127, 151] : square ? [222, 141, 93] : [241, 238, 229];
    for (let i = 0; i < 3; i++) rows[y * (width * 3 + 1) + 1 + x * 3 + i] = rgb[i];
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
