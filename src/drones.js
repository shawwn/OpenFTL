// @ts-check
// Drones. Types, power and names come from the player's drone blueprints.
// How each type behaves is modeled here; timings are estimates unless marked.

import { INTERIOR, crewRoom, addCrew, breachRoom } from './interior.js';

/** @typedef {import('./combat.js').Ship} Ship */
/** @typedef {import('./combat.js').World} World */
/** @typedef {import('./data.js').DroneBP} DroneBP */
/** @typedef {import('./data.js').GameData} GameData */

export const DRONE = {
  combatCooldownSec: 3,     // estimate, used when the blueprint gives none
  defenseCheckSec: 1.2,     // estimate: how often a defense drone can take a shot
  repairRate: 1,            // estimate: repair work per second, like one crew member
  hullRepairSec: 4,         // estimate: seconds per hull point for a hull repair drone
  hullRepairMax: 5,         // estimate: hull points one hull repair drone restores before it runs dry
  boarderHp: 150,           // game: boarding drone health
};

/**
 * @typedef {{bp: DroneBP, weapon: any, powered: boolean, deployed: boolean, t: number, work: number, crewId: number, angle: number}} Drone
 */

/** @param {DroneBP} bp @param {any} [weapon] the weapon blueprint the drone fires, if any @returns {Drone} */
export function makeDrone(bp, weapon = null) {
  return { bp, weapon, powered: false, deployed: false, t: 0, work: 0, crewId: 0, angle: Math.random() * Math.PI * 2 };
}

/** @param {Ship} ship */
export function dronePower(ship) {
  return ship.drones.reduce((a, d) => a + (d.powered ? d.bp.power : 0), 0);
}

/** Drone types that work inside your own ship. @param {Drone} d */
export const internal = (d) => d.bp.type === 'BATTLE' || d.bp.type === 'REPAIR';

/**
 * Turn a drone on. The first launch in a fight uses a drone part.
 * @param {Ship} ship @param {number} i @param {number} capacityLeft drone system power not yet used
 * @param {number} reactorLeft
 */
export function powerDrone(ship, i, capacityLeft, reactorLeft) {
  const d = ship.drones[i];
  if (!d || d.powered) return !!d;
  if (d.bp.type === 'HACKING') return false; // not modeled yet
  if (d.bp.power > capacityLeft || d.bp.power > reactorLeft) return false;
  if (!d.deployed) {
    if (ship.droneParts <= 0) return false;
    ship.droneParts -= 1;
    d.deployed = true;
    d.work = 0;
  }
  d.powered = true;
  if (d.bp.type === 'DEFENSE') d.t = DRONE.defenseCheckSec; // ready to shoot as soon as it is out
  return true;
}

/** @param {Ship} ship @param {number} i */
export function unpowerDrone(ship, i) {
  const d = ship.drones[i];
  if (d) d.powered = false;
}

/** Projectiles a defense drone can stop. @param {Drone} d @param {string} type */
function canIntercept(d, type) {
  if (type === 'MISSILES' || type === 'BOMB' || type === 'ASTEROID') return true;
  // estimate: stronger defense drones (2+ power) also stop lasers and ion shots.
  return d.bp.power >= 2 && type === 'LASER';
}

/**
 * Advance one ship's drones.
 * @param {World} world @param {Ship} ship @param {number} dt
 * @param {{other: Ship | undefined, launch: (ship: Ship, weapon: any, room: number, drone: Drone) => void,
 *   repair: (room: number, amount: number) => boolean}} h
 */
export function stepDrones(world, ship, dt, h) {
  const foe = h.other;
  const it = ship.interior;
  for (const d of ship.drones) {
    if (!d.powered) continue;
    d.angle += dt * 0.8;
    const type = d.bp.type;
    if (type === 'COMBAT' || type === 'BEAM') {
      if (!foe || foe.dead || foe.cloakT > 0) continue;
      d.t += dt;
      const cd = d.bp.cooldown > 0 ? d.bp.cooldown : DRONE.combatCooldownSec;
      if (d.t < cd) continue;
      d.t = 0;
      const rooms = foe.layout.rooms;
      const room = rooms[Math.floor(world.rng() * rooms.length)]?.id;
      if (room === undefined) continue;
      const weapon = d.weapon || {
        name: d.bp.name, type: type === 'BEAM' ? 'BEAM' : 'LASER', title: d.bp.title, short: d.bp.short, damage: 1, shots: 1, sp: 0,
        missiles: 0, ion: 0, sysDamage: 0, persDamage: 0, cooldown: cd, power: 0, fireChance: 0, breachChance: 0,
        image: '', weaponArt: '', length: 0, cost: 0, rarity: 0,
        sounds: { launch: [], hitShip: [], hitShield: [], miss: [] }, radius: 0, chargeLevels: 0, boost: null,
      };
      h.launch(ship, weapon, room, d);
    } else if (type === 'DEFENSE') {
      d.t += dt;
      if (d.t < DRONE.defenseCheckSec) continue;
      const target = world.projectiles.find((p) => p.to === ship && p.delay <= 0 && p.t > 0.5 && canIntercept(d, p.weapon.type));
      if (!target) continue;
      d.t = 0;
      world.projectiles = world.projectiles.filter((p) => p !== target);
      world.events.push({ type: 'intercept', ship, t: world.time, room: target.room, aim: target.aim });
    } else if (type === 'REPAIR') {
      const sys = [...ship.systems.values()].find((s) => s.damage > 0 && s.room >= 0);
      if (sys) h.repair(sys.room, (dt * DRONE.repairRate) / INTERIOR.repairSec);
    } else if (type === 'BATTLE') {
      const foes = it.crew.filter((c) => c.team !== ship.side && !c.path.length);
      const victim = foes[0];
      if (victim) victim.hp -= INTERIOR.fightDps * dt;
    } else if (type === 'SHIP_REPAIR') {
      if (ship.hull >= ship.maxHull) continue;
      d.t += dt;
      if (d.t >= DRONE.hullRepairSec) {
        d.t = 0;
        ship.hull += 1;
        d.work += 1;
        if (d.work >= DRONE.hullRepairMax) { d.powered = false; d.deployed = false; }
      }
    } else if (type === 'BOARDER') {
      if (!foe || foe.dead) continue;
      if (!d.crewId) {
        const sys = [...foe.systems.values()].filter((s) => s.room >= 0);
        const room = sys[Math.floor(world.rng() * sys.length)]?.room ?? foe.layout.rooms[0]?.id ?? 0;
        const c = addCrew(foe.interior, 'drone', room, d.bp.short, ship.side);
        if (c) {
          c.hp = c.maxHp = DRONE.boarderHp;
          d.crewId = c.id;
          breachRoom(foe.interior, room, world.rng); // game: the drone breaches the room it lands in
        }
      } else if (!foe.interior.crew.some((c) => c.id === d.crewId)) {
        // destroyed: the drone is spent
        d.powered = false;
        d.deployed = false;
        d.crewId = 0;
      }
    }
  }
}

/** Where to draw an internal drone. @param {Ship} ship @param {Drone} d */
export function internalRoom(ship, d) {
  const it = ship.interior;
  if (d.bp.type === 'BATTLE') {
    const foe = it.crew.find((c) => c.team !== ship.side);
    if (foe) return crewRoom(it, foe);
  }
  if (d.bp.type === 'REPAIR') {
    const sys = [...ship.systems.values()].find((s) => s.damage > 0 && s.room >= 0);
    if (sys) return sys.room;
  }
  return ship.systems.get('drones')?.room ?? ship.layout.rooms[0]?.id ?? 0;
}
