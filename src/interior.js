// @ts-check
// Life inside a ship: the tile grid, doors, oxygen, fire, breaches and crew.
// Rule numbers live in INTERIOR so they are easy to tune; they are
// approximations chosen for this engine, not values read from the game.

import { TILE } from './data.js';

export const INTERIOR = {
  crewSpeed: 1.6,          // tiles per second
  crewHp: 100,
  o2FillPerPower: 1.2,     // percent per second per oxygen power bar, every room
  o2Decay: 0.35,           // percent per second lost when oxygen is off
  o2BreachLeak: 7,         // percent per second per breached tile
  o2AirlockLeak: 25,       // percent per second through an open airlock
  o2DoorFlow: 1.5,         // how fast two rooms with an open door even out
  o2FireUse: 0.5,          // percent per second per burning tile
  suffocateBelow: 5,       // crew take damage below this oxygen percent
  suffocateDps: 6,
  fireMinO2: 10,           // game: fires die out below this oxygen percent
  closedDoorFireFactor: 1.75, // game: closed doors slow fire spread this many times
  fireSpreadChance: 0.06,  // per burning tile, per second
  fireCrewDps: 8,
  fireSystemSec: 9,        // burning tile-seconds per bar of system damage
  fireFightRate: 30,       // fire hp removed per crew per second
  breachRepairRate: 14,    // breach hp removed per crew per second
  hitCrewDamage: 15,       // game: crew hp lost per point of hull damage in the hit room
  medbayHealPerPower: 6.5, // hp per second per medbay power bar
  doorHoldSec: 0.7,        // a door stays open this long after crew pass
  laniusDrain: 2,          // estimate: oxygen percent per second each Lanius drains from its room
  repairSec: 6,            // crew-seconds to fix one damaged bar
  fightDps: 8,             // estimate: hand to hand damage per second, before race and skill
  sabotageSec: 9,          // estimate: crew-seconds for boarders to break one system bar
  combatSkillBonus: 0.1,   // game: +10% fighting damage per combat skill rank
};

/** Races with documented fighting multipliers; anything else fights at 1x. */
export const RACE_COMBAT = { mantis: 2, engi: 0.5 };

/**
 * Species traits by crew blueprint name, from community measurements and the
 * game wiki: health, walking speed relative to a human, repair speed, fire
 * immunity. Species not listed behave like humans.
 */
export const SPECIES = {
  human: { hp: 100, speed: 1, repair: 1 },
  engi: { hp: 100, speed: 1, repair: 2 },
  slug: { hp: 100, speed: 1, repair: 1 },
  energy: { hp: 70, speed: 1, repair: 1 },        // Zoltan
  mantis: { hp: 100, speed: 1.18, repair: 1 },
  rock: { hp: 150, speed: 0.51, repair: 1, fireproof: true },
  crystal: { hp: 125, speed: 0.81, repair: 1 },
  anaerobic: { hp: 100, speed: 0.85, repair: 1, noAir: true }, // Lanius: drain oxygen, need none
};

/** @param {string} cls */
export function species(cls) {
  return /** @type {{hp: number, speed: number, repair: number, fireproof?: boolean, noAir?: boolean}} */ (
    /** @type {any} */ (SPECIES)[cls] ?? SPECIES.human);
}

/**
 * @typedef {{i: number, room: number, tx: number, ty: number, n: number[]}} Tile
 * @typedef {{x: number, y: number, a: number, b: number, vertical: boolean, open: boolean, hold: number, t1: number, t2: number}} DoorState
 * @typedef {{
 *   id: number, cls: string, name: string, hp: number, maxHp: number, tile: number,
 *   x: number, y: number, path: number[], home: number, busy: string,
 *   xp: {pilot: number, engines: number, shields: number}, team: 'player' | 'enemy',
 *   mindT?: number, origTeam?: 'player' | 'enemy', mindBy?: 'player' | 'enemy',
 * }} CrewMember
 * @typedef {{tiles: Tile[], byKey: Map<string, number>, roomTiles: Map<number, number[]>,
 *   o2: Map<number, number>, fires: Map<number, number>, breaches: Map<number, number>,
 *   fireT: Map<number, number>, doors: DoorState[], crew: CrewMember[], nextCrewId: number,
 *   lockRoom?: number, lockTeam?: 'player' | 'enemy'}} Interior
 */

/** @typedef {import('./combat.js').Ship} Ship */
/** @typedef {import('./combat.js').World} World */

const key = (/** @type {number} */ x, /** @type {number} */ y) => `${x},${y}`;

