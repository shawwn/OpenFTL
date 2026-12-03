// @ts-check
// Builds a game database from the player's own data archive.
// Everything (ships, weapons, layouts, art, text) comes from the archive.

import { parseXml, findAll, child, kids, childText, childNum, num } from './xml.js';

/** @typedef {import('./xml.js').XNode} XNode */
/** @typedef {import('./archive.js').Archive} Archive */

/**
 * @typedef {{
 *   name: string, type: string, title: string, short: string,
 *   damage: number, shots: number, sp: number, missiles: number, ion: number,
 *   sysDamage: number, persDamage: number, cooldown: number, power: number,
 *   fireChance: number, breachChance: number,
 *   image: string, weaponArt: string, length: number, cost: number, rarity: number,
 *   sounds: {launch: string[], hitShip: string[], hitShield: string[], miss: string[]},
 *   radius: number, chargeLevels: number, boost: {type: string, amount: number, count: number} | null,
 * }} WeaponBP
 *
 * @typedef {{name: string, maxPower: number, upgradeCost: number[]}} SystemBP
 * @typedef {{name: string, title: string, desc: string, cost: number, rarity: number, stackable: boolean, value: number}} AugBP
 *
 * @typedef {{name: string, type: string, title: string, short: string, power: number, cooldown: number,
 *   speed: number, droneImage: string, weapon: string, cost: number, rarity: number}} DroneBP
 *
 * @typedef {{level: number, max: number, room: number, start: boolean, img: string}} SystemBP
 *
 * @typedef {{
 *   name: string, layout: string, img: string, className: string, shipName: string,
 *   systems: Record<string, SystemBP>, weaponSlots: number,
 *   weapons: string[], weaponLoad: string, missiles: number, weaponCount: number,
 *   health: number, maxPower: number, crew: {cls: string, amount: number}[],
 *   drones: string[], droneLoad: string, droneParts: number, droneSlots: number, augs: string[],
 * }} ShipBP
 *
 * @typedef {{name: string, w: number, h: number, fw: number, fh: number, path: string}} AnimSheet
 * @typedef {{sheet: string, length: number, x: number, y: number, time: number}} Anim
 * @typedef {Anim & {chargedFrame: number, fireFrame: number, firePoint: {x: number, y: number}, mountPoint: {x: number, y: number}}} WeaponAnim
 *
 * @typedef {{id: number, x: number, y: number, w: number, h: number}} Room
 * @typedef {{x: number, y: number, a: number, b: number, vertical: boolean}} Door
 * @typedef {{x: number, y: number, rotate: boolean, mirror: boolean}} Mount
 * @typedef {{
 *   offset: {x: number, y: number}, rooms: Room[], doors: Door[],
 *   ellipse: {w: number, h: number, x: number, y: number},
 *   hull: {x: number, y: number, w: number, h: number}, mounts: Mount[],
 * }} Layout
 */

export const TILE = 35;

export class GameData {
  /** @param {Archive} archive */
  constructor(archive) {
    this.archive = archive;
    /** @type {Map<string, WeaponBP>} */ this.weapons = new Map();
    /** @type {Map<string, SystemBP>} */ this.systemBPs = new Map();
    /** @type {Map<string, DroneBP>} */ this.dronesBP = new Map();
    /** @type {Set<string>} crew species names from crew blueprints */ this.crewClasses = new Set();
    /** @type {Map<string, AugBP>} */ this.augs = new Map();
    /** @type {Map<string, ShipBP>} */ this.ships = new Map();
    /** @type {Map<string, string[]>} */ this.lists = new Map();
    /** @type {Map<string, AnimSheet>} */ this.sheets = new Map();
    /** @type {Map<string, Anim>} */ this.anims = new Map();
    /** @type {Map<string, WeaponAnim>} */ this.weaponAnims = new Map();
    /** @type {Map<string, string>} */ this.text = new Map();
    /** @type {Map<string, Layout | null>} */ this.layouts = new Map();
    /** @type {Map<string, Promise<ImageBitmap | HTMLImageElement | null>>} */ this.images = new Map();
    /** @type {string[]} */ this.warnings = [];
  }

