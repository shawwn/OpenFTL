// @ts-check
// Enemy captain. Uses the same commands a player would.

import { RULES, autoPower, aim, systemInRoom } from './combat.js';

/** @typedef {import('./combat.js').World} World */
/** @typedef {import('./combat.js').Ship} Ship */

/** @param {World} world @param {Ship} ship @param {number} dt */
export function enemyAI(world, ship, dt) {
  ship.aiT -= dt;
  if (ship.aiT > 0) return;
  ship.aiT = RULES.enemyThinkSec;
  ship.autofire = true;
  autoPower(ship);
  const foe = world.ships[0] === ship ? world.ships[1] : world.ships[0];
  if (foe.dead) return;
  const rooms = foe.layout.rooms;
  if (!rooms.length) return;
  ship.weapons.forEach((w, i) => {
    if (!w.powered || w.target !== null) return;
    aim(ship, i, pickRoom(world, foe));
  });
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
