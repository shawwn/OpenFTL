// @ts-check
// A run: sectors of beacons, fuel and scrap, events, stores and upgrades.
// Sector contents come from the player's sector and event data. Prices and
// map shape are this engine's own estimates (see docs/mechanics.md).

import { addCrew } from './interior.js';
import { clampPower, AUGMENTS } from './combat.js';
import { crewName } from './names.js';
import { makeDrone } from './drones.js';

/** @typedef {import('./data.js').GameData} GameData */
/** @typedef {import('./events.js').EventDB} EventDB */
/** @typedef {import('./events.js').Effect} Effect */
/** @typedef {import('./combat.js').Ship} Ship */

export const PRICES = {
  fuel: 3, missiles: 6, drones: 8, hullPoint: 2, crew: 45, // estimates
  systemFallback: (/** @type {number} */ level) => 15 + level * 10, // used when the data has no upgrade costs
  sellFraction: 0.5,
};

export const SECTORS = 8;

// The pursuing fleet moves only when the player jumps, starts moving after a
// few jumps, and turns beacons it passes into hard fights that pay only fuel.
// Its speed in map units is an estimate.
export const FLEET = { start: -0.3, step: 0.1, fuelReward: 1, sectorBonus: 2 };

/**
 * @typedef {{id: number, x: number, y: number, event: string, visited: boolean, start: boolean, exit: boolean,
 *   store: boolean, stock: string[] | null, droneStock?: string[], crewStock?: string[], augStock?: string[]}} Beacon
 * @typedef {{
 *   data: GameData, events: EventDB, ship: Ship, rng: () => number,
 *   sectorIndex: number, sectorTitle: string, usedSectors: Set<string>,
 *   beacons: Beacon[], links: Map<number, Set<number>>, at: number,
 *   fuel: number, scrap: number, cargo: string[], over: '' | 'won' | 'lost',
 *   fleetX: number, difficulty: number,
 *   stats: {jumps: number, ships: number, scrap: number, crewLost: number},
 * }} Run
 */

/** @param {GameData} data @param {EventDB} events @param {Ship} ship @param {() => number} rng @returns {Run} */
export function newRun(data, events, ship, rng, difficulty = 0) {
  /** @type {Run} */
  const run = {
    data, events, ship, rng, sectorIndex: 0, sectorTitle: '', usedSectors: new Set(),
    beacons: [], links: new Map(), at: 0, fuel: 16, scrap: 30, cargo: [], over: '',
    fleetX: FLEET.start, difficulty, stats: { jumps: 0, ships: 0, scrap: 0, crewLost: 0 },
  };
  generateSector(run);
  return run;
}

/** @param {Run} run */
function pickSector(run) {
  const n = run.sectorIndex;
  const all = run.events.sectors;
  if (!all.length) return null;
  if (n === 0) return all.find((s) => s.name === 'STANDARD_SPACE') ?? all.find((s) => s.minSector === 0) ?? all[0];
  if (n === SECTORS - 1) {
    const last = all.filter((s) => s.unique && s.minSector >= SECTORS - 1);
    if (last.length) return last[Math.floor(run.rng() * last.length)];
  }
  const pool = all.filter((s) => s.minSector <= n && s.minSector < SECTORS - 1 && !(s.unique && run.usedSectors.has(s.name)) && s.events.length);
  return pool.length ? pool[Math.floor(run.rng() * pool.length)] : all[0];
}

