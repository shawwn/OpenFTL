// Run with: npm test (generates the placeholder pack first)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openArchives } from '../src/archive.js';
import { GameData, parseLayoutTxt } from '../src/data.js';
import { parseXml, findAll } from '../src/xml.js';
import {
  makeShip, makeWorld, step, aim, setWeaponPower, setSystemPower, freePower, maxShieldLayers, evasion, RULES,
} from '../src/combat.js';
import { enemyAI } from '../src/ai.js';

const fx = new URL('./fixtures/', import.meta.url);
const blob = (p) => new Blob([readFileSync(new URL(p, fx))]);

test('lenient xml handles several roots, comments and stray closers', () => {
  const x = parseXml('<?xml version="1.0"?><!-- a -- b --><a n="1"/><b>t &amp; u</b></c><d><e x=\'2\'>hi</e></d>');
  assert.equal(x.children.length, 3);
  assert.equal(x.children[1].text, 't & u');
  assert.equal(findAll(x, 'e')[0].attrs.x, '2');
});

test('layout text parser', () => {
  const l = parseLayoutTxt('X_OFFSET\n2\nY_OFFSET\n1\nHORIZONTAL\n5\nELLIPSE\n10\n20\n3\n4\nROOM\n0\n1\n2\n2\n1\nDOOR\n3\n2\n0\n-1\n1\n');
  assert.deepEqual(l.offset, { x: 75, y: 35 });
  assert.deepEqual(l.rooms, [{ id: 0, x: 1, y: 2, w: 2, h: 1 }]);
  assert.deepEqual(l.doors, [{ x: 3, y: 2, a: 0, b: -1, vertical: true }]);
  assert.deepEqual(l.ellipse, { w: 10, h: 20, x: 3, y: 4 });
});

for (const [label, files] of [
  ['PKG ftl.dat', ['ftl.dat']],
  ['legacy data.dat + resource.dat', ['legacy/data.dat', 'legacy/resource.dat']],
]) {
  test(`reads ${label}`, async () => {
    const a = await openArchives(files.map(blob));
    assert.ok(a.has('data/blueprints.xml'));
    assert.ok(a.has('img/ship/testbed_base.png'));
    const png = await a.read('img/ship/testbed_base.png');
    assert.deepEqual([...png.slice(1, 4)], [0x50, 0x4e, 0x47]);
    const d = await GameData.load(a);
    assert.equal(d.weapons.get('TEST_LASER').title, 'Pulse Pair Mk I');
    assert.equal(d.playerShips().length, 1);
    assert.deepEqual(d.enemyShips().map((s) => s.name), ['TEST_RAIDER']);
    assert.deepEqual(d.expandList('TEST_ENEMY_WEAPONS'), ['TEST_LASER', 'TEST_ION', 'TEST_MISSILE']);
    assert.ok(d.weaponAnims.get('test_gun'));
    const lay = await d.layout('testbed');
    assert.equal(lay.rooms.length, 10);
    assert.equal(lay.mounts.length, 3);
    assert.equal(lay.hull.w, 330);
    assert.equal(d.shipImagePath('raider'), 'img/ships_glow/raider_base.png');
  });
}

async function setup(seed = 1) {
  const d = await GameData.load(await openArchives([blob('ftl.dat')]));
  let s = seed;
  const rng = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const p = makeShip(d, d.ships.get('PLAYER_SHIP_TESTBED'), await d.layout('testbed'), 'player', rng);
  const e = makeShip(d, d.ships.get('TEST_RAIDER'), await d.layout('raider'), 'enemy', rng);
  return { d, p, e, world: makeWorld(p, e, rng) };
}

test('power rules', async () => {
  const { p } = await setup();
  assert.equal(p.systems.get('shields').power, 2);
  assert.equal(maxShieldLayers(p), 1);
  assert.ok(freePower(p) >= 0);
  setSystemPower(p, 'shields', 0);
  assert.equal(maxShieldLayers(p), 0);
  setSystemPower(p, 'shields', 99);
  assert.equal(p.systems.get('shields').power, 2, 'capped by system level');
  // Weapons cannot exceed weapon system capacity.
  p.weapons.forEach((_, i) => setWeaponPower(p, i, true));
  const used = p.weapons.filter((w) => w.powered).reduce((a, w) => a + w.bp.power, 0);
  assert.ok(used <= p.systems.get('weapons').level);
  assert.ok(evasion(p) > 0);
});