  /**
   * @param {Archive} archive
   * @param {(msg: string) => void} [progress]
   */
  static async load(archive, progress = () => {}) {
    const d = new GameData(archive);
    const xmls = archive.paths().filter((p) => /^data\/[^/]+\.xml$/i.test(p));
    if (!xmls.length) throw new Error('No game data found in that file. Pick ftl.dat, or data.dat and resource.dat.');
    const textFiles = xmls.filter((p) => /text/i.test(p) && !/blueprint/i.test(p.replace(/^data\/text_/i, '')) || /^data\/text_/i.test(p));
    const animFiles = xmls.filter((p) => /anim/i.test(p));
    // Base blueprints first, then expansion files, then files that overwrite.
    const rank = (/** @type {string} */ p) => (/overwrite/i.test(p) ? 2 : /dlc/i.test(p) ? 1 : 0);
    const bpFiles = xmls.filter((p) => /blueprint/i.test(p) && !/^data\/text_/i.test(p)).sort((a, b) => rank(a) - rank(b));

    progress('Reading text');
    for (const p of textFiles) d.#readText(await d.#xml(p));
    progress('Reading animations');
    for (const p of animFiles) d.#readAnims(await d.#xml(p));
    progress('Reading blueprints');
    for (const p of bpFiles) d.#readBlueprints(await d.#xml(p));
    if (!d.ships.size) throw new Error('Found the data files, but no ship blueprints in them.');
    return d;
  }

