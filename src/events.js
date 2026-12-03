// @ts-check
// Event engine. Reads events, event lists, text lists, event ships and sector
// descriptions from the player's own data and plays them back. Unknown tags
// are skipped, so data from any game version or mod degrades gracefully.

import { parseXml, findAll, child, kids, num } from './xml.js';

/** @typedef {import('./xml.js').XNode} XNode */
/** @typedef {import('./data.js').GameData} GameData */

/**
 * @typedef {{name: string, minSector: number, unique: boolean, title: string,
 *   startEvent: string, events: {name: string, min: number, max: number}[]}} SectorDesc
 *
 * @typedef {{kind: 'scrap' | 'fuel' | 'missiles' | 'drones' | 'hull' | 'crew' | 'weapon' | 'augment', amount: number, name?: string}} Effect
 *
 * @typedef {{
 *   text: string, effects: Effect[], choices: {text: string, node: XNode}[],
 *   shipDef: XNode | null, shipBlueprint: string, hostile: boolean, calm: boolean, store: boolean,
 *   rewardLevel: string, rewardType: string, boarders: {count: number, cls: string} | null, environment: string,
 * }} Outcome
 */

export class EventDB {
  constructor() {
    /** @type {Map<string, XNode>} */ this.events = new Map();
    /** @type {Map<string, XNode>} */ this.lists = new Map();
    /** @type {Map<string, string[]>} */ this.textLists = new Map();
    /** @type {Map<string, XNode>} */ this.ships = new Map();
    /** @type {SectorDesc[]} */ this.sectors = [];
  }

  /** @param {GameData} data */
  static async load(data) {
    const db = new EventDB();
    const files = data.archive.paths().filter((p) => /^data\/[^/]+\.xml$/i.test(p) && /event|sector|quest|nebula|boss/i.test(p));
    for (const p of files) {
      let root;
      try {
        root = parseXml(await data.archive.readText(p));
      } catch {
        continue;
      }
      // Sector descriptions list events by name; those entries are not events.
      const sectorNodes = findAll(root, 'sectorDescription');
      const skip = new Set(sectorNodes.flatMap((sd) => kids(sd, 'event')));
      for (const n of findAll(root, 'event')) if (n.attrs.name && !skip.has(n)) db.events.set(n.attrs.name, n);
      for (const n of findAll(root, 'eventList')) if (n.attrs.name) db.lists.set(n.attrs.name, n);
      for (const n of [...findAll(root, 'textList'), ...findAll(root, 'textlist')]) {
        if (n.attrs.name) db.textLists.set(n.attrs.name, kids(n, 'text').map((t) => data.str(t)));
      }
      for (const n of findAll(root, 'ship')) if (n.attrs.name) db.ships.set(n.attrs.name, n);
      for (const n of sectorNodes) {
        db.sectors.push({
          name: n.attrs.name,
          minSector: num(n.attrs.minSector, 0),
          unique: n.attrs.unique === 'true',
          title: data.str(kids(child(n, 'nameList'), 'name')[0]) || n.attrs.name,
          startEvent: child(n, 'startEvent')?.text.trim() ?? '',
          events: kids(n, 'event').map((e) => ({ name: e.attrs.name, min: num(e.attrs.min), max: num(e.attrs.max) })),
        });
      }
    }
    return db;
  }

  /** Follow load references and pick from lists until a concrete event. @param {XNode | string} ref @param {() => number} rng */
  resolve(ref, rng, depth = 0) {
    if (depth > 12) return null;
    /** @type {XNode | undefined} */
    let node;
    if (typeof ref === 'string') {
      node = this.events.get(ref);
      if (!node) {
        const list = this.lists.get(ref);
        if (!list) return null;
        const opts = kids(list, 'event');
        if (!opts.length) return null;
        node = opts[Math.floor(rng() * opts.length)];
      }
    } else node = ref;
    if (node.attrs.load) {
      const loaded = this.resolve(node.attrs.load, rng, depth + 1);
      // A reference can carry its own extras (rare); prefer the loaded event.
      return loaded ?? node;
    }
    return node;
  }

  /** Text of an element: inline, by id, or from a text list. @param {GameData} data @param {XNode | undefined} n @param {() => number} rng */
  text(data, n, rng) {
    if (!n) return '';
    if (n.attrs.load) {
      const l = this.textLists.get(n.attrs.load);
      if (l?.length) return l[Math.floor(rng() * l.length)];
    }
    return data.str(n);
  }

  /** Event ship definition by name. @param {string} name */
  shipDef(name) {
    return this.ships.get(name) ?? null;
  }
}

/**
 * Pick the ship blueprint an event ship uses.
 * @param {GameData} data @param {XNode} def @param {() => number} rng
 */
export function pickShipBlueprint(data, def, rng) {
  const ref = def.attrs.auto_blueprint ?? def.attrs.blueprint ?? '';
  const list = data.lists.get(ref);
  if (list?.length) {
    const ok = list.filter((n) => data.ships.has(n));
    if (ok.length) return ok[Math.floor(rng() * ok.length)];
  }
  return data.ships.has(ref) ? ref : '';
}

/**
 * Read one concrete event into an Outcome. Does not change game state;
 * the campaign applies the effects.
 * @param {EventDB} db @param {GameData} data @param {XNode} ev @param {() => number} rng
 * @param {(req: string, lvl: number) => boolean} meets
 * @returns {Outcome}
 */