test('shields absorb lasers, missiles pierce, hull drops', async () => {
  const { p, e, world } = await setup(7);
  e.systems.get('engines').power = 0; // no dodging
  const laser = p.weapons.findIndex((w) => w.bp.name === 'TEST_LASER');
  const missile = p.weapons.findIndex((w) => w.bp.name === 'TEST_MISSILE');
  setWeaponPower(p, laser, true);
  setWeaponPower(p, missile, true);
  const shieldRoom = e.systems.get('shields').room;
  aim(p, missile, shieldRoom);
  const hull0 = e.hull;
  for (let t = 0; t < 12; t += 1 / 60) step(world, 1 / 60);
  assert.ok(e.hull < hull0, 'missile hit the hull');
  assert.equal(p.missiles, 7);
});

test('a full AI vs AI fight ends', async () => {
  const { p, e, world } = await setup(3);
  p.autofire = true;
  const think = (w, ship, dt) => enemyAI(w, ship, dt);
  let t = 0;
  while (!p.dead && !e.dead && t < 600) {
    think(world, p, 1 / 30);
    step(world, 1 / 30, enemyAI);
    t += 1 / 30;
  }
  assert.ok(p.dead || e.dead, `no winner after ${t}s (hulls ${p.hull} vs ${e.hull})`);
  assert.ok(RULES.flightSec > 0);
});

import {
  findPath, orderMove, setDoor, isAirlock, igniteRoom, breachRoom, shipO2, crewRoom, INTERIOR,
} from '../src/interior.js';

const tick = (world, secs, ai) => { for (let t = 0; t < secs; t += 1 / 60) step(world, 1 / 60, ai); };

test('crew walk between rooms through doors', async () => {
  const { p, world } = await setup(2);
  const it = p.interior;
  assert.equal(it.crew.length, 3);
  const c = it.crew[0];
  const medbay = p.systems.get('medbay').room;
  assert.ok(findPath(it, c.tile, it.roomTiles.get(medbay)[0]));
  assert.ok(orderMove(it, c, medbay));
  tick(world, 8);
  assert.equal(crewRoom(it, c), medbay);
  assert.equal(c.path.length, 0);
});

test('helm must be staffed to dodge', async () => {
  const { p, world } = await setup(2);
  assert.ok(evasion(p) > 0);
  const it = p.interior;
  const pilotRoom = p.systems.get('pilot').room;
  for (const c of it.crew) if (crewRoom(it, c) === pilotRoom) orderMove(it, c, p.systems.get('medbay').room);
  tick(world, 8);
  assert.equal(evasion(p), 0);
});

test('breaches drain oxygen and crew patch them', async () => {
  const { p, world } = await setup(4);
  const it = p.interior;
  const eng = p.systems.get('engines').room;
  p.systems.get('oxygen').power = 0;
  breachRoom(it, eng, world.rng);
  tick(world, 3);
  assert.ok(it.o2.get(eng) < 90, 'room lost air');
  // A crew member is stationed in engines and should fix it.
  tick(world, 12);
  assert.equal([...it.breaches.keys()].length, 0);
});

test('open airlock vents a room', async () => {
  const { p, world } = await setup(5);
  const it = p.interior;
  const i = it.doors.findIndex(isAirlock);
  assert.ok(i >= 0);
  setDoor(it, i, true);
  tick(world, 6);
  const room = it.tiles[it.doors[i].t1 >= 0 ? it.doors[i].t1 : it.doors[i].t2].room;
  assert.ok(it.o2.get(room) < 10, `vented to ${it.o2.get(room)}`);
  assert.ok(shipO2(it) < 100);
});

