// @ts-check
// Visual feedback: sparks, smoke, floating numbers, muzzle flashes, screen
// shake and ships breaking apart. Purely cosmetic; driven by world events.

import { TILE } from './data.js';

/** @typedef {import('./combat.js').World} World */
/** @typedef {import('./combat.js').Ship} Ship */

/**
 * @typedef {{x: number, y: number, vx: number, vy: number, life: number, max: number, size: number, color: string, kind: 'spark' | 'smoke' | 'flash' | 'ring'}} Particle
 * @typedef {{x: number, y: number, text: string, color: string, life: number}} Floater
 * @typedef {{sx: number, sy: number, sw: number, sh: number, x: number, y: number, vx: number, vy: number, a: number, va: number}} Chunk
 */

/** @type {Particle[]} */
let particles = [];
/** @type {Floater[]} */
let floaters = [];
let shake = 0;
let flash = 0;
const seen = new WeakSet();
/** @type {WeakMap<Ship, Chunk[]>} */
const breakups = new WeakMap();

export function resetFx() {
  particles = [];
  floaters = [];
  shake = 0;
  flash = 0;
}

/** @param {number} x @param {number} y @param {number} n @param {string} color @param {number} speed */
function burst(x, y, n, color, speed) {
  for (let k = 0; k < n; k++) {
    const a = Math.random() * Math.PI * 2, v = speed * (0.3 + Math.random());
    const life = 0.35 + Math.random() * 0.5;
    particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life, max: life, size: 1.5 + Math.random() * 2.5, color, kind: 'spark' });
  }
}

/** @param {number} x @param {number} y @param {number} n */
function smoke(x, y, n) {
  for (let k = 0; k < n; k++) {
    const life = 0.8 + Math.random() * 0.9;
    particles.push({ x: x + (Math.random() - 0.5) * 20, y: y + (Math.random() - 0.5) * 20, vx: (Math.random() - 0.5) * 20, vy: -10 - Math.random() * 20, life, max: life, size: 8 + Math.random() * 10, color: '60,60,70', kind: 'smoke' });
  }
}

/**
 * Turn new world events into effects.
 * @param {World} world
 * @param {(ship: Ship, room: number, aim?: {x: number, y: number}) => {x: number, y: number}} roomPoint
 * @param {(ship: Ship, i: number) => {x: number, y: number}} muzzle
 * @param {(ship: Ship) => {x: number, y: number}} center
 */
export function ingest(world, roomPoint, muzzle, center) {
  for (const e of world.events) {
    if (seen.has(e)) continue;
    seen.add(e);
    const ship = e.ship;
    if (!ship?.view) continue;
    const s = ship.view.s;
    if (e.type === 'hit') {
      const p = roomPoint(ship, e.room ?? 0, e.aim);
      const dmg = e.amount ?? 0;
      burst(p.x, p.y, 10 + dmg * 6, '255,200,90', 160 * s + 40);
      smoke(p.x, p.y, 2 + dmg);
      particles.push({ x: p.x, y: p.y, vx: 0, vy: 0, life: 0.25, max: 0.25, size: (30 + dmg * 12) * s + 10, color: '255,240,200', kind: 'flash' });
      if (dmg > 0) floaters.push({ x: p.x, y: p.y - 10, text: `-${dmg}`, color: ship.side === 'player' ? '#ff6b6b' : '#ffd040', life: 1.1 });
      if (ship.side === 'player') {
        shake = Math.min(18, shake + 4 + dmg * 3);
        flash = Math.min(0.5, flash + 0.12 + dmg * 0.06);
      } else shake = Math.min(18, shake + 1.5 + dmg);
    } else if (e.type === 'shield') {
      const p = roomPoint(ship, e.room ?? 0, e.aim);
      particles.push({ x: p.x, y: p.y, vx: 0, vy: 0, life: 0.45, max: 0.45, size: 60 * s + 20, color: '140,210,255', kind: 'ring' });
      burst(p.x, p.y, 6, '150,220,255', 90 * s + 30);
    } else if (e.type === 'miss') {
      const p = roomPoint(ship, e.room ?? 0, e.aim);
      floaters.push({ x: p.x, y: p.y - 18, text: 'MISS', color: '#e6ebff', life: 0.9 });
    } else if (e.type === 'intercept') {
      const p = roomPoint(ship, e.room ?? 0, e.aim);
      burst(p.x - 40 * s, p.y - 40 * s, 12, '255,255,190', 120 * s + 30);
    } else if (e.type === 'fire') {
      const i = ship.weapons.findIndex((w) => w.bp === e.weapon);
      if (i < 0) continue;
      const m = muzzle(ship, i);
      particles.push({ x: m.x, y: m.y, vx: 0, vy: 0, life: 0.12, max: 0.12, size: 22 * s + 8, color: '255,230,160', kind: 'flash' });
    } else if (e.type === 'destroyed') {
      const c = center(ship);
      for (let k = 0; k < 6; k++) {
        const ox = (Math.random() - 0.5) * 160 * s, oy = (Math.random() - 0.5) * 100 * s;
        burst(c.x + ox, c.y + oy, 18, k % 2 ? '255,170,60' : '255,230,150', 260 * s + 60);
        smoke(c.x + ox, c.y + oy, 4);
      }
      particles.push({ x: c.x, y: c.y, vx: 0, vy: 0, life: 0.5, max: 0.5, size: 260 * s + 60, color: '255,250,230', kind: 'flash' });
      shake = Math.min(24, shake + 14);
    } else if (e.type === 'hacked') {
      const p = roomPoint(ship, e.room ?? 0);
      floaters.push({ x: p.x, y: p.y - 14, text: 'HACKED', color: '#9dff6b', life: 1.4 });
    } else if (e.type === 'flare') {
      flash = Math.min(0.6, flash + 0.35);
      shake = Math.min(18, shake + 6);
    }
  }
}

