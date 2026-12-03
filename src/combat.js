// @ts-check
// Combat simulation for one player ship against one enemy.
// Rule numbers live in RULES so they are easy to tune. They are
// approximations chosen for this engine, not values read from the game.

/** @typedef {import('./data.js').GameData} GameData */
/** @typedef {import('./data.js').ShipBP} ShipBP */
/** @typedef {import('./data.js').WeaponBP} WeaponBP */
/** @typedef {import('./data.js').Layout} Layout */

export const RULES = {
  shieldRechargeSec: 2,      // seconds to restore one shield layer
  evasionPerEnginePower: 5,  // percent dodge per powered engine bar
  maxEvasion: 60,
  repairSec: 6,              // seconds for crew to repair one damaged bar
  ionSec: 5,                 // seconds one point of ion keeps a bar locked
  flightSec: 1.1,            // projectile travel time
  shotSpacingSec: 0.18,      // delay between shots in a volley
  depowerDrain: 3,           // charge drains this many times faster than it builds
  enemyThinkSec: 1,
};

/** Systems that run on their own and take no reactor power. */
export const SUBSYSTEMS = new Set(['pilot', 'sensors', 'doors', 'battery']);

/** Order the AI (and the player's starting setup) fills power in. */
const POWER_ORDER = ['shields', 'weapons', 'engines', 'oxygen', 'medbay', 'clonebay', 'drones', 'cloaking', 'teleporter', 'hacking', 'mind', 'artillery'];

/**
 * @typedef {{name: string, level: number, power: number, damage: number, ion: number, ionT: number, repairT: number, room: number, img: string}} Sys
 * @typedef {{bp: WeaponBP, powered: boolean, charge: number, target: number | null, fireT: number}} Weapon
 * @typedef {{cls: string, room: number}} Crew
 * @typedef {{
 *   side: 'player' | 'enemy', bp: ShipBP, layout: Layout, hull: number, maxHull: number,
 *   reactor: number, systems: Map<string, Sys>, weapons: Weapon[], missiles: number,
 *   shieldLayers: number, shieldCharge: number, crew: Crew[], dead: boolean, deadT: number,
 *   aiT: number, autofire: boolean, art?: any, view?: any,
 * }} Ship
 * @typedef {{from: Ship, to: Ship, weapon: WeaponBP, weaponIndex: number, room: number, t: number, delay: number, aim: {x: number, y: number}}} Projectile
 * @typedef {{type: string, ship: Ship, room?: number, amount?: number, weapon?: WeaponBP, t: number, aim?: {x: number, y: number}}} FxEvent
 * @typedef {{ships: [Ship, Ship], projectiles: Projectile[], events: FxEvent[], time: number, rng: () => number}} World
 */

/**
 * @param {GameData} data
 * @param {ShipBP} bp
 * @param {Layout} layout
 * @param {'player' | 'enemy'} side
 * @param {() => number} rng
 * @returns {Ship}
 */
export function makeShip(data, bp, layout, side, rng) {
  /** @type {Map<string, Sys>} */
  const systems = new Map();
  for (const [name, s] of Object.entries(bp.systems)) {
    if (!s.start) continue;
    systems.set(name, { name, level: Math.max(1, s.level), power: 0, damage: 0, ion: 0, ionT: 0, repairT: 0, room: s.room, img: s.img });
  }
  /** @type {string[]} */
  let names = bp.weapons.filter((n) => data.weapons.has(n));
  if (!names.length && bp.weaponLoad && systems.has('weapons')) {
    const pool = data.expandList(bp.weaponLoad);
    const cap = systems.get('weapons')?.level ?? 0;
    const slots = Math.min(bp.weaponSlots || 3, 3);
    let used = 0;
    for (let tries = 0; tries < 30 && names.length < slots && pool.length; tries++) {
      const n = pool[Math.floor(rng() * pool.length)];
      const w = data.weapons.get(n);
      if (!w || used + w.power > cap) continue;
      names.push(n);
      used += w.power;
    }
  }
  const weapons = names.map((n) => ({
    bp: /** @type {WeaponBP} */ (data.weapons.get(n)), powered: false, charge: 0, target: null, fireT: 0,
  }));
  let missiles = bp.missiles;
  if (side === 'enemy' && !missiles && weapons.some((w) => w.bp.missiles > 0)) missiles = 8;

  // Place crew in rooms with stations first, then anywhere.
  const stationRooms = ['pilot', 'weapons', 'engines', 'shields'].map((n) => systems.get(n)?.room).filter((r) => r !== undefined && r >= 0);
  /** @type {Crew[]} */
  const crew = [];
  for (const c of bp.crew) {
    for (let k = 0; k < c.amount; k++) {
      const room = /** @type {number} */ (stationRooms[crew.length] ?? layout.rooms[crew.length % Math.max(1, layout.rooms.length)]?.id ?? 0);
      crew.push({ cls: c.cls, room });
    }
  }
  if (!crew.length && side === 'enemy') {
    for (const r of stationRooms.slice(0, 3)) crew.push({ cls: 'human', room: /** @type {number} */ (r) });
  }

  /** @type {Ship} */
  const ship = {
    side, bp, layout, hull: bp.health, maxHull: bp.health, reactor: bp.maxPower, systems, weapons, missiles,
    shieldLayers: 0, shieldCharge: 0, crew, dead: false, deadT: 0, aiT: 0, autofire: side === 'enemy',
  };
  autoPower(ship);
  ship.shieldLayers = maxShieldLayers(ship);
  return ship;
}