test('fire burns systems unless fought, and dies without air', async () => {
  const { p, world } = await setup(6);
  const it = p.interior;
  const med = p.systems.get('medbay').room; // nobody stationed here
  igniteRoom(it, med, world.rng);
  tick(world, INTERIOR.fireSystemSec + 1);
  assert.ok(p.systems.get('medbay').damage > 0, 'fire damaged the system');
  it.o2.set(med, 0);
  p.systems.get('oxygen').power = 0;
  for (const d of it.doors) d.open = false;
  tick(world, 4);
  assert.equal([...it.fires.keys()].filter((t) => it.tiles[t].room === med).length, 0);
});

test('losing every crew member ends the fight', async () => {
  const { e, world } = await setup(8);
  for (const c of e.interior.crew) c.hp = 0;
  tick(world, 0.1);
  assert.ok(e.dead);
  assert.equal(e.lostBy, 'crew');
});

import { EventDB, readEvent, rollReward } from '../src/events.js';
import {
  newRun, jump, canJump, applyEffects, meetsReq, upgradeSystem, upgradeCost, buySupply, storeStock, nextSector,
} from '../src/campaign.js';

async function runSetup(seed = 11) {
  const { d, p } = await setup(seed);
  const ev = await EventDB.load(d);
  let s = seed;
  const rng = () => ((s = (s * 48271) % 2147483647) / 2147483647);
  return { d, ev, run: newRun(d, ev, p, rng), rng };
}

test('event data loads: events, lists, text lists, ships, sectors', async () => {
  const { ev } = await runSetup();
  assert.ok(ev.events.has('TEST_CACHE'));
  assert.ok(ev.lists.has('TEST_HOSTILE'));
  assert.equal(ev.textLists.get('TEST_TEXTS').length, 2);
  assert.ok(ev.ships.has('TEST_RAIDER_SHIP'));
  assert.equal(ev.sectors.length, 2);
});

test('events resolve lists, choices honor requirements, ships resolve', async () => {
  const { d, ev, run, rng } = await runSetup();
  const cache = readEvent(ev, d, ev.resolve('TEST_CACHE', rng), rng, (r, l) => meetsReq(run, r, l));
  assert.deepEqual(cache.choices.map((c) => c.text), ['Open it.', '(Engines) Chase the crate.', 'Leave it.']);
  const hostile = readEvent(ev, d, ev.resolve('TEST_HOSTILE', rng), rng, () => true);
  assert.ok(hostile.hostile);
  assert.equal(hostile.shipBlueprint, 'TEST_RAIDER');
  assert.match(hostile.text, /placeholder/i);
  const chase = readEvent(ev, d, ev.resolve('TEST_CHASE', rng), rng, () => true);
  const lines = applyEffects(run, chase.effects);
  assert.equal(run.ship.weapons.length, 4);
  assert.equal(run.ship.interior.crew.length, 4);
  assert.equal(lines.length, 2);
  assert.ok(rollReward('HIGH', 'scrap_only', 3, rng, d)[0].amount > 0);
});

test('sector map is connected and jumps cost fuel', async () => {
  const { run } = await runSetup();
  assert.equal(run.sectorTitle, 'Test Reach');
  assert.ok(run.beacons.length >= 18);
  const seen = new Set([run.at]);
  const q = [run.at];
  while (q.length) for (const n of run.links.get(q.shift())) if (!seen.has(n)) { seen.add(n); q.push(n); }
  assert.equal(seen.size, run.beacons.length);
  assert.ok(run.beacons.some((b) => b.store));
  const next = [...run.links.get(run.at)][0];
  assert.ok(canJump(run, next));
  const fuel = run.fuel;
  jump(run, next);
  assert.equal(run.fuel, fuel - 1);
  assert.ok(nextSector(run));
  assert.ok(['Test Reach', 'Test Drift'].includes(run.sectorTitle));
  assert.equal(run.sectorIndex, 1);
});

