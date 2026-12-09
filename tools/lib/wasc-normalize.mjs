// A packed cart (.wasc, a zip) without the build machine in it: every entry's time set to one fixed
// moment and its file attributes to one fixed mode, in place (the sizes do not change). wasmcart-pack
// (yazl) stamps each entry with its file's modification time in the local time zone and its mode
// (0644, 0755, Windows' 0666), so the same game built on two machines, or twice, gave two different
// carts. tools/cart-version.mjs runs it on every cart it writes.
import { closeSync, fstatSync, openSync, readSync, writeSync } from 'node:fs';

/** 1980-01-02 00:00 as a DOS date and time (the zip format's earliest day; tools/cwexport's FIXED_TIME) */
const DOS_DATE = (0 << 9) | (1 << 5) | 2, DOS_TIME = 0;
const ATTRS = (0o100644 << 16) >>> 0; // a regular file, rw-r--r--, as "version made by" Unix (yazl's)

/** normalize <file> in place: true, or why not (a zip64 archive, no end record) */
export function normalizeWasc(file) {
  const fd = openSync(file, 'r+');
  try {
    const size = fstatSync(fd).size;
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    readSync(fd, tail, 0, tailLen, size - tailLen);
    let e = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; }
    if (e < 0) return 'no end of central directory record';
    const count = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) return 'a zip64 archive';
    const cd = Buffer.alloc(cdSize);
    readSync(fd, cd, 0, cdSize, cdOff);
    const local = Buffer.alloc(30);
    for (let p = 0, n = 0; n < count; n++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) return `central directory entry ${n}: bad signature`;
      cd.writeUInt16LE(DOS_TIME, p + 12);
      cd.writeUInt16LE(DOS_DATE, p + 14);
      cd.writeUInt32LE(ATTRS, p + 38);
      const lho = cd.readUInt32LE(p + 42);
      if (lho === 0xffffffff) return 'a zip64 entry';
      readSync(fd, local, 0, 30, lho);
      if (local.readUInt32LE(0) !== 0x04034b50) return `local header ${n}: bad signature`;
      local.writeUInt16LE(DOS_TIME, 10);
      local.writeUInt16LE(DOS_DATE, 12);
      writeSync(fd, local, 10, 4, lho + 10);
      p += 46 + cd.readUInt16LE(p + 28) + cd.readUInt16LE(p + 30) + cd.readUInt16LE(p + 32);
    }
    writeSync(fd, cd, 0, cdSize, cdOff);
    return true;
  } finally {
    closeSync(fd);
  }
}