/** Advance effects. @param {number} dt */
export function stepFx(dt) {
  for (const p of particles) {
    p.life -= dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.kind === 'spark') { p.vx *= 0.92; p.vy *= 0.92; }
  }
  particles = particles.filter((p) => p.life > 0);
  for (const f of floaters) { f.life -= dt; f.y -= 28 * dt; }
  floaters = floaters.filter((f) => f.life > 0);
  shake = Math.max(0, shake - dt * 30);
  flash = Math.max(0, flash - dt * 1.2);
}

/** Current shake offset. */
export function shakeOffset() {
  if (shake <= 0.1) return { x: 0, y: 0 };
  return { x: (Math.random() - 0.5) * shake, y: (Math.random() - 0.5) * shake };
}

/** @param {CanvasRenderingContext2D} ctx */
export function drawFx(ctx) {
  for (const p of particles) {
    const a = p.life / p.max;
    if (p.kind === 'spark') {
      ctx.fillStyle = `rgba(${p.color},${a})`;
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    } else if (p.kind === 'smoke') {
      ctx.fillStyle = `rgba(${p.color},${0.35 * a})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (1.6 - a * 0.6), 0, Math.PI * 2);
      ctx.fill();
    } else if (p.kind === 'flash') {
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size);
      g.addColorStop(0, `rgba(${p.color},${0.9 * a})`);
      g.addColorStop(1, `rgba(${p.color},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    } else if (p.kind === 'ring') {
      ctx.strokeStyle = `rgba(${p.color},${a})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (1.1 - a * 0.6), 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const f of floaters) {
    ctx.globalAlpha = Math.min(1, f.life * 2);
    ctx.font = 'bold 18px system-ui, sans-serif';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.strokeText(f.text, f.x, f.y);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, f.y);
  }
  ctx.globalAlpha = 1;
}

/** Red edge flash when the player's ship is hit. @param {CanvasRenderingContext2D} ctx @param {number} w @param {number} h */
export function drawHurt(ctx, w, h) {
  if (flash <= 0.01) return;
  const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75);
  g.addColorStop(0, 'rgba(255,40,40,0)');
  g.addColorStop(1, `rgba(255,40,40,${flash})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

/**
 * A destroyed ship's hull, split into drifting, spinning pieces.
 * @param {CanvasRenderingContext2D} ctx @param {Ship} ship
 * @param {{x: number, y: number, w: number, h: number}} hull hull rect in ship pixels
 * @param {any} img
 */
export function drawBreakup(ctx, ship, hull, img) {
  let chunks = breakups.get(ship);
  if (!chunks) {
    chunks = [];
    const cols = 4, rows = 3;
    const iw = img?.width ?? hull.w, ih = img?.height ?? hull.h;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = hull.x + (c + 0.5) * (hull.w / cols), cy = hull.y + (r + 0.5) * (hull.h / rows);
        const mx = hull.x + hull.w / 2, my = hull.y + hull.h / 2;
        const dx = cx - mx, dy = cy - my, d = Math.hypot(dx, dy) || 1;
        chunks.push({
          sx: (c * iw) / cols, sy: (r * ih) / rows, sw: iw / cols, sh: ih / rows,
          x: cx, y: cy, vx: (dx / d) * (30 + Math.random() * 60), vy: (dy / d) * (30 + Math.random() * 60),
          a: 0, va: (Math.random() - 0.5) * 1.6,
        });
      }
    }
    breakups.set(ship, chunks);
  }
  const t = ship.deadT;
  const alpha = Math.max(0, 1 - t / 3);
  if (alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  for (const k of chunks) {
    const w = hull.w / 4, h = hull.h / 3;
    ctx.save();
    ctx.translate(k.x + k.vx * t, k.y + k.vy * t);
    ctx.rotate(k.a + k.va * t);
    if (img) ctx.drawImage(img, k.sx, k.sy, k.sw, k.sh, -w / 2, -h / 2, w, h);
    else {
      ctx.fillStyle = '#2a3140';
      ctx.fillRect(-w / 2, -h / 2, w, h);
    }
    ctx.restore();
  }
  ctx.restore();
}

export { TILE };