test('upgrades and store purchases spend scrap', async () => {
  const { run } = await runSetup();
  run.scrap = 100;
  assert.equal(upgradeCost(run, 'shields'), 30);
  assert.ok(upgradeSystem(run, 'shields'));
  assert.equal(run.ship.systems.get('shields').level, 3);
  assert.equal(run.scrap, 70);
  assert.ok(buySupply(run, 'fuel'));
  assert.equal(storeStock(run, run.beacons[0]).length, 3);
});

test('FTL drive charges only with someone in the piloting room', async () => {
  const { p, world } = await setup(12);
  tick(world, 10);
  assert.ok(p.ftl > 0.1);
  const it = p.interior;
  const pilot = p.systems.get('pilot').room;
  p.ftl = 0;
  for (const c of it.crew) if (crewRoom(it, c) === pilot) orderMove(it, c, p.systems.get('medbay').room);
  tick(world, 10);
  assert.ok(p.ftl < 0.05, `charged to ${p.ftl} with nobody at the helm`);
});

test('surrender events report a calm outcome', async () => {
  const { d, ev, rng } = await runSetup();
  const def = ev.shipDef('TEST_RAIDER_SHIP');
  assert.equal(def.children.find((c) => c.tag === 'surrender').attrs.load, 'TEST_SURRENDER');
  const offer = readEvent(ev, d, ev.resolve('TEST_SURRENDER', rng), rng, () => true);
  const accepted = readEvent(ev, d, offer.choices[0].node, rng, () => true);
  assert.ok(accepted.calm);
});

test('a run survives save and load', async () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const { saveRun, savedRunInfo, loadRun } = await import('../src/save.js');
  const { d, ev, run, rng } = await runSetup();
  run.scrap = 77;
  run.ship.hull = 21;
  run.ship.systems.get('shields').level = 4;
  saveRun(run);
  const info = savedRunInfo(d);
  assert.ok(info);
  const back = await loadRun(d, ev, info, rng);
  assert.equal(back.scrap, 77);
  assert.equal(back.ship.hull, 21);
  assert.equal(back.ship.systems.get('shields').level, 4);
  assert.equal(back.ship.interior.crew.length, run.ship.interior.crew.length);
  assert.equal(back.beacons.length, run.beacons.length);
  assert.deepEqual([...back.links.get(back.at)], [...run.links.get(run.at)]);
});

test('crew skills raise evasion as the helm gains experience', async () => {
  const { p } = await setup(2);
  const { skillLevel } = await import('../src/interior.js');
  const before = evasion(p);
  const pilotRoom = p.systems.get('pilot').room;
  const pilot = p.interior.crew.find((c) => crewRoom(p.interior, c) === pilotRoom);
  pilot.xp.pilot = 26; // rank 2 for a human
  assert.equal(skillLevel(pilot, 'pilot'), 2);
  assert.equal(evasion(p), before + 5);
});

test('reactor prices follow the level brackets', async () => {
  const { run } = await runSetup();
  const { reactorCost } = await import('../src/campaign.js');
  run.ship.reactor = 8;
  assert.equal(reactorCost(run), 20);
  run.ship.reactor = 10;
  assert.equal(reactorCost(run), 25);
});

test('the pursuing fleet advances only on jumps and overtakes beacons', async () => {
  const { run } = await runSetup();
  const { FLEET, overtaken, fleetShip } = await import('../src/campaign.js');
  assert.equal(run.fleetX, FLEET.start);
  const startBeacon = run.beacons[run.at];
  run.fuel = 50;
  for (let k = 0; k < 6; k++) {
    const next = [...run.links.get(run.at)][0];
    jump(run, next);
  }
  assert.ok(Math.abs(run.fleetX - (FLEET.start + 6 * FLEET.step)) < 1e-9);
  assert.ok(overtaken(run, startBeacon));
  assert.equal(fleetShip(run), 'TEST_RAIDER');
});

import { teamCrew, teleportSend, teleportRecall, teleportReady } from '../src/combat.js';
import { addCrew, transferCrew } from '../src/interior.js';