/** Build the beacon map for the current sector. @param {Run} run */
export function generateSector(run) {
  const rng = run.rng;
  const sector = pickSector(run);
  if (sector) run.usedSectors.add(sector.name);
  run.sectorTitle = sector?.title ?? `Sector ${run.sectorIndex + 1}`;
  /** @type {Beacon[]} */
  const beacons = [];
  const cols = 6, rows = 4;
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      if (c > 0 && c < cols - 1 && rng() < 0.12) continue;
      beacons.push({
        id: beacons.length,
        x: (c + 0.2 + rng() * 0.6) / cols,
        y: (r + 0.2 + rng() * 0.6) / rows,
        event: '', visited: false, start: false, exit: false, store: false, stock: null,
      });
    }
  }
  /** @type {Map<number, Set<number>>} */
  const links = new Map(beacons.map((b) => [b.id, new Set()]));
  const link = (/** @type {number} */ a, /** @type {number} */ b) => { links.get(a)?.add(b); links.get(b)?.add(a); };
  const dist = (/** @type {Beacon} */ a, /** @type {Beacon} */ b) => Math.hypot((a.x - b.x) * 1.6, a.y - b.y);
  for (const a of beacons) {
    const near = beacons.filter((b) => b !== a).sort((p, q) => dist(a, p) - dist(a, q));
    for (const b of near.slice(0, 3)) if (dist(a, b) < 0.42) link(a.id, b.id);
  }
  // Join any separate clusters to their nearest neighbors.
  for (;;) {
    const seen = new Set([0]);
    const q = [0];
    while (q.length) for (const n of links.get(/** @type {number} */ (q.shift())) ?? []) if (!seen.has(n)) { seen.add(n); q.push(n); }
    if (seen.size === beacons.length) break;
    let best = null;
    for (const a of beacons) if (seen.has(a.id)) for (const b of beacons) if (!seen.has(b.id)) {
      if (!best || dist(a, b) < best.d) best = { a: a.id, b: b.id, d: dist(a, b) };
    }
    if (!best) break;
    link(best.a, best.b);
  }
  const start = beacons.reduce((m, b) => (b.x < m.x ? b : m), beacons[0]);
  const exit = beacons.reduce((m, b) => (b.x > m.x ? b : m), beacons[0]);
  start.start = true;
  exit.exit = true;
  // Events: each sector entry contributes between min and max copies.
  /** @type {string[]} */
  const pool = [];
  for (const e of sector?.events ?? []) {
    const k = e.min + Math.floor(rng() * (Math.max(e.min, e.max) - e.min + 1));
    for (let i = 0; i < k; i++) pool.push(e.name);
  }
  if (!pool.length) pool.push(...fallbackEvents(run));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  for (const b of beacons) {
    if (b.start) b.event = sector?.startEvent ?? '';
    else b.event = pool.pop() ?? '';
    b.store = /STORE/i.test(b.event);
  }
  start.visited = true;
  run.fleetX = FLEET.start;
  run.beacons = beacons;
  run.links = links;
  run.at = start.id;
}

/** Events with a hostile ship, for data without sector descriptions. @param {Run} run */
function fallbackEvents(run) {
  const out = [];
  for (const [name, ev] of run.events.events) {
    if (JSON.stringify(ev).includes('"hostile":"true"')) out.push(name);
  }
  return out.slice(0, 40);
}

/** @param {Run} run @param {number} id */
export function canJump(run, id) {
  return run.links.get(run.at)?.has(id) === true && run.fuel > 0 && !run.over;
}

/** @param {Run} run @param {number} id */
export function jump(run, id) {
  if (!canJump(run, id)) return null;
  run.fuel -= 1;
  run.stats.jumps += 1;
  run.fleetX += FLEET.step;
  run.at = id;
  const b = run.beacons[id];
  const first = !b.visited;
  b.visited = true;
  return { beacon: b, first, fleet: overtaken(run, b) };
}

/** Has the fleet reached this beacon? @param {Run} run @param {Beacon} b */
export function overtaken(run, b) {
  return b.x < run.fleetX;
}

/** The toughest ordinary enemy the data offers. @param {Run} run */
export function fleetShip(run) {
  const ships = run.data.enemyShips();
  const score = (/** @type {import('./data.js').ShipBP} */ s) => s.health + (s.systems.weapons?.level ?? 0) * 3 + (s.systems.shields?.level ?? 0) * 2;
  const sorted = [...ships].sort((a, b) => score(b) - score(a));
  const top = sorted.slice(0, Math.max(1, Math.ceil(sorted.length / 5)));
  return top[Math.floor(run.rng() * top.length)]?.name ?? '';
}

