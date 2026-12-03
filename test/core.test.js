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
    assert.equal(lay.rooms.length, 7);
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