export function readEvent(db, data, ev, rng, meets) {
  /** @type {Outcome} */
  const out = {
    text: db.text(data, child(ev, 'text'), rng),
    effects: [], choices: [], shipDef: null, shipBlueprint: '', hostile: false, calm: false, store: false,
    rewardLevel: '', rewardType: '', boarders: null, environment: '',
  };
  const roll = (/** @type {XNode} */ n) => {
    const lo = num(n.attrs.min), hi = num(n.attrs.max, lo);
    return Math.round(lo + rng() * (hi - lo));
  };
  for (const c of ev.children) {
    switch (c.tag) {
      case 'item_modify':
        for (const it of kids(c, 'item')) {
          const t = (it.attrs.type ?? '').toLowerCase();
          if (t === 'scrap' || t === 'fuel' || t === 'missiles' || t === 'drones') out.effects.push({ kind: t, amount: roll(it) });
        }
        break;
      case 'autoReward':
        out.rewardLevel = (c.attrs.level ?? 'MED').toUpperCase();
        out.rewardType = c.text.trim().toLowerCase();
        break;
      case 'damage':
        out.effects.push({ kind: 'hull', amount: -Math.abs(num(c.attrs.amount)) });
        break;
      case 'crewMember':
        if (num(c.attrs.amount, 1) > 0) out.effects.push({ kind: 'crew', amount: num(c.attrs.amount, 1), name: c.attrs.class ?? 'human' });
        break;
      case 'weapon':
        if (c.attrs.name && data.weapons.has(c.attrs.name)) out.effects.push({ kind: 'weapon', amount: 1, name: c.attrs.name });
        break;
      case 'augment':
        if (c.attrs.name && data.augs.has(c.attrs.name)) out.effects.push({ kind: 'augment', amount: 1, name: c.attrs.name });
        break;
      case 'ship': {
        if (c.attrs.load) {
          out.shipDef = db.shipDef(c.attrs.load);
          if (out.shipDef) out.shipBlueprint = pickShipBlueprint(data, out.shipDef, rng);
        }
        if (c.attrs.hostile === 'true') out.hostile = true;
        if (c.attrs.hostile === 'false' && !c.attrs.load) out.calm = true;
        break;
      }
      case 'store':
        out.store = true;
        break;
      case 'environment':
        out.environment = c.attrs.type ?? '';
        break;
      case 'boarders': {
        const count = roll(c);
        if (count > 0) out.boarders = { count, cls: c.attrs.class ?? 'human' };
        break;
      }
      case 'choice': {
        const req = c.attrs.req;
        if (req && !meets(req, num(c.attrs.lvl, 1))) break;
        const target = child(c, 'event');
        if (!target) break;
        out.choices.push({ text: db.text(data, child(c, 'text'), rng) || 'Continue...', node: target });
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/**
 * Turn an automatic reward into concrete amounts. These amounts are this
 * engine's own approximations.
 * @param {string} level @param {string} type @param {number} sector @param {() => number} rng
 * @param {GameData} data
 * @returns {import('./events.js').Effect[]}
 */
export function rollReward(level, type, sector, rng, data) {
  const lvl = level === 'RANDOM' ? ['LOW', 'MED', 'HIGH'][Math.floor(rng() * 3)] : level;
  const base = { LOW: 12, MED: 22, HIGH: 34 }[lvl] ?? 20;
  const scrap = Math.round(base * (1 + sector * 0.15) * (0.75 + rng() * 0.5));
  const r = (/** @type {number} */ a, /** @type {number} */ b) => a + Math.floor(rng() * (b - a + 1));
  /** @type {import('./events.js').Effect[]} */
  const out = [];
  const only = type.endsWith('_only');
  const t = type.replace(/_only$/, '');
  if (t !== 'scrap' && !only) out.push({ kind: 'scrap', amount: t === 'stuff' ? Math.round(scrap / 2) : scrap });
  if (t === 'scrap') out.push({ kind: 'scrap', amount: scrap });
  if (t === 'standard') {
    if (rng() < 0.5) out.push({ kind: 'fuel', amount: r(1, 3) });
    if (rng() < 0.3) out.push({ kind: 'missiles', amount: r(1, 3) });
  }
  if (t === 'stuff') {
    out.push({ kind: 'fuel', amount: r(2, 4) });
    out.push({ kind: 'missiles', amount: r(1, 3) });
  }
  if (t === 'fuel') out.push({ kind: 'fuel', amount: r(2, 5) });
  if (t === 'missiles') out.push({ kind: 'missiles', amount: r(2, 5) });
  if (t === 'drones' || t === 'droneparts') out.push({ kind: 'drones', amount: r(1, 3) });
  if (t === 'weapon') {
    const pool = [...data.weapons.values()].filter((w) => w.cost > 0 && w.rarity > 0);
    if (pool.length) {
      const w = pool[Math.floor(rng() * pool.length)];
      out.push({ kind: 'weapon', amount: 1, name: w.name });
    }
  }
  if (t === 'augment') {
    const pool = [...data.augs.values()].filter((a) => a.cost > 0 && a.rarity > 0);
    if (pool.length) out.push({ kind: 'augment', amount: 1, name: pool[Math.floor(rng() * pool.length)].name });
  }
  if (t === 'drone' && !out.some((e) => e.kind === 'scrap')) out.push({ kind: 'scrap', amount: scrap });
  return out;
}
