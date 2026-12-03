// @ts-check
// Saving a run between visits. Saved only between beacons, never mid-fight,
// and only in this browser. The save records names from the player's data,
// so it is only offered again with the same data loaded.

import { makeShip, autoPower } from './combat.js';
import { addCrew } from './interior.js';

/** @typedef {import('./campaign.js').Run} Run */
/** @typedef {import('./data.js').GameData} GameData */

const KEY = 'openftl-run-v1';

/** A short fingerprint of the loaded data. @param {GameData} data */
function signature(data) {
  return `${data.ships.size}:${data.weapons.size}:${data.lists.size}`;
}

/** @param {Run} run */
export function saveRun(run) {
  if (run.over) return clearRun();
  const ship = run.ship;
  const it = ship.interior;
  const json = {
    sig: signature(run.data),
    ship: {
      bp: ship.bp.name, hull: ship.hull, maxHull: ship.maxHull, reactor: ship.reactor, missiles: ship.missiles,
      droneParts: ship.droneParts, augs: ship.augs,
      systems: [...ship.systems.values()].map((s) => [s.name, s.level]),
      weapons: ship.weapons.map((w) => w.bp.name),
      crew: it.crew.map((c) => ({ cls: c.cls, name: c.name, hp: c.hp, room: it.tiles[c.tile].room, home: c.home, xp: c.xp })),
    },
    run: {
      sectorIndex: run.sectorIndex, sectorTitle: run.sectorTitle, usedSectors: [...run.usedSectors],
      beacons: run.beacons, links: [...run.links].map(([k, v]) => [k, [...v]]), at: run.at,
      fuel: run.fuel, scrap: run.scrap, cargo: run.cargo, fleetX: run.fleetX,
      difficulty: run.difficulty, stats: run.stats,
    },
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(json));
  } catch {
    // storage unavailable; the run just won't resume
  }
}

export function clearRun() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
}

/** Saved run summary if one matches this data. @param {GameData} data */
export function savedRunInfo(data) {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (j.sig !== signature(data) || !data.ships.has(j.ship.bp)) return null;
    return j;
  } catch {
    return null;
  }
}

/**
 * Rebuild a run from a save.
 * @param {GameData} data @param {import('./events.js').EventDB} events @param {any} j @param {() => number} rng
 * @returns {Promise<Run | null>}
 */
export async function loadRun(data, events, j, rng) {
  const bp = data.ships.get(j.ship.bp);
  const lay = bp ? await data.layout(bp.layout) : null;
  if (!bp || !lay) return null;
  const ship = makeShip(data, bp, lay, 'player', rng);
  ship.hull = j.ship.hull;
  ship.maxHull = j.ship.maxHull;
  ship.reactor = j.ship.reactor;
  ship.missiles = j.ship.missiles;
  ship.droneParts = j.ship.droneParts ?? j.run.drones ?? ship.droneParts;
  if (Array.isArray(j.ship.augs)) ship.augs = j.ship.augs.filter((a) => data.augs.has(a));
  for (const [name, level] of j.ship.systems) {
    const s = ship.systems.get(name);
    if (s) s.level = level;
  }
  ship.weapons = j.ship.weapons.filter((n) => data.weapons.has(n)).map((n) => ({
    bp: /** @type {any} */ (data.weapons.get(n)), powered: false, charge: 0, target: null, fireT: 0,
  }));
  ship.interior.crew = [];
  for (const c of j.ship.crew) {
    const m = addCrew(ship.interior, c.cls, c.room, c.name);
    if (m) { m.hp = c.hp; m.home = c.home; if (c.xp) m.xp = { ...m.xp, ...c.xp }; }
  }
  autoPower(ship);
  const r = j.run;
  return {
    data, events, ship, rng,
    sectorIndex: r.sectorIndex, sectorTitle: r.sectorTitle, usedSectors: new Set(r.usedSectors),
    beacons: r.beacons, links: new Map(r.links.map(([k, v]) => [k, new Set(v)])), at: r.at,
    fuel: r.fuel, scrap: r.scrap, cargo: r.cargo, over: '', fleetX: r.fleetX ?? -0.3,
    difficulty: r.difficulty ?? 0, stats: r.stats ?? { jumps: 0, ships: 0, scrap: 0, crewLost: 0 },
  };
}
