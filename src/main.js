// @ts-check
import { openArchives } from './archive.js';
import { GameData } from './data.js';
import {
  makeShip, makeWorld, step, aim, setSystemPower, setWeaponPower, capacity, freePower, usedPower,
  evasion, maxShieldLayers, weaponReady, SUBSYSTEMS, teamCrew, teleportReady, teleportSend, teleportRecall,
  gatherCrew, setHazard, cloak, cloakReady, sensorLevel, setDronePower, fullCharge, weaponStats, fireEarly, storedCharges,
  batteryReady, startBattery,
} from './combat.js';
import { enemyAI, boarderAI } from './ai.js';
import { render, loadShipArt, roomAt, toLocal, SYSTEM_SHORT, ensureCrewArt } from './render.js';
import { orderMove, crewNear, doorNear, setDoor, setAllDoors, shipO2, crewRoom, skillLevel, addCrew } from './interior.js';
import { TILE } from './data.js';
import { saveFiles, loadFiles, clearFiles } from './store.js';
import { EventDB } from './events.js';
import { Sounds } from './audio.js';
import { stepFx, resetFx } from './fx.js';
import { launchHack, pulse, pulseReady, hackSystem, mindReady, mindControl, HACK } from './hacking.js';
import { startCampaign, showRun } from './campaign-ui.js';
import { savedRunInfo, loadRun, clearRun } from './save.js';

/** @typedef {import('./combat.js').World} World */
/** @typedef {import('./combat.js').Ship} Ship */

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

/** @type {GameData | null} */
let data = null;
/** @type {EventDB | null} */
let events = null;
/** @type {Sounds | null} */
let sounds = null;
let muted = false;
try { muted = localStorage.getItem('openftl-muted') === '1'; } catch { /* no storage */ }

/** Player settings, kept in this browser. */
const settings = { pauseOnStart: true, autofire: true, speed: 1, difficulty: 0, autoPause: true };
/** What auto pause has already reacted to in this fight. */
let watch = { boarders: 0, lowHull: false, fires: 0, broken: new Set() };
try { Object.assign(settings, JSON.parse(localStorage.getItem('openftl-settings') ?? '{}')); } catch { /* defaults */ }
function saveSettings() {
  try { localStorage.setItem('openftl-settings', JSON.stringify(settings)); } catch { /* no storage */ }
}
/** True while choosing a room for every weapon at once. */
let aimingAll = false;
/** @type {((r: 'hull' | 'crew' | 'lost' | 'fled' | 'surrender') => void) | null} set while a run's fight is on */
let fightDone = null;
/** @type {{threshold: number, offer: () => Promise<boolean>} | null} */
let surrender = null;
/** @type {World | null} */
let world = null;
let paused = false;
/** @type {number | null} */
let selected = null;
/** @type {number | null} selected crew id */
let selectedCrew = null;
/** True while choosing where to send crew with the teleporter. */
let beaming = false;
/** Choosing a system to hack, or a crew member to mind control. */
let hackPick = false;
let mindPick = false;

/** Player crew wherever they are, with the ship they are on. */
function myCrew() {
  if (!world) return [];
  return world.ships.flatMap((ship) => ship.interior.crew.filter((c) => c.team === 'player').map((c) => ({ c, ship })));
}

// ------------------------------------------------------------ errors

/** @param {unknown} e */
function showError(e) {
  const el = $('error');
  const msg = e instanceof Error ? `${e.message}\n${(e.stack ?? '').split('\n').slice(0, 4).join('\n')}` : String(e);
  el.textContent = msg;
  el.hidden = false;
  $('status').textContent = '';
  console.error(e);
}
window.addEventListener('error', (ev) => showError(ev.error ?? ev.message));
window.addEventListener('unhandledrejection', (ev) => showError(ev.reason));

// ------------------------------------------------------------ setup

const fileInput = /** @type {HTMLInputElement} */ ($('file'));
fileInput.addEventListener('change', async () => {
  const files = [...(fileInput.files ?? [])];
  if (!files.length) return;
  await loadData(files.map((f) => ({ name: f.name, blob: f })), true);
});

/** @param {{name: string, blob: Blob}[]} files @param {boolean} remember */
async function loadData(files, remember) {
  $('error').hidden = true;
  $('pick').hidden = true;
  const status = $('status');
  try {
    status.textContent = 'Opening ' + files.map((f) => f.name).join(' and ') + '...';
    const archive = await openArchives(files.map((f) => f.blob));
    data = await GameData.load(archive, (m) => (status.textContent = m + '...'));
    status.textContent = 'Reading events...';
    events = await EventDB.load(data);
    sounds = await Sounds.load(data);
    sounds.muted = muted;
    const n = data.playerShips().length;
    status.textContent = `Loaded ${data.ships.size} ships, ${data.weapons.size} weapons and ${events.events.size + events.lists.size} events.`;
    if (!n) throw new Error('No player ships found in this data.');
    fillPickers();
    /** @type {HTMLSelectElement} */ ($('difficulty')).value = String(settings.difficulty);
    $('pick').hidden = false;
    $('continue-run').hidden = !savedRunInfo(data);
    if (remember) {
      const ok = await saveFiles(files);
      if (ok) status.textContent += ' Saved for next time.';
    }
  } catch (e) {
    showError(e);
  }
}

function fillPickers() {
  if (!data) return;
  const ps = /** @type {HTMLSelectElement} */ ($('player-ship'));
  const es = /** @type {HTMLSelectElement} */ ($('enemy-ship'));
  ps.innerHTML = '';
  es.innerHTML = '<option value="">Random</option>';
  for (const s of data.playerShips()) ps.add(new Option(data.shipLabel(s), s.name));
  const enemies = data.enemyShips().sort((a, b) => a.name.localeCompare(b.name));
  for (const s of enemies) es.add(new Option(data.shipLabel(s) === s.name ? s.name : `${data.shipLabel(s)} (${s.name})`, s.name));
  ps.onchange = () => drawPreview().catch(() => {});
  drawPreview().catch(() => {});
}