test('crew of opposing teams fight; mantis hit twice as hard', async () => {
  const { p, world } = await setup(3);
  const it = p.interior;
  const room = p.systems.get('oxygen').room;
  const def = addCrew(it, 'human', room, 'Defender', 'player');
  const a = addCrew(it, 'human', room, 'A', 'enemy');
  tick(world, 1);
  const humanHit = def.maxHp - def.hp;
  assert.ok(humanHit > 0 && a.hp < a.maxHp);
  def.hp = def.maxHp; it.crew = it.crew.filter((c) => c !== a);
  addCrew(it, 'mantis', room, 'B', 'enemy');
  tick(world, 1);
  assert.ok(Math.abs((def.maxHp - def.hp) - humanHit * 2) < 1);
});

test('boarders wreck systems, and a wrecked system costs a hull point', async () => {
  const { p, world } = await setup(4);
  const it = p.interior;
  const med = p.systems.get('medbay');
  addCrew(it, 'human', med.room, 'Saboteur', 'enemy');
  const hull = p.hull;
  tick(world, 12);
  assert.ok(med.damage >= med.level, `medbay damage ${med.damage}`);
  assert.equal(p.hull, hull - 1);
});

test('teleporter sends crew over, ignores shields, and brings them back', async () => {
  const { p, e, world } = await setup(5);
  const tele = p.systems.get('teleporter');
  assert.ok(tele);
  setSystemPower(p, 'medbay', 0);
  setSystemPower(p, 'teleporter', 1);
  const it = p.interior;
  orderMove(it, it.crew[1], tele.room);
  tick(world, 21);
  assert.ok(teleportReady(p));
  const room = e.systems.get('oxygen').room; // nobody there to fight
  assert.equal(teleportSend(world, p, room), 1);
  assert.equal(e.interior.crew.filter((c) => c.team === 'player').length, 1);
  tick(world, 21);
  assert.equal(teleportRecall(world, p), 1);
  assert.equal(teamCrew(world, 'player').length, 3);
});

test('crew aboard a ship that breaks apart are lost', async () => {
  const { p, e, world } = await setup(6);
  const c = p.interior.crew[2];
  transferCrew(p.interior, e.interior, c, e.layout.rooms[0].id);
  e.hull = 1;
  e.systems.get('engines').power = 0;
  const missile = p.weapons.findIndex((w) => w.bp.name === 'TEST_MISSILE');
  aim(p, missile, e.layout.rooms[1].id);
  tick(world, 12);
  assert.ok(e.dead);
  assert.equal(teamCrew(world, 'player').length, 2);
});

test('boarder events read', async () => {
  const { d, ev, rng } = await runSetup();
  const out = readEvent(ev, d, ev.resolve('TEST_BOARDERS', rng), rng, () => true);
  assert.deepEqual(out.boarders, { count: 2, cls: 'human' });
});

import { setHazard, hazardKind, freePower as fp } from '../src/combat.js';

test('hazards: names, flares, asteroids, pulsars and ion storms', async () => {
  assert.equal(hazardKind('sun'), 'sun');
  assert.equal(hazardKind('ASTEROID'), 'asteroid');
  {
    const { p, e, world } = await setup(21);
    setHazard(world, 'sun');
    tick(world, 34.5);
    assert.equal(world.hazard.count, 1, 'one flare in the first 28 to 34 seconds');
    assert.ok(p.interior.fires.size + e.interior.fires.size > 0, 'flare lit fires');
  }
  {
    const { p, world } = await setup(22);
    setHazard(world, 'asteroid');
    tick(world, 25);
    assert.ok(world.hazard.count >= 2, 'asteroids keep coming');
  }
  {
    const { p, world } = await setup(23);
    setHazard(world, 'pulsar');
    for (let t = 0; t < 27 && world.hazard.count === 0; t += 1 / 60) step(world, 1 / 60);
    assert.equal(world.hazard.count, 1);
    assert.ok([...p.systems.values()].some((x) => x.ion > 0), 'pulsar ionized systems');
  }
  {
    const { p, world } = await setup(24);
    setHazard(world, 'storm');
    assert.equal(p.reactorLoss, Math.floor(p.reactor / 2));
    assert.ok(fp(p) >= 0);
  }
});