/** Bars a system can hold right now. @param {Sys} s */
export function capacity(s) {
  return Math.max(0, s.level - s.damage - s.ion);
}

/** @param {Ship} ship */
export function usedPower(ship) {
  let n = 0;
  for (const s of ship.systems.values()) {
    if (SUBSYSTEMS.has(s.name)) continue;
    n += s.name === 'weapons' ? weaponPower(ship) : s.power;
  }
  return n;
}

/** @param {Ship} ship */
export function weaponPower(ship) {
  return ship.weapons.reduce((a, w) => a + (w.powered ? w.bp.power : 0), 0);
}

/** @param {Ship} ship */
export function freePower(ship) {
  return ship.reactor - usedPower(ship);
}

/** Absolute setter: ask for a power level, get the closest allowed. @param {Ship} ship @param {string} name @param {number} want */
export function setSystemPower(ship, name, want) {
  const s = ship.systems.get(name);
  if (!s || SUBSYSTEMS.has(name) || name === 'weapons') return;
  const max = Math.min(capacity(s), s.power + freePower(ship));
  s.power = Math.max(0, Math.min(want, max));
}

/** @param {Ship} ship @param {number} i @param {boolean} on */
export function setWeaponPower(ship, i, on) {
  const w = ship.weapons[i];
  const ws = ship.systems.get('weapons');
  if (!w || !ws) return false;
  if (!on) {
    w.powered = false;
    return true;
  }
  if (w.powered) return true;
  if (weaponPower(ship) + w.bp.power > capacity(ws)) return false;
  if (freePower(ship) < w.bp.power) return false;
  w.powered = true;
  return true;
}

/** Drop power that no longer fits after damage or ion. @param {Ship} ship */
export function clampPower(ship) {
  for (const s of ship.systems.values()) {
    if (SUBSYSTEMS.has(s.name)) continue;
    if (s.name === 'weapons') {
      for (let i = ship.weapons.length - 1; i >= 0 && weaponPower(ship) > capacity(s); i--) ship.weapons[i].powered = false;
    } else if (s.power > capacity(s)) s.power = capacity(s);
  }
  ship.shieldLayers = Math.min(ship.shieldLayers, maxShieldLayers(ship));
}

/** Fill power greedily in a fixed priority order. @param {Ship} ship */
export function autoPower(ship) {
  for (const s of ship.systems.values()) if (!SUBSYSTEMS.has(s.name)) s.power = 0;
  for (const w of ship.weapons) w.powered = false;
  const order = [...POWER_ORDER, ...ship.systems.keys()];
  const seen = new Set();
  for (const name of order) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (name === 'weapons') {
      ship.weapons.forEach((_, i) => setWeaponPower(ship, i, true));
      continue;
    }
    const s = ship.systems.get(name);
    if (!s || SUBSYSTEMS.has(name)) continue;
    let want = capacity(s);
    if (name === 'shields') want -= want % 2;
    setSystemPower(ship, name, want);
  }
}

/** @param {Ship} ship */
export function maxShieldLayers(ship) {
  const s = ship.systems.get('shields');
  return s ? Math.floor(s.power / 2) : 0;
}

/** Percent chance to dodge. @param {Ship} ship */
export function evasion(ship) {
  const eng = ship.systems.get('engines');
  const pilot = ship.systems.get('pilot');
  if (!eng || !pilot || capacity(pilot) <= 0 || ship.dead) return 0;
  return Math.min(RULES.maxEvasion, eng.power * RULES.evasionPerEnginePower);
}

/** Rooms that hold a system, by room id. @param {Ship} ship */
export function systemInRoom(ship, room) {
  for (const s of ship.systems.values()) if (s.room === room) return s;
  return null;
}

/** @param {Ship} player @param {Ship} enemy @param {() => number} [rng] @returns {World} */
export function makeWorld(player, enemy, rng = Math.random) {
  return { ships: [player, enemy], projectiles: [], events: [], time: 0, rng };
}

/** @param {World} world @param {Ship} ship */
function other(world, ship) {
  return world.ships[0] === ship ? world.ships[1] : world.ships[0];
}

/** @param {Weapon} w @param {Ship} ship */
export function weaponReady(w, ship) {
  return w.powered && w.charge >= w.bp.cooldown && ship.missiles >= w.bp.missiles;
}

