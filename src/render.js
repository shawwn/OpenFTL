// @ts-check
// Canvas renderer. Ship art and animations come from the player's data file;
// everything else (space backdrop, effects, overlays) is drawn here.

import { TILE } from './data.js';
import { RULES, systemInRoom, maxShieldLayers, capacity, fullCharge } from './combat.js';
import { doorOpen, isAirlock, tileCenter } from './interior.js';
import { internalRoom } from './drones.js';
import { ingest, drawFx, drawHurt, drawBreakup, shakeOffset } from './fx.js';

/** @typedef {import('./combat.js').Ship} Ship */
/** @typedef {import('./combat.js').World} World */
/** @typedef {import('./data.js').GameData} GameData */
/** @typedef {{x: number, y: number, w: number, h: number}} Rect */
/** @typedef {ImageBitmap | HTMLImageElement} Img */

export const SYSTEM_COLORS = {
  shields: '#4fb3ff', engines: '#ffb347', weapons: '#ff6b6b', oxygen: '#9be37a', pilot: '#e0e0ff',
  medbay: '#7fffd4', sensors: '#c9a0ff', doors: '#b0b0b0', drones: '#f5e663', clonebay: '#7fffd4',
  teleporter: '#ff9be0', cloaking: '#a0c4ff', hacking: '#90ee90', mind: '#dda0dd', battery: '#ffd700', artillery: '#ff8c69',
};

/** Short labels for system rooms. */
export const SYSTEM_SHORT = {
  shields: 'SH', engines: 'EN', weapons: 'WP', oxygen: 'O2', pilot: 'PI', medbay: 'MD', sensors: 'SE',
  doors: 'DR', drones: 'DN', clonebay: 'CL', teleporter: 'TP', cloaking: 'CK', hacking: 'HK', mind: 'MC',
  battery: 'BT', artillery: 'AR',
};

/**
 * Load the images a ship needs. Missing pieces stay null and get drawn
 * with simple shapes instead.
 * @param {GameData} data @param {Ship} ship
 */
export async function loadShipArt(data, ship) {
  const art = {
    hull: await data.image(data.shipImagePath(ship.bp.img, 'base')),
    /** @type {Map<number, Img>} */ interiors: new Map(),
    /** @type {any[]} */ weapons: [],
    /** @type {Map<string, Img | null>} */ crew: new Map(),
  };
  for (const s of ship.systems.values()) {
    if (!s.img || s.room < 0) continue;
    const im = await data.image(data.findPath([`img/ship/interior/${s.img}.png`]));
    if (im) art.interiors.set(s.room, im);
  }
  for (const w of ship.weapons) {
    const wa = data.weaponAnims.get(w.bp.weaponArt);
    const sheet = wa ? data.sheets.get(wa.sheet) : undefined;
    const img = sheet ? await data.image(sheet.path) : null;
    const pa = data.anims.get(w.bp.image);
    const psheet = pa ? data.sheets.get(pa.sheet) : undefined;
    const pimg = psheet ? await data.image(psheet.path) : null;
    art.weapons.push({ anim: wa, sheet, img, proj: pa && psheet && pimg ? { anim: pa, sheet: psheet, img: pimg } : null });
  }
  for (const c of ship.interior.crew) await ensureCrewArt(data, c.cls);
  for (const d of ship.drones) {
    if (d.bp.droneImage && !droneArt.has(d.bp.droneImage)) {
      droneArt.set(d.bp.droneImage, await data.image(data.findPath([`img/ship/drones/${d.bp.droneImage}_base.png`])));
    }
  }
  ship.art = art;
}

/** Crew sprites by species, shared by both ships so boarders draw correctly. */
const crewArt = new Map();
/** Drone sprites by image name. */
const droneArt = new Map();

/**
 * Drones flying outside: attack drones circle the enemy, guard drones circle their own ship.
 * @param {CanvasRenderingContext2D} ctx @param {World} world
 */