/** Show the chosen ship on the setup screen. */
async function drawPreview() {
  if (!data) return;
  const bp = data.ships.get(/** @type {HTMLSelectElement} */ ($('player-ship')).value);
  const cv = /** @type {HTMLCanvasElement} */ ($('preview'));
  const c = /** @type {CanvasRenderingContext2D} */ (cv.getContext('2d'));
  c.clearRect(0, 0, cv.width, cv.height);
  if (!bp) return;
  const lay = await data.layout(bp.layout);
  const img = await data.image(data.shipImagePath(bp.img, 'base'));
  if (!lay) return;
  const hull = { x: lay.hull.x, y: lay.hull.y, w: lay.hull.w || img?.width || 0, h: lay.hull.h || img?.height || 0 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of lay.rooms) {
    x0 = Math.min(x0, r.x * TILE); y0 = Math.min(y0, r.y * TILE);
    x1 = Math.max(x1, (r.x + r.w) * TILE); y1 = Math.max(y1, (r.y + r.h) * TILE);
  }
  if (img) { x0 = Math.min(x0, hull.x); y0 = Math.min(y0, hull.y); x1 = Math.max(x1, hull.x + hull.w); y1 = Math.max(y1, hull.y + hull.h); }
  const sc = Math.min(cv.width / (x1 - x0), cv.height / (y1 - y0)) * 0.9;
  c.save();
  c.translate((cv.width - (x1 - x0) * sc) / 2 - x0 * sc, (cv.height - (y1 - y0) * sc) / 2 - y0 * sc);
  c.scale(sc, sc);
  if (img) c.drawImage(img, hull.x, hull.y, hull.w, hull.h);
  c.fillStyle = 'rgba(201,204,211,0.85)';
  c.strokeStyle = '#1a1d24';
  c.lineWidth = 3;
  for (const r of lay.rooms) {
    c.fillRect(r.x * TILE, r.y * TILE, r.w * TILE, r.h * TILE);
    c.strokeRect(r.x * TILE, r.y * TILE, r.w * TILE, r.h * TILE);
  }
  c.restore();
  const weapons = bp.weapons.map((n) => data?.weapons.get(n)?.title ?? n).join(', ') || 'none';
  const systems = Object.keys(bp.systems).filter((k) => bp.systems[k].start).join(', ');
  $('preview-info').textContent = `Hull ${bp.health} \u00b7 Reactor ${bp.maxPower} \u00b7 Weapons: ${weapons} \u00b7 Systems: ${systems}`;
}

(async () => {
  const saved = await loadFiles();
  if (!saved) return;
  const size = saved.reduce((a, f) => a + f.blob.size, 0);
  const btn = $('use-saved');
  btn.textContent = `Continue with ${saved.map((f) => f.name).join(' + ')} (${Math.round(size / 1e6)} MB)`;
  $('saved').hidden = false;
  btn.onclick = () => loadData(saved, false);
  $('forget-saved').onclick = async () => {
    await clearFiles();
    $('saved').hidden = true;
  };
})();

$('start').addEventListener('click', () => startBattle().catch(showError));
$('start-run').addEventListener('click', () => startRun().catch(showError));

async function newPlayerShip(/** @type {() => number} */ rng) {
  if (!data) throw new Error('Load your data first.');
  const pbp = data.ships.get(/** @type {HTMLSelectElement} */ ($('player-ship')).value);
  if (!pbp) throw new Error('Pick a ship first.');
  const play = await data.layout(pbp.layout);
  if (!play) throw new Error(`Could not read the layout for ${pbp.name}.`);
  const player = makeShip(data, pbp, play, 'player', rng);
  await loadShipArt(data, player);
  return player;
}

$('continue-run').addEventListener('click', () => startRun(true).catch(showError));
{
  const ap = /** @type {HTMLInputElement} */ ($('autopause'));
  ap.checked = settings.autoPause;
  ap.onchange = () => { settings.autoPause = ap.checked; saveSettings(); };
}
$('difficulty').addEventListener('change', () => {
  settings.difficulty = Number(/** @type {HTMLSelectElement} */ ($('difficulty')).value);
  saveSettings();
});

async function startRun(resume = false) {
  if (!data || !events) return;
  const rng = mulberry32((Date.now() ^ 0xc0ffee) >>> 0);
  let saved = null;
  if (resume) {
    const info = savedRunInfo(data);
    saved = info ? await loadRun(data, events, info, rng) : null;
    if (!saved) throw new Error('That saved run could not be loaded with this data.');
    await loadShipArt(data, saved.ship);
  } else clearRun();
  const player = saved ? saved.ship : await newPlayerShip(rng);
  $('setup').hidden = true;
  const d = data, ev = events;
  startCampaign({
    data: d, events: ev, ship: player, rng, difficulty: settings.difficulty,
    fight: async (blueprint, sector, offer, boarders, environment) => {
      const bp = blueprint ? d.ships.get(blueprint) : undefined;
      const lay = bp ? await d.layout(bp.layout) : null;
      let enemy = null;
      if (bp && lay && lay.rooms.length) {
        enemy = makeShip(d, bp, lay, 'enemy', rng, { sector, difficulty: settings.difficulty });
        await loadShipArt(d, enemy);
      } else if (!boarders?.count) return 'hull'; // unreadable ship and nothing else: treat as won
      if (boarders?.count) {
        await ensureCrewArt(d, boarders.cls);
        const rooms = player.layout.rooms;
        for (let k = 0; k < boarders.count; k++) {
          const room = rooms[Math.floor(rng() * rooms.length)]?.id ?? 0;
          addCrew(player.interior, boarders.cls, room, `Boarder ${k + 1}`, 'enemy');
        }
      }
      showRun(false);
      beginWorld(player, enemy, rng);
      if (environment && world) setHazard(world, environment);
      player.ftl = 0;
      surrender = offer;
      $('jump').hidden = false;
      return new Promise((resolve) => {
        fightDone = (r) => {
          if (world) {
            for (const s of world.ships) { s.reactorLoss = 0; s.hack = null; s.mindCd = 0; }
            for (const s of world.ships) for (const c of s.interior.crew) {
              if (c.mindT) { c.team = /** @type {any} */ (c.origTeam ?? c.team); c.mindT = 0; c.origTeam = undefined; c.mindBy = undefined; }
            }
            for (const sys of player.systems.values()) sys.hacked = false;
            // Anyone still waiting in the clone bay comes out after the fight.
            for (const q of player.clones) {
              const cbRoom = player.systems.get('clonebay')?.room ?? player.layout.rooms[0]?.id ?? 0;
              const back = addCrew(player.interior, q.c.cls, cbRoom, q.c.name, 'player');
              if (back) back.xp = q.c.xp;
            }
            player.clones = [];
            player.batteryT = 0; player.batteryCd = 0;
            gatherCrew(world);
            player.interior.crew = player.interior.crew.filter((c) => c.team === 'player');
          }
          fightDone = null;
          surrender = null;
          $('jump').hidden = true;
          $('game').hidden = true;
          world = null;
          showRun(true);
          resolve(r);
        };
      });
    },
    restore: (ship) => repairBetweenFights(ship),
    quit: () => {
      world = null;
      $('game').hidden = true;
      $('setup').hidden = false;
      $('continue-run').hidden = !(data && savedRunInfo(data));
    },
  }, saved);
}