test('environment tags in events are read', async () => {
  const { d, ev, rng } = await runSetup();
  const list = ev.lists.get('TEST_HOSTILE');
  const sunny = list.children.filter((c) => c.tag === 'event')[1];
  const out = readEvent(ev, d, sunny, rng, () => true);
  assert.equal(out.environment, 'sun');
});

import { cloak, cloakReady, sensorLevel } from '../src/combat.js';

test('cloaking adds 60% evasion and stops enemy weapons charging', async () => {
  const { p, e, world } = await setup(31);
  assert.ok(e.systems.get('cloaking'));
  setSystemPower(e, 'cloaking', 1);
  e.systems.get('cloaking').power = 1;
  const base = evasion(e);
  assert.ok(cloakReady(e));
  assert.ok(cloak(e));
  assert.equal(evasion(e), base + 60);
  const w = p.weapons.find((x) => x.powered);
  const c0 = w.charge;
  tick(world, 2);
  assert.equal(w.charge, c0, 'player weapons held while the enemy is cloaked');
  tick(world, 4);
  assert.equal(e.cloakT, 0, 'level 1 cloak lasts 5 seconds');
  assert.ok(!cloakReady(e), 'then it recharges');
});

test('sensor levels: manning adds one, nebulas blind them', async () => {
  const { p, world } = await setup(32);
  assert.equal(sensorLevel(world, p), 2);
  const room = p.systems.get('sensors').room;
  orderMove(p.interior, p.interior.crew[2], room);
  tick(world, 8);
  assert.equal(sensorLevel(world, p), 3);
  setHazard(world, 'nebula');
  assert.equal(sensorLevel(world, p), 0);
});

import { setDronePower } from '../src/combat.js';

test('drones: launching uses a part, combat drones attack, defense drones stop missiles', async () => {
  const { d, p, e, world } = await setup(41);
  assert.equal(d.dronesBP.get('TEST_COMBAT_DRONE').weapon, 'TEST_DRONE_LASER');
  assert.equal(p.drones.length, 2);
  assert.equal(p.droneParts, 3);
  setSystemPower(p, 'medbay', 0);
  assert.ok(setDronePower(p, 0, true));
  assert.equal(p.droneParts, 2);
  e.systems.get('engines').power = 0;
  e.shieldLayers = 0; e.systems.get('shields').power = 0;
  const hull = e.hull;
  tick(world, 5);
  assert.ok(e.hull < hull, 'attack drone hit the enemy');
  // Defense drone vs an incoming missile.
  setDronePower(p, 0, false);
  assert.ok(setDronePower(p, 1, true));
  const missile = d.weapons.get('TEST_MISSILE');
  world.projectiles.push({ from: e, to: p, weapon: missile, weaponIndex: -1, room: p.layout.rooms[0].id, t: 0, delay: 0, aim: { x: 0.5, y: 0.5 } });
  const ph = p.hull;
  tick(world, 1.5);
  assert.equal(p.hull, ph, 'missile was shot down');
});

test('weapon sound names and the sound file map are read', async () => {
  const { d } = await setup(51);
  assert.deepEqual(d.weapons.get('TEST_LASER').sounds.launch, ['testZap']);
  const { Sounds } = await import('../src/audio.js');
  const s = await Sounds.load(d);
  assert.equal(s.paths.get('testzap'), 'audio/waves/test_zap.wav');
});

import { weaponStats, fullCharge, weaponReady } from '../src/combat.js';