function drawDrones(ctx, world) {
  for (const ship of world.ships) {
    const foe = world.ships.find((x) => x !== ship);
    for (const d of ship.drones) {
      if (!d.powered) continue;
      const t = d.bp.type;
      const outside = t === 'COMBAT' || t === 'BEAM' || t === 'DEFENSE' || t === 'SHIP_REPAIR';
      const around = t === 'DEFENSE' || t === 'SHIP_REPAIR' ? ship : foe;
      let p;
      if (outside && around?.view) {
        const c = center(around);
        const b = localBounds(around);
        const r = (Math.max(b.w, b.h) / 2 + 30) * around.view.s;
        p = { x: c.x + Math.cos(d.angle) * r, y: c.y + Math.sin(d.angle) * r * 0.7 };
      } else if (!outside && ship.view && (t === 'BATTLE' || t === 'REPAIR')) {
        const room = internalRoom(ship, d);
        p = roomPoint(ship, room, { x: 0.3, y: 0.7 });
      } else continue;
      const im = droneArt.get(d.bp.droneImage);
      const size = 26 * (around?.view?.s ?? ship.view?.s ?? 1) + 8;
      if (im) ctx.drawImage(im, p.x - size / 2, p.y - size / 2, size, size);
      else {
        ctx.fillStyle = t === 'DEFENSE' ? '#7fd0ff' : t === 'COMBAT' || t === 'BEAM' ? '#ffb347' : '#b6ff6b';
        ctx.beginPath();
        ctx.arc(p.x, p.y, size / 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}

/** @param {GameData} data @param {string} cls */
export async function ensureCrewArt(data, cls) {
  // Most species' sprites share the blueprint name; the slug's uses another.
  const alias = { slug: 'jelly' }[cls];
  const paths = [`img/people/${cls}_base.png`, ...(alias ? [`img/people/${alias}_base.png`] : [])];
  if (!crewArt.has(cls)) crewArt.set(cls, await data.image(data.findPath(paths)));
}

/** Ship bounds in its own pixel space. @param {Ship} ship */
function localBounds(ship) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of ship.layout.rooms) {
    x0 = Math.min(x0, r.x * TILE); y0 = Math.min(y0, r.y * TILE);
    x1 = Math.max(x1, (r.x + r.w) * TILE); y1 = Math.max(y1, (r.y + r.h) * TILE);
  }
  const h = hullRect(ship);
  if (h) {
    x0 = Math.min(x0, h.x); y0 = Math.min(y0, h.y);
    x1 = Math.max(x1, h.x + h.w); y1 = Math.max(y1, h.y + h.h);
  }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, w: 100, h: 100 };
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** @param {Ship} ship @returns {Rect | null} */
function hullRect(ship) {
  const im = ship.art?.hull;
  if (!im) return null;
  const hl = ship.layout.hull;
  return { x: hl.x, y: hl.y, w: hl.w || im.width, h: hl.h || im.height };
}

/** Fit a ship into a screen region. @param {Ship} ship @param {Rect} region */
export function fitView(ship, region) {
  const b = localBounds(ship);
  const s = Math.min(region.w / b.w, region.h / b.h, 1.4) * 0.94;
  ship.view = {
    s,
    ox: region.x + (region.w - b.w * s) / 2 - b.x * s,
    oy: region.y + (region.h - b.h * s) / 2 - b.y * s,
    region,
  };
}

/** Screen position of a local point. @param {Ship} ship @param {number} x @param {number} y */
export function toScreen(ship, x, y) {
  const v = ship.view;
  return { x: v.ox + x * v.s, y: v.oy + y * v.s };
}

/** Screen point to ship pixels. @param {Ship} ship @param {number} sx @param {number} sy */
export function toLocal(ship, sx, sy) {
  const v = ship.view;
  return { x: (sx - v.ox) / v.s, y: (sy - v.oy) / v.s };
}

/** Room under a screen point. @param {Ship} ship @param {number} sx @param {number} sy */
export function roomAt(ship, sx, sy) {
  const v = ship.view;
  if (!v) return null;
  const lx = (sx - v.ox) / v.s, ly = (sy - v.oy) / v.s;
  // Generous hit area: nearest room within half a tile.
  let best = null, bestD = TILE * 0.6;
  for (const r of ship.layout.rooms) {
    const cx = Math.max(r.x * TILE, Math.min(lx, (r.x + r.w) * TILE));
    const cy = Math.max(r.y * TILE, Math.min(ly, (r.y + r.h) * TILE));
    const d = Math.hypot(lx - cx, ly - cy);
    if (d < bestD) { bestD = d; best = r; }
  }
  return best;
}

/** Point inside a room on screen. @param {Ship} ship @param {number} roomId @param {{x: number, y: number}} [aim] */
export function roomPoint(ship, roomId, aim = { x: 0.5, y: 0.5 }) {
  const r = ship.layout.rooms.find((rm) => rm.id === roomId);
  if (!r) return toScreen(ship, 0, 0);
  return toScreen(ship, (r.x + r.w * aim.x) * TILE, (r.y + r.h * aim.y) * TILE);
}

/** Center of a ship on screen. @param {Ship} ship */
function center(ship) {
  const b = localBounds(ship);
  return toScreen(ship, b.x + b.w / 2, b.y + b.h / 2);
}

/** Weapon frame and transform helpers. @param {Ship} ship @param {number} i */
function mountTransform(ship, i) {
  const m = ship.layout.mounts[i];
  const h = hullRect(ship) ?? { x: 0, y: 0, w: 0, h: 0 };
  if (!m) return null;
  return { x: h.x + m.x, y: h.y + m.y, rotate: m.rotate, mirror: m.mirror };
}

/** Screen muzzle point of weapon i. @param {Ship} ship @param {number} i */
export function muzzle(ship, i) {
  const t = mountTransform(ship, i);
  const wa = ship.art?.weapons[i]?.anim;
  if (!t) return center(ship);
  let dx = wa ? wa.firePoint.x - wa.mountPoint.x : 0;
  let dy = wa ? wa.firePoint.y - wa.mountPoint.y : 0;
  if (t.mirror) dx = -dx;
  if (t.rotate) [dx, dy] = [-dy, dx];
  return toScreen(ship, t.x + dx, t.y + dy);
}

/** Pick a frame of a sheet. @param {any} anim @param {any} sheet @param {number} frame */
function frameRect(anim, sheet, frame) {
  const fw = sheet.fw || sheet.w, fh = sheet.fh || sheet.h;
  const perRow = Math.max(1, Math.floor((sheet.w || fw) / fw));
  const idx = (anim.x || 0) + Math.max(0, Math.min(frame, (anim.length || 1) - 1));
  return { sx: (idx % perRow) * fw, sy: ((anim.y || 0) + Math.floor(idx / perRow)) * fh, fw, fh };
}

// ---------------------------------------------------------------- backdrop

/** @type {{x: number, y: number, z: number}[]} */
const stars = [];
for (let k = 0; k < 220; k++) {
  const a = Math.sin(k * 12.9898) * 43758.5453, b = Math.sin(k * 78.233) * 12345.678;
  stars.push({ x: a - Math.floor(a), y: b - Math.floor(b), z: 0.2 + ((k * 37) % 100) / 125 });
}

/** @param {CanvasRenderingContext2D} ctx @param {number} w @param {number} h @param {number} t */
function drawBackdrop(ctx, w, h, t) {
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#05070f');
  g.addColorStop(1, '#0c0a1c');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  for (const s of stars) {
    const x = ((s.x * w - t * 6 * s.z) % w + w) % w;
    ctx.globalAlpha = 0.35 + s.z * 0.6;
    ctx.fillStyle = '#cfd8ff';
    ctx.fillRect(x, s.y * h, s.z * 1.6, s.z * 1.6);
  }
  ctx.globalAlpha = 1;
}

// ---------------------------------------------------------------- ships

/**
 * @param {CanvasRenderingContext2D} ctx @param {Ship} ship @param {number} t
 * @param {{targeting: boolean, targets: Map<number, number[]>, selectedCrew?: number | null, sensors?: number}} ui
 */
function drawShip(ctx, ship, t, ui) {
  const it = ship.interior;
  // What the player can see inside this ship.
  const sensors = ui.sensors ?? 3;
  const seen = (/** @type {number} */ roomId) => {
    if (ship.side === 'player') return sensors >= 1 || it.crew.some((c) => c.team === 'player' && it.tiles[c.tile].room === roomId);
    return sensors >= 2 || roomId === it.lockRoom || it.crew.some((c) => c.team === 'player' && it.tiles[c.tile].room === roomId);
  };
  const v = ship.view;
  ctx.save();
  if (ship.dead && ship.lostBy === 'hull') {
    ctx.translate(v.ox, v.oy);
    ctx.scale(v.s, v.s);
    const hr0 = hullRect(ship) ?? localBounds(ship);
    drawBreakup(ctx, ship, hr0, ship.art?.hull ?? null);
    ctx.restore();
    return;
  }
  ctx.translate(v.ox, v.oy);
  ctx.scale(v.s, v.s);
  if (ship.cloakT > 0) ctx.globalAlpha *= 0.45;
  const art = ship.art;

  // Hull
  const hr = hullRect(ship);
  if (art?.hull && hr) {
    ctx.drawImage(art.hull, hr.x, hr.y, hr.w, hr.h);
  } else {
    const b = localBounds(ship);
    ctx.fillStyle = '#2a3140';
    ctx.strokeStyle = '#6b7a99';
    ctx.lineWidth = 3;
    roundRect(ctx, b.x - 18, b.y - 18, b.w + 36, b.h + 36, 22);
    ctx.fill();
    ctx.stroke();
  }

  // Rooms
  for (const r of ship.layout.rooms) {
    const x = r.x * TILE, y = r.y * TILE, w = r.w * TILE, h = r.h * TILE;
    const sys = systemInRoom(ship, r.id);
    ctx.fillStyle = '#c9ccd3';
    ctx.fillRect(x, y, w, h);
    const interior = art?.interiors.get(r.id);
    if (interior) ctx.drawImage(interior, x, y, w, h);
    const o2 = it.o2.get(r.id) ?? 100;
    if (o2 < 50) {
      ctx.fillStyle = `rgba(255,70,110,${(0.55 * (50 - o2)) / 50})`;
      ctx.fillRect(x, y, w, h);
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.18)';
    ctx.lineWidth = 1;
    for (let gx = 1; gx < r.w; gx++) line(ctx, x + gx * TILE, y, x + gx * TILE, y + h);
    for (let gy = 1; gy < r.h; gy++) line(ctx, x, y + gy * TILE, x + w, y + gy * TILE);
    if (sys) {
      const col = SYSTEM_COLORS[/** @type {keyof typeof SYSTEM_COLORS} */ (sys.name)] ?? '#fff';
      if (!interior) {
        ctx.fillStyle = col + '33';
        ctx.fillRect(x, y, w, h);
      }
      if (sys.damage > 0) {
        ctx.fillStyle = `rgba(255,40,40,${0.25 + 0.2 * Math.sin(t * 6)})`;
        ctx.fillRect(x, y, w, h);
      }
      if (sys.ion > 0) {
        ctx.fillStyle = `rgba(80,160,255,${0.25 + 0.15 * Math.sin(t * 9)})`;
        ctx.fillRect(x, y, w, h);
      }
      ctx.fillStyle = sys.damage >= sys.level ? '#ff4040' : '#1b2233';
      ctx.font = 'bold 13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(SYSTEM_SHORT[/** @type {keyof typeof SYSTEM_SHORT} */ (sys.name)] ?? sys.name.slice(0, 2).toUpperCase(), x + w / 2, y + h / 2);
    }
    ctx.strokeStyle = '#1a1d24';
    ctx.lineWidth = 3;
    ctx.strokeRect(x, y, w, h);
  }

  // Rooms the sensors cannot see
  for (const r of ship.layout.rooms) {
    if (seen(r.id)) continue;
    ctx.fillStyle = 'rgba(20,24,36,0.82)';
    ctx.fillRect(r.x * TILE, r.y * TILE, r.w * TILE, r.h * TILE);
  }

  // Breaches and fires
  for (const [ti, hp] of it.breaches) {
    if (!seen(it.tiles[ti].room)) continue;
    const c = tileCenter(it, ti);
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.fillStyle = '#05060a';
    ctx.beginPath();
    const n = 9;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      const rr = (k % 2 ? 6 : 13) * (0.5 + hp / 200);
      ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(160,200,255,0.6)';
    ctx.lineWidth = 1;
    for (let k = 0; k < 3; k++) {
      const a = t * 3 + k * 2.1, d = ((t * 40 + k * 7) % 16);
      line(ctx, Math.cos(a) * d, Math.sin(a) * d, Math.cos(a) * (d + 4), Math.sin(a) * (d + 4));
    }
    ctx.restore();
  }
  for (const [ti, hp] of it.fires) {
    if (!seen(it.tiles[ti].room)) continue;
    const c = tileCenter(it, ti);
    const k = hp / 100;
    for (let f = 0; f < 4; f++) {
      const ph = t * 7 + f * 1.7 + ti;
      const fx = c.x + Math.sin(ph) * 6 + (f - 1.5) * 5;
      const fy = c.y + 6 - ((t * 30 + f * 9) % 18);
      ctx.fillStyle = f % 2 ? `rgba(255,200,60,${0.8 * k})` : `rgba(255,90,30,${0.85 * k})`;
      ctx.beginPath();
      ctx.ellipse(fx, fy, 5 * k + 2, 9 * k + 3, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Doors: a solid bar when shut, two stubs when open
  for (const d of it.doors) {
    const open = doorOpen(d);
    const air = isAirlock(d);
    ctx.fillStyle = air ? '#c86bff' : '#e8a33d';
    const L = TILE - 14, half = open ? L * 0.18 : L / 2;
    if (d.vertical) {
      const cx = d.x * TILE, cy = (d.y + 0.5) * TILE;
      ctx.fillRect(cx - 3, cy - L / 2, 6, half);
      ctx.fillRect(cx - 3, cy + L / 2 - half, 6, half);
    } else {
      const cx = (d.x + 0.5) * TILE, cy = d.y * TILE;
      ctx.fillRect(cx - L / 2, cy - 3, half, 6);
      ctx.fillRect(cx + L / 2 - half, cy - 3, half, 6);
    }
  }

  // Crew (first frame of each sprite sheet, or a marker)
  for (const c of it.crew) {
    if (!seen(it.tiles[c.tile].room)) continue;
    const im = crewArt.get(c.cls);
    const tx = c.x - TILE / 2, ty = c.y - TILE / 2;
    if (c.team !== ship.side) {
      ctx.strokeStyle = c.team === 'player' ? '#3cff8f' : '#ff4d4d';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(c.x, c.y, 13, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (ui.selectedCrew === c.id) {
      ctx.strokeStyle = '#ffd040';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(c.x, c.y, 15, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (im) ctx.drawImage(im, 0, 0, TILE, TILE, tx, ty, TILE, TILE);
    else {
      ctx.fillStyle = c.team === 'player' ? '#3cff8f' : '#ff7a3c';
      ctx.beginPath();
      ctx.arc(c.x, c.y, 7, 0, Math.PI * 2);
      ctx.fill();
    }
    if (c.hp < c.maxHp) {
      ctx.fillStyle = '#300';
      ctx.fillRect(tx + 6, ty + 1, TILE - 12, 4);
      ctx.fillStyle = c.hp > 40 ? '#4cff7a' : '#ff5050';
      ctx.fillRect(tx + 6, ty + 1, (TILE - 12) * Math.max(0, c.hp / c.maxHp), 4);
    }
    if (c.busy) {
      ctx.fillStyle = c.busy === 'fire' ? '#ff9a3c' : c.busy === 'breach' ? '#9fd0ff' : c.busy === 'fight' || c.busy === 'sabotage' ? '#ff6060' : '#ffe066';
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(c.busy === 'fire' ? '\u2668' : c.busy === 'fight' ? '\u2694' : c.busy === 'sabotage' ? '\u26A0' : '\u2692', c.x + 12, ty + 4);
    }
  }

  // Mind-controlled crew glow purple.
  for (const c of it.crew) {
    if (!c.mindT || !seen(it.tiles[c.tile].room)) continue;
    ctx.strokeStyle = `rgba(200,120,255,${0.6 + 0.3 * Math.sin(t * 8)})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(c.x, c.y, 16, 0, Math.PI * 2);
    ctx.stroke();
  }
  // A hacking drone attached to a room: a pulsing marker on the room.
  if (it.lockRoom !== undefined && it.lockRoom >= 0) {
    const r = ship.layout.rooms.find((rm) => rm.id === it.lockRoom);
    if (r) {
      const x = (r.x + r.w) * TILE - 10, y = r.y * TILE + 10;
      ctx.fillStyle = '#9dff6b';
      ctx.beginPath();
      ctx.arc(x, y, 7 + Math.sin(t * 6), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(157,255,107,0.5)';
      ctx.lineWidth = 2;
      ctx.strokeRect(r.x * TILE + 2, r.y * TILE + 2, r.w * TILE - 4, r.h * TILE - 4);
    }
  }

  // Weapons on their mounts
  ship.weapons.forEach((w, i) => {
    const mt = mountTransform(ship, i);
    const wa = art?.weapons[i];
    if (!mt || !wa?.img || !wa.anim || !wa.sheet) return;
    let frame = 0;
    if (w.fireT > 0) frame = wa.anim.fireFrame + Math.floor((1 - w.fireT / 0.35) * Math.max(1, wa.anim.length - wa.anim.fireFrame));
    else if (w.powered) frame = Math.floor((w.charge / fullCharge(w)) * wa.anim.chargedFrame);
    const f = frameRect(wa.anim, wa.sheet, frame);
    ctx.save();
    ctx.translate(mt.x, mt.y);
    if (mt.rotate) ctx.rotate(Math.PI / 2);
    if (mt.mirror) ctx.scale(-1, 1);
    ctx.drawImage(wa.img, f.sx, f.sy, f.fw, f.fh, -wa.anim.mountPoint.x, -wa.anim.mountPoint.y, f.fw, f.fh);
    ctx.restore();
  });

  // Shields
  const layers = ship.shieldLayers;
  if (layers > 0 && !ship.dead) {
    const e = ship.layout.ellipse;
    const b = hr ?? localBounds(ship);
    const rx = e.w || b.w / 2 + 20, ry = e.h || b.h / 2 + 20;
    const cx = b.x + b.w / 2 + e.x, cy = b.y + b.h / 2 + e.y;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(90,170,255,${0.05 + 0.04 * layers})`;
    ctx.fill();
    ctx.strokeStyle = `rgba(120,200,255,${0.35 + 0.12 * layers})`;
    ctx.lineWidth = 2 + layers;
    ctx.stroke();
  }

  // Target markers and targeting highlight
  if (ship.side === 'enemy' && !ship.dead) {
    for (const r of ship.layout.rooms) {
      const x = r.x * TILE, y = r.y * TILE, w = r.w * TILE, h = r.h * TILE;
      if (ui.targeting) {
        ctx.strokeStyle = `rgba(255,220,80,${0.5 + 0.3 * Math.sin(t * 5)})`;
        ctx.lineWidth = 3;
        ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
      }
      const ids = ui.targets.get(r.id);
      if (ids?.length) {
        ctx.strokeStyle = '#ffd040';
        ctx.lineWidth = 3;
        const cx = x + w / 2, cy = y + h / 2;
        ctx.beginPath();
        ctx.arc(cx, cy, 13, 0, Math.PI * 2);
        ctx.stroke();
        line(ctx, cx - 18, cy, cx - 8, cy); line(ctx, cx + 8, cy, cx + 18, cy);
        line(ctx, cx, cy - 18, cx, cy - 8); line(ctx, cx, cy + 8, cx, cy + 18);
        ctx.fillStyle = '#ffd040';
        ctx.font = 'bold 12px system-ui, sans-serif';
        ctx.fillText(ids.map((n) => n + 1).join(''), cx + 16, cy - 14);
      }
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------- effects

/** @param {CanvasRenderingContext2D} ctx @param {World} world */
function drawProjectiles(ctx, world) {
  for (const p of world.projectiles) {
    if (p.delay > 0 || p.weapon.type === 'BEAM') continue;
    const k = p.t / RULES.flightSec;
    const start = muzzle(p.from, p.weaponIndex);
    const end = roomPoint(p.to, p.room, p.aim);
    const c0 = center(p.from), c1 = center(p.to);
    let dx = c1.x - c0.x, dy = c1.y - c0.y;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    const far = 2200;
    let pos, from, to, kk;
    if (k < 0.45) {
      from = start; to = { x: start.x + dx * far, y: start.y + dy * far }; kk = k / 0.45;
    } else {
      to = end; from = { x: end.x - dx * far * 0.5, y: end.y - dy * far * 0.5 }; kk = (k - 0.45) / 0.55;
    }
    pos = { x: from.x + (to.x - from.x) * kk, y: from.y + (to.y - from.y) * kk };
    const ang = Math.atan2(to.y - from.y, to.x - from.x);
    const proj = p.from.art?.weapons[p.weaponIndex]?.proj;
    ctx.save();
    ctx.translate(pos.x, pos.y);
    if (proj) {
      const frame = Math.floor((world.time / Math.max(0.05, proj.anim.time)) * proj.anim.length) % Math.max(1, proj.anim.length);
      const f = frameRect(proj.anim, proj.sheet, frame);
      const sc = (p.to.view?.s ?? 1);
      ctx.rotate(ang + (f.fh > f.fw ? Math.PI / 2 : 0));
      ctx.scale(sc, sc);
      ctx.drawImage(proj.img, f.sx, f.sy, f.fw, f.fh, -f.fw / 2, -f.fh / 2, f.fw, f.fh);
    } else {
      ctx.rotate(ang);
      ctx.fillStyle = p.weapon.type === 'MISSILES' ? '#ffcf6b' : p.weapon.ion > 0 ? '#6bc8ff' : '#ff5a5a';
      ctx.shadowColor = ctx.fillStyle;
      ctx.shadowBlur = 10;
      ctx.fillRect(-12, -2.5, 24, 5);
    }
    ctx.restore();
  }
}

/** @param {CanvasRenderingContext2D} ctx @param {World} world */
function drawEvents(ctx, world) {
  for (const e of world.events) {
    const age = world.time - e.t;
    if (!e.ship.view) continue;
    if (e.type === 'hit' || e.type === 'destroyed') {
      if (e.weapon?.type === 'BEAM' && age < 0.8) beam(ctx, e.ship, e.room ?? 0, 1 - age / 0.8);
    }
  }
}

/** @param {CanvasRenderingContext2D} ctx @param {Ship} ship @param {number} room @param {number} a */
function beam(ctx, ship, room, a) {
  const r = ship.layout.rooms.find((rm) => rm.id === room);
  if (!r) return;
  const p0 = toScreen(ship, r.x * TILE - 20, r.y * TILE + r.h * TILE * 0.3);
  const p1 = toScreen(ship, (r.x + r.w) * TILE + 20, r.y * TILE + r.h * TILE * 0.7);
  ctx.strokeStyle = `rgba(255,90,90,${a})`;
  ctx.lineWidth = 6;
  ctx.shadowColor = '#ff4040';
  ctx.shadowBlur = 14;
  line(ctx, p0.x, p0.y, p1.x, p1.y);
  ctx.shadowBlur = 0;
}

// ---------------------------------------------------------------- entry

/**
 * @param {CanvasRenderingContext2D} ctx @param {World} world
 * @param {{w: number, h: number, player: Rect, enemy: Rect}} layout
 * @param {{targeting: boolean, targets: Map<number, number[]>, selectedCrew?: number | null, sensors?: number}} ui
 */
export function render(ctx, world, layout, ui) {
  const [player, enemy] = world.ships;
  if (enemy) {
    fitView(player, layout.player);
    fitView(enemy, layout.enemy);
  } else {
    // No enemy ship: the player's ship gets the whole view.
    const a = layout.player, b = layout.enemy;
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    fitView(player, { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y });
  }
  drawBackdrop(ctx, layout.w, layout.h, world.time);
  ingest(world, roomPoint, muzzle, center);
  const sh = shakeOffset();
  ctx.save();
  ctx.translate(sh.x, sh.y);
  const hz = world.hazard;
  if (hz?.type === 'sun') {
    const until = hz.next - world.time;
    const glow = until < RULES.flareWarnSec ? 0.25 + 0.2 * Math.sin(world.time * 10) : 0.12;
    const g = ctx.createRadialGradient(layout.w, 0, 10, layout.w, 0, Math.max(layout.w, layout.h));
    g.addColorStop(0, `rgba(255,170,60,${glow + 0.2})`);
    g.addColorStop(1, 'rgba(255,120,40,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, layout.w, layout.h);
  } else if (hz?.type === 'nebula' || hz?.type === 'storm') {
    ctx.fillStyle = hz.type === 'storm' ? 'rgba(120,80,255,0.12)' : 'rgba(150,90,200,0.1)';
    ctx.fillRect(0, 0, layout.w, layout.h);
  } else if (hz?.type === 'asteroid') {
    ctx.fillStyle = '#6b5a4a';
    for (let k = 0; k < 14; k++) {
      const x = ((k * 137 + world.time * (20 + (k % 5) * 9)) % (layout.w + 80)) - 40;
      const y = (k * 89) % layout.h;
      ctx.beginPath();
      ctx.arc(x, y, 3 + (k % 4) * 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (enemy) {
    ctx.strokeStyle = 'rgba(255,120,90,0.25)';
    ctx.lineWidth = 1;
    roundRect(ctx, layout.enemy.x, layout.enemy.y, layout.enemy.w, layout.enemy.h, 12);
    ctx.stroke();
  }
  drawShip(ctx, player, world.time, { targeting: false, targets: new Map(), selectedCrew: ui.selectedCrew ?? null, sensors: ui.sensors });
  if (enemy) drawShip(ctx, enemy, world.time, ui);
  drawDrones(ctx, world);
  drawProjectiles(ctx, world);
  drawEvents(ctx, world);
  drawFx(ctx);
  ctx.restore();
  drawHurt(ctx, layout.w, layout.h);
}

/** @param {CanvasRenderingContext2D} ctx */
function line(ctx, x0, y0, x1, y1) {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

/** @param {CanvasRenderingContext2D} ctx */
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export { maxShieldLayers, capacity };