  /** @param {string} path */
  async #xml(path) {
    try {
      return parseXml(await this.archive.readText(path));
    } catch (e) {
      this.warnings.push(`${path}: ${e}`);
      return parseXml('');
    }
  }

  /** @param {XNode} root */
  #readText(root) {
    for (const t of findAll(root, 'text')) {
      if (t.attrs.name) this.text.set(t.attrs.name, t.text.trim());
    }
  }

  /** Resolve an element that holds text directly or by id. @param {XNode | undefined} node */
  str(node) {
    if (!node) return '';
    if (node.attrs.id) return this.text.get(node.attrs.id) ?? node.attrs.id;
    return node.text.trim();
  }

  /** @param {XNode} root */
  #readAnims(root) {
    for (const s of findAll(root, 'animSheet')) {
      const a = s.attrs;
      this.sheets.set(a.name, {
        name: a.name, w: num(a.w), h: num(a.h), fw: num(a.fw), fh: num(a.fh), path: 'img/' + s.text.trim(),
      });
    }
    /** @param {XNode} n */
    const base = (n) => {
      const desc = child(n, 'desc');
      return {
        sheet: childText(n, 'sheet') ?? '',
        length: num(desc?.attrs.length, 1),
        x: num(desc?.attrs.x),
        y: num(desc?.attrs.y),
        time: childNum(n, 'time', 1),
      };
    };
    for (const n of findAll(root, 'anim')) this.anims.set(n.attrs.name, base(n));
    for (const n of findAll(root, 'weaponAnim')) {
      const fp = child(n, 'firePoint');
      const mp = child(n, 'mountPoint');
      this.weaponAnims.set(n.attrs.name, {
        ...base(n),
        chargedFrame: childNum(n, 'chargedFrame', 0),
        fireFrame: childNum(n, 'fireFrame', 0),
        firePoint: { x: num(fp?.attrs.x), y: num(fp?.attrs.y) },
        mountPoint: { x: num(mp?.attrs.x), y: num(mp?.attrs.y) },
      });
    }
  }

  /** @param {XNode} root */
  #readBlueprints(root) {
    for (const n of findAll(root, 'blueprintList')) {
      this.lists.set(n.attrs.name, kids(n, 'name').map((c) => c.text.trim()));
    }
    for (const n of findAll(root, 'weaponBlueprint')) {
      const name = n.attrs.name;
      this.weapons.set(name, {
        name,
        type: (childText(n, 'type') ?? 'LASER').toUpperCase(),
        title: this.str(child(n, 'title')) || name,
        short: this.str(child(n, 'short')) || this.str(child(n, 'title')) || name,
        damage: childNum(n, 'damage', 0),
        shots: Math.max(1, childNum(n, 'shots', 1)),
        sp: childNum(n, 'sp', 0),
        missiles: childNum(n, 'missiles', 0),
        ion: childNum(n, 'ion', 0),
        sysDamage: childNum(n, 'sysDamage', 0),
        persDamage: childNum(n, 'persDamage', 0),
        cooldown: Math.max(0.5, childNum(n, 'cooldown', 10)),
        power: Math.max(1, childNum(n, 'power', 1)),
        fireChance: childNum(n, 'fireChance', 0),
        breachChance: childNum(n, 'breachChance', 0),
        image: childText(n, 'image') ?? '',
        weaponArt: childText(n, 'weaponArt') ?? '',
        length: childNum(n, 'length', 0),
        cost: childNum(n, 'cost', 0),
        rarity: childNum(n, 'rarity', 0),
        radius: childNum(n, 'radius', 0),
        chargeLevels: childNum(n, 'chargeLevels', 0),
        boost: child(n, 'boost') && child(child(n, 'boost'), 'type') ? {
          type: (childText(child(n, 'boost'), 'type') ?? '').toLowerCase(),
          amount: childNum(child(n, 'boost'), 'amount', 0),
          count: childNum(child(n, 'boost'), 'count', 0),
        } : null,
        sounds: {
          launch: kids(child(n, 'launchSounds'), 'sound').map((x) => x.text.trim()),
          hitShip: kids(child(n, 'hitShipSounds'), 'sound').map((x) => x.text.trim()),
          hitShield: kids(child(n, 'hitShieldSounds'), 'sound').map((x) => x.text.trim()),
          miss: kids(child(n, 'missSounds'), 'sound').map((x) => x.text.trim()),
        },
      });
    }
    for (const n of findAll(root, 'crewBlueprint')) if (n.attrs.name) this.crewClasses.add(n.attrs.name);
    for (const n of findAll(root, 'augBlueprint')) {
      const name = n.attrs.name;
      this.augs.set(name, {
        name, title: this.str(child(n, 'title')) || name, desc: this.str(child(n, 'desc')),
        cost: childNum(n, 'cost', 0), rarity: childNum(n, 'rarity', 0),
        stackable: childText(n, 'stackable') === 'true', value: childNum(n, 'value', 0),
      });
    }
    for (const n of findAll(root, 'droneBlueprint')) {
      const name = n.attrs.name;
      this.dronesBP.set(name, {
        name,
        type: (childText(n, 'type') ?? 'COMBAT').toUpperCase(),
        title: this.str(child(n, 'title')) || name,
        short: this.str(child(n, 'short')) || this.str(child(n, 'title')) || name,
        power: Math.max(1, childNum(n, 'power', 1)),
        cooldown: childNum(n, 'cooldown', 0),
        speed: childNum(n, 'speed', 0),
        droneImage: childText(n, 'droneImage') ?? '',
        weapon: childText(n, 'weaponBlueprint') ?? '',
        cost: childNum(n, 'cost', 0),
        rarity: childNum(n, 'rarity', 0),
      });
    }
    for (const n of findAll(root, 'systemBlueprint')) {
      this.systemBPs.set(n.attrs.name, {
        name: n.attrs.name,
        maxPower: childNum(n, 'maxPower', 8),
        upgradeCost: kids(child(n, 'upgradeCost'), 'level').map((l) => num(l.text.trim())),
      });
    }
    for (const n of findAll(root, 'shipBlueprint')) {
      const name = n.attrs.name;
      if (!n.attrs.layout) continue;
      /** @type {Record<string, SystemBP>} */
      const systems = {};
      for (const s of child(n, 'systemList')?.children ?? []) {
        const level = num(s.attrs.power, 1);
        systems[s.tag] = {
          level,
          max: num(s.attrs.max, level),
          room: num(s.attrs.room, -1),
          start: s.attrs.start !== 'false',
          img: s.attrs.img ?? '',
        };
      }
      const wl = child(n, 'weaponList');
      const dl = child(n, 'droneList');
      this.ships.set(name, {
        name,
        layout: n.attrs.layout,
        img: n.attrs.img ?? n.attrs.layout,
        className: this.str(child(n, 'class')),
        shipName: this.str(child(n, 'name')),
        systems,
        weaponSlots: childNum(n, 'weaponSlots', 4),
        weapons: kids(wl, 'weapon').map((w) => w.attrs.name).filter(Boolean),
        weaponLoad: wl?.attrs.load ?? '',
        missiles: num(wl?.attrs.missiles, 0),
        weaponCount: num(wl?.attrs.count, 0),
        health: num(child(n, 'health')?.attrs.amount, 20),
        maxPower: num(child(n, 'maxPower')?.attrs.amount, 8),
        crew: kids(n, 'crewCount').map((c) => ({ cls: c.attrs.class ?? 'human', amount: num(c.attrs.amount, 1) })),
        drones: kids(dl, 'drone').map((d) => d.attrs.name).filter(Boolean),
        droneLoad: dl?.attrs.load ?? '',
        droneParts: num(dl?.attrs.drones, 0),
        droneSlots: childNum(n, 'droneSlots', 2),
        augs: kids(n, 'aug').map((a) => a.attrs.name).filter(Boolean),
      });
    }
  }

  /** Player ships: the game's own naming convention marks them. */
  playerShips() {
    return [...this.ships.values()].filter((s) => /^PLAYER_SHIP_/i.test(s.name));
  }

  /** Ships suitable as ordinary opponents. */
  enemyShips() {
    return [...this.ships.values()].filter(
      (s) => !/^PLAYER_SHIP_/i.test(s.name) && !/BOSS|TUTORIAL/i.test(s.name) && s.systems.weapons,
    );
  }

  /** Expand a blueprint list name into weapon names (lists can nest). @param {string} name @param {number} depth */
  expandList(name, depth = 0) {
    const l = this.lists.get(name);
    if (!l) return this.weapons.has(name) ? [name] : [];
    if (depth > 4) return [];
    return l.flatMap((n) => (this.lists.has(n) ? this.expandList(n, depth + 1) : this.weapons.has(n) ? [n] : []));
  }

  /** @param {string} name @returns {Promise<Layout | null>} */
  async layout(name) {
    if (this.layouts.has(name)) return /** @type {Layout | null} */ (this.layouts.get(name));
    /** @type {Layout | null} */
    let lay = null;
    try {
      lay = parseLayoutTxt(await this.archive.readText(`data/${name}.txt`));
      if (this.archive.has(`data/${name}.xml`)) {
        const x = parseXml(await this.archive.readText(`data/${name}.xml`));
        const img = findAll(x, 'img')[0];
        if (img) lay.hull = { x: num(img.attrs.x), y: num(img.attrs.y), w: num(img.attrs.w), h: num(img.attrs.h) };
        lay.mounts = findAll(x, 'mount').map((m) => ({
          x: num(m.attrs.x), y: num(m.attrs.y), rotate: m.attrs.rotate === 'true', mirror: m.attrs.mirror === 'true',
        }));
      }
    } catch (e) {
      this.warnings.push(`layout ${name}: ${e}`);
      lay = null;
    }
    this.layouts.set(name, lay);
    return lay;
  }

  /** Find the first existing path among candidates. @param {string[]} candidates */
  findPath(candidates) {
    for (const c of candidates) if (this.archive.has(c)) return c;
    return null;
  }

  /** Path of a ship hull image. @param {string} img @param {string} kind e.g. 'base' */
  shipImagePath(img, kind = 'base') {
    const file = `${img}_${kind}.png`;
    const direct = this.findPath([`img/ship/${file}`, `img/ships_glow/${file}`, `img/ships_noglow/${file}`]);
    if (direct) return direct;
    const lower = '/' + file.toLowerCase();
    return this.archive.paths().find((p) => p.toLowerCase().endsWith(lower)) ?? null;
  }

  /** Decode an image from the archive, cached. Resolves null if missing. @param {string | null} path */
  image(path) {
    if (!path) return Promise.resolve(null);
    const key = path.toLowerCase();
    let p = this.images.get(key);
    if (!p) {
      p = (async () => {
        if (!this.archive.has(path)) return null;
        try {
          const bytes = await this.archive.read(path);
          const blob = new Blob([bytes], { type: 'image/png' });
          if (typeof createImageBitmap === 'function') return await createImageBitmap(blob);
          return await new Promise((res) => {
            const im = new Image();
            const url = URL.createObjectURL(blob);
            im.onload = () => { URL.revokeObjectURL(url); res(im); };
            im.onerror = () => { URL.revokeObjectURL(url); res(null); };
            im.src = url;
          });
        } catch {
          return null;
        }
      })();
      this.images.set(key, p);
    }
    return p;
  }

  /** Display name for a ship blueprint. @param {ShipBP} s */
  shipLabel(s) {
    const parts = [s.shipName, s.className].filter(Boolean);
    return parts.length ? parts.join(', ') : s.name;
  }
}