/** @param {import('./data.js').Layout} layout @returns {Interior} */
export function buildInterior(layout) {
  /** @type {Tile[]} */
  const tiles = [];
  const byKey = new Map();
  /** @type {Map<number, number[]>} */
  const roomTiles = new Map();
  for (const r of layout.rooms) {
    const list = [];
    for (let dy = 0; dy < r.h; dy++) {
      for (let dx = 0; dx < r.w; dx++) {
        const t = { i: tiles.length, room: r.id, tx: r.x + dx, ty: r.y + dy, n: [] };
        tiles.push(t);
        byKey.set(key(t.tx, t.ty), t.i);
        list.push(t.i);
      }
    }
    roomTiles.set(r.id, list);
  }
  // Walk links inside a room.
  for (const t of tiles) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const j = byKey.get(key(t.tx + dx, t.ty + dy));
      if (j !== undefined && tiles[j].room === t.room) t.n.push(j);
    }
  }
  /** @type {DoorState[]} */
  const doors = layout.doors.map((d) => {
    const [ax, ay] = d.vertical ? [d.x - 1, d.y] : [d.x, d.y - 1];
    return {
      ...d, open: false, hold: 0,
      t1: byKey.get(key(ax, ay)) ?? -1,
      t2: byKey.get(key(d.x, d.y)) ?? -1,
    };
  }).filter((d) => d.t1 >= 0 || d.t2 >= 0);
  const o2 = new Map(layout.rooms.map((r) => [r.id, 100]));
  return { tiles, byKey, roomTiles, o2, fires: new Map(), breaches: new Map(), fireT: new Map(), doors, crew: [], nextCrewId: 1 };
}

/** Is a door between two rooms (not to space)? @param {DoorState} d */
export const isAirlock = (d) => d.t1 < 0 || d.t2 < 0;
/** @param {DoorState} d */
export const doorOpen = (d) => d.open || d.hold > 0;

/** Tile center in ship pixels. @param {Interior} it @param {number} i */
export function tileCenter(it, i) {
  const t = it.tiles[i];
  return { x: (t.tx + 0.5) * TILE, y: (t.ty + 0.5) * TILE };
}

/** Door center in ship pixels. @param {DoorState} d */
export function doorCenter(d) {
  return d.vertical ? { x: d.x * TILE, y: (d.y + 0.5) * TILE } : { x: (d.x + 0.5) * TILE, y: d.y * TILE };
}

/** @param {Interior} it @param {number} a @param {number} b */
function doorBetween(it, a, b) {
  return it.doors.find((d) => (d.t1 === a && d.t2 === b) || (d.t1 === b && d.t2 === a));
}

/** Neighbors including through doors (crew can open any interior door). @param {Interior} it @param {number} i */
function walkNeighbors(it, i) {
  const out = [...it.tiles[i].n];
  for (const d of it.doors) {
    if (isAirlock(d)) continue;
    if (d.t1 === i) out.push(d.t2);
    else if (d.t2 === i) out.push(d.t1);
  }
  return out;
}

/** Shortest walk from a tile to a goal tile, as a list of tiles after the start. @param {Interior} it @param {number} from @param {number} to */
export function findPath(it, from, to) {
  if (from === to) return [];
  const prev = new Map([[from, -1]]);
  const queue = [from];
  while (queue.length) {
    const c = /** @type {number} */ (queue.shift());
    for (const n of walkNeighbors(it, c)) {
      if (prev.has(n)) continue;
      prev.set(n, c);
      if (n === to) {
        const path = [n];
        let p = c;
        while (p !== from) {
          path.unshift(p);
          p = /** @type {number} */ (prev.get(p));
        }
        return path;
      }
      queue.push(n);
    }
  }
  return null;
}

/** Where crew is standing or heading. @param {CrewMember} c */
const destTile = (c) => (c.path.length ? c.path[c.path.length - 1] : c.tile);

/** A free tile in a room, nearest the crew member if possible. @param {Interior} it @param {number} room @param {CrewMember | null} who */
function freeTile(it, room, who) {
  const tiles = it.roomTiles.get(room) ?? [];
  const taken = new Set(it.crew.filter((c) => c !== who).map(destTile));
  return tiles.find((t) => !taken.has(t)) ?? null;
}

/** Order a crew member to a room. Returns false if the room is full or unreachable. @param {Interior} it @param {CrewMember} c @param {number} room */
export function orderMove(it, c, room) {
  if (it.tiles[destTile(c)].room === room) return true;
  // A hacking drone locks the ship's own crew out of its room.
  if (room === it.lockRoom && c.team === it.lockTeam) return false;
  const goal = freeTile(it, room, c);
  if (goal === null) return false;
  const start = c.path.length ? c.path[0] : c.tile;
  const p = findPath(it, start, goal);
  if (!p) return false;
  c.path = c.path.length ? [start, ...p] : p;
  return true;
}