$('jump').addEventListener('click', () => {
  if (!world || !fightDone) return;
  if (world.ships[0].ftl < 1) {
    flash('FTL drive still charging');
    return;
  }
  fightDone('fled');
});

/** Pause when something needs the player's attention. */
function autoPauseCheck() {
  if (!world) return;
  const p = world.ships[0];
  if (p.dead) return;
  /** @type {string[]} */
  const why = [];
  const boarders = p.interior.crew.filter((c) => c.team !== 'player').length;
  if (boarders > watch.boarders) why.push('Intruders aboard!');
  watch.boarders = boarders;
  const fires = p.interior.fires.size;
  if (fires > 0 && watch.fires === 0) why.push('Fire on board!');
  watch.fires = fires;
  if (!watch.lowHull && p.hull <= p.maxHull / 3) { watch.lowHull = true; why.push('Hull critical!'); }
  for (const s of p.systems.values()) {
    if (s.damage >= s.level && !watch.broken.has(s.name)) {
      watch.broken.add(s.name);
      why.push(`${s.name[0].toUpperCase()}${s.name.slice(1)} knocked out!`);
    } else if (s.damage < s.level) watch.broken.delete(s.name);
  }
  if (why.length) {
    paused = true;
    flash(`${why[0]} Paused.`);
  }
}

let offering = false;
function checkSurrender() {
  if (!world || !surrender || offering) return;
  const enemy = world.ships[1];
  if (!enemy || enemy.dead || enemy.hull > surrender.threshold) return;
  const offer = surrender;
  surrender = null;
  offering = true;
  paused = true;
  offer.offer().then((accepted) => {
    offering = false;
    if (accepted && fightDone) fightDone('surrender');
    else paused = false;
  }).catch(showError);
}

/** Seeded generator so a fight can be replayed while debugging. @param {number} seed */
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @param {Ship | null} keep */
async function startBattle(keep = null) {
  if (!data) return;
  const rng = mulberry32((Date.now() ^ 0x5eed) >>> 0);
  const status = $('status');
  status.textContent = 'Preparing ships...';
  const player = keep ?? await newPlayerShip(rng);
  const wanted = /** @type {HTMLSelectElement} */ ($('enemy-ship')).value;
  const pool = wanted ? [data.ships.get(wanted)] : shuffle(data.enemyShips(), rng);
  let enemy = null;
  for (const ebp of pool.slice(0, 20)) {
    if (!ebp) continue;
    const lay = await data.layout(ebp.layout);
    if (!lay || !lay.rooms.length) continue;
    enemy = makeShip(data, ebp, lay, 'enemy', rng, { difficulty: settings.difficulty });
    if (!enemy.weapons.length) { enemy = null; continue; }
    break;
  }
  if (!enemy) throw new Error('Could not find an opponent ship with a readable layout and weapons.');
  await loadShipArt(data, enemy);
  beginWorld(player, enemy, rng);
  status.textContent = '';
}

/** @param {Ship} player @param {Ship | null} enemy @param {() => number} rng */
function beginWorld(player, enemy, rng) {
  world = makeWorld(player, enemy, rng);
  selected = null;
  selectedCrew = null;
  beaming = false;
  hackPick = false;
  mindPick = false;
  aimingAll = false;
  ended = false;
  resetFx();
  watch = { boarders: 0, lowHull: false, fires: 0, broken: new Set() };
  player.autofire = settings.autofire;
  const intro = $('intro');
  if (enemy && data) {
    intro.innerHTML = `<div class="k">ENEMY SHIP</div><div class="n">${escapeHtml(data.shipLabel(enemy.bp))}</div>`;
  } else intro.innerHTML = `<div class="k">INTRUDER ALERT</div><div class="n">Boarders aboard!</div>`;
  intro.hidden = false;
  intro.style.animation = 'none';
  void intro.offsetWidth;
  intro.style.animation = '';
  paused = settings.pauseOnStart && !!enemy;
  if (paused) setTimeout(() => flash('Paused: aim your weapons, then tap Resume'), 50);
  setTimeout(maybeHelp, 100);
  for (const w of player.weapons) w.target = null;
  buildPanel();
  $('setup').hidden = true;
  $('game').hidden = false;
  $('overlay').hidden = true;
  resize();
}

