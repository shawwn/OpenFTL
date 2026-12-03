// @ts-check
// Combat simulation for one player ship against one enemy.
// Rule numbers live in RULES so they are easy to tune. They are
// approximations chosen for this engine, not values read from the game.

import { TILE } from './data.js';

/** @typedef {import('./data.js').GameData} GameData */
/** @typedef {import('./data.js').ShipBP} ShipBP */
/** @typedef {import('./data.js').WeaponBP} WeaponBP */
/** @typedef {import('./data.js').Layout} Layout */

import {
  buildInterior, addCrew, stepInterior, crewIn, igniteRoom, breachRoom, hurtRoom, INTERIOR, skillLevel,
  transferCrew, zoltansIn,
} from './interior.js';
import { makeDrone, dronePower, powerDrone, unpowerDrone, stepDrones } from './drones.js';
import { crewName } from './names.js';
import { stepHacking, isPulsed, lockedRoom, HACK } from './hacking.js';

// Values marked "game" match published descriptions of the original game's
// rules (see docs/mechanics.md). The rest are this engine's estimates.
export const RULES = {
  shieldLayerSec: [2, 2, 1.72, 1.5, 1.33],     // game: time to restore layer 1, 2, 3...
  engineEvasion: [0, 5, 10, 15, 20, 25, 28, 31, 35], // game: evasion % by engine power
  mannedEvasion: [5, 7, 10], // game: evasion from a manned helm or engines, by crew skill rank
  autopilot: [0, 0, 0.5, 0.8], // game: share of engine evasion kept with nobody at the helm, by piloting level
  mannedShield: [0.1, 0.2, 0.3], // game: shield recharge rate bonus by crew skill rank
  mannedChargeBonus: 0.1,    // estimate: weapons charge faster when manned
  ftlBaseSec: 67.9,          // game: FTL drive charge time at engine level 1, unmanned
  ftlPerEngineLevel: 0.25,   // estimate: extra charge rate per engine power above 1
  ftlManned: [0.1, 0.17, 0.25],  // game: FTL charge rate bonus from crew in engines, by skill rank
  teleportSec: [0, 20, 15, 10], // estimate: teleporter recharge by system level
  teleportMax: 4,            // crew sent per use
  flareEverySec: [28, 34],   // game: solar flares strike every 28 to 34 seconds
  flareWarnSec: 5,           // game: with a 5 second warning
  flareRooms: 3,             // estimate: rooms set alight per ship per flare
  flareDamageChance: 0.3,    // estimate: chance a flared room also takes a point of hull and system damage
  asteroidEverySec: [6, 12], // estimate: time between asteroid strikes on the player
  pulsarEverySec: [20, 26],  // estimate: time between pulsar ion bursts
  pulsarSystems: 2,          // estimate: systems hit per burst
  cloakEvasion: 60,          // game: cloaking adds a flat 60% evasion
  cloakSec: [0, 5, 10, 15],  // game: 5 s at level 1; levels 2 and 3 are estimates
  cloakCooldownSec: 20,      // estimate: recharge time after a cloak ends
  cloakFirePenalty: 0.25,    // estimate: share of the full duration lost per volley fired while cloaked
  batterySec: 30,            // game: backup battery runs for 30 seconds
  batteryCooldownSec: 20,    // game: then recharges for 20 seconds
  batteryBars: [0, 2, 4],    // game: 2 bars, or 4 when upgraded
  cloneSec: [0, 12, 9, 7],   // estimate: clone time by clone bay level
  cloneXpKept: 0.8,          // estimate: share of experience a clone keeps
  ionSec: 5,                 // seconds one point of ion keeps a bar locked
  flightSec: 1.1,            // projectile travel time
  shotSpacingSec: 0.18,      // delay between shots in a volley
  depowerDrain: 3,           // charge drains this many times faster than it builds
  enemyThinkSec: 1,
};

/**
 * Augments whose effects are modeled, by their blueprint name. Each copy adds
 * its rate bonus; the numbers follow the game wiki's augment descriptions.
 */
export const AUGMENTS = {
  AUTO_COOLDOWN: { weaponRate: 0.1 },  // game: weapon cooldown divided by 1.1 per re-loader, stacking additively
  SHIELD_RECHARGE: { shieldRate: 0.15 }, // game: +15% shield recharge rate each, stacking additively
  FTL_BOOSTER: { ftlRate: 0.25 },      // game: FTL charge time x0.8 / x0.67 / x0.57 for one / two / three
};

/** Total bonus of one kind from a ship's augments. @param {Ship} ship @param {'weaponRate' | 'shieldRate' | 'ftlRate'} kind */
export function augBonus(ship, kind) {
  let n = 0;
  for (const a of ship.augs ?? []) n += /** @type {any} */ (AUGMENTS)[a]?.[kind] ?? 0;
  return n;
}

/** Systems that run on their own and take no reactor power. */
export const SUBSYSTEMS = new Set(['pilot', 'sensors', 'doors', 'battery']);

/** Order the AI (and the player's starting setup) fills power in. */
const POWER_ORDER = ['shields', 'weapons', 'engines', 'oxygen', 'medbay', 'clonebay', 'drones', 'cloaking', 'teleporter', 'hacking', 'mind', 'artillery'];