test('chain weapons speed up, charge weapons store volleys, flak scatters', async () => {
  const { d, p, e, world } = await setup(61);
  const mk = (name) => ({ bp: d.weapons.get(name), powered: true, charge: 0, target: null, fireT: 0 });
  const chain = mk('TEST_CHAIN');
  assert.equal(weaponStats(chain).cooldown, 10);
  chain.boosts = 2;
  assert.equal(weaponStats(chain).cooldown, 6);
  chain.boosts = 9;
  assert.equal(weaponStats(chain).cooldown, 4, 'capped at the boost count');
  const charger = mk('TEST_CHARGER');
  assert.equal(fullCharge(charger), 9);
  // Flak: three scattered shots, some may miss the room
  p.weapons = [mk('TEST_FLAK')];
  p.weapons[0].charge = fullCharge(p.weapons[0]);
  p.weapons[0].target = e.layout.rooms[3].id;
  assert.ok(weaponReady(p.weapons[0], p));
  step(world, 1 / 60);
  const flak = world.projectiles.filter((x) => x.weapon.name === 'TEST_FLAK');
  assert.equal(flak.length, 3);
  assert.ok(flak.every((x) => x.offset && Math.hypot(x.offset.x, x.offset.y) <= 40));
});

test('final battle phases come from boss ships or fall back to the toughest enemy', async () => {
  const { run } = await runSetup();
  const { bossPhases } = await import('../src/campaign.js');
  assert.deepEqual(bossPhases(run), ['TEST_BOSS_IGNORED']);
});

test('stores: hire crew, buy drones, repair all', async () => {
  const { run } = await runSetup();
  const { storeExtras, hireCrew, repairAll, buyDrone } = await import('../src/campaign.js');
  const b = run.beacons[0];
  run.scrap = 200;
  const extra = storeExtras(run, b);
  assert.equal(extra.crew.length, 1);
  const before = run.ship.interior.crew.length;
  assert.ok(hireCrew(run, b, extra.crew[0]));
  assert.equal(run.ship.interior.crew.length, before + 1);
  run.ship.hull = run.ship.maxHull - 5;
  assert.equal(repairAll(run), 5);
  if (extra.drones.length) {
    run.ship.drones.length = 1;
    assert.ok(buyDrone(run, b, extra.drones[0]));
  }
});

test('the offline cache lists every app file', async () => {
  const { readdirSync } = await import('node:fs');
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const missing = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.js') && !sw.includes(`./src/${f}`));
  assert.deepEqual(missing, []);
  const manifest = JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.display, 'standalone');
});

test('charge weapons can fire early with the charges they hold', async () => {
  const { d, p, e, world } = await setup(71);
  const { fireEarly, storedCharges } = await import('../src/combat.js');
  p.weapons = [{ bp: d.weapons.get('TEST_CHARGER'), powered: true, charge: 6.5, target: e.layout.rooms[0].id, fireT: 0 }];
  assert.equal(storedCharges(p.weapons[0]), 2);
  assert.ok(fireEarly(world, p, 0));
  assert.equal(world.projectiles.length, 2);
  assert.equal(p.weapons[0].charge, 0);
});

test('augments: starting augments, documented bonuses, store and selling', async () => {
  const { run, d } = await runSetup();
  const { augBonus } = await import('../src/combat.js');
  const { buyAug, sellAug, storeExtras, modeledAugs } = await import('../src/campaign.js');
  assert.deepEqual(run.ship.augs, ['SHIELD_RECHARGE']);
  assert.equal(augBonus(run.ship, 'shieldRate'), 0.15);
  assert.equal(modeledAugs(run).length, 2);
  run.scrap = 200;
  const b = run.beacons[1];
  const name = storeExtras(run, b).augs[0];
  assert.ok(buyAug(run, b, name));
  assert.equal(run.ship.augs.length, 2);
  assert.ok(sellAug(run, 1));
  assert.equal(run.ship.augs.length, 1);
  assert.ok(d.augs.get('AUTO_COOLDOWN').stackable);
});

test('species: health, speed, repair and fire immunity', async () => {
  const { p, world } = await setup(81);
  const { addCrew, species } = await import('../src/interior.js');
  const it = p.interior;
  const rock = addCrew(it, 'rock', p.systems.get('medbay').room, 'Rocky');
  assert.equal(rock.maxHp, 150);
  assert.equal(species('energy').hp, 70);
  assert.equal(species('engi').repair, 2);
  // Rock does not burn.
  it.fires.set(rock.tile, 100);
  p.systems.get('medbay').power = 0;
  tick(world, 1);
  assert.equal(rock.hp, 150);
});