/**
 * The final battle's phases: the data's boss ships when there are any (in name
 * order), otherwise three rounds against the toughest ordinary enemy.
 * @param {Run} run
 */
export function bossPhases(run) {
  const bosses = [...run.data.ships.values()].filter((s) => /BOSS/i.test(s.name) && !/TUTORIAL/i.test(s.name))
    .map((s) => s.name).sort();
  if (bosses.length) return bosses.slice(0, 3);
  const top = fleetShip(run);
  return top ? [top, top, top] : [];
}

/** @param {Run} run */
export function nextSector(run) {
  run.sectorIndex += 1;
  if (run.sectorIndex >= SECTORS) {
    run.over = 'won';
    return false;
  }
  generateSector(run);
  return true;
}

/**
 * Apply effects and describe them for the player.
 * @param {Run} run @param {Effect[]} effects
 */
export function applyEffects(run, effects) {
  const lines = [];
  const ship = run.ship;
  for (const e of effects) {
    if (e.kind === 'scrap' || e.kind === 'fuel') {
      const before = run[e.kind];
      // Difficulty scales scrap income (an estimate, like the game's own easy and hard modes).
      const amt = e.kind === 'scrap' && e.amount > 0 ? Math.round(e.amount * (1 - 0.2 * run.difficulty)) : e.amount;
      run[e.kind] = Math.max(0, before + amt);
      const d = run[e.kind] - before;
      if (e.kind === 'scrap' && d > 0) run.stats.scrap += d;
      if (d) lines.push(`${d > 0 ? '+' : ''}${d} ${e.kind}`);
    } else if (e.kind === 'drones') {
      const before = ship.droneParts;
      ship.droneParts = Math.max(0, before + e.amount);
      const d = ship.droneParts - before;
      if (d) lines.push(`${d > 0 ? '+' : ''}${d} drone parts`);
    } else if (e.kind === 'missiles') {
      const before = ship.missiles;
      ship.missiles = Math.max(0, before + e.amount);
      const d = ship.missiles - before;
      if (d) lines.push(`${d > 0 ? '+' : ''}${d} missiles`);
    } else if (e.kind === 'hull') {
      const before = ship.hull;
      ship.hull = Math.max(1, Math.min(ship.maxHull, ship.hull + e.amount));
      const d = ship.hull - before;
      if (d) lines.push(`${d > 0 ? '+' : ''}${d} hull`);
    } else if (e.kind === 'crew') {
      const rooms = ship.layout.rooms.map((r) => r.id);
      for (let k = 0; k < e.amount; k++) {
        const cls = e.name ?? 'human';
        const c = addCrew(ship.interior, cls, rooms[Math.floor(run.rng() * rooms.length)] ?? 0, crewName(run.rng));
        if (c) lines.push(`New crew member: ${c.name}`);
        else lines.push('No room aboard for more crew');
      }
    } else if (e.kind === 'augment' && e.name) {
      const a = run.data.augs.get(e.name);
      if (!a) continue;
      if (addAug(run, e.name)) lines.push(`New augment: ${a.title}`);
      else {
        run.scrap += Math.floor(a.cost * PRICES.sellFraction);
        lines.push(`${a.title} sold for scrap (no augment slot free)`);
      }
    } else if (e.kind === 'weapon' && e.name) {
      const w = run.data.weapons.get(e.name);
      if (!w) continue;
      if (addWeapon(run, e.name)) lines.push(`New weapon: ${w.title}`);
      else {
        run.cargo.push(e.name);
        lines.push(`New weapon (in cargo): ${w.title}`);
      }
    }
  }
  return lines;
}

/** @param {Run} run @param {string} name */
export function addWeapon(run, name) {
  const ship = run.ship;
  const bp = run.data.weapons.get(name);
  if (!bp || ship.weapons.length >= (ship.bp.weaponSlots || 4)) return false;
  ship.weapons.push({ bp, powered: false, charge: 0, target: null, fireT: 0 });
  return true;
}