/** @template T @param {T[]} a @param {() => number} rng */
function shuffle(a, rng) {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

// ------------------------------------------------------------ panel

function buildPanel() {
  if (!world) return;
  const player = world.ships[0];
  const sysEl = $('systems');
  sysEl.innerHTML = '';
  for (const s of player.systems.values()) {
    const div = document.createElement('div');
    div.className = 'sys' + (SUBSYSTEMS.has(s.name) ? ' sub' : '');
    div.dataset.sys = s.name;
    const label = SYSTEM_SHORT[/** @type {keyof typeof SYSTEM_SHORT} */ (s.name)] ?? s.name.slice(0, 3);
    div.innerHTML = `<div class="lbl">${label}</div><div class="bars"></div>`;
    if (!SUBSYSTEMS.has(s.name) && s.name !== 'weapons') {
      const btns = document.createElement('div');
      btns.className = 'btns';
      const minus = document.createElement('button');
      minus.textContent = '−';
      minus.onclick = () => setSystemPower(player, s.name, s.power - (s.name === 'shields' ? 2 : 1));
      const plus = document.createElement('button');
      plus.textContent = '+';
      plus.onclick = () => setSystemPower(player, s.name, s.power + (s.name === 'shields' && s.power % 2 === 0 ? 2 : 1));
      btns.append(minus, plus);
      div.append(btns);
    }
    sysEl.append(div);
  }
  const wEl = $('weapons');
  wEl.innerHTML = '';
  player.weapons.forEach((w, i) => {
    const div = document.createElement('div');
    div.className = 'wpn';
    div.innerHTML = `<div class="t">${i + 1}. ${escapeHtml(w.bp.short)}</div><div class="m"></div><div class="chg"><i></i></div>`;
    const pw = document.createElement('button');
    pw.className = 'pw';
    pw.textContent = '⏻';
    pw.onclick = (ev) => {
      ev.stopPropagation();
      if (w.powered) {
        setWeaponPower(player, i, false);
        w.target = null;
        if (selected === i) selected = null;
      } else if (!setWeaponPower(player, i, true)) flash('Not enough power');
    };
    div.append(pw);
    div.onclick = () => selectWeapon(i);
    wEl.append(div);
  });
  player.drones.forEach((d, i) => {
    const div = document.createElement('div');
    div.className = 'wpn drone';
    div.dataset.drone = String(i);
    div.innerHTML = `<div class="t">${escapeHtml(d.bp.short)}</div><div class="m"></div>`;
    div.onclick = () => {
      if (d.powered) setDronePower(player, i, false);
      else if (!setDronePower(player, i, true)) {
        const ds = player.systems.get('drones');
        flash(d.bp.type === 'HACKING' ? 'This drone type is not supported yet'
          : !d.deployed && player.droneParts <= 0 ? 'No drone parts left'
          : ds && capacity(ds) <= 0 ? 'Drone control is down' : 'Not enough power');
      }
    };
    wEl.append(div);
  });
  buildCrewRow();
  const af = /** @type {HTMLInputElement} */ ($('autofire'));
  af.checked = player.autofire;
  af.onchange = () => { player.autofire = af.checked; settings.autofire = af.checked; saveSettings(); };
}

function buildCrewRow() {
  if (!world) return;
  const el = $('crew');
  el.innerHTML = '';
  for (const { c } of myCrew()) {
    const div = document.createElement('div');
    div.className = 'crew';
    div.dataset.id = String(c.id);
    div.innerHTML = `<div class="t">${escapeHtml(c.name)}</div><div class="hp"><i></i></div><div class="m"></div>`;
    div.onclick = () => {
      selected = null;
      selectedCrew = selectedCrew === c.id ? null : c.id;
      if (selectedCrew !== null) flash('Tap a room to send them there');
    };
    el.append(div);
  }
}

/** @param {string} tab */
function showTab(tab) {
  $('panel').dataset.tab = tab;
  for (const b of /** @type {NodeListOf<HTMLElement>} */ ($('panel').querySelectorAll('.tabs button'))) {
    b.classList.toggle('on', b.dataset.tab === tab);
  }
}
for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.tabs button'))) {
  b.addEventListener('click', () => showTab(b.dataset.tab ?? 'weapons'));
}
showTab('weapons');

$('doors-open').addEventListener('click', () => { if (world) setAllDoors(world.ships[0].interior, true, false); });
$('doors-close').addEventListener('click', () => { if (world) setAllDoors(world.ships[0].interior, false, true); });

/** @param {number} i */
function selectWeapon(i) {
  if (!world) return;
  const player = world.ships[0];
  const w = player.weapons[i];
  if (!w) return;
  selectedCrew = null;
  // A partly charged charge weapon that is already aimed fires what it has.
  if (selected !== i && w.target !== null && (w.bp.chargeLevels || 1) > 1 && !weaponReady(w, player)
    && storedCharges(w) >= 1 && fireEarly(world, player, i)) {
    flash('Fired early');
    return;
  }
  if (selected === i) {
    selected = null;
    return;
  }
  if (!w.powered && !setWeaponPower(player, i, true)) {
    flash('Not enough power');
    return;
  }
  if (player.missiles < w.bp.missiles) {
    flash('Out of missiles');
    return;
  }
  selected = i;
}

/** @param {string} s */
function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
}

let flashT = 0;
/** @param {string} msg */
function flash(msg) {
  const b = $('banner');
  b.textContent = msg;
  b.hidden = false;
  flashT = 1.6;
}