/** @param {World} world @param {Ship} ship @param {number} i */
function fire(world, ship, i) {
  const w = ship.weapons[i];
  const target = other(world, ship);
  if (w.target === null || target.dead) return;
  ship.missiles -= w.bp.missiles;
  const isBeam = w.bp.type === 'BEAM';
  const shots = isBeam ? 1 : w.bp.shots;
  for (let k = 0; k < shots; k++) {
    world.projectiles.push({
      from: ship, to: target, weapon: w.bp, weaponIndex: i, room: w.target,
      t: 0, delay: k * RULES.shotSpacingSec,
      aim: { x: 0.25 + world.rng() * 0.5, y: 0.25 + world.rng() * 0.5 },
    });
  }
  w.charge = 0;
  w.fireT = 0.35;
  if (!ship.autofire) w.target = null;
}

/** @param {World} world @param {Projectile} p */
function resolve(world, p) {
  const ship = p.to;
  const w = p.weapon;
  const ev = { ship, room: p.room, weapon: w, t: world.time, aim: p.aim };
  if (ship.dead) return;
  if (world.rng() * 100 < evasion(ship)) {
    world.events.push({ ...ev, type: 'miss' });
    return;
  }
  const layers = Math.max(0, ship.shieldLayers - w.sp);
  let damage = w.damage;
  if (w.type === 'BEAM') {
    damage = Math.max(0, w.damage - layers);
    if (damage <= 0) {
      world.events.push({ ...ev, type: 'shield' });
      return;
    }
  } else if (w.type !== 'BOMB' && layers > 0) {
    ship.shieldLayers -= 1;
    ship.shieldCharge = 0;
    if (w.ion > 0) lockIon(ship, ship.systems.get('shields'), w.ion);
    world.events.push({ ...ev, type: 'shield' });
    return;
  }
  ship.hull = Math.max(0, ship.hull - damage);
  const sys = systemInRoom(ship, p.room);
  if (sys) {
    const sd = damage > 0 || w.sysDamage > 0 ? damage + w.sysDamage : 0;
    if (sd > 0) sys.damage = Math.min(sys.level, sys.damage + sd);
    if (w.ion > 0) lockIon(ship, sys, w.ion);
    clampPower(ship);
  }
  world.events.push({ ...ev, type: 'hit', amount: damage });
  if (ship.hull <= 0) {
    ship.dead = true;
    world.events.push({ ...ev, type: 'destroyed' });
  }
}

/** @param {Ship} ship @param {Sys | undefined} sys @param {number} amount */
function lockIon(ship, sys, amount) {
  if (!sys) return;
  sys.ion = Math.min(sys.level, sys.ion + amount);
  sys.ionT = RULES.ionSec;
  clampPower(ship);
}

/**
 * Advance the world by dt seconds.
 * @param {World} world @param {number} dt
 * @param {(world: World, ship: Ship, dt: number) => void} [ai]
 */
export function step(world, dt, ai) {
  world.time += dt;
  for (const ship of world.ships) {
    if (ship.dead) {
      ship.deadT += dt;
      continue;
    }
    if (ship.side === 'enemy' && ai) ai(world, ship, dt);
    // Shields
    const maxL = maxShieldLayers(ship);
    if (ship.shieldLayers < maxL) {
      ship.shieldCharge += dt;
      if (ship.shieldCharge >= RULES.shieldRechargeSec) {
        ship.shieldCharge = 0;
        ship.shieldLayers++;
      }
    } else ship.shieldCharge = 0;
    // Repair and ion
    const hasCrew = ship.crew.length > 0;
    for (const s of ship.systems.values()) {
      if (s.ion > 0) {
        s.ionT -= dt;
        if (s.ionT <= 0) {
          s.ion -= 1;
          s.ionT = s.ion > 0 ? RULES.ionSec : 0;
        }
      }
      if (s.damage > 0 && hasCrew) {
        s.repairT += dt;
        if (s.repairT >= RULES.repairSec) {
          s.repairT = 0;
          s.damage -= 1;
        }
      } else s.repairT = 0;
    }
    // Weapons
    ship.weapons.forEach((w, i) => {
      w.fireT = Math.max(0, w.fireT - dt);
      if (w.powered) w.charge = Math.min(w.bp.cooldown, w.charge + dt);
      else w.charge = Math.max(0, w.charge - dt * RULES.depowerDrain);
      if (weaponReady(w, ship) && w.target !== null) fire(world, ship, i);
    });
  }
  // Projectiles
  const keep = [];
  for (const p of world.projectiles) {
    if (p.delay > 0) {
      p.delay -= dt;
      keep.push(p);
      continue;
    }
    p.t += dt;
    if (p.t >= RULES.flightSec) resolve(world, p);
    else keep.push(p);
  }
  world.projectiles = keep;
  // Trim old events
  world.events = world.events.filter((e) => world.time - e.t < 3);
}

/** Player command: aim a weapon at a room (null clears). @param {Ship} ship @param {number} i @param {number | null} room */
export function aim(ship, i, room) {
  const w = ship.weapons[i];
  if (!w) return;
  if (room !== null && !w.powered) setWeaponPower(ship, i, true);
  w.target = room;
}