/** @param {Run} run @param {number} i */
export function unequipWeapon(run, i) {
  const w = run.ship.weapons[i];
  if (!w) return;
  run.ship.weapons.splice(i, 1);
  run.cargo.push(w.bp.name);
  clampPower(run.ship);
}

/**
 * Does the ship meet an event choice requirement? Checks systems (with level),
 * weapons, crew species and blueprint lists of any of those.
 * @param {Run} run @param {string} req @param {number} lvl
 */
export function meetsReq(run, req, lvl) {
  const ship = run.ship;
  const r = req.toLowerCase();
  const sys = ship.systems.get(r);
  if (sys) return sys.level >= lvl;
  /** @type {Set<string>} */
  const owned = new Set([
    ...ship.weapons.map((w) => w.bp.name), ...run.cargo,
    ...ship.interior.crew.map((c) => c.cls), ...ship.systems.keys(),
  ].map((s) => s.toLowerCase()));
  if (owned.has(r)) return true;
  const list = run.data.lists.get(req);
  if (list) return list.some((n) => owned.has(n.toLowerCase()));
  return false;
}

/** @param {Run} run @param {string} name */
export function upgradeCost(run, name) {
  const s = run.ship.systems.get(name);
  if (!s) return null;
  const sbp = run.data.systemBPs.get(name);
  const max = sbp?.maxPower ?? 8;
  if (s.level >= max) return null;
  return sbp?.upgradeCost[s.level - 1] ?? PRICES.systemFallback(s.level);
}

/** @param {Run} run @param {string} name */
export function upgradeSystem(run, name) {
  const cost = upgradeCost(run, name);
  const s = run.ship.systems.get(name);
  if (cost === null || !s || run.scrap < cost) return false;
  run.scrap -= cost;
  s.level += 1;
  return true;
}

/** game: scrap cost of the next reactor bar, by the reactor level it brings you to. */
const REACTOR_COST = [[5, 30], [10, 20], [15, 25], [20, 30], [25, 35]];

/** @param {Run} run */
export function reactorCost(run) {
  const next = run.ship.reactor + 1;
  return (REACTOR_COST.find(([upTo]) => next <= upTo) ?? REACTOR_COST[REACTOR_COST.length - 1])[1];
}

/** @param {Run} run */
export function upgradeReactor(run) {
  const cost = reactorCost(run);
  if (run.scrap < cost || run.ship.reactor >= 25) return false;
  run.scrap -= cost;
  run.ship.reactor += 1;
  return true;
}

/** Weapons for sale at a store beacon, picked once. @param {Run} run @param {Beacon} b */
export function storeStock(run, b) {
  if (!b.stock) {
    const pool = [...run.data.weapons.values()].filter((w) => w.cost > 0 && w.rarity > 0);
    const stock = [];
    for (let k = 0; k < 3 && pool.length; k++) stock.push(pool.splice(Math.floor(run.rng() * pool.length), 1)[0].name);
    b.stock = stock;
  }
  return b.stock;
}

/** @param {Run} run @param {'fuel' | 'missiles' | 'drones' | 'hull'} what */
export function buySupply(run, what) {
  const price = what === 'hull' ? PRICES.hullPoint : PRICES[what];
  if (run.scrap < price) return false;
  if (what === 'hull') {
    if (run.ship.hull >= run.ship.maxHull) return false;
    run.ship.hull += 1;
  } else if (what === 'missiles') run.ship.missiles += 1;
  else if (what === 'drones') run.ship.droneParts += 1;
  else run.fuel += 1;
  run.scrap -= price;
  return true;
}

/** Drones and crew for hire at a store, picked once. @param {Run} run @param {Beacon} b */
export function storeExtras(run, b) {
  if (!b.droneStock) {
    const pool = run.ship.systems.has('drones')
      ? [...run.data.dronesBP.values()].filter((d) => d.cost > 0 && d.rarity > 0 && d.type !== 'HACKING') : [];
    b.droneStock = pool.length ? [pool[Math.floor(run.rng() * pool.length)].name] : [];
  }
  if (!b.crewStock) {
    const classes = [...run.data.crewClasses].filter((c) => run.data.image && c !== 'battle' && c !== 'drone');
    const pick = classes.length ? classes : ['human'];
    b.crewStock = [pick[Math.floor(run.rng() * pick.length)]];
  }
  if (!b.augStock) {
    const pool = modeledAugs(run);
    b.augStock = pool.length ? [pool[Math.floor(run.rng() * pool.length)].name] : [];
  }
  return { drones: b.droneStock, crew: b.crewStock, augs: b.augStock };
}