/** @param {Ship} ship */
function hudHtml(ship) {
  const pct = Math.max(0, (ship.hull / ship.maxHull) * 100);
  const max = maxShieldLayers(ship);
  let pips = '';
  for (let k = 0; k < Math.max(max, ship.shieldLayers); k++) pips += `<span class="${k < ship.shieldLayers ? 'on' : ''}"></span>`;
  const name = data ? data.shipLabel(ship.bp) : ship.bp.name;
  const extras = [`Hull <b>${ship.hull}/${ship.maxHull}</b>`, `Dodge <b>${evasion(ship)}%</b>`, `O2 <b>${Math.round(shipO2(ship.interior))}%</b>`];
  if (ship.side === 'player') extras.push(`Missiles <b>${ship.missiles}</b>`);
  if (ship.side === 'player' && ship.drones.length) extras.push(`Parts <b>${ship.droneParts}</b>`);
  return `<div class="name">${escapeHtml(name)}</div><div class="hullbar"><i style="width:${pct}%"></i></div>` +
    `<div class="pips">${pips}</div><div class="stats">${extras.map((x) => `<span>${x}</span>`).join('')}</div>`;
}

let panelH = 0;
function updatePanel() {
  if (!world) return;
  const h = $('panel').getBoundingClientRect().height;
  if (h !== panelH) {
    panelH = h;
    resize();
  }
  const player = world.ships[0];
  $('hud-player').innerHTML = hudHtml(player);
  const hz = world.hazard;
  const hzName = hz ? { sun: 'Solar flares', asteroid: 'Asteroid field', pulsar: 'Pulsar', storm: 'Ion storm: reactor halved', nebula: 'Nebula' }[hz.type] ?? '' : '';
  $('hazard').textContent = hzName;
  $('hazard').hidden = !hzName;
  const foe = world.ships[1];
  const sens = sensorLevel(world, player);
  $('hud-enemy').innerHTML = foe ? hudHtml(foe) + (sens >= 3 ? `<div>Weapons ${foe.weapons.map((w) => `${Math.floor((w.charge / fullCharge(w)) * 100)}%`).join(' ')}</div>` : '') : `<div class="name">Boarders</div><div>${teamCrew(world, 'enemy').length} aboard</div>`;
  $('reactor').innerHTML = `<b>${freePower(player)}</b>free<br>${usedPower(player)}/${player.reactor}`;
  for (const div of /** @type {NodeListOf<HTMLElement>} */ ($('systems').querySelectorAll('.sys'))) {
    const s = player.systems.get(div.dataset.sys ?? '');
    if (!s) continue;
    const isSub = SUBSYSTEMS.has(s.name);
    const on = isSub ? capacity(s) : s.name === 'weapons'
      ? player.weapons.reduce((a, w) => a + (w.powered ? w.bp.power : 0), 0)
      : s.name === 'drones' ? player.drones.reduce((a, d) => a + (d.powered ? d.bp.power : 0), 0) : s.power;
    let bars = '';
    for (let k = 0; k < s.level; k++) {
      const cls = k >= s.level - s.damage ? 'dmg' : k >= s.level - s.damage - s.ion ? 'ion' : k < on ? 'on' : '';
      bars += `<i class="${cls}"></i>`;
    }
    const b = /** @type {HTMLElement} */ (div.querySelector('.bars'));
    if (b.innerHTML !== bars) b.innerHTML = bars;
  }
  const cards = $('weapons').children;
  player.weapons.forEach((w, i) => {
    const c = /** @type {HTMLElement} */ (cards[i]);
    if (!c) return;
    c.classList.toggle('on', w.powered);
    c.classList.toggle('off', !w.powered);
    c.classList.toggle('sel', selected === i);
    c.classList.toggle('ready', weaponReady(w, player));
    const bits = [`${w.bp.power}P`];
    if (w.bp.boost && (w.boosts ?? 0) > 0) bits.push(`chain x${w.boosts}`);
    if (w.bp.chargeLevels > 1) bits.push(`${Math.min(w.bp.chargeLevels, Math.floor(w.charge / weaponStats(w).cooldown))}/${w.bp.chargeLevels} charges`);
    if (w.bp.missiles) bits.push(`${w.bp.missiles} missile`);
    if (w.target !== null) bits.push('aimed');
    /** @type {HTMLElement} */ (c.querySelector('.m')).textContent = bits.join(' · ');
    /** @type {HTMLElement} */ (c.querySelector('.chg > i')).style.width = `${(w.charge / fullCharge(w)) * 100}%`;
  });
  for (const div of /** @type {NodeListOf<HTMLElement>} */ ($('weapons').querySelectorAll('.drone'))) {
    const d = player.drones[Number(div.dataset.drone)];
    if (!d) continue;
    div.classList.toggle('on', d.powered);
    div.classList.toggle('off', !d.powered);
    /** @type {HTMLElement} */ (div.querySelector('.m')).textContent =
      `${d.bp.power}P \u00b7 ${d.powered ? 'active' : d.deployed ? 'tap to power' : `launch (${player.droneParts} parts)`}`;
  }
  const chips = /** @type {NodeListOf<HTMLElement>} */ ($('crew').querySelectorAll('.crew'));
  const alive = new Map(myCrew().map((m) => [String(m.c.id), m]));
  if (chips.length !== alive.size) buildCrewRow();
  for (const chip of chips) {
    const m = alive.get(chip.dataset.id ?? '');
    if (!m) continue;
    const c = m.c;
    chip.classList.toggle('sel', selectedCrew === c.id);
    /** @type {HTMLElement} */ (chip.querySelector('.hp > i')).style.width = `${Math.max(0, (c.hp / c.maxHp) * 100)}%`;
    const sys = [...m.ship.systems.values()].find((s) => s.room === crewRoom(m.ship.interior, c));
    const busy = { fire: 'fighting fire', breach: 'patching hull', repair: 'repairing', fight: 'fighting', sabotage: 'sabotaging' }[c.busy];
    let where = c.path.length ? 'moving' : busy ?? (sys ? (SYSTEM_SHORT[/** @type {keyof typeof SYSTEM_SHORT} */ (sys.name)] ?? sys.name) : 'idle');
    if (m.ship !== player) where = `aboard enemy \u00b7 ${where}`;
    const ranks = (['pilot', 'engines', 'shields']).map((k) => skillLevel(c, /** @type {any} */ (k)));
    const stars = ranks.some((r) => r > 0) ? ` \u00b7 P${ranks[0]} E${ranks[1]} S${ranks[2]}` : '';
    /** @type {HTMLElement} */ (chip.querySelector('.m')).textContent = where + stars;
  }
  if (selectedCrew !== null && !alive.has(String(selectedCrew))) selectedCrew = null;
  const cl = player.clones.length;
  $('cloning').hidden = !cl;
  if (cl) $('cloning').textContent = `Cloning ${cl}: ${Math.ceil(Math.min(...player.clones.map((q) => q.t)))}s`;
  const tele = player.systems.get('teleporter');
  const tb = $('tele');
  tb.hidden = !tele || !world.ships[1];
  if (!tb.hidden) {
    const ready = teleportReady(player);
    $('beam').textContent = beaming ? 'Pick a room' : ready ? 'Send crew' : `Teleporter ${Math.floor(player.teleT * 100)}%`;
    $('beam').classList.toggle('ready', ready);
    $('recall').hidden = !myCrew().some((m) => m.ship !== player);
  }
  const bb = $('battery');
  bb.hidden = !player.systems.get('battery');
  if (!bb.hidden) {
    bb.classList.toggle('ready', batteryReady(player));
    bb.textContent = player.batteryT > 0 ? `Battery ${Math.ceil(player.batteryT)}s` : batteryReady(player) ? 'Battery' : `Battery ${Math.ceil(player.batteryCd)}s`;
  }
  const cb = $('cloak');
  const cs = player.systems.get('cloaking');
  cb.hidden = !cs || !world.ships[1];
  if (!cb.hidden) {
    cb.classList.toggle('ready', cloakReady(player));
    cb.textContent = player.cloakT > 0 ? `Cloaked ${player.cloakT.toFixed(1)}s` : cloakReady(player) ? 'Cloak' : player.cloakCd > 0 ? `Cloak ${Math.ceil(player.cloakCd)}s` : 'Cloak off';
  }
  const hk = player.systems.get('hacking');
  $('hackbox').hidden = !hk || !world.ships[1];
  if (hk && world.ships[1]) {
    const h = player.hack;
    $('hack').hidden = !!h;
    $('hack').classList.toggle('ready', !h && !!hackSystem(player));
    $('hack').classList.toggle('on', hackPick);
    $('pulse').hidden = !h;
    if (h) {
      $('pulse').classList.toggle('ready', pulseReady(player));
      $('pulse').textContent = !h.attached ? 'Drone flying' : h.pulseT > 0 ? `Hacking ${h.pulseT.toFixed(1)}s` : h.cd > 0 ? `Pulse ${Math.ceil(h.cd)}s` : 'Pulse';
    }
  }
  const mc = player.systems.get('mind');
  $('mindbox').hidden = !mc;
  if (mc) {
    $('mind').classList.toggle('ready', mindReady(player));
    $('mind').classList.toggle('on', mindPick);
    $('mind').textContent = mindReady(player) ? 'Mind control' : `Mind ${Math.ceil(player.mindCd)}s`;
  }
  const jb = $('jump');
  if (!jb.hidden) {
    jb.classList.toggle('ready', player.ftl >= 1);
    jb.textContent = player.ftl >= 1 ? 'Jump away' : `FTL ${Math.floor(player.ftl * 100)}%`;
  }
  const pb = $('pause');
  pb.textContent = paused ? 'Resume' : 'Pause';
  $('aim-all').classList.toggle('on', aimingAll);
  pb.classList.toggle('on', paused);
}

