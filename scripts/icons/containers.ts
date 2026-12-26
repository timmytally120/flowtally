/** Pure writers for the ICO and ICNS icon containers (PNG payloads only; nothing is decoded). */

export interface IconImage {
  size: number;
  png: Buffer;
}

export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256] as const;

/** OSType -> pixel size of the PNG stored under it. */
export const ICNS_ENTRIES: readonly { type: string; size: number }[] = [
  { type: 'icp4', size: 16 },
  { type: 'icp5', size: 32 },
  { type: 'icp6', size: 64 },
  { type: 'ic07', size: 128 },
  { type: 'ic08', size: 256 },
  { type: 'ic09', size: 512 },
  { type: 'ic10', size: 1024 },
  { type: 'ic11', size: 32 },
  { type: 'ic12', size: 64 },
  { type: 'ic13', size: 256 },
  { type: 'ic14', size: 512 },
];

function pick(images: readonly IconImage[], size: number): Buffer {
  const found = images.find((i) => i.size === size);
  if (!found) throw new Error(`missing ${size}px image`);
  return found.png;
}

export function buildIco(images: readonly IconImage[]): Buffer {
  const list = ICO_SIZES.map((size) => ({ size, png: pick(images, size) }));
  const headerLen = 6 + 16 * list.length;
  const header = Buffer.alloc(headerLen);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(list.length, 4);
  let offset = headerLen;
  list.forEach((img, i) => {
    const p = 6 + 16 * i;
    const dim = img.size >= 256 ? 0 : img.size;
    header.writeUInt8(dim, p);
    header.writeUInt8(dim, p + 1);
    header.writeUInt8(0, p + 2); // palette
    header.writeUInt8(0, p + 3);
    header.writeUInt16LE(1, p + 4); // planes
    header.writeUInt16LE(32, p + 6); // bpp
    header.writeUInt32LE(img.png.length, p + 8);
    header.writeUInt32LE(offset, p + 12);
    offset += img.png.length;
  });
  return Buffer.concat([header, ...list.map((i) => i.png)]);
}

export function buildIcns(images: readonly IconImage[]): Buffer {
  const parts: Buffer[] = [];
  for (const { type, size } of ICNS_ENTRIES) {
    const png = pick(images, size);
    const head = Buffer.alloc(8);
    head.write(type, 0, 'ascii');
    head.writeUInt32BE(8 + png.length, 4);
    parts.push(head, png);
  }
  const body = Buffer.concat(parts);
  const top = Buffer.alloc(8);
  top.write('icns', 0, 'ascii');
  top.writeUInt32BE(8 + body.length, 4);
  return Buffer.concat([top, body]);
}