/** Augments this engine models, present in the data and for sale. @param {Run} run */
export function modeledAugs(run) {
  return [...run.data.augs.values()].filter((a) => a.name in AUGMENTS && a.cost > 0);
}

/** @param {Run} run @param {string} name */
export function addAug(run, name) {
  const a = run.data.augs.get(name);
  const ship = run.ship;
  if (!a || ship.augs.length >= 3) return false;
  if (!a.stackable && ship.augs.includes(name)) return false;
  ship.augs.push(name);
  return true;
}

/** @param {Run} run @param {Beacon} b @param {string} name */
export function buyAug(run, b, name) {
  const a = run.data.augs.get(name);
  if (!a || run.scrap < a.cost || !b.augStock?.includes(name)) return false;
  if (!addAug(run, name)) return false;
  run.scrap -= a.cost;
  b.augStock = b.augStock.filter((n) => n !== name);
  return true;
}

/** @param {Run} run @param {number} i */
export function sellAug(run, i) {
  const name = run.ship.augs[i];
  const a = name ? run.data.augs.get(name) : undefined;
  if (!a) return false;
  run.ship.augs.splice(i, 1);
  run.scrap += Math.floor(a.cost * PRICES.sellFraction);
  return true;
}

/** @param {Run} run @param {Beacon} b @param {string} name */
export function buyDrone(run, b, name) {
  const d = run.data.dronesBP.get(name);
  if (!d || run.scrap < d.cost || !b.droneStock?.includes(name)) return false;
  if (run.ship.drones.length >= (run.ship.bp.droneSlots || 2)) return false;
  run.scrap -= d.cost;
  b.droneStock = b.droneStock.filter((n) => n !== name);
  run.ship.drones.push(makeDrone(d, d.weapon ? run.data.weapons.get(d.weapon) ?? null : null));
  return true;
}

/** @param {Run} run @param {Beacon} b @param {string} cls */
export function hireCrew(run, b, cls) {
  if (run.scrap < PRICES.crew || !b.crewStock?.includes(cls)) return null;
  const room = run.ship.layout.rooms[Math.floor(run.rng() * run.ship.layout.rooms.length)]?.id ?? 0;
  const c = addCrew(run.ship.interior, cls, room, crewName(run.rng));
  if (!c) return null;
  run.scrap -= PRICES.crew;
  b.crewStock = b.crewStock.filter((n) => n !== cls);
  return c;
}

/** Repair as much hull as scrap allows. @param {Run} run */
export function repairAll(run) {
  let n = 0;
  while (run.ship.hull < run.ship.maxHull && run.scrap >= PRICES.hullPoint) {
    run.ship.hull += 1;
    run.scrap -= PRICES.hullPoint;
    n++;
  }
  return n;
}

/** @param {Run} run @param {Beacon} b @param {string} name */
export function buyWeapon(run, b, name) {
  const w = run.data.weapons.get(name);
  if (!w || run.scrap < w.cost || !b.stock?.includes(name)) return false;
  run.scrap -= w.cost;
  b.stock = b.stock.filter((n) => n !== name);
  if (!addWeapon(run, name)) run.cargo.push(name);
  return true;
}

/** @param {Run} run @param {number} cargoIndex */
export function sellCargo(run, cargoIndex) {
  const name = run.cargo[cargoIndex];
  const w = name ? run.data.weapons.get(name) : undefined;
  if (!w) return false;
  run.cargo.splice(cargoIndex, 1);
  run.scrap += Math.floor(w.cost * PRICES.sellFraction);
  return true;
}
