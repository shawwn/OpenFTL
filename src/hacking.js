// @ts-check
// Hacking and mind control.
//
// Hacking: a drone attaches to one enemy system. While attached, enemy crew
// are locked out of that room and its interior is visible. A hacking pulse
// knocks the system out for 4, 7 or 10 seconds by hacking power (game), then
// the system needs 20 seconds (game) before the next pulse. Some systems do
// something extra while pulsed: shields and weapon charge drain away because
// the system is offline, a pulsed medbay hurts the crew inside it (game), and
// a pulsed teleporter pulls that ship's boarders home (game).
//
// Mind control: one enemy crew member fights for you for a while. It needs
// sight of the target, and Slugs are immune (game). Durations are estimates.

import { transferCrew, crewRoom, INTERIOR } from './interior.js';

/** @typedef {import('./combat.js').Ship} Ship */
/** @typedef {import('./combat.js').World} World */

export const HACK = {
  pulseSec: [0, 4, 7, 10],   // game
  cooldownSec: 20,           // game
  flightSec: 1.5,            // estimate: drone travel time
  lockedRepair: 0.5,         // estimate: repair speed on the hacked system while attached
  mindSec: [0, 14, 20, 28],  // estimate: mind control duration by level
  mindCooldownSec: 20,       // estimate
  medbayHurtDps: 6.5,        // estimate: hacked medbay damage per second
};

/**
 * @typedef {{target: string, t: number, attached: boolean, pulseT: number, cd: number}} HackState
 */

/** @param {Ship} ship */
export function hackSystem(ship) {
  const s = ship.systems.get('hacking');
  return s && s.power > 0 && s.level - s.damage - s.ion > 0 ? s : null;
}

/**
 * Launch the hacking drone at a system on the other ship. Uses a drone part.
 * @param {Ship} ship @param {Ship} foe @param {string} sysName
 */
export function launchHack(ship, foe, sysName) {
  if (!hackSystem(ship) || ship.hack || !foe.systems.has(sysName)) return false;
  if (ship.droneParts <= 0) return false;
  ship.droneParts -= 1;
  ship.hack = { target: sysName, t: 0, attached: false, pulseT: 0, cd: 0 };
  return true;
}

/** @param {Ship} ship */
export function pulseReady(ship) {
  const h = ship.hack;
  return !!h && h.attached && h.pulseT <= 0 && h.cd <= 0 && !!hackSystem(ship);
}

/** Start a hacking pulse. @param {Ship} ship */
export function pulse(ship) {
  if (!pulseReady(ship)) return false;
  const h = /** @type {HackState} */ (ship.hack);
  const s = /** @type {any} */ (hackSystem(ship));
  h.pulseT = HACK.pulseSec[Math.min(s.power, HACK.pulseSec.length - 1)] || 4;
  return true;
}

/** Is this system being pulsed right now by the other ship? @param {World} world @param {Ship} ship @param {string} name */
export function isPulsed(world, ship, name) {
  const foe = world.ships.find((x) => x !== ship);
  return !!foe?.hack && foe.hack.attached && foe.hack.pulseT > 0 && foe.hack.target === name;
}

/** Room an attached hacking drone locks, or -1. @param {World} world @param {Ship} ship */
export function lockedRoom(world, ship) {
  const foe = world.ships.find((x) => x !== ship);
  if (!foe?.hack?.attached || !hackSystem(foe)) return -1;
  return ship.systems.get(foe.hack.target)?.room ?? -1;
}

/**
 * Advance hacking and mind control for one ship.
 * @param {World} world @param {Ship} ship @param {number} dt
 * @param {(ship: Ship) => void} clampPower
 */
export function stepHacking(world, ship, dt, clampPower) {
  const foe = world.ships.find((x) => x !== ship);
  const h = ship.hack;
  if (h && foe) {
    if (!h.attached) {
      h.t += dt;
      // A powered defense drone may shoot the hacking drone down (estimate: half the time).
      const guard = foe.drones.some((d) => d.powered && d.bp.type === 'DEFENSE');
      if (h.t >= HACK.flightSec) {
        if (guard && world.rng() < 0.5) {
          ship.hack = null;
          world.events.push({ type: 'intercept', ship: foe, t: world.time, room: foe.systems.get(h.target)?.room ?? 0 });
        } else {
          h.attached = true;
          world.events.push({ type: 'hacked', ship: foe, t: world.time, room: foe.systems.get(h.target)?.room ?? 0 });
        }
      }
    } else if (h.pulseT > 0) {
      h.pulseT -= dt;
      const sys = foe.systems.get(h.target);
      if (sys) {
        clampPower(foe);
        if (h.target === 'medbay') {
          for (const c of foe.interior.crew) if (c.team === foe.side && crewRoom(foe.interior, c) === sys.room) c.hp -= HACK.medbayHurtDps * dt;
        }
        if (h.target === 'teleporter') {
          // Pull the hacked ship's boarders back home.
          const home = foe.systems.get('teleporter')?.room ?? foe.layout.rooms[0]?.id ?? 0;
          for (const c of [...ship.interior.crew]) if (c.team === foe.side) transferCrew(ship.interior, foe.interior, c, home);
        }
        if (h.target === 'cloaking') foe.cloakT = 0;
        if (h.target === 'drones') for (const d of foe.drones) d.powered = false;
        if (h.target === 'hacking' && foe.hack) foe.hack.pulseT = 0;
      }
      if (h.pulseT <= 0) { h.pulseT = 0; h.cd = HACK.cooldownSec; }
    } else if (h.cd > 0) h.cd = Math.max(0, h.cd - dt);
  }
  // Mind control timers
  if (ship.mindCd > 0) ship.mindCd = Math.max(0, ship.mindCd - dt);
  for (const s of world.ships) {
    for (const c of s.interior.crew) {
      if (c.mindT && c.mindBy === ship.side) {
        c.mindT -= dt;
        if (c.mindT <= 0) {
          c.mindT = 0;
          c.team = /** @type {any} */ (c.origTeam ?? c.team);
          c.origTeam = undefined;
          c.mindBy = undefined;
        }
      }
    }
  }
}

/** @param {Ship} ship */
export function mindReady(ship) {
  const s = ship.systems.get('mind');
  return !!s && s.power > 0 && s.level - s.damage - s.ion > 0 && (ship.mindCd ?? 0) <= 0;
}

/**
 * Take over a crew member of the other side.
 * @param {World} world @param {Ship} ship @param {import('./interior.js').CrewMember} c
 */
export function mindControl(world, ship, c) {
  if (!mindReady(ship) || c.team === ship.side || c.cls === 'slug' || c.mindT) return false;
  const s = /** @type {any} */ (ship.systems.get('mind'));
  c.origTeam = c.team;
  c.team = ship.side;
  c.mindBy = ship.side;
  c.mindT = HACK.mindSec[Math.min(s.power, HACK.mindSec.length - 1)] || 14;
  c.path = [];
  ship.mindCd = HACK.mindCooldownSec;
  return true;
}

export { INTERIOR };