test('hacking: drone attaches, locks the room, pulse knocks the system out, power returns', async () => {
  const { p, e, world } = await setup(91);
  const H = await import('../src/hacking.js');
  p.systems.set('hacking', { name: 'hacking', level: 2, power: 2, damage: 0, ion: 0, ionT: 0, repairT: 0, room: -1, img: '' });
  e.drones = [];
  const parts = p.droneParts;
  assert.ok(H.launchHack(p, e, 'shields'));
  assert.equal(p.droneParts, parts - 1);
  tick(world, 1.6);
  assert.ok(p.hack.attached);
  assert.equal(e.interior.lockRoom, e.systems.get('shields').room);
  const before = e.systems.get('shields').power;
  assert.ok(before > 0);
  assert.ok(H.pulse(p));
  tick(world, 0.5);
  assert.equal(e.shieldLayers, 0, 'shields drop while pulsed');
  tick(world, 7);
  assert.ok(!e.systems.get('shields').hacked);
  assert.equal(e.systems.get('shields').power, before, 'power restored after the pulse');
  assert.ok(p.hack.cd > 10, 'then the 20 second cooldown');
});

test('mind control flips a crew member for a while; slugs are immune', async () => {
  const { p, e, world } = await setup(92);
  const H = await import('../src/hacking.js');
  const { addCrew } = await import('../src/interior.js');
  p.systems.set('mind', { name: 'mind', level: 1, power: 1, damage: 0, ion: 0, ionT: 0, repairT: 0, room: -1, img: '' });
  const victim = e.interior.crew[0];
  assert.ok(H.mindControl(world, p, victim));
  assert.equal(victim.team, 'player');
  assert.ok(teamCrew(world, 'enemy').includes(victim), 'still counts for its own side');
  const slug = addCrew(e.interior, 'slug', e.layout.rooms[0].id, 'S', 'enemy');
  p.mindCd = 0;
  assert.ok(!H.mindControl(world, p, slug));
  tick(world, 15);
  assert.equal(victim.team, 'enemy');
});

test('Zoltan crew power their room, batteries add bars, clone bays bring crew back, Lanius need no air', async () => {
  const { p, e, world } = await setup(101);
  const C = await import('../src/combat.js');
  const { addCrew } = await import('../src/interior.js');
  const shields = p.systems.get('shields');
  const used = C.usedPower(p);
  addCrew(p.interior, 'energy', shields.room, 'Z', 'player');
  tick(world, 0.1);
  assert.equal(C.usedPower(p), used - 1, 'a Zoltan supplies one shield bar');
  // Battery
  p.systems.set('battery', { name: 'battery', level: 1, power: 0, damage: 0, ion: 0, ionT: 0, repairT: 0, room: -1, img: '' });
  const free = C.freePower(p);
  assert.ok(C.startBattery(p));
  assert.equal(C.freePower(p), free + 2);
  tick(world, 31);
  assert.equal(p.batteryT, 0);
  assert.ok(p.batteryCd > 15);
  // Clone bay
  p.systems.set('clonebay', { name: 'clonebay', level: 1, power: 1, damage: 0, ion: 0, ionT: 0, repairT: 0, room: p.systems.get('medbay').room, img: '' });
  const victim = p.interior.crew.find((c) => c.cls === 'human');
  victim.xp.pilot = 10;
  victim.hp = 0;
  tick(world, 0.1);
  assert.equal(p.clones.length, 1);
  tick(world, 12.5);
  const back = p.interior.crew.find((c) => c.name === victim.name);
  assert.ok(back, 'cloned');
  assert.equal(back.xp.pilot, 8);
  // Lanius do not suffocate
  const l = addCrew(e.interior, 'anaerobic', e.layout.rooms[0].id, 'L', 'enemy');
  e.interior.o2.set(e.layout.rooms[0].id, 0);
  tick(world, 2);
  assert.equal(l.hp, l.maxHp);
});