/**
 * Put crew aboard.
 * @param {Interior} it @param {string} cls @param {number} room @param {string} name
 * @param {'player' | 'enemy'} [team]
 */
export function addCrew(it, cls, room, name, team = 'player') {
  const tile = freeTile(it, room, null) ?? it.tiles.find((t) => !it.crew.some((c) => destTile(c) === t.i))?.i;
  if (tile === undefined) return null;
  const p = tileCenter(it, tile);
  const sp = species(cls);
  /** @type {CrewMember} */
  const c = {
    id: it.nextCrewId++, cls, name, hp: sp.hp, maxHp: sp.hp,
    tile, x: p.x, y: p.y, path: [], home: room, busy: '', xp: { pilot: 0, engines: 0, shields: 0 }, team,
  };
  it.crew.push(c);
  return c;
}

/** Room a crew member is in right now. @param {Interior} it @param {CrewMember} c */
export const crewRoom = (it, c) => it.tiles[c.tile].room;

// game: experience needed per skill rank (two ranks per skill); humans learn a little faster.
export const SKILL_XP = { pilot: [15, 13], engines: [15, 13], shields: [55, 50] };

/** Skill rank 0 to 2. @param {CrewMember} c @param {'pilot' | 'engines' | 'shields'} skill */
export function skillLevel(c, skill) {
  const need = SKILL_XP[skill][c.cls === 'human' ? 1 : 0];
  return Math.min(2, Math.floor(c.xp[skill] / need));
}

/** Crew standing still in a room, optionally of one team. @param {Interior} it @param {number} room @param {'player' | 'enemy'} [team] */
export function crewIn(it, room, team) {
  return it.crew.filter((c) => !c.path.length && crewRoom(it, c) === room && (!team || c.team === team));
}

/** Move a crew member to another ship (teleporting). @param {Interior} from @param {Interior} to @param {CrewMember} c @param {number} room */
export function transferCrew(from, to, c, room) {
  const tiles = to.roomTiles.get(room) ?? [];
  const taken = new Set(to.crew.map(destTile));
  const tile = tiles.find((t) => !taken.has(t)) ?? tiles[0];
  if (tile === undefined) return false;
  from.crew = from.crew.filter((m) => m !== c);
  const p = tileCenter(to, tile);
  c.tile = tile; c.x = p.x; c.y = p.y; c.path = [];
  to.crew.push(c);
  return true;
}

/** @param {Interior} it @param {number} room */
export function roomHasTrouble(it, room) {
  const tiles = it.roomTiles.get(room) ?? [];
  return tiles.some((t) => it.fires.has(t) || it.breaches.has(t));
}

/** Toggle one door. @param {Interior} it @param {number} i @param {boolean} [open] */
export function setDoor(it, i, open) {
  const d = it.doors[i];
  if (d) d.open = open ?? !d.open;
}

/** @param {Interior} it @param {boolean} open @param {boolean} includeAirlocks */
export function setAllDoors(it, open, includeAirlocks) {
  for (const d of it.doors) if (!isAirlock(d) || includeAirlocks || !open) d.open = open;
}

/** Start a fire on a tile in a room. @param {Interior} it @param {number} room @param {() => number} rng */
export function igniteRoom(it, room, rng) {
  const tiles = (it.roomTiles.get(room) ?? []).filter((t) => !it.fires.has(t));
  if (!tiles.length || (it.o2.get(room) ?? 0) < INTERIOR.fireMinO2) return;
  it.fires.set(tiles[Math.floor(rng() * tiles.length)], 100);
}

/** Tear a hole in a room. @param {Interior} it @param {number} room @param {() => number} rng */
export function breachRoom(it, room, rng) {
  const tiles = (it.roomTiles.get(room) ?? []).filter((t) => !it.breaches.has(t));
  if (!tiles.length) return;
  it.breaches.set(tiles[Math.floor(rng() * tiles.length)], 100);
}

/** Hurt everyone in a room. @param {Interior} it @param {number} room @param {number} amount */
export function hurtRoom(it, room, amount) {
  for (const c of it.crew) if (crewRoom(it, c) === room) c.hp -= amount;
}