/**
 * @typedef {{name: string, level: number, power: number, damage: number, ion: number, ionT: number, repairT: number, room: number, img: string,
 *   hacked?: boolean, prePower?: number, preWeapons?: boolean[]}} Sys
 * @typedef {{bp: WeaponBP, powered: boolean, charge: number, target: number | null, fireT: number, boosts?: number, level?: number}} Weapon
 * @typedef {{
 *   side: 'player' | 'enemy', bp: ShipBP, layout: Layout, hull: number, maxHull: number,
 *   reactor: number, systems: Map<string, Sys>, weapons: Weapon[], missiles: number,
 *   shieldLayers: number, shieldCharge: number, interior: import('./interior.js').Interior,
 *   dead: boolean, deadT: number, lostBy: '' | 'hull' | 'crew', ftl: number, teleT: number, reactorLoss: number,
 *   cloakT: number, cloakCd: number, drones: import('./drones.js').Drone[], droneParts: number, augs: string[],
 *   hack: import('./hacking.js').HackState | null, mindCd: number, batteryT: number, batteryCd: number,
 *   clones: {c: import('./interior.js').CrewMember, t: number}[],
 *   aiT: number, autofire: boolean, art?: any, view?: any,
 * }} Ship
 * @typedef {{from: Ship, to: Ship, weapon: WeaponBP, weaponIndex: number, room: number, t: number, delay: number,
 *   aim: {x: number, y: number}, damage?: number, offset?: {x: number, y: number}}} Projectile
 * @typedef {{type: string, ship: Ship, room?: number, amount?: number, weapon?: WeaponBP, t: number, aim?: {x: number, y: number}}} FxEvent
 * @typedef {{type: string, next: number, warned: boolean, count: number}} Hazard
 * @typedef {{ships: Ship[], projectiles: Projectile[], events: FxEvent[], time: number, rng: () => number, hazard: Hazard | null}} World
 */

/**
 * @param {GameData} data
 * @param {ShipBP} bp
 * @param {Layout} layout
 * @param {'player' | 'enemy'} side
 * @param {() => number} rng
 * @param {{sector?: number, difficulty?: number}} [opts]
 * @returns {Ship}
 */
