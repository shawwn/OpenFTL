// @ts-check
// Enemy captain. Uses the same commands a player would.

import { RULES, autoPower, aim, systemInRoom } from './combat.js';
import { orderMove, crewRoom, roomHasTrouble, findPath } from './interior.js';

/** @typedef {import('./combat.js').World} World */
/** @typedef {import('./combat.js').Ship} Ship */

/** @param {World} world @param {Ship} ship @param {number} dt */
export function enemyAI(world, ship, dt) {
  ship.aiT -= dt;
  if (ship.aiT > 0) return;
  ship.aiT = RULES.enemyThinkSec;
  ship.autofire = true;
  autoPower(ship);
  crewAI(ship);
  const foe = world.ships[0] === ship ? world.ships[1] : world.ships[0];
  if (foe.dead) return;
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
  const helm = ship.systems.get('pilot')?.room ?? -1;
  /** @type {{room: number, score: number}[]} */
  const jobs = [];
  for (const [room] of it.o2) {
    const sys = systemInRoom(ship, room);
    let score = 0;
    if (roomHasTrouble(it, room)) score += 3;
    if (sys && sys.damage > 0) score += sys.name === 'shields' || sys.name === 'oxygen' ? 2 : 1;
    if (score) jobs.push({ room, score });
  }
  jobs.sort((a, b) => b.score - a.score);
  const going = (/** @type {number} */ room) => it.crew.filter((c) => {
    const dest = c.path.length ? c.path[c.path.length - 1] : c.tile;
    return it.tiles[dest].room === room;
  }).length;
  for (const job of jobs) {
    if (going(job.room) >= 2) continue;
    // Nearest crew member who is not the only one at the helm.
    const helmCount = going(helm);
    let best = null, bestLen = Infinity;
    for (const c of it.crew) {
      const here = crewRoom(it, c);
      if (c.path.length || roomHasTrouble(it, here)) continue;
      if (here === helm && helmCount <= 1) continue;
      if (here === job.room) continue;
      const tiles = it.roomTiles.get(job.room) ?? [];
      const p = tiles.length ? findPath(it, c.tile, tiles[0]) : null;
      if (p && p.length < bestLen) { bestLen = p.length; best = c; }
    }
    if (best) orderMove(it, best, job.room);
  }
  if (!jobs.length) {
    for (const c of it.crew) {
      if (!c.path.length && crewRoom(it, c) !== c.home) orderMove(it, c, c.home);
    }
  }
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