/**
 * Advance one ship's interior.
 * @param {Ship} ship @param {number} dt @param {() => number} rng
 * @param {{o2Power: number, medbayPower: number, medbayRoom: number,
 *   damageSystem: (room: number) => void, repairSystem: (room: number, amount: number) => boolean,
 *   sabotage: (room: number, amount: number) => boolean, owner: 'player' | 'enemy'}} hooks
 */
export function stepInterior(ship, dt, rng, hooks) {
  const it = ship.interior;
  // ---- crew movement
  for (const c of it.crew) {
    if (!c.path.length) {
      const p = tileCenter(it, c.tile);
      c.x = p.x; c.y = p.y;
      continue;
    }
    const next = c.path[0];
    const goal = tileCenter(it, next);
    const dx = goal.x - c.x, dy = goal.y - c.y;
    const dist = Math.hypot(dx, dy);
    const stepLen = INTERIOR.crewSpeed * species(c.cls).speed * TILE * dt;
    const d = doorBetween(it, c.tile, next);
    if (d) d.hold = INTERIOR.doorHoldSec;
    if (dist <= stepLen) {
      c.x = goal.x; c.y = goal.y;
      c.tile = next;
      c.path.shift();
    } else {
      c.x += (dx / dist) * stepLen;
      c.y += (dy / dist) * stepLen;
    }
  }
  for (const d of it.doors) d.hold = Math.max(0, d.hold - dt);

  // ---- oxygen
  const rooms = [...it.o2.keys()];
  for (const r of rooms) {
    let v = it.o2.get(r) ?? 0;
    v += hooks.o2Power > 0 ? INTERIOR.o2FillPerPower * hooks.o2Power * dt : -INTERIOR.o2Decay * dt;
    for (const c of it.crew) if (!c.path.length && species(c.cls).noAir && it.tiles[c.tile].room === r) v -= INTERIOR.laniusDrain * dt;
    for (const t of it.roomTiles.get(r) ?? []) {
      if (it.breaches.has(t)) v -= INTERIOR.o2BreachLeak * dt;
      if (it.fires.has(t)) v -= INTERIOR.o2FireUse * dt;
    }
    it.o2.set(r, v);
  }
  for (const d of it.doors) {
    if (!doorOpen(d)) continue;
    if (isAirlock(d)) {
      const r = it.tiles[d.t1 >= 0 ? d.t1 : d.t2].room;
      it.o2.set(r, (it.o2.get(r) ?? 0) - INTERIOR.o2AirlockLeak * dt);
      continue;
    }
    const ra = it.tiles[d.t1].room, rb = it.tiles[d.t2].room;
    if (ra === rb) continue;
    const a = it.o2.get(ra) ?? 0, b = it.o2.get(rb) ?? 0;
    const sa = (it.roomTiles.get(ra) ?? [1]).length, sb = (it.roomTiles.get(rb) ?? [1]).length;
    const flow = (a - b) * Math.min(0.5, INTERIOR.o2DoorFlow * dt);
    it.o2.set(ra, a - flow * (sb / (sa + sb)) * 2);
    it.o2.set(rb, b + flow * (sa / (sa + sb)) * 2);
  }
  for (const r of rooms) it.o2.set(r, Math.max(0, Math.min(100, it.o2.get(r) ?? 0)));

  // ---- fire
  for (const [t, hp] of [...it.fires]) {
    const room = it.tiles[t].room;
    if ((it.o2.get(room) ?? 0) < INTERIOR.fireMinO2) {
      const left = hp - 40 * dt;
      if (left <= 0) it.fires.delete(t);
      else it.fires.set(t, left);
      continue;
    }
    if (hp < 100) it.fires.set(t, Math.min(100, hp + 10 * dt));
    if (rng() < INTERIOR.fireSpreadChance * dt) {
      /** @type {{n: number, slow: boolean}[]} */
      const opts = it.tiles[t].n.map((n) => ({ n, slow: false }));
      for (const d of it.doors) {
        if (isAirlock(d)) continue;
        if (d.t1 === t) opts.push({ n: d.t2, slow: !doorOpen(d) });
        else if (d.t2 === t) opts.push({ n: d.t1, slow: !doorOpen(d) });
      }
      const pick = opts[Math.floor(rng() * opts.length)];
      const passes = pick && (!pick.slow || rng() < 1 / INTERIOR.closedDoorFireFactor);
      if (pick && passes && !it.fires.has(pick.n) && (it.o2.get(it.tiles[pick.n].room) ?? 0) >= INTERIOR.fireMinO2) it.fires.set(pick.n, 60);
    }
    const ft = (it.fireT.get(room) ?? 0) + dt;
    if (ft >= INTERIOR.fireSystemSec) {
      hooks.damageSystem(room);
      it.fireT.set(room, 0);
    } else it.fireT.set(room, ft);
  }

  // ---- hand to hand fighting
  /** @type {Map<number, CrewMember[]>} */
  const byRoom = new Map();
  for (const c of it.crew) {
    if (c.path.length) continue;
    const r = crewRoom(it, c);
    byRoom.set(r, [...(byRoom.get(r) ?? []), c]);
  }
  const fighting = new Set();
  for (const crew of byRoom.values()) {
    for (const c of crew) {
      const foes = crew.filter((o) => o.team !== c.team && o.hp > 0);
      if (!foes.length) continue;
      const foe = foes[Math.floor(rng() * foes.length)];
      const race = RACE_COMBAT[/** @type {keyof typeof RACE_COMBAT} */ (c.cls)] ?? 1;
      foe.hp -= INTERIOR.fightDps * race * dt;
      fighting.add(c);
    }
  }

  // ---- crew work, hazards, healing
  for (const c of it.crew) {
    c.busy = '';
    const room = crewRoom(it, c);
    if (it.fires.has(c.tile) && !species(c.cls).fireproof) c.hp -= INTERIOR.fireCrewDps * dt;
    if ((it.o2.get(room) ?? 100) < INTERIOR.suffocateBelow && !species(c.cls).noAir) c.hp -= INTERIOR.suffocateDps * dt;
    if (c.team === hooks.owner && room === hooks.medbayRoom && hooks.medbayPower > 0) {
      c.hp = Math.min(c.maxHp, c.hp + INTERIOR.medbayHealPerPower * hooks.medbayPower * dt);
    }
    if (c.path.length) continue;
    if (fighting.has(c)) {
      c.busy = 'fight';
      continue;
    }
    if (c.team !== hooks.owner) {
      // Boarders wreck whatever system is in their room.
      if (hooks.sabotage(room, dt / INTERIOR.sabotageSec)) c.busy = 'sabotage';
      continue;
    }
    const tiles = it.roomTiles.get(room) ?? [];
    const fire = tiles.find((t) => it.fires.has(t));
    if (fire !== undefined) {
      const left = (it.fires.get(fire) ?? 0) - INTERIOR.fireFightRate * species(c.cls).repair * dt;
      if (left <= 0) it.fires.delete(fire);
      else it.fires.set(fire, left);
      c.busy = 'fire';
      continue;
    }
    const breach = tiles.find((t) => it.breaches.has(t));
    if (breach !== undefined) {
      const left = (it.breaches.get(breach) ?? 0) - INTERIOR.breachRepairRate * species(c.cls).repair * dt;
      if (left <= 0) it.breaches.delete(breach);
      else it.breaches.set(breach, left);
      c.busy = 'breach';
      continue;
    }
    if (hooks.repairSystem(room, (dt * species(c.cls).repair) / INTERIOR.repairSec)) c.busy = 'repair';
  }
  const dead = it.crew.filter((c) => c.hp <= 0);
  it.crew = it.crew.filter((c) => c.hp > 0);
  return dead;
}

