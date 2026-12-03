// @ts-check
// Enemy captain. Uses the same commands a player would.

import { RULES, autoPower, aim, systemInRoom, other, teleportReady, teleportSend, teleportRecall, cloak, cloakReady, setDronePower, batteryReady, startBattery } from './combat.js';
import { orderMove, crewRoom, roomHasTrouble, findPath, crewIn } from './interior.js';
import { launchHack, pulse, pulseReady, mindReady, mindControl, hackSystem } from './hacking.js';

/** @typedef {import('./combat.js').World} World */
/** @typedef {import('./combat.js').Ship} Ship */

/** @param {World} world @param {Ship} ship @param {number} dt */
export function enemyAI(world, ship, dt) {
  // Cloak as soon as a volley is on its way, if the cloak is ready.
  if (cloakReady(ship) && world.projectiles.some((p) => p.to === ship && p.delay <= 0)) cloak(ship);
  ship.aiT -= dt;
  if (ship.aiT > 0) return;
  ship.aiT = RULES.enemyThinkSec;
  ship.autofire = true;
  if (batteryReady(ship)) startBattery(ship);
  autoPower(ship);
  // Launch drones when there is power for them.
  ship.drones.forEach((d, i) => { if (!d.powered) setDronePower(ship, i, true); });
  crewAI(ship);
  const foe = other(world, ship);
  if (!foe) return;
  boarderAI(foe, ship.side);
  boardingAI(world, ship, foe);
  if (foe.dead) return;
  // Hack the foe's shields (or weapons), and pulse whenever possible.
  if (hackSystem(ship) && !ship.hack) launchHack(ship, foe, foe.systems.has('shields') ? 'shields' : 'weapons');
  if (pulseReady(ship)) pulse(ship);
  // Mind control someone in the foe's weapons or shields room, or a boarder.
  if (mindReady(ship)) {
    const boarder = ship.interior.crew.find((c) => c.team !== ship.side && c.cls !== 'slug' && !c.mindT);
    const rooms = ['weapons', 'shields'].map((n) => foe.systems.get(n)?.room);
    const target = boarder ?? foe.interior.crew.find((c) => c.team === foe.side && c.cls !== 'slug' && !c.mindT && rooms.includes(crewRoom(foe.interior, c)));
    if (target) mindControl(world, ship, target);
  }
  const rooms = foe.layout.rooms;
  if (!rooms.length) return;
  ship.weapons.forEach((w, i) => {
    if (!w.powered || w.target !== null) return;
    aim(ship, i, pickRoom(world, foe));
  });
}

/**
 * Send crew to fight fires, patch breaches and fix systems, keeping the
 * helm staffed; send them back to their posts when things are quiet.
 * @param {Ship} ship
 */
export function crewAI(ship) {
  const it = ship.interior;
  const mine = it.crew.filter((c) => c.team === ship.side);
  const helm = ship.systems.get('pilot')?.room ?? -1;
  /** @type {{room: number, score: number}[]} */
  const jobs = [];
  for (const [room] of it.o2) {
    const sys = systemInRoom(ship, room);
    let score = 0;
    const intruders = it.crew.filter((c) => c.team !== ship.side && crewRoom(it, c) === room).length;
    if (intruders) score += 4 + intruders;
    if (roomHasTrouble(it, room)) score += 3;
    if (sys && sys.damage > 0) score += sys.name === 'shields' || sys.name === 'oxygen' ? 2 : 1;
    if (score) jobs.push({ room, score });
  }
  jobs.sort((a, b) => b.score - a.score);
  const going = (/** @type {number} */ room) => mine.filter((c) => {
    const dest = c.path.length ? c.path[c.path.length - 1] : c.tile;
    return it.tiles[dest].room === room;
  }).length;
  for (const job of jobs) {
    if (going(job.room) >= 2) continue;
    // Nearest crew member who is not the only one at the helm.
    const helmCount = going(helm);
    let best = null, bestLen = Infinity;
    for (const c of mine) {
      const here = crewRoom(it, c);
      if (c.path.length || roomHasTrouble(it, here)) continue;
      if (crewIn(it, here).some((o) => o.team !== c.team)) continue;
      if (here === helm && helmCount <= 1) continue;
      if (here === job.room) continue;
      const tiles = it.roomTiles.get(job.room) ?? [];
      const p = tiles.length ? findPath(it, c.tile, tiles[0]) : null;
      if (p && p.length < bestLen) { bestLen = p.length; best = c; }
    }
    if (best) orderMove(it, best, job.room);
  }
  if (!jobs.length) {
    for (const c of mine) {
      if (!c.path.length && crewRoom(it, c) !== c.home) orderMove(it, c, c.home);
    }
  }
}

/**
 * Crew of `team` aboard a foreign ship: go wreck systems, preferring rooms
 * with fewer defenders.
 * @param {Ship} ship the ship they are aboard @param {'player' | 'enemy'} team
 */
export function boarderAI(ship, team) {
  const it = ship.interior;
  for (const c of it.crew) {
    if (c.team !== team || c.path.length) continue;
    const here = crewRoom(it, c);
    const sys = systemInRoom(ship, here);
    const busyHere = (sys && sys.damage < sys.level) || crewIn(it, here).some((o) => o.team !== team);
    if (busyHere) continue;
    const targets = [...ship.systems.values()].filter((s) => s.room >= 0 && s.damage < s.level)
      .sort((a, b) => crewIn(it, a.room, ship.side).length - crewIn(it, b.room, ship.side).length);
    for (const t of targets) if (orderMove(it, c, t.room)) break;
  }
}

/**
 * Send boarders across when the teleporter is ready; pull wounded ones back.
 * @param {World} world @param {Ship} ship @param {Ship} foe
 */
function boardingAI(world, ship, foe) {
  const t = ship.systems.get('teleporter');
  if (!t || t.room < 0 || foe.dead) return;
  const it = ship.interior;
  const home = it.crew.filter((c) => c.team === ship.side);
  const away = foe.interior.crew.filter((c) => c.team === ship.side);
  if (teleportReady(ship) && away.length && away.every((c) => c.hp < c.maxHp * 0.35)) {
    teleportRecall(world, ship);
    return;
  }
  if (away.length || home.length < 3) return;
  const pilotRoom = ship.systems.get('pilot')?.room;
  const ready = crewIn(it, t.room, ship.side);
  if (teleportReady(ship) && ready.length >= 2) {
    const sys = [...foe.systems.values()].filter((s) => s.room >= 0);
    const pick = sys[Math.floor(world.rng() * sys.length)];
    if (pick) teleportSend(world, ship, pick.room);
    return;
  }
  // Gather two crew (never the pilot) at the teleporter.
  const spare = home.filter((c) => crewRoom(it, c) !== pilotRoom && crewRoom(it, c) !== t.room && !c.path.length);
  for (const c of spare.slice(0, Math.max(0, 2 - ready.length))) orderMove(it, c, t.room);
}

/** Prefer shields, then weapons, then any system, then anything. @param {World} world @param {Ship} foe */
function pickRoom(world, foe) {
  const r = world.rng();
  const sys = (/** @type {string} */ n) => foe.systems.get(n)?.room;
  const shields = sys('shields');
  const weapons = sys('weapons');
  if (r < 0.4 && shields !== undefined && shields >= 0) return shields;
  if (r < 0.7 && weapons !== undefined && weapons >= 0) return weapons;
  const withSys = foe.layout.rooms.filter((rm) => systemInRoom(foe, rm.id));
  const pool = r < 0.9 && withSys.length ? withSys : foe.layout.rooms;
  return pool[Math.floor(world.rng() * pool.length)].id;
}
