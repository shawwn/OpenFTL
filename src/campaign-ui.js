// @ts-check
// Screens for a run: the sector map, event dialogs, the store and the ship.

import {
  newRun, canJump, jump, nextSector, applyEffects, meetsReq, upgradeCost, upgradeSystem,
  reactorCost, upgradeReactor, storeStock, buySupply, buyWeapon, sellCargo, unequipWeapon, addWeapon,
  PRICES, SECTORS, FLEET, overtaken, fleetShip, bossPhases, storeExtras, buyDrone, hireCrew, repairAll,
  buyAug, sellAug,
} from './campaign.js';
import { AUGMENTS } from './combat.js';
import { readEvent, rollReward } from './events.js';
import { child } from './xml.js';
import { autoPower } from './combat.js';
import { saveRun, clearRun } from './save.js';

/** @typedef {import('./campaign.js').Run} Run */
/** @typedef {import('./xml.js').XNode} XNode */

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const esc = (/** @type {string} */ s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

/**
 * @typedef {{
 *   data: import('./data.js').GameData, events: import('./events.js').EventDB,
 *   ship: import('./combat.js').Ship, rng: () => number,
 *   fight: (blueprint: string, sector: number, surrender: {threshold: number, offer: () => Promise<boolean>} | null,
 *     boarders?: {count: number, cls: string} | null, environment?: string) => Promise<'hull' | 'crew' | 'lost' | 'fled' | 'surrender'>,
 *   restore: (ship: import('./combat.js').Ship) => void,
 *   quit: () => void, difficulty?: number,
 * }} Host
 */

/** @type {Run | null} */
let run = null;
/** @type {Host | null} */
let host = null;
let busy = false;

/** @param {Host} h @param {Run | null} [resume] */
export function startCampaign(h, resume = null) {
  host = h;
  run = resume ?? newRun(h.data, h.events, h.ship, h.rng, h.difficulty ?? 0);
  $('run').hidden = false;
  $('run-ship').onclick = () => shipScreen();
  $('run-store').onclick = () => run && storeScreen(run.beacons[run.at]);
  $('run-next').onclick = () => {
    if (!run || busy) return;
    if (run.sectorIndex + 1 >= SECTORS) {
      finalBattle().catch(fail);
      return;
    }
    if (!nextSector(run)) return finish();
    drawMap();
    const b = run.beacons[run.at];
    if (b.event) playEvent(b.event).catch(fail);
  };
  $('run-quit').onclick = () => {
    if (confirm('Abandon this run?')) leave();
  };
  drawMap();
  if (!listening) {
    listening = true;
    window.addEventListener('resize', () => run && !$('run').hidden && drawMap());
  }
  if (!resume) {
    const b = run.beacons[run.at];
    if (b.event) playEvent(b.event).catch(fail);
  }
}
let listening = false;

/** @param {unknown} e */
function fail(e) {
  busy = false;
  window.dispatchEvent(new ErrorEvent('error', { error: e instanceof Error ? e : new Error(String(e)) }));
}

function leave() {
  if (run?.over) clearRun();
  $('run').hidden = true;
  closeModal();
  run = null;
  host?.quit();
}

// ------------------------------------------------------------ map

function drawMap() {
  if (!run) return;
  const r = run;
  const ship = r.ship;
  $('run-title').textContent = `Sector ${r.sectorIndex + 1} of ${SECTORS}: ${r.sectorTitle}`;
  $('run-stats').innerHTML = [
    `Hull <b>${ship.hull}/${ship.maxHull}</b>`, `Fuel <b>${r.fuel}</b>`, `Scrap <b>${r.scrap}</b>`,
    `Missiles <b>${ship.missiles}</b>`, `Drone parts <b>${ship.droneParts}</b>`, `Crew <b>${ship.interior.crew.length}</b>`,
  ].join(' ');
  const here = r.beacons[r.at];
  if (!busy) saveRun(r);
  $('run-store').hidden = !here.store;
  $('run-next').hidden = !here.exit;
  $('run-next').textContent = r.sectorIndex + 1 >= SECTORS ? 'Engage the flagship' : 'Jump to the next sector';
  const svg = $('run-map');
  // Sectors flow left to right in landscape and top to bottom in portrait.
  const box = svg.getBoundingClientRect();
  const tall = box.height > box.width;
  const W = tall ? 600 : 1000, H = tall ? 1000 : 600;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const bx = (/** @type {{x: number, y: number}} */ b) => (tall ? 1 - b.y : b.x);
  const by = (/** @type {{x: number, y: number}} */ b) => (tall ? b.x : b.y);
  const px = (/** @type {number} */ x) => 40 + x * (W - 80);
  const py = (/** @type {number} */ y) => 40 + y * (H - 80);
  let out = '';
  if (r.fleetX > 0) {
    const f = Math.min(1, r.fleetX);
    out += tall
      ? `<rect class="fleet" x="0" y="0" width="${W}" height="${py(f)}"/>`
      : `<rect class="fleet" x="0" y="0" width="${px(f)}" height="${H}"/>`;
  }
  const drawn = new Set();
  for (const [a, set] of r.links) {
    for (const b of set) {
      const k = a < b ? `${a}-${b}` : `${b}-${a}`;
      if (drawn.has(k)) continue;
      drawn.add(k);
      const A = r.beacons[a], B = r.beacons[b];
      const live = (a === r.at || b === r.at);
      out += `<line x1="${px(bx(A))}" y1="${py(by(A))}" x2="${px(bx(B))}" y2="${py(by(B))}" class="lk${live ? ' live' : ''}"/>`;
    }
  }
  for (const b of r.beacons) {
    const reach = canJump(r, b.id);
    // game: stores and distress calls show up when they are one jump away.
    const near = reach || b.id === r.at;
    const tag = b.exit ? 'EXIT' : (b.store && (b.visited || near)) || (near && /STORE/i.test(b.event)) ? 'STORE'
      : near && !b.visited && /DISTRESS/i.test(b.event) ? 'DISTRESS' : '';
    const cls = ['bc', b.visited ? 'seen' : '', reach ? 'reach' : '', b.id === r.at ? 'here' : '', b.exit ? 'exit' : '', b.store && b.visited ? 'store' : '', overtaken(r, b) ? 'taken' : ''].join(' ');
    const cx = px(bx(b)), cy = py(by(b));
    out += `<g class="${cls}" data-id="${b.id}"><circle cx="${cx}" cy="${cy}" r="${b.id === r.at ? 20 : 15}"/>`;
    if (reach) out += `<circle class="hit" cx="${cx}" cy="${cy}" r="38"/>`;
    if (tag) out += `<text x="${cx}" y="${cy - 26}" class="${tag.toLowerCase()}">${tag}</text>`;
    out += '</g>';
  }
  svg.innerHTML = out;
  for (const g of /** @type {NodeListOf<SVGGElement>} */ (svg.querySelectorAll('g.reach'))) {
    g.addEventListener('click', () => doJump(Number(g.dataset.id)));
  }
  if (r.fuel <= 0 && !here.exit) {
    $('run-hint').textContent = 'Out of fuel. Without fuel you are stranded.';
  } else if (r.fleetX + FLEET.step > 0) {
    $('run-hint').textContent = 'The pursuing fleet (red) advances each jump. Beacons it reaches mean a hard fight.';
  } else $('run-hint').textContent = 'Tap a highlighted beacon to jump there (1 fuel).';
}

/** @param {number} id */
function doJump(id) {
  if (!run || busy) return;
  const res = jump(run, id);
  if (!res) return;
  const svg = $('run-map');
  svg.classList.remove('warp');
  void svg.getBoundingClientRect();
  svg.classList.add('warp');
  host?.restore(run.ship);
  drawMap();
  if (res.fleet) fleetFight().catch(fail);
  else if (res.first && res.beacon.event) playEvent(res.beacon.event).catch(fail);
  else if (run.fuel <= 0 && !res.beacon.exit && !res.beacon.store) strandedCheck();
}

function strandedCheck() {
  if (!run) return;
  const anyFuel = run.fuel > 0 || run.beacons[run.at].store;
  if (!anyFuel) {
    modal('Out of fuel', '<p>Your tanks are dry. You can send a distress signal and hope someone friendly answers before the fleet does, or give up.</p>', [
      ['Send a distress signal', () => { closeModal(); distress().catch(fail); }],
      ['Give up', () => { if (!run) return; run.over = 'lost'; summary('Stranded', 'Your fuel is gone and no help came.'); }],
    ]);
  }
}

/**
 * Wait for help. The fleet moves while you wait. The odds are this engine's
 * own: a trader with fuel, a hostile ship, or nothing.
 */
async function distress() {
  if (!run || !host) return;
  const r = run;
  r.fleetX += FLEET.step;
  drawMap();
  if (overtaken(r, r.beacons[r.at])) return fleetFight();
  const roll = r.rng();
  if (roll < 0.45) {
    const fuel = 2 + Math.floor(r.rng() * 3);
    const cost = Math.min(r.scrap, 5 * fuel);
    const lines = applyEffects(r, [{ kind: 'fuel', amount: fuel }, { kind: 'scrap', amount: -cost }]);
    await ask(cost ? 'A passing trader answers your call and sells you some fuel.' : 'A kind trader answers your call and gives you some fuel for free.', lines, ['Continue...']);
    closeModal();
    drawMap();
  } else if (roll < 0.75) {
    const ships = r.data.enemyShips();
    const bp = ships[Math.floor(r.rng() * ships.length)]?.name ?? '';
    await ask('Your signal draws attention, just not the kind you hoped for. A hostile ship arrives!', [], ['Battle stations!']);
    closeModal();
    busy = true;
    const result = bp ? await host.fight(bp, r.sectorIndex, null) : 'hull';
    busy = false;
    if (result === 'lost') { r.over = 'lost'; summary('Game over', 'Your distress call was answered by the wrong ship.'); return; }
    host.restore(r.ship);
    if (result === 'hull' || result === 'crew') {
      r.stats.ships += 1;
      const lines = applyEffects(r, rollReward('LOW', 'fuel', r.sectorIndex, r.rng, r.data));
      await ask('You salvage what you can from the wreck, including some fuel.', lines, ['Continue...']);
      closeModal();
    }
    drawMap();
  } else {
    await ask('Nobody answers. The fleet is getting closer.', [], ['Continue...']);
    closeModal();
    drawMap();
  }
  strandedCheck();
}

// ------------------------------------------------------------ events

/** The pursuing fleet catches up. */
async function fleetFight() {
  if (!run || !host) return;
  const r = run, h = host;
  const bp = fleetShip(r);
  busy = true;
  await ask('The pursuing fleet has caught up with you. A heavily armed warship moves to engage!', [], ['Battle stations!']);
  closeModal();
  const crewBefore = r.ship.interior.crew.length;
  const result = bp ? await h.fight(bp, r.sectorIndex + FLEET.sectorBonus, null) : 'hull';
  r.stats.crewLost += Math.max(0, crewBefore - r.ship.interior.crew.filter((c) => c.team === 'player').length);
  if (result === 'lost') {
    r.over = 'lost';
    busy = false;
    clearRun();
    summary('Game over', 'The fleet caught you. Your journey ends here.');
    return;
  }
  h.restore(r.ship);
  if (result === 'hull' || result === 'crew') {
    r.stats.ships += 1;
    const lines = applyEffects(r, [{ kind: 'fuel', amount: FLEET.fuelReward }]);
    await ask('The warship is out of the fight. Its wreck holds little worth taking.', lines, ['Continue...']);
    closeModal();
  }
  busy = false;
  drawMap();
  strandedCheck();
}

/**
 * Show an event chain to the player and apply its effects.
 * @param {XNode | string} start
 */
async function chain(start) {
  const r = /** @type {Run} */ (run);
  let node = r.events.resolve(start, r.rng);
  const st = {
    shipDef: /** @type {XNode | null} */ (null), blueprint: '', hostile: false, calm: false, store: false,
    boarders: /** @type {{count: number, cls: string} | null} */ (null), environment: '',
  };
  let guard = 0;
  while (node && guard++ < 40) {
    const out = readEvent(r.events, r.data, node, r.rng, (req, lvl) => meetsReq(r, req, lvl));
    if (out.shipDef) { st.shipDef = out.shipDef; st.blueprint = out.shipBlueprint; }
    if (out.hostile) st.hostile = true;
    if (out.calm) { st.calm = true; st.hostile = false; }
    if (out.store || /STORE/i.test(node.attrs.name ?? '')) st.store = true;
    if (out.boarders) st.boarders = out.boarders;
    if (out.environment) st.environment = out.environment;
    const effects = [...out.effects];
    if (out.rewardType) effects.push(...rollReward(out.rewardLevel, out.rewardType, r.sectorIndex, r.rng, r.data));
    const lines = applyEffects(r, effects);
    drawMap();
    const choices = out.choices.length ? out.choices : [{ text: st.hostile && st.blueprint ? 'Battle stations!' : 'Continue...', node: null }];
    const pick = await ask(out.text, lines, choices.map((c) => c.text));
    const next = choices[pick].node;
    node = next ? r.events.resolve(next, r.rng) : null;
  }
  closeModal();
  return st;
}

/**
 * Play an event chain, including any fight it starts.
 * @param {XNode | string} start
 */
async function playEvent(start) {
  if (!run || !host) return;
  busy = true;
  const r = run, h = host;
  const st = await chain(start);
  const shipFight = st.hostile && st.blueprint;
  if (shipFight || st.boarders) {
    const sur = st.shipDef ? child(st.shipDef, 'surrender') : null;
    const lo = Number(sur?.attrs.min ?? 0), hi = Number(sur?.attrs.max ?? lo);
    const offers = sur && sur.attrs.load && r.rng() < Number(sur.attrs.chance ?? 1);
    const crewBefore = r.ship.interior.crew.length;
    const result = await h.fight(shipFight ? st.blueprint : '', r.sectorIndex, offers && shipFight ? {
      threshold: Math.round(lo + r.rng() * (hi - lo)),
      offer: async () => (await chain(/** @type {string} */ (sur.attrs.load))).calm,
    } : null, st.boarders, st.environment);
    r.stats.crewLost += Math.max(0, crewBefore - r.ship.interior.crew.filter((c) => c.team === 'player').length);
    if (result === 'lost') {
      r.over = 'lost';
      busy = false;
      clearRun();
      summary('Game over', 'Your ship is gone. Your journey ends here.');
      return;
    }
    h.restore(r.ship);
    if (result === 'fled') {
      await ask('You jump away and leave the fight behind.', [], ['Continue...']);
      closeModal();
    } else if (result === 'hull' || result === 'crew') {
      if (shipFight) r.stats.ships += 1;
      const after = shipFight && st.shipDef ? child(st.shipDef, result === 'crew' ? 'deadCrew' : 'destroyed') ?? child(st.shipDef, 'destroyed') : null;
      if (!shipFight) {
        await ask('The boarders are dealt with.', [], ['Continue...']);
        closeModal();
        busy = false;
        drawMap();
        return;
      }
      if (after) {
        busy = false;
        await playEvent(after);
        return;
      }
      const lines = applyEffects(r, rollReward('MED', 'standard', r.sectorIndex, r.rng, r.data));
      drawMap();
      await ask(result === 'crew' ? 'The enemy crew is gone. You salvage what you can.' : 'The enemy ship breaks apart. You salvage what you can.', lines, ['Continue...']);
      closeModal();
    }
  }
  busy = false;
  drawMap();
  if (st.store) {
    r.beacons[r.at].store = true;
    drawMap();
    storeScreen(r.beacons[r.at]);
  } else strandedCheck();
}

/**
 * Show text and choices; resolves with the chosen index.
 * @param {string} text @param {string[]} lines @param {string[]} choices
 * @returns {Promise<number>}
 */
function ask(text, lines, choices) {
  return new Promise((resolve) => {
    const body = `<p class="evtext">${esc(text || '...').replace(/\n/g, '<br>')}</p>` +
      (lines.length ? `<ul class="effects">${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : '');
    modal('', body, choices.map((c, i) => [`${choices.length > 1 ? `${i + 1}. ` : ''}${c}`, () => resolve(i)]), true);
  });
}

// ------------------------------------------------------------ store

/** @param {import('./campaign.js').Beacon} b */
function storeScreen(b) {
  if (!run) return;
  const r = run;
  const stock = storeStock(r, b);
  const render = () => {
    const ship = r.ship;
    let html = `<p class="dim">Scrap: <b>${r.scrap}</b></p><div class="shop">`;
    const row = (/** @type {string} */ label, /** @type {string} */ price, /** @type {string} */ act, ok = true) =>
      `<div class="shoprow"><span>${label}</span><button data-act="${act}" ${ok ? '' : 'disabled'}>${price}</button></div>`;
    html += row(`Fuel (have ${r.fuel})`, `${PRICES.fuel}`, 'fuel', r.scrap >= PRICES.fuel);
    html += row(`Missiles (have ${ship.missiles})`, `${PRICES.missiles}`, 'missiles', r.scrap >= PRICES.missiles);
    html += row(`Drone parts (have ${ship.droneParts})`, `${PRICES.drones}`, 'drones', r.scrap >= PRICES.drones);
    html += row(`Repair 1 hull (${ship.hull}/${ship.maxHull})`, `${PRICES.hullPoint}`, 'hull', r.scrap >= PRICES.hullPoint && ship.hull < ship.maxHull);
    const missing = ship.maxHull - ship.hull;
    if (missing > 1) html += row('Repair all you can afford', `${Math.min(missing, Math.floor(r.scrap / PRICES.hullPoint)) * PRICES.hullPoint}`, 'repairall', r.scrap >= PRICES.hullPoint);
    const extra = storeExtras(r, b);
    for (const cls of extra.crew) {
      html += row(`Hire a ${esc(cls)} crew member (${ship.interior.crew.length} aboard)`, `${PRICES.crew}`, `c:${cls}`, r.scrap >= PRICES.crew);
    }
    if (extra.drones.length) {
      html += '</div><h3>Drones</h3><div class="shop">';
      for (const name of extra.drones) {
        const d = r.data.dronesBP.get(name);
        if (d) html += row(`${esc(d.title)} <small>${d.power}P</small>`, `${d.cost}`, `d:${name}`, r.scrap >= d.cost && ship.drones.length < (ship.bp.droneSlots || 2));
      }
    }
    if (extra.augs.length) {
      html += '</div><h3>Augments</h3><div class="shop">';
      for (const name of extra.augs) {
        const a = r.data.augs.get(name);
        if (a) html += row(`${esc(a.title)} <small>${esc(a.desc)}</small>`, `${a.cost}`, `a:${name}`, r.scrap >= a.cost && ship.augs.length < 3);
      }
    }
    html += '</div><h3>Weapons</h3><div class="shop">';
    for (const name of stock) {
      const w = r.data.weapons.get(name);
      if (!w) continue;
      html += row(`${esc(w.title)} <small>${w.power}P, ${w.damage} dmg</small>`, `${w.cost}`, `w:${name}`, r.scrap >= w.cost);
    }
    if (!stock.length) html += '<p class="dim">Sold out.</p>';
    html += '</div>';
    if (r.cargo.length) {
      html += '<h3>Sell from cargo</h3><div class="shop">';
      r.cargo.forEach((n, i) => {
        const w = r.data.weapons.get(n);
        html += row(esc(w?.title ?? n), `+${Math.floor((w?.cost ?? 0) * PRICES.sellFraction)}`, `s:${i}`);
      });
      html += '</div>';
    }
    modal('Store', html, [['Done', () => { closeModal(); drawMap(); strandedCheck(); }]]);
    for (const btn of /** @type {NodeListOf<HTMLButtonElement>} */ ($('modal').querySelectorAll('[data-act]'))) {
      btn.onclick = () => {
        const a = btn.dataset.act ?? '';
        if (a.startsWith('w:')) buyWeapon(r, b, a.slice(2));
        else if (a.startsWith('s:')) sellCargo(r, Number(a.slice(2)));
        else if (a.startsWith('d:')) buyDrone(r, b, a.slice(2));
        else if (a.startsWith('a:')) buyAug(r, b, a.slice(2));
        else if (a.startsWith('c:')) hireCrew(r, b, a.slice(2));
        else if (a === 'repairall') repairAll(r);
        else buySupply(r, /** @type {any} */ (a));
        drawMap();
        render();
      };
    }
  };
  render();
}

// ------------------------------------------------------------ ship

function shipScreen() {
  if (!run) return;
  const r = run;
  const render = () => {
    const ship = r.ship;
    let html = `<p class="dim">Scrap: <b>${r.scrap}</b></p><h3>Systems</h3><div class="shop">`;
    const rc = reactorCost(r);
    html += `<div class="shoprow"><span>Reactor ${ship.reactor}</span><button data-up="reactor" ${r.scrap >= rc ? '' : 'disabled'}>+1 for ${rc}</button></div>`;
    for (const s of ship.systems.values()) {
      const c = upgradeCost(r, s.name);
      html += `<div class="shoprow"><span>${esc(s.name)} ${s.level}</span>` +
        (c === null ? '<button disabled>max</button>' : `<button data-up="${s.name}" ${r.scrap >= c ? '' : 'disabled'}>+1 for ${c}</button>`) + '</div>';
    }
    html += `</div><h3>Weapons (${ship.weapons.length}/${ship.bp.weaponSlots || 4} slots)</h3><div class="shop">`;
    ship.weapons.forEach((w, i) => {
      html += `<div class="shoprow"><span>${esc(w.bp.title)}</span><button data-un="${i}">Unequip</button></div>`;
    });
    html += '</div>';
    if (r.cargo.length) {
      html += '<h3>Cargo</h3><div class="shop">';
      r.cargo.forEach((n, i) => {
        const w = r.data.weapons.get(n);
        const free = ship.weapons.length < (ship.bp.weaponSlots || 4);
        html += `<div class="shoprow"><span>${esc(w?.title ?? n)}</span><button data-eq="${i}" ${free ? '' : 'disabled'}>Equip</button></div>`;
      });
      html += '</div>';
    }
    html += `<h3>Augments (${ship.augs.length}/3)</h3><div class="shop">`;
    ship.augs.forEach((name, i) => {
      const a = r.data.augs.get(name);
      const note = name in AUGMENTS ? '' : ' <small>(effect not modeled yet)</small>';
      html += `<div class="shoprow"><span>${esc(a?.title ?? name)}${note}</span><button data-sellaug="${i}">Sell +${Math.floor((a?.cost ?? 0) * PRICES.sellFraction)}</button></div>`;
    });
    if (!ship.augs.length) html += '<p class="dim">None yet.</p>';
    html += `</div><h3>Crew</h3><ul class="effects">${ship.interior.crew.map((c) => `<li>${esc(c.name)}: ${Math.round(c.hp)} hp</li>`).join('')}</ul>`;
    modal('Ship', html, [['Done', () => { closeModal(); drawMap(); }]]);
    const m = $('modal');
    for (const b of /** @type {NodeListOf<HTMLButtonElement>} */ (m.querySelectorAll('[data-up]'))) {
      b.onclick = () => {
        if (b.dataset.up === 'reactor') upgradeReactor(r);
        else upgradeSystem(r, b.dataset.up ?? '');
        autoPower(r.ship);
        drawMap();
        render();
      };
    }
    for (const b of /** @type {NodeListOf<HTMLButtonElement>} */ (m.querySelectorAll('[data-sellaug]'))) {
      b.onclick = () => { sellAug(r, Number(b.dataset.sellaug)); drawMap(); render(); };
    }
    for (const b of /** @type {NodeListOf<HTMLButtonElement>} */ (m.querySelectorAll('[data-un]'))) {
      b.onclick = () => { unequipWeapon(r, Number(b.dataset.un)); render(); };
    }
    for (const b of /** @type {NodeListOf<HTMLButtonElement>} */ (m.querySelectorAll('[data-eq]'))) {
      b.onclick = () => {
        const i = Number(b.dataset.eq);
        const name = r.cargo[i];
        if (name && addWeapon(r, name)) r.cargo.splice(i, 1);
        autoPower(r.ship);
        render();
      };
    }
  };
  render();
}

/** End of a run, won or lost. @param {string} title @param {string} text */
function summary(title, text) {
  if (!run) return;
  clearRun();
  const st = run.stats;
  const crew = run.ship.interior.crew.filter((c) => c.team === 'player').map((c) => esc(c.name)).join(', ') || 'nobody';
  modal(title, `<p>${esc(text)}</p><ul class="effects">` +
    `<li>Reached sector ${run.sectorIndex + 1} of ${SECTORS}</li><li>${st.jumps} jumps, ${st.ships} ships defeated</li>` +
    `<li>${st.scrap} scrap collected</li><li>Crew lost: ${st.crewLost}. Still aboard: ${crew}</li></ul>`, [['Back to menu', leave]]);
}

/** The last fight, in phases. Hull damage carries over; systems are patched between phases. */
async function finalBattle() {
  if (!run || !host) return;
  const r = run, h = host;
  const phases = bossPhases(r);
  busy = true;
  for (let i = 0; i < phases.length; i++) {
    const intro = i === 0
      ? 'The enemy flagship looms ahead, bristling with weapons. This is what the whole journey was for.'
      : `The flagship breaks off, patches itself up and comes back for round ${i + 1}. Your crew scramble to repair what they can.`;
    await ask(intro, i ? [`Phase ${i + 1} of ${phases.length}`] : [], ['Battle stations!']);
    closeModal();
    const crewBefore = r.ship.interior.crew.length;
    const result = await h.fight(phases[i], SECTORS + i, null);
    r.stats.crewLost += Math.max(0, crewBefore - r.ship.interior.crew.filter((c) => c.team === 'player').length);
    if (result === 'lost') {
      r.over = 'lost';
      busy = false;
      summary('Game over', 'The flagship was too much. Your journey ends one fight short.');
      return;
    }
    h.restore(r.ship);
    if (result === 'fled') {
      busy = false;
      await ask('You pull back to regroup. The flagship waits.', [], ['Continue...']);
      closeModal();
      drawMap();
      return;
    }
    r.stats.ships += 1;
  }
  busy = false;
  r.over = 'won';
  summary('Victory!', 'The flagship is destroyed. Against the odds, you made it.');
}

function finish() {
  summary('Journey complete', `You made it through all ${SECTORS} sectors.`);
}

// ------------------------------------------------------------ modal

/**
 * @param {string} title @param {string} html
 * @param {[string, () => void][]} buttons @param {boolean} [choice]
 */
function modal(title, html, buttons, choice = false) {
  const m = $('modal');
  m.innerHTML = `<div class="card">${title ? `<h2>${esc(title)}</h2>` : ''}${html}<div class="mbtns${choice ? ' choices' : ''}"></div></div>`;
  const box = /** @type {HTMLElement} */ (m.querySelector('.mbtns'));
  for (const [label, fn] of buttons) {
    const b = document.createElement('button');
    b.className = choice ? 'choice' : 'primary';
    b.textContent = label;
    b.onclick = fn;
    box.append(b);
  }
  m.hidden = false;
}

function closeModal() {
  $('modal').hidden = true;
}

/** Called by the game loop to hide the map during a fight. @param {boolean} on */
export function showRun(on) {
  if (run) $('run').hidden = !on;
}