$('pause').addEventListener('click', () => { paused = !paused; });
$('mute').addEventListener('click', () => {
  muted = !muted;
  if (sounds) sounds.muted = muted;
  try { localStorage.setItem('openftl-muted', muted ? '1' : '0'); } catch { /* no storage */ }
  $('mute').textContent = muted ? 'Sound off' : 'Sound on';
});
$('mute').textContent = muted ? 'Sound off' : 'Sound on';
// Phones only allow sound after a tap.
window.addEventListener('pointerdown', () => sounds?.unlock(), { capture: true });
window.addEventListener('keydown', (ev) => {
  if (!world || $('game').hidden) return;
  if (ev.code === 'Space') { paused = !paused; ev.preventDefault(); }
  else if (ev.key === 'Escape') selected = null;
  else if (/^[1-9]$/.test(ev.key)) selectWeapon(Number(ev.key) - 1);
});

// ------------------------------------------------------------ canvas

const canvas = /** @type {HTMLCanvasElement} */ ($('view'));
const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
let view = { w: 0, h: 0, player: { x: 0, y: 0, w: 1, h: 1 }, enemy: { x: 0, y: 0, w: 1, h: 1 } };

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const w = window.innerWidth, h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const top = $('hud').getBoundingClientRect().height + 8;
  const bottom = $('panel').getBoundingClientRect().height + 6;
  const ah = Math.max(80, h - top - bottom);
  if (w > ah * 1.25) {
    const pw = Math.round(w * 0.6);
    view = { w, h, player: { x: 4, y: top, w: pw - 8, h: ah }, enemy: { x: pw, y: top, w: w - pw - 6, h: ah } };
  } else {
    const ph = Math.round(ah * 0.5);
    view = { w, h, player: { x: 6, y: top, w: w - 12, h: ph - 4 }, enemy: { x: 6, y: top + ph, w: w - 12, h: ah - ph } };
  }
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));