/** Zoltan crew standing in a room, for free power. @param {Interior} it @param {number} room @param {'player' | 'enemy'} team */
export function zoltansIn(it, room, team) {
  if (room < 0) return 0;
  return it.crew.filter((c) => c.cls === 'energy' && c.team === team && !c.path.length && it.tiles[c.tile].room === room).length;
}

/** Nearest crew member to a ship-space point. @param {Interior} it @param {number} x @param {number} y @param {number} radius */
export function crewNear(it, x, y, radius) {
  let best = null, bd = radius;
  for (const c of it.crew) {
    const d = Math.hypot(c.x - x, c.y - y);
    if (d < bd) { bd = d; best = c; }
  }
  return best;
}

/** Nearest door to a ship-space point. @param {Interior} it @param {number} x @param {number} y @param {number} radius */
export function doorNear(it, x, y, radius) {
  let best = -1, bd = radius;
  it.doors.forEach((d, i) => {
    const p = doorCenter(d);
    const dd = Math.hypot(p.x - x, p.y - y);
    if (dd < bd) { bd = dd; best = i; }
  });
  return best;
}

/** Average oxygen weighted by room size. @param {Interior} it */
export function shipO2(it) {
  let sum = 0, n = 0;
  for (const [r, v] of it.o2) {
    const k = (it.roomTiles.get(r) ?? []).length;
    sum += v * k;
    n += k;
  }
  return n ? sum / n : 100;
}
