// @ts-check
// Readers for the game's packed data files. Nothing is bundled with
// OpenFTL: these read the archives from the player's own copy of the game.
//
// Two formats exist:
//  * "PKG" (version 1.6 and later): a single ftl.dat. Big endian header
//    "PKG\n", u16 header size, u16 entry size, u32 entry count,
//    u32 name table size; then 20 byte entries (hash, name offset + flags,
//    data offset, stored size, unpacked size); then a table of
//    NUL terminated paths. Flag bit 24 marks a deflated entry.
//  * Legacy (before 1.6): data.dat and resource.dat. Little endian
//    u32 slot count, u32 offsets per slot (0 = empty), and at each offset
//    u32 data length, u32 name length, name, data.
//
// Entries are read lazily with Blob.slice so a large archive never has to
// sit in memory all at once.

/**
 * @typedef {{blob: Blob, offset: number, size: number, deflated: boolean, unpacked: number, path: string}} Entry
 */

export class Archive {
  constructor() {
    /** @type {Map<string, Entry>} lower case path -> entry */
    this.entries = new Map();
  }

  /** @param {string} path */
  has(path) {
    return this.entries.has(path.toLowerCase());
  }

  /** All paths, original case. */
  paths() {
    return [...this.entries.values()].map((e) => e.path);
  }

  /** @param {string} path @returns {Promise<Uint8Array>} */
  async read(path) {
    const e = this.entries.get(path.toLowerCase());
    if (!e) throw new Error(`Not in archive: ${path}`);
    const buf = new Uint8Array(await e.blob.slice(e.offset, e.offset + e.size).arrayBuffer());
    return e.deflated ? inflate(buf) : buf;
  }

  /** @param {string} path */
  async readText(path) {
    return new TextDecoder('utf-8').decode(await this.read(path));
  }

  /**
   * Add every entry from one archive file. Later files win on conflicts.
   * @param {Blob} blob
   */
  async add(blob) {
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x47 && head[3] === 0x0a) {
      await this.#addPkg(blob);
    } else {
      await this.#addLegacy(blob);
    }
  }

  /** @param {Blob} blob */
  async #addPkg(blob) {
    const head = new DataView(await blob.slice(0, 16).arrayBuffer());
    const headerSize = head.getUint16(4);
    const entrySize = head.getUint16(6);
    const count = head.getUint32(8);
    const namesSize = head.getUint32(12);
    if (headerSize < 16 || entrySize < 20) throw new Error('Unrecognized PKG header');
    const indexEnd = headerSize + count * entrySize;
    if (indexEnd + namesSize > blob.size) throw new Error('PKG index runs past end of file');
    const index = new DataView(await blob.slice(0, indexEnd + namesSize).arrayBuffer());
    const names = new Uint8Array(index.buffer, indexEnd, namesSize);
    const dec = new TextDecoder('utf-8');
    for (let k = 0; k < count; k++) {
      const p = headerSize + k * entrySize;
      const nameFlags = index.getUint32(p + 4);
      const offset = index.getUint32(p + 8);
      const stored = index.getUint32(p + 12);
      const unpacked = index.getUint32(p + 16);
      const nameOfs = nameFlags & 0x00ffffff;
      const deflated = ((nameFlags >>> 24) & 1) === 1;
      let end = nameOfs;
      while (end < names.length && names[end] !== 0) end++;
      const path = dec.decode(names.subarray(nameOfs, end)).replace(/\\/g, '/');
      if (!path) continue;
      const size = deflated ? stored : unpacked || stored;
      this.entries.set(path.toLowerCase(), { blob, offset, size, deflated, unpacked, path });
    }
  }

  /** @param {Blob} blob */
  async #addLegacy(blob) {
    const first = new DataView(await blob.slice(0, 4).arrayBuffer());
    const slots = first.getUint32(0, true);
    if (slots === 0 || 4 + slots * 4 > blob.size) throw new Error('Not a recognized data file');
    // Small archives: read whole. Large ones: read each entry header on its own.
    const whole = blob.size <= 64 * 1024 * 1024 ? new DataView(await blob.arrayBuffer()) : null;
    const table = whole ?? new DataView(await blob.slice(4, 4 + slots * 4).arrayBuffer());
    const tableBase = whole ? 4 : 0;
    const dec = new TextDecoder('utf-8');
    /** @type {number[]} */
    const offsets = [];
    for (let k = 0; k < slots; k++) {
      const o = table.getUint32(tableBase + k * 4, true);
      if (o) offsets.push(o);
    }
    /** @param {number} o @param {DataView} dv @param {number} base */
    const addAt = (o, dv, base) => {
      const len = dv.getUint32(base, true);
      const nameLen = dv.getUint32(base + 4, true);
      const name = dec.decode(new Uint8Array(dv.buffer, dv.byteOffset + base + 8, nameLen));
      const path = name.replace(/\\/g, '/');
      this.entries.set(path.toLowerCase(), {
        blob, offset: o + 8 + nameLen, size: len, deflated: false, unpacked: len, path,
      });
    };
    if (whole) {
      for (const o of offsets) addAt(o, whole, o);
      return;
    }
    const BATCH = 128;
    for (let b = 0; b < offsets.length; b += BATCH) {
      await Promise.all(offsets.slice(b, b + BATCH).map(async (o) => {
        let dv = new DataView(await blob.slice(o, o + 264).arrayBuffer());
        const nameLen = dv.getUint32(4, true);
        if (8 + nameLen > dv.byteLength) dv = new DataView(await blob.slice(o, o + 8 + nameLen).arrayBuffer());
        addAt(o, dv, 0);
      }));
    }
  }
}

/** @param {Uint8Array} data */
async function inflate(data) {
  for (const fmt of /** @type {const} */ (['deflate', 'deflate-raw'])) {
    try {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream(fmt));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      // try the next wrapper
    }
  }
  throw new Error('Could not decompress archive entry');
}

/** @param {Blob[]} blobs */
export async function openArchives(blobs) {
  const a = new Archive();
  // Legacy installs ship two files; load the bigger (resources) one first so
  // the smaller data file wins if both contain the same path.
  const sorted = [...blobs].sort((x, y) => y.size - x.size);
  for (const b of sorted) await a.add(b);
  return a;
}