canvas.addEventListener('pointerdown', (ev) => {
  if (!world) return;
  const [player, enemy] = world.ships;
  if (selected !== null && enemy) {
    const room = roomAt(enemy, ev.clientX, ev.clientY);
    if (room) aim(player, selected, room.id);
    selected = null;
    return;
  }
  if (aimingAll && enemy) {
    const room = roomAt(enemy, ev.clientX, ev.clientY);
    aimingAll = false;
    if (!room) return;
    let n = 0;
    player.weapons.forEach((w, i) => {
      if (!w.powered && !setWeaponPower(player, i, true)) return;
      if (player.missiles < w.bp.missiles) return;
      aim(player, i, room.id);
      n++;
    });
    flash(n ? `${n} weapons aimed` : 'No weapons ready to aim');
    return;
  }
  if (hackPick && enemy) {
    hackPick = false;
    const room = roomAt(enemy, ev.clientX, ev.clientY);
    const sys = room ? [...enemy.systems.values()].find((x) => x.room === room.id) : undefined;
    if (!sys) { flash('Pick a room with a system'); return; }
    if (launchHack(player, enemy, sys.name)) flash(`Hacking drone away: ${sys.name}`);
    else flash(player.droneParts <= 0 ? 'No drone parts left' : 'Hacking is not ready');
    return;
  }
  if (mindPick) {
    mindPick = false;
    for (const ship of world.ships) {
      if (!ship.view) continue;
      const p = toLocal(ship, ev.clientX, ev.clientY);
      const target = crewNear({ ...ship.interior, crew: ship.interior.crew.filter((m) => m.team !== 'player') }, p.x, p.y, Math.max(TILE * 0.6, 24 / ship.view.s));
      if (!target) continue;
      const visible = ship === player || sensorLevel(world, player) >= 2
        || ship.interior.crew.some((m) => m.team === 'player' && crewRoom(ship.interior, m) === crewRoom(ship.interior, target));
      if (!visible) { flash('You need to see them first'); return; }
      flash(mindControl(world, player, target) ? 'Mind control!' : target.cls === 'slug' ? 'That species is immune' : 'Mind control is not ready');
      return;
    }
    flash('Tap an enemy crew member');
    return;
  }
  if (beaming && enemy) {
    const room = roomAt(enemy, ev.clientX, ev.clientY);
    beaming = false;
    if (!room) return;
    const n = teleportSend(world, player, room.id);
    flash(n ? `${n} crew sent over` : 'Put crew in the teleporter room first');
    return;
  }
  // Which ship was tapped?
  const ships = enemy && roomAt(enemy, ev.clientX, ev.clientY) && !roomAt(player, ev.clientX, ev.clientY) ? [enemy, player] : [player, enemy].filter(Boolean);
  for (const ship of /** @type {Ship[]} */ (ships)) {
    if (!ship.view) continue;
    const p = toLocal(ship, ev.clientX, ev.clientY);
    // Touch targets scale up when the ship is drawn small.
    const reach = Math.max(TILE * 0.55, 22 / ship.view.s);
    const it = ship.interior;
    const c = crewNear({ ...it, crew: it.crew.filter((m) => m.team === 'player') }, p.x, p.y, reach);
    if (c) {
      selectedCrew = selectedCrew === c.id ? null : c.id;
      return;
    }
    if (selectedCrew !== null) {
      const who = it.crew.find((m) => m.id === selectedCrew);
      const room = roomAt(ship, ev.clientX, ev.clientY);
      if (who && room) {
        if (!orderMove(it, who, room.id)) flash('Room is full');
        selectedCrew = null;
        return;
      }
    }
    if (ship === player) {
      const d = doorNear(it, p.x, p.y, Math.max(TILE * 0.4, 18 / ship.view.s));
      if (d >= 0) {
        const doors = player.systems.get('doors');
        if (doors && capacity(doors) <= 0) flash('Door control is damaged');
        else setDoor(it, d);
        return;
      }
    }
  }
  selectedCrew = null;
});

$('battery').addEventListener('click', () => {
  if (!world) return;
  if (startBattery(world.ships[0])) flash('Backup battery on: extra power for 30 seconds');
  else flash('Battery is recharging');
});

$('cloak').addEventListener('click', () => {
  if (!world) return;
  if (!cloak(world.ships[0])) flash('Cloak is not ready');
});

$('hack').addEventListener('click', () => {
  if (!world?.ships[1]) return;
  if (world.ships[0].hack) { flash('Hacking drone already out'); return; }
  hackPick = !hackPick;
  mindPick = false;
  if (hackPick) flash('Tap an enemy system room to hack');
});
$('pulse').addEventListener('click', () => {
  if (!world) return;
  if (!pulse(world.ships[0])) flash('Hacking pulse is not ready');
});
$('mind').addEventListener('click', () => {
  if (!world) return;
  if (!mindReady(world.ships[0])) { flash('Mind control is charging'); return; }
  mindPick = !mindPick;
  hackPick = false;
  if (mindPick) flash('Tap an enemy crew member you can see');
});

$('aim-all').addEventListener('click', () => {
  if (!world?.ships[1]) return;
  selected = null;
  aimingAll = !aimingAll;
  if (aimingAll) flash('Tap an enemy room for all weapons');
});
$('speed').addEventListener('click', () => {
  settings.speed = settings.speed >= 2 ? 1 : 2;
  saveSettings();
  $('speed').textContent = `${settings.speed}x`;

function showHelp() {
  $('helpcard').hidden = false;
  if (world) paused = true;
}
$('help').addEventListener('click', showHelp);
$('help-close').addEventListener('click', () => {
  $('helpcard').hidden = true;
  try { localStorage.setItem('openftl-helped', '1'); } catch { /* no storage */ }
});
function maybeHelp() {
  let seenHelp = false;
  try { seenHelp = localStorage.getItem('openftl-helped') === '1'; } catch { /* no storage */ }
  if (!seenHelp) showHelp();
}
});
$('speed').textContent = `${settings.speed}x`;

function showHelp() {
  $('helpcard').hidden = false;
  if (world) paused = true;
}
$('help').addEventListener('click', showHelp);
$('help-close').addEventListener('click', () => {
  $('helpcard').hidden = true;
  try { localStorage.setItem('openftl-helped', '1'); } catch { /* no storage */ }
});
function maybeHelp() {
  let seenHelp = false;
  try { seenHelp = localStorage.getItem('openftl-helped') === '1'; } catch { /* no storage */ }
  if (!seenHelp) showHelp();
}