export function makeShip(data, bp, layout, side, rng, opts = {}) {
  // Estimate: enemies gain about three system levels every four sectors.
  const boost = side === 'enemy' ? Math.max(0, Math.floor((opts.sector ?? 0) * 0.75) + (opts.difficulty ?? 0)) : 0;
  /** @type {Map<string, Sys>} */
  const systems = new Map();
  for (const [name, s] of Object.entries(bp.systems)) {
    if (!s.start) continue;
    const level = Math.min(Math.max(s.max, s.level), Math.max(1, s.level) + (SUBSYSTEMS.has(name) ? 0 : boost));
    systems.set(name, { name, level, power: 0, damage: 0, ion: 0, ionT: 0, repairT: 0, room: s.room, img: s.img });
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
  /** @type {string[]} */
  let droneNames = bp.drones.filter((n) => data.dronesBP.has(n));
  if (!droneNames.length && bp.droneLoad && systems.has('drones')) {
    const pool = (data.lists.get(bp.droneLoad) ?? []).filter((n) => data.dronesBP.has(n));
    if (pool.length) droneNames = [pool[Math.floor(rng() * pool.length)]];
  }
  const drones = systems.has('drones') ? droneNames.map((n) => {
    const dbp = /** @type {any} */ (data.dronesBP.get(n));
    return makeDrone(dbp, dbp.weapon ? data.weapons.get(dbp.weapon) ?? null : null);
  }) : [];
  let droneParts = bp.droneParts;
  if (side === 'enemy' && !droneParts && drones.length) droneParts = 3; // estimate
  let missiles = bp.missiles;
  if (side === 'enemy' && !missiles && weapons.some((w) => w.bp.missiles > 0)) missiles = 8;

  // Crew start at stations (helm first), then anywhere.
  const interior = buildInterior(layout);
  const stationRooms = /** @type {number[]} */ (['pilot', 'engines', 'weapons', 'shields']
    .map((n) => systems.get(n)?.room).filter((r) => r !== undefined && r >= 0));
  /** @type {string[]} */
  const classes = bp.crew.flatMap((c) => Array(Math.max(0, c.amount)).fill(c.cls));
  if (!classes.length && side === 'enemy') classes.push(...stationRooms.slice(0, 3).map(() => 'human'));
  classes.forEach((cls, k) => {
    const room = stationRooms[k] ?? layout.rooms[k % Math.max(1, layout.rooms.length)]?.id ?? 0;
    addCrew(interior, cls, room, side === 'player' ? crewName(rng) : `${cls[0].toUpperCase()}${cls.slice(1)} ${k + 1}`, side);
  });

  /** @type {Ship} */
  const ship = {
    side, bp, layout, hull: bp.health + boost, maxHull: bp.health + boost, reactor: bp.maxPower + boost * 2, systems, weapons, missiles,
    shieldLayers: 0, shieldCharge: 0, interior, dead: false, deadT: 0, lostBy: '', ftl: 0, teleT: 0, reactorLoss: 0, cloakT: 0, cloakCd: 0, drones, droneParts, augs: bp.augs.filter((a) => data.augs.has(a)).slice(0, 3), hack: null, mindCd: 0, batteryT: 0, batteryCd: 0, clones: [], aiT: 0, autofire: side === 'enemy',
  };
  autoPower(ship);
  ship.shieldLayers = maxShieldLayers(ship);
  return ship;
}

/** Bars a system can hold right now. @param {Sys} s */
export function capacity(s) {
  if (s.hacked) return 0;
  return Math.max(0, s.level - s.damage - s.ion);
}

/** @param {Ship} ship */
export function usedPower(ship) {
  let n = 0;
  for (const s of ship.systems.values()) {
    if (SUBSYSTEMS.has(s.name)) continue;
    const p = s.name === 'weapons' ? weaponPower(ship) : s.name === 'drones' ? dronePower(ship) : s.power;
    // game: each Zoltan in a system's room supplies one of its bars, outside the reactor.
    n += Math.max(0, p - zoltansIn(ship.interior, s.room, ship.side));
  }
  return n;
}

/** Reactor bars available, including an active backup battery. @param {Ship} ship */
function reactorBars(ship) {
  const bat = ship.systems.get('battery');
  const extra = ship.batteryT > 0 && bat ? RULES.batteryBars[Math.min(bat.level, RULES.batteryBars.length - 1)] ?? 2 : 0;
  return ship.reactor - (ship.reactorLoss ?? 0) + extra;
}

/** @param {Ship} ship */
export function batteryReady(ship) {
  const b = ship.systems.get('battery');
  return !!b && capacity(b) > 0 && ship.batteryT <= 0 && ship.batteryCd <= 0;
}

/** Switch on the backup battery. @param {Ship} ship */
export function startBattery(ship) {
  if (!batteryReady(ship)) return false;
  ship.batteryT = RULES.batterySec;
  return true;
}

/** @param {Ship} ship */
export function weaponPower(ship) {
  return ship.weapons.reduce((a, w) => a + (w.powered ? w.bp.power : 0), 0);
}

/** @param {Ship} ship */
export function freePower(ship) {
  return reactorBars(ship) - usedPower(ship);
}

/** Absolute setter: ask for a power level, get the closest allowed. @param {Ship} ship @param {string} name @param {number} want */
export function setSystemPower(ship, name, want) {
  const s = ship.systems.get(name);
  if (!s || SUBSYSTEMS.has(name) || name === 'weapons' || name === 'drones') return;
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

/** @param {Ship} ship @param {number} i @param {boolean} on */
export function setDronePower(ship, i, on) {
  const ds = ship.systems.get('drones');
  if (!ds) return false;
  if (!on) { unpowerDrone(ship, i); return true; }
  return powerDrone(ship, i, capacity(ds) - dronePower(ship), freePower(ship));
}

/** Drop power that no longer fits after damage or ion. @param {Ship} ship */
export function clampPower(ship) {
  for (const s of ship.systems.values()) {
    if (SUBSYSTEMS.has(s.name)) continue;
    if (s.name === 'weapons') {
      for (let i = ship.weapons.length - 1; i >= 0 && weaponPower(ship) > capacity(s); i--) ship.weapons[i].powered = false;
    } else if (s.name === 'drones') {
      for (let i = ship.drones.length - 1; i >= 0 && dronePower(ship) > capacity(s); i--) ship.drones[i].powered = false;
    } else if (s.power > capacity(s)) s.power = capacity(s);
  }
  ship.shieldLayers = Math.min(ship.shieldLayers, maxShieldLayers(ship));
}

/** Fill power greedily in a fixed priority order. @param {Ship} ship */
export function autoPower(ship) {
  for (const s of ship.systems.values()) if (!SUBSYSTEMS.has(s.name)) s.power = 0;
  for (const w of ship.weapons) w.powered = false;
  const wasOut = ship.drones.map((d) => d.powered);
  for (const d of ship.drones) d.powered = false;
  if (ship.side === 'player') ship.drones.forEach((d, i) => { if (wasOut[i]) d.deployed = true; });
  const order = [...POWER_ORDER, ...ship.systems.keys()];
  const seen = new Set();
  for (const name of order) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (name === 'weapons') {
      ship.weapons.forEach((_, i) => setWeaponPower(ship, i, true));
      continue;
    }
    if (name === 'drones') {
      // Keep drones that are already out; launch others only when the AI decides.
      ship.drones.forEach((d, i) => { if (d.deployed && ship.side === 'enemy') setDronePower(ship, i, true); });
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

/** Is someone standing at this system's station? @param {Ship} ship @param {string} name */
export function manned(ship, name) {
  const s = ship.systems.get(name);
  if (!s || s.room < 0) return false;
  return crewIn(ship.interior, s.room).length > 0;
}

/**
 * Best skill rank among crew manning a system, or -1 if nobody is.
 * @param {Ship} ship @param {string} name @param {'pilot' | 'engines' | 'shields'} skill
 */
export function mannedSkill(ship, name, skill) {
  const s = ship.systems.get(name);
  if (!s || s.room < 0) return -1;
  const crew = crewIn(ship.interior, s.room);
  return crew.length ? Math.max(...crew.map((c) => skillLevel(c, skill))) : -1;
}

/** Give experience to whoever mans a system. @param {Ship} ship @param {string} name @param {'pilot' | 'engines' | 'shields'} skill */
function train(ship, name, skill) {
  const s = ship.systems.get(name);
  if (!s || s.room < 0) return;
  for (const c of crewIn(ship.interior, s.room)) c.xp[skill] += 1;
}

/** Percent chance to dodge. @param {Ship} ship */
export function evasion(ship) {
  const eng = ship.systems.get('engines');
  const pilot = ship.systems.get('pilot');
  if (!eng || !pilot || capacity(pilot) <= 0 || ship.dead) return 0;
  if (eng.power <= 0) return ship.cloakT > 0 ? RULES.cloakEvasion : 0;
  const table = RULES.engineEvasion;
  let base = table[Math.min(eng.power, table.length - 1)];
  const helm = manned(ship, 'pilot');
  if (!helm) base *= RULES.autopilot[Math.min(capacity(pilot), RULES.autopilot.length - 1)] ?? 0;
  if (!helm && base <= 0) return 0;
  let e = base + (ship.cloakT > 0 ? RULES.cloakEvasion : 0);
  const ps = mannedSkill(ship, 'pilot', 'pilot');
  const es = mannedSkill(ship, 'engines', 'engines');
  if (ps >= 0) e += RULES.mannedEvasion[ps];
  if (es >= 0) e += RULES.mannedEvasion[es];
  return Math.round(e);
}

/** Rooms that hold a system, by room id. @param {Ship} ship */
export function systemInRoom(ship, room) {
  for (const s of ship.systems.values()) if (s.room === room) return s;
  return null;
}

/**
 * A fight. The enemy can be null for trouble with no ship around (boarders, hazards).
 * @param {Ship} player @param {Ship | null} enemy @param {() => number} [rng] @returns {World}
 */
export function makeWorld(player, enemy, rng = Math.random) {
  return { ships: enemy ? [player, enemy] : [player], projectiles: [], events: [], time: 0, rng, hazard: null };
}

/** Normalize an environment name from event data. @param {string} type */
export function hazardKind(type) {
  const t = type.toLowerCase();
  if (t.includes('sun') || t.includes('flare') || t.includes('giant')) return 'sun';
  if (t.includes('asteroid')) return 'asteroid';
  if (t.includes('pulsar')) return 'pulsar';
  if (t.includes('storm')) return 'storm';
  if (t.includes('nebula')) return 'nebula';
  return '';
}

/** @param {[number, number]} range @param {() => number} rng */
const between = (range, rng) => range[0] + rng() * (range[1] - range[0]);

/** Start a hazard for this fight. @param {World} world @param {string} type */
export function setHazard(world, type) {
  const kind = hazardKind(type);
  if (!kind) return;
  const every = kind === 'sun' ? RULES.flareEverySec : kind === 'asteroid' ? RULES.asteroidEverySec : RULES.pulsarEverySec;
  world.hazard = { type: kind, next: world.time + between(/** @type {[number, number]} */ (every), world.rng), warned: false, count: 0 };
  // estimate: an ion storm halves reactor output for the fight.
  if (kind === 'storm') for (const s of world.ships) { s.reactorLoss = Math.floor(s.reactor / 2); clampReactor(s); }
}

/** Drop power that the reactor can no longer supply. @param {Ship} ship */
function clampReactor(ship) {
  while (freePower(ship) < 0) {
    const w = [...ship.weapons].reverse().find((x) => x.powered);
    if (w) { w.powered = false; continue; }
    const s = [...ship.systems.values()].reverse().find((x) => !SUBSYSTEMS.has(x.name) && x.name !== 'weapons' && x.power > 0);
    if (!s) break;
    s.power -= 1;
  }
}

/** @param {World} world @param {number} dt */
function stepHazard(world, dt) {
  const hz = world.hazard;
  if (!hz) return;
  if (hz.type === 'sun' && !hz.warned && hz.next - world.time <= RULES.flareWarnSec) {
    hz.warned = true;
    world.events.push({ type: 'flarewarn', ship: world.ships[0], t: world.time });
  }
  if (world.time < hz.next) return;
  const rng = world.rng;
  hz.count += 1;
  if (hz.type === 'sun') {
    for (const ship of world.ships) {
      if (ship.dead) continue;
      const rooms = [...ship.layout.rooms].sort(() => rng() - 0.5).slice(0, RULES.flareRooms);
      for (const r of rooms) {
        igniteRoom(ship.interior, r.id, rng);
        if (rng() < RULES.flareDamageChance) {
          ship.hull = Math.max(0, ship.hull - 1);
          const sys = systemInRoom(ship, r.id);
          if (sys) { sys.damage = Math.min(sys.level, sys.damage + 1); clampPower(ship); }
          if (ship.hull <= 0) destroy(world, ship, { ship, room: r.id, t: world.time });
        }
      }
    }
    world.events.push({ type: 'flare', ship: world.ships[0], t: world.time });
    hz.warned = false;
    hz.next = world.time + between(/** @type {[number, number]} */ (RULES.flareEverySec), rng);
  } else if (hz.type === 'asteroid') {
    const ship = world.ships[0];
    const r = ship.layout.rooms[Math.floor(rng() * ship.layout.rooms.length)];
    // Asteroids behave like a 1 damage shot: a shield layer stops one.
    if (r) resolve(world, { from: ship, to: ship, weapon: ASTEROID, weaponIndex: -1, room: r.id, t: 0, delay: 0, aim: { x: rng(), y: rng() } });
    hz.next = world.time + between(/** @type {[number, number]} */ (RULES.asteroidEverySec), rng);
  } else if (hz.type === 'pulsar') {
    for (const ship of world.ships) {
      const sys = [...ship.systems.values()].filter((x) => !SUBSYSTEMS.has(x.name)).sort(() => rng() - 0.5).slice(0, RULES.pulsarSystems);
      // Ion amount follows the formula on the game wiki's hazard page: 1 + half the system's power.
      for (const x of sys) lockIon(ship, x, 1 + Math.floor(0.5 * x.power));
    }
    world.events.push({ type: 'pulsar', ship: world.ships[0], t: world.time });
    hz.next = world.time + between(/** @type {[number, number]} */ (RULES.pulsarEverySec), rng);
  } else hz.next = Infinity;
}

/** @type {WeaponBP} */
const ASTEROID = {
  name: 'ASTEROID', type: 'ASTEROID', title: 'Asteroid', short: 'Asteroid', damage: 1, shots: 1, sp: 0, missiles: 0,
  ion: 0, sysDamage: 0, persDamage: 0, cooldown: 1, power: 0, fireChance: 0, breachChance: 0, image: '', weaponArt: '',
  length: 0, cost: 0, rarity: 0, sounds: { launch: [], hitShip: [], hitShield: [], miss: [] }, radius: 0, chargeLevels: 0, boost: null,
};

/** @param {World} world @param {Ship} ship @returns {Ship | undefined} */
export function other(world, ship) {
  return world.ships.find((s) => s !== ship);
}

/** Living crew of one team, wherever they are. @param {World} world @param {'player' | 'enemy'} team */
export function teamCrew(world, team) {
  // Mind-controlled crew still belong to their own side for winning and losing.
  return world.ships.flatMap((s) => s.interior.crew.filter((c) => (c.origTeam ?? c.team) === team));
}

/** @param {Ship} ship */
export function cloakReady(ship) {
  const c = ship.systems.get('cloaking');
  return !!c && c.power > 0 && capacity(c) > 0 && ship.cloakT <= 0 && ship.cloakCd <= 0;
}

/** Turn on the cloak. @param {Ship} ship */
export function cloak(ship) {
  if (!cloakReady(ship)) return false;
  const c = /** @type {Sys} */ (ship.systems.get('cloaking'));
  ship.cloakT = RULES.cloakSec[Math.min(c.power, RULES.cloakSec.length - 1)] || 5;
  return true;
}

/**
 * What the player's sensors show: 0 nothing, 1 own rooms, 2 enemy rooms, 3 enemy weapon charge.
 * Manning raises the level by one; nebulas blind sensors.
 * @param {World} world @param {Ship} ship
 */
export function sensorLevel(world, ship) {
  if (world.hazard?.type === 'nebula') return 0;
  const s = ship.systems.get('sensors');
  if (!s || capacity(s) <= 0) return 0;
  return Math.min(3, capacity(s) + (manned(ship, 'sensors') ? 1 : 0));
}

/** @param {Ship} ship */
export function teleportReady(ship) {
  const t = ship.systems.get('teleporter');
  return !!t && t.power > 0 && capacity(t) > 0 && ship.teleT >= 1;
}

/**
 * Beam own crew standing in the teleporter room to a room on the other ship.
 * Teleporters ignore shields.
 * @param {World} world @param {Ship} ship @param {number} room
 */
export function teleportSend(world, ship, room) {
  const foe = other(world, ship);
  const t = ship.systems.get('teleporter');
  if (!foe || foe.dead || !t || !teleportReady(ship)) return 0;
  const going = crewIn(ship.interior, t.room, ship.side).slice(0, RULES.teleportMax);
  let n = 0;
  for (const c of going) if (transferCrew(ship.interior, foe.interior, c, room)) n++;
  if (n) ship.teleT = 0;
  return n;
}

/** Bring own crew back from the other ship. @param {World} world @param {Ship} ship */
export function teleportRecall(world, ship) {
  const foe = other(world, ship);
  const t = ship.systems.get('teleporter');
  if (!foe || !t || !teleportReady(ship)) return 0;
  const away = foe.interior.crew.filter((c) => c.team === ship.side).slice(0, RULES.teleportMax);
  let n = 0;
  for (const c of away) if (transferCrew(foe.interior, ship.interior, c, t.room)) n++;
  if (n) ship.teleT = 0;
  return n;
}

/** Bring every crew member home once a fight is over. @param {World} world */
export function gatherCrew(world) {
  for (const ship of world.ships) {
    const foe = other(world, ship);
    if (!foe) continue;
    for (const c of [...foe.interior.crew]) {
      if (c.team !== ship.side) continue;
      const room = ship.systems.get('teleporter')?.room ?? ship.layout.rooms[0]?.id ?? 0;
      transferCrew(foe.interior, ship.interior, c, room);
    }
  }
}

/**
 * Current cooldown, damage and shots, including chain boosts. Blueprint
 * boosts add their amount for each consecutive volley, up to their count.
 * @param {Weapon} w
 */
export function weaponStats(w) {
  const b = w.bp.boost;
  const k = Math.min(w.boosts ?? 0, b?.count ?? 0);
  let cooldown = w.bp.cooldown, damage = w.bp.damage, shots = w.bp.shots;
  if (b && k) {
    if (b.type === 'cooldown') cooldown = Math.max(0.5, cooldown - b.amount * k);
    else if (b.type === 'damage') damage += b.amount * k;
    else if (b.type === 'shots' || b.type === 'shoots') shots += b.amount * k;
  }
  return { cooldown, damage, shots };
}

/** Full charge time: charge weapons hold several levels of one cooldown each. @param {Weapon} w */
export function fullCharge(w) {
  return weaponStats(w).cooldown * Math.max(1, w.bp.chargeLevels || 1);
}

/** Charges a charge weapon holds right now. @param {Weapon} w */
export function storedCharges(w) {
  return Math.min(w.bp.chargeLevels || 1, Math.floor(w.charge / weaponStats(w).cooldown + 1e-9));
}

/**
 * Fire a charge weapon before it is full, using the charges it has.
 * @param {World} world @param {Ship} ship @param {number} i
 */
export function fireEarly(world, ship, i) {
  const w = ship.weapons[i];
  if (!w || !w.powered || (w.bp.chargeLevels || 1) <= 1 || w.target === null) return false;
  if (storedCharges(w) < 1 || ship.missiles < w.bp.missiles) return false;
  fire(world, ship, i);
  return true;
}

/** @param {Weapon} w @param {Ship} ship */
export function weaponReady(w, ship) {
  return w.powered && w.charge >= fullCharge(w) && ship.missiles >= w.bp.missiles;
}

/** @param {World} world @param {Ship} ship @param {number} i */
function fire(world, ship, i) {
  const w = ship.weapons[i];
  const target = other(world, ship);
  if (w.target === null || !target || target.dead) return;
  ship.missiles -= w.bp.missiles;
  const st = weaponStats(w);
  const isBeam = w.bp.type === 'BEAM';
  // Charge weapons fire one volley per stored charge level.
  const volleys = Math.max(1, Math.min(w.bp.chargeLevels || 1, Math.floor(w.charge / st.cooldown + 1e-9)));
  const shots = isBeam ? 1 : st.shots * volleys;
  for (let k = 0; k < shots; k++) {
    /** @type {Projectile} */
    const p = {
      from: ship, to: target, weapon: w.bp, weaponIndex: i, room: w.target,
      t: 0, delay: k * RULES.shotSpacingSec, damage: st.damage,
      aim: { x: 0.25 + world.rng() * 0.5, y: 0.25 + world.rng() * 0.5 },
    };
    if (w.bp.radius > 0) {
      // game: radius weapons (flak) land anywhere in a circle around the target room.
      const a = world.rng() * Math.PI * 2, r = Math.sqrt(world.rng()) * w.bp.radius;
      p.offset = { x: Math.cos(a) * r, y: Math.sin(a) * r };
    }
    world.projectiles.push(p);
  }
  if (w.bp.boost) w.boosts = Math.min((w.boosts ?? 0) + 1, w.bp.boost.count);
  w.charge = 0;
  w.fireT = 0.35;
  world.events.push({ type: 'fire', ship, weapon: w.bp, t: world.time });
  if (ship.cloakT > 0) {
    const c = ship.systems.get('cloaking');
    ship.cloakT -= (RULES.cloakSec[Math.min(c?.power ?? 1, RULES.cloakSec.length - 1)] || 5) * RULES.cloakFirePenalty;
  }
  if (!ship.autofire) w.target = null;
}

/** @param {World} world @param {Projectile} p */
function resolve(world, p) {
  const ship = p.to;
  const w = p.weapon;
  if (p.offset) {
    const r = ship.layout.rooms.find((rm) => rm.id === p.room);
    if (r) {
      const x = (r.x + r.w / 2) * TILE + p.offset.x, y = (r.y + r.h / 2) * TILE + p.offset.y;
      const hitRoom = ship.layout.rooms.find((rm) => x >= rm.x * TILE && x < (rm.x + rm.w) * TILE && y >= rm.y * TILE && y < (rm.y + rm.h) * TILE);
      if (!hitRoom) {
        world.events.push({ type: 'miss', ship, room: p.room, weapon: w, t: world.time, aim: p.aim });
        return;
      }
      p.room = hitRoom.id;
    }
  }
  const ev = { ship, room: p.room, weapon: w, t: world.time, aim: p.aim };
  if (ship.dead) return;
  // Beams cannot be dodged.
  if (w.type !== 'BEAM' && world.rng() * 100 < evasion(ship)) {
    train(ship, 'pilot', 'pilot');
    train(ship, 'engines', 'engines');
    world.events.push({ ...ev, type: 'miss' });
    return;
  }
  const layers = Math.max(0, ship.shieldLayers - w.sp);
  let damage = p.damage ?? w.damage;
  if (w.type === 'BEAM') {
    damage = Math.max(0, (p.damage ?? w.damage) - layers);
    if (damage <= 0) {
      world.events.push({ ...ev, type: 'shield' });
      return;
    }
  } else if (w.type !== 'BOMB' && layers > 0) {
    ship.shieldLayers -= 1;
    ship.shieldCharge = 0;
    train(ship, 'shields', 'shields');
    if (w.ion > 0) lockIon(ship, ship.systems.get('shields'), w.ion);
    world.events.push({ ...ev, type: 'shield' });
    return;
  }
  ship.hull = Math.max(0, ship.hull - damage);
  const it = ship.interior;
  if (damage > 0 || w.persDamage > 0) hurtRoom(it, p.room, INTERIOR.hitCrewDamage * (damage + w.persDamage));
  if (world.rng() < w.fireChance / 10) igniteRoom(it, p.room, world.rng);
  if (w.type !== 'BEAM' && world.rng() < w.breachChance / 10) breachRoom(it, p.room, world.rng);
  const sys = systemInRoom(ship, p.room);
  if (sys) {
    const sd = damage > 0 || w.sysDamage > 0 ? damage + w.sysDamage : 0;
    if (sd > 0) sys.damage = Math.min(sys.level, sys.damage + sd);
    if (w.ion > 0) lockIon(ship, sys, w.ion);
    clampPower(ship);
  }
  world.events.push({ ...ev, type: 'hit', amount: damage });
  if (ship.hull <= 0) destroy(world, ship, ev);
}

/** A ship breaks apart; anyone from the other side still aboard is lost. @param {World} world @param {Ship} ship @param {any} ev */
function destroy(world, ship, ev) {
  ship.dead = true;
  for (const d of ship.drones) d.powered = false;
  ship.lostBy = 'hull';
  ship.interior.crew = ship.interior.crew.filter((c) => c.team === ship.side);
  world.events.push({ ...ev, type: 'destroyed' });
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
  stepHazard(world, dt);
  for (const ship of world.ships) {
    if (ship.dead) {
      ship.deadT += dt;
      continue;
    }
    if (ship.side === 'enemy' && ai) ai(world, ship, dt);
    // Shields
    const maxL = maxShieldLayers(ship);
    if (ship.shieldLayers < maxL) {
      const ss = mannedSkill(ship, 'shields', 'shields');
      ship.shieldCharge += dt * (ss >= 0 ? 1 + RULES.mannedShield[ss] : 1) * (1 + augBonus(ship, 'shieldRate'));
      const lt = RULES.shieldLayerSec;
      if (ship.shieldCharge >= lt[Math.min(ship.shieldLayers, lt.length - 1)]) {
        ship.shieldCharge = 0;
        ship.shieldLayers++;
      }
    } else ship.shieldCharge = 0;
    // FTL drive: needs someone in the piloting room and powered engines.
    const eng = ship.systems.get('engines');
    const pilotSys = ship.systems.get('pilot');
    if (eng && eng.power > 0 && pilotSys && capacity(pilotSys) > 0 && pilotSys.room >= 0
      && ship.interior.crew.some((c) => ship.interior.tiles[c.tile].room === pilotSys.room)) {
      const es = mannedSkill(ship, 'engines', 'engines');
      const rate = (1 + RULES.ftlPerEngineLevel * (eng.power - 1)) * (es >= 0 ? 1 + RULES.ftlManned[es] : 1) * (1 + augBonus(ship, 'ftlRate'));
      // game: with no enemy ship around (only hazards or boarders) the base charge time is 23 s.
      const base = other(world, ship) ? RULES.ftlBaseSec : 23;
      ship.ftl = Math.min(1, ship.ftl + (dt * rate) / base);
    }
    // Backup battery
    if (ship.batteryT > 0) {
      ship.batteryT -= dt;
      if (ship.batteryT <= 0) { ship.batteryT = 0; ship.batteryCd = RULES.batteryCooldownSec; }
    } else if (ship.batteryCd > 0) ship.batteryCd = Math.max(0, ship.batteryCd - dt);
    // Power that is no longer there (battery ran out, a Zoltan walked away) comes off systems.
    if (freePower(ship) < 0) clampReactor(ship);
    // Clone bay
    const cb = ship.systems.get('clonebay');
    if (ship.clones.length && cb && cb.power > 0 && capacity(cb) > 0) {
      for (const q of ship.clones) q.t -= dt;
      for (const q of ship.clones.filter((x) => x.t <= 0)) {
        const back = addCrew(ship.interior, q.c.cls, cb.room, q.c.name, ship.side);
        if (back) {
          back.xp = { pilot: q.c.xp.pilot * RULES.cloneXpKept, engines: q.c.xp.engines * RULES.cloneXpKept, shields: q.c.xp.shields * RULES.cloneXpKept };
          world.events.push({ type: 'cloned', ship, room: cb.room, t: world.time });
        }
      }
      ship.clones = ship.clones.filter((x) => x.t > 0);
    }
    // Hacking pulses knock systems out; power comes back when the pulse ends.
    for (const sys of ship.systems.values()) {
      const now = isPulsed(world, ship, sys.name);
      if (now && !sys.hacked) {
        sys.prePower = sys.power;
        sys.preWeapons = sys.name === 'weapons' ? ship.weapons.map((w) => w.powered) : undefined;
        sys.hacked = true;
        clampPower(ship);
      } else if (!now && sys.hacked) {
        sys.hacked = false;
        if (sys.name === 'weapons' && sys.preWeapons) sys.preWeapons.forEach((on, k) => { if (on) setWeaponPower(ship, k, true); });
        else if (!SUBSYSTEMS.has(sys.name)) setSystemPower(ship, sys.name, sys.prePower ?? 0);
      }
    }
    ship.interior.lockRoom = lockedRoom(world, ship);
    ship.interior.lockTeam = ship.side;
    stepHacking(world, ship, dt, clampPower);
    // Ion wears off
    for (const s of ship.systems.values()) {
      if (s.ion > 0) {
        s.ionT -= dt;
        if (s.ionT <= 0) {
          s.ion -= 1;
          s.ionT = s.ion > 0 ? RULES.ionSec : 0;
        }
      }
    }
    // Crew, oxygen, doors, fire, breaches
    const o2 = ship.systems.get('oxygen');
    const med = ship.systems.get('medbay');
    const died = stepInterior(ship, dt, world.rng, {
      o2Power: o2 && capacity(o2) > 0 ? o2.power : 0,
      medbayPower: med ? med.power : 0,
      medbayRoom: med ? med.room : -1,
      damageSystem: (room) => {
        const s = systemInRoom(ship, room);
        if (s && s.damage < s.level) {
          s.damage += 1;
          clampPower(ship);
        }
      },
      owner: ship.side,
      sabotage: (room, amount) => {
        const s = systemInRoom(ship, room);
        if (!s || s.damage >= s.level) return false;
        s.repairT -= amount;
        if (s.repairT <= -1) {
          s.repairT = 0;
          s.damage += 1;
          clampPower(ship);
          // game: a system wrecked by sabotage also costs a point of hull.
          if (s.damage >= s.level) {
            ship.hull = Math.max(0, ship.hull - 1);
            if (ship.hull <= 0) destroy(world, ship, { ship, room, t: world.time });
          }
        }
        return true;
      },
      repairSystem: (room, amount) => {
        if (room === ship.interior.lockRoom) amount *= HACK.lockedRepair;
        const s = systemInRoom(ship, room);
        if (!s || (s.damage <= 0 && s.repairT >= 0)) return false;
        if (s.repairT < 0) {
          s.repairT = Math.min(0, s.repairT + amount);
          return true;
        }
        if (s.damage <= 0) return false;
        s.repairT += amount;
        if (s.repairT >= 1) {
          s.repairT = 0;
          s.damage -= 1;
        }
        return true;
      },
    });
    if (ship.dead) continue;
    // The dead are cloned by their own ship's clone bay, if it has one.
    for (const c of died) {
      const owner = world.ships.find((x) => x.side === (c.origTeam ?? c.team));
      const bay = owner?.systems.get('clonebay');
      if (owner && !owner.dead && bay && c.cls !== 'drone') {
        c.team = /** @type {any} */ (c.origTeam ?? c.team);
        c.mindT = 0; c.origTeam = undefined; c.mindBy = undefined;
        owner.clones.push({ c, t: RULES.cloneSec[Math.min(bay.level, RULES.cloneSec.length - 1)] || 12 });
      }
    }
    if (!teamCrew(world, ship.side).length && !ship.clones.length) {
      ship.dead = true;
      ship.lostBy = 'crew';
      world.events.push({ type: 'crewlost', ship, t: world.time });
      continue;
    }
    // Cloak runs down, then recharges
    if (ship.cloakT > 0) {
      ship.cloakT -= dt;
      if (ship.cloakT <= 0) { ship.cloakT = 0; ship.cloakCd = RULES.cloakCooldownSec; }
    } else if (ship.cloakCd > 0) ship.cloakCd = Math.max(0, ship.cloakCd - dt);
    // Teleporter recharge
    const tele = ship.systems.get('teleporter');
    if (tele && tele.power > 0 && capacity(tele) > 0) {
      const sec = RULES.teleportSec[Math.min(capacity(tele), RULES.teleportSec.length - 1)] || 20;
      ship.teleT = Math.min(1, ship.teleT + dt / sec);
    }
    // Drones
    if (ship.drones.length) {
      stepDrones(world, ship, dt, {
        other: other(world, ship),
        launch: (from, weapon, room) => {
          const target = other(world, from);
          if (!target) return;
          world.projectiles.push({
            from, to: target, weapon, weaponIndex: -1, room, t: 0, delay: 0,
            aim: { x: 0.25 + world.rng() * 0.5, y: 0.25 + world.rng() * 0.5 },
          });
        },
        repair: (room, amount) => {
          const sys = systemInRoom(ship, room);
          if (!sys || sys.damage <= 0) return false;
          sys.repairT += amount;
          if (sys.repairT >= 1) { sys.repairT = 0; sys.damage -= 1; }
          return true;
        },
      });
    }
    // Weapons. A cloaked opponent stops them from charging.
    const foeCloaked = (other(world, ship)?.cloakT ?? 0) > 0;
    ship.weapons.forEach((w, i) => {
      w.fireT = Math.max(0, w.fireT - dt);
      if (w.powered && foeCloaked) { /* hold charge */ } else if (w.powered) w.charge = Math.min(fullCharge(w), w.charge + dt * (manned(ship, 'weapons') ? 1 + RULES.mannedChargeBonus : 1) * (1 + augBonus(ship, 'weaponRate')));
      else {
        w.charge = Math.max(0, w.charge - dt * RULES.depowerDrain);
        w.boosts = 0; // a chain weapon loses its build-up when unpowered
      }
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