/**
 * Parse a ship layout text file.
 * @param {string} txt
 * @returns {Layout}
 */
export function parseLayoutTxt(txt) {
  const tok = txt.split(/\s+/).filter(Boolean);
  /** @type {Layout} */
  const lay = {
    offset: { x: 0, y: 0 }, rooms: [], doors: [],
    ellipse: { w: 0, h: 0, x: 0, y: 0 }, hull: { x: 0, y: 0, w: 0, h: 0 }, mounts: [],
  };
  let hx = 0, hy = 0, ox = 0, oy = 0;
  let i = 0;
  const next = () => num(tok[++i]);
  for (; i < tok.length; i++) {
    switch (tok[i].toUpperCase()) {
      case 'X_OFFSET': ox = next(); break;
      case 'Y_OFFSET': oy = next(); break;
      case 'HORIZONTAL': hx = next(); break;
      case 'VERTICAL': hy = next(); break;
      case 'ELLIPSE': lay.ellipse = { w: next(), h: next(), x: next(), y: next() }; break;
      case 'ROOM': lay.rooms.push({ id: next(), x: next(), y: next(), w: next(), h: next() }); break;
      case 'DOOR': lay.doors.push({ x: next(), y: next(), a: next(), b: next(), vertical: next() === 1 }); break;
      default: break;
    }
  }
  lay.offset = { x: ox * TILE + hx, y: oy * TILE + hy };
  return lay;
}