$('beam').addEventListener('click', () => {
  if (!world) return;
  if (!teleportReady(world.ships[0])) { flash('Teleporter is charging'); return; }
  beaming = !beaming;
  selected = null;
  if (beaming) flash('Tap a room on the enemy ship');
});
$('recall').addEventListener('click', () => {
  if (!world) return;
  const n = teleportRecall(world, world.ships[0]);
  flash(n ? `${n} crew brought back` : 'Teleporter is charging');
});

function showOverlay(title, text, buttons) {
  $('overlay-title').textContent = title;
  $('overlay-text').textContent = text;
  const box = $('overlay-buttons');
  box.innerHTML = '';
  for (const [label, fn] of buttons) {
    const b = document.createElement('button');
    b.className = 'primary';
    b.textContent = label;
    b.onclick = () => fn().catch(showError);
    box.append(b);
  }
  $('overlay').hidden = false;
}

function backToSetup() {
  world = null;
  $('game').hidden = true;
  $('setup').hidden = false;
  return Promise.resolve();
}

let last = performance.now();
let acc = 0;
let panelT = 0;
let ended = false;
let boarderT = 0;
const seenEvents = new WeakSet();
const DT = 1 / 60;

function frame(/** @type {number} */ now) {
  requestAnimationFrame(frame);
  const elapsed = Math.min(0.25, (now - last) / 1000);
  last = now;
  if (!world) return;
  checkSurrender();
  if (settings.autoPause && !paused) autoPauseCheck();
  if (!paused && $('overlay').hidden) {
    acc += elapsed * settings.speed;
    while (acc >= DT) {
      step(world, DT, enemyAI);
      boarderT -= DT;
      if (boarderT <= 0) {
        boarderT = 1;
        // Boarders on our ship are steered here when no enemy ship is around to do it.
        if (!world.ships[1]) boarderAI(world.ships[0], 'enemy');
      }
      acc -= DT;
    }
  }
  for (const e of world.events) {
    if (!seenEvents.has(e)) {
      seenEvents.add(e);
      const ws = e.weapon?.sounds;
      if (sounds && ws) {
        if (e.type === 'fire') sounds.play(ws.launch, e.ship.side === 'player' ? 1 : 0.7);
        else if (e.type === 'hit') sounds.play(ws.hitShip);
        else if (e.type === 'shield') sounds.play(ws.hitShield);
        else if (e.type === 'miss') sounds.play(ws.miss, 0.6);
      }
      if (e.type === 'flarewarn') flash('Solar flare incoming!');
      if (e.type === 'pulsar') flash('Pulsar burst: systems ionized');
    }
  }
  if (flashT > 0) {
    flashT -= elapsed;
    if (flashT <= 0) $('banner').hidden = true;
  }
  /** @type {Map<number, number[]>} */
  const targets = new Map();
  if (!world) return;
  world.ships[0].weapons.forEach((w, i) => {
    if (w.target === null) return;
    targets.set(w.target, [...(targets.get(w.target) ?? []), i]);
  });
  stepFx(paused ? 0 : elapsed * settings.speed);
  render(ctx, world, view, { targeting: selected !== null || beaming || aimingAll || hackPick, targets, selectedCrew, sensors: sensorLevel(world, world.ships[0]) });
  panelT -= elapsed;
  if (panelT <= 0) {
    panelT = 0.1;
    updatePanel();
  }
  const [player, enemy] = world.ships;
  const repelled = !enemy && !player.dead && teamCrew(world, 'enemy').length === 0;
  if (!ended && repelled && fightDone) {
    ended = true;
    fightDone('crew');
    return;
  }
  if (!ended && (player.deadT > 1.6 || (enemy && enemy.deadT > 1.6))) {
    selectedCrew = null;
    ended = true;
    const keep = player;
    if (fightDone) {
      const done = fightDone;
      if (player.dead) done('lost');
      else done(enemy?.lostBy === 'crew' ? 'crew' : 'hull');
      return;
    }
    if (!enemy) return;
    if (player.dead) {
      showOverlay('Ship lost', player.lostBy === 'crew' ? 'Your whole crew was lost.' : 'Your ship was destroyed.', [
        ['Try again', async () => { ended = false; await startBattle(); }],
        ['Change ships', async () => { ended = false; await backToSetup(); }],
      ]);
    } else {
      const what = data?.shipLabel(enemy.bp) ?? 'The enemy';
      showOverlay('Victory', enemy.lostBy === 'crew' ? `The crew of ${what} is gone.` : `${what} was destroyed.`, [
        ['Next fight', async () => { ended = false; repairBetweenFights(keep); await startBattle(keep); }],
        ['Change ships', async () => { ended = false; await backToSetup(); }],
      ]);
    }
  }
}
requestAnimationFrame(frame);

/** Systems get fixed between fights; hull damage stays. @param {Ship} ship */
function repairBetweenFights(ship) {
  for (const s of ship.systems.values()) { s.damage = 0; s.ion = 0; s.ionT = 0; }
  const it = ship.interior;
  it.fires.clear();
  it.breaches.clear();
  for (const r of it.o2.keys()) it.o2.set(r, 100);
  for (const c of it.crew) { c.path = []; c.hp = c.maxHp; }
  for (const w of ship.weapons) { w.target = null; w.charge = 0; }
}

// Install for offline play and the home screen.
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* offline support is optional */ });
}
{
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || /** @type {any} */ (navigator).standalone;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  $('a2hs').hidden = !ios || !!standalone;
}

// Expose for automated tests and debugging.
/** @type {any} */ (window).openftl = {
  get world() { return world; },
  get data() { return data; },
  setPaused(/** @type {boolean} */ p) { paused = p; },
};
