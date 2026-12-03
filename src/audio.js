// @ts-check
// Sound effects from the player's own data. The game names sounds in its
// blueprints (for example a weapon's launch sounds) and maps names to audio
// files in its data. That mapping is read loosely: any element in the sound
// data files whose text is an audio file path counts, and as a fallback a
// name is matched to an audio file with the same base name. Formats the
// browser cannot decode are skipped silently.

import { parseXml } from './xml.js';

/** @typedef {import('./data.js').GameData} GameData */

export class Sounds {
  /** @param {GameData} data */
  constructor(data) {
    this.data = data;
    /** @type {Map<string, string>} sound name (lower case) -> archive path */
    this.paths = new Map();
    /** @type {Map<string, Promise<AudioBuffer | null>>} */
    this.buffers = new Map();
    /** @type {AudioContext | null} */
    this.ctx = null;
    this.muted = false;
    this.volume = 0.6;
  }

  /** @param {GameData} data */
  static async load(data) {
    const s = new Sounds(data);
    const audio = data.archive.paths().filter((p) => /\.(ogg|wav|mp3)$/i.test(p));
    const byBase = new Map(audio.map((p) => [p.split('/').pop()?.replace(/\.[^.]+$/, '').toLowerCase() ?? '', p]));
    for (const p of data.archive.paths().filter((x) => /^data\/[^/]*sound[^/]*\.xml$/i.test(x))) {
      try {
        const root = parseXml(await data.archive.readText(p));
        const walk = (/** @type {import('./xml.js').XNode} */ n) => {
          const t = n.text.trim();
          if (/\.(ogg|wav|mp3)$/i.test(t)) {
            const file = t.replace(/\\/g, '/');
            const found = [`audio/waves/${file}`, `audio/${file}`, file].find((c) => data.archive.has(c))
              ?? byBase.get(file.split('/').pop()?.replace(/\.[^.]+$/, '').toLowerCase() ?? '');
            if (found) s.paths.set(n.tag.toLowerCase(), found);
          }
          n.children.forEach(walk);
        };
        walk(root);
      } catch {
        // unreadable sound list: fall back to base names
      }
    }
    for (const [base, p] of byBase) if (!s.paths.has(base)) s.paths.set(base, p);
    return s;
  }

  /** Must be called from a tap or click before sound can play on phones. */
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    try {
      const AC = window.AudioContext ?? /** @type {any} */ (window).webkitAudioContext;
      this.ctx = new AC();
    } catch {
      this.ctx = null;
    }
  }

  /** @param {string} name */
  #buffer(name) {
    const key = name.toLowerCase();
    let b = this.buffers.get(key);
    if (!b) {
      b = (async () => {
        const path = this.paths.get(key);
        if (!path || !this.ctx) return null;
        try {
          const bytes = await this.data.archive.read(path);
          const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
          return await this.ctx.decodeAudioData(/** @type {ArrayBuffer} */ (copy));
        } catch {
          return null;
        }
      })();
      this.buffers.set(key, b);
    }
    return b;
  }

  /** Play one of several named sounds. @param {string[]} names @param {number} [gain] */
  play(names, gain = 1) {
    if (this.muted || !this.ctx || !names.length) return;
    const name = names[Math.floor(Math.random() * names.length)];
    const ctx = this.ctx;
    this.#buffer(name).then((buf) => {
      if (!buf || this.muted) return;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = this.volume * gain;
      src.connect(g).connect(ctx.destination);
      src.start();
    }).catch(() => {});
  }
}
