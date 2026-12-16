'use strict';
/* =========================================================
   LomoChrome — exposure calculator
   Internally: settings EV (ISO 100 equiv.) = log2(N²/t) − log2(ISO/100),
   compared with the scene's light value (EV at ISO 100). On screen both
   are shown on the selected ISO's scale, matching the exposure guide.

   You set ISO (or pick a film). Move aperture and the shutter
   follows the light; move shutter and the aperture follows.
   ========================================================= */

const $ = (s, r = document) => r.querySelector(s);
const MINUS = '−';
const pad = n => String(n).padStart(2, '0');
const hhmm = d => pad(d.getHours()) + ':' + pad(d.getMinutes());
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmt1 = v => (v < -0.04 ? MINUS : '') + Math.abs(v).toFixed(1);
const fmtEV = v => {
  const r = Math.round(v * 10) / 10;
  const a = Math.abs(r);
  return (r < 0 ? MINUS : '') + (Number.isInteger(a) ? a : a.toFixed(1));
};

/* ---------- Controls ---------- */
const CONTROLS = [
  { key: 'iso', label: 'ISO', vals: ['25', '50', '100', '200', '400', '800', '1600', '3200'] },
  { key: 'ap', label: 'APERTURE', vals: ['f/1.4', 'f/2', 'f/2.8', 'f/4', 'f/5.6', 'f/8', 'f/11', 'f/16', 'f/22'] },
  { key: 'sh', label: 'SHUTTER', vals: ['1/1000', '1/500', '1/250', '1/125', '1/60', '1/30', '1/15', '1/8', '1/4', '1/2', '1s', '2s', '4s'] },
];
const CTL = Object.fromEntries(CONTROLS.map(c => [c.key, c]));
const ISO_NUM = CTL.iso.vals.map(Number);
// exact stops: ISO 25 = −2, f/1.4 → N² = 2, 1/1000 ≈ 2^−10
const evOf = (i, a, s) => (a + 1) - (s - 10) - (i - 2);

/* ---------- Film stocks ---------- */
const FILMS = [
  { id: 'gold200',     brand: 'KODAK',  name: 'GOLD',     iso: 200,  proc: 'C-41', kind: 'neg',   bg: 'var(--mustard)', band: 'var(--brick)',   ink: 'var(--ink)' },
  { id: 'ultramax400', brand: 'KODAK',  name: 'ULTRAMAX', iso: 400,  proc: 'C-41', kind: 'neg',   bg: 'var(--brick)',   band: 'var(--mustard)', ink: 'var(--paper)' },
  { id: 'hp5',         brand: 'ILFORD', name: 'HP5 PLUS', iso: 400,  proc: 'B&W',  kind: 'bw',    bg: 'var(--paper)',   band: 'var(--ink)',     ink: 'var(--ink)' },
  { id: 'portra400',   brand: 'KODAK',  name: 'PORTRA',   iso: 400,  proc: 'C-41', kind: 'neg',   bg: 'var(--card)',    band: 'var(--teal)',    ink: 'var(--ink)' },
  { id: 'portra800',   brand: 'KODAK',  name: 'PORTRA',   iso: 800,  proc: 'C-41', kind: 'neg',   bg: 'var(--card)',    band: 'var(--olive)',   ink: 'var(--ink)' },
  { id: 'delta3200',   brand: 'ILFORD', name: 'DELTA',    iso: 3200, proc: 'B&W',  kind: 'bw',    bg: 'var(--tobacco)', band: 'var(--mustard)', ink: 'var(--paper)' },
  { id: 'velvia50',    brand: 'FUJI',   name: 'VELVIA',   iso: 50,   proc: 'E-6',  kind: 'slide', bg: 'var(--olive)',   band: 'var(--paper)',   ink: 'var(--paper)' },
];
const filmById = id => FILMS.find(f => f.id === id) || FILMS[3];
const din = iso => Math.round(10 * Math.log10(iso) + 1);
// latitude (stops) before the meter calls it wrong; bias = where to aim
// (negative film likes a touch more light, slide film a touch less)
const LAT = {
  neg:   { under: 0.7, over: 1.3, bias: 0.3 },
  bw:    { under: 0.7, over: 1.0, bias: 0.2 },
  slide: { under: 0.4, over: 0.4, bias: -0.2 },
};

/* ---------- Scene conditions ---------- */
const FIELDS = [
  { key: 'weather', label: 'WEATHER', auto: true,
    opts: [['sunny', 'SUNNY'], ['partly', 'PARTLY CLOUDY'], ['overcast', 'OVERCAST'], ['heavy', 'HEAVY OVERCAST'], ['stormy', 'STORMY']] },
  { key: 'time', label: 'TIME OF DAY', auto: true,
    opts: [['golden', 'GOLDEN HOUR'], ['midday', 'MIDDAY'], ['blue', 'BLUE HOUR'], ['night', 'NIGHT']] },
  { key: 'season', label: 'SEASON', auto: true,
    opts: [['spring', 'SPRING'], ['summer', 'SUMMER'], ['autumn', 'AUTUMN'], ['winter', 'WINTER']] },
  { key: 'env', label: 'ENVIRONMENT',
    opts: [['outdoor', 'OUTDOOR'], ['indoorNat', 'INDOOR · NATURAL'], ['indoorArt', 'INDOOR · ARTIFICIAL'], ['shade', 'SHADE'], ['backlit', 'BACKLIT']] },
  { key: 'dist', label: 'SUBJECT DISTANCE',
    opts: [['close', 'CLOSE < 1M'], ['mid', 'MID 1–5M'], ['far', 'FAR 5M+']] },
];
const FIELD = Object.fromEntries(FIELDS.map(f => [f.key, f]));
// after sunset there's no sun to be "sunny": the same clear sky reads as CLEAR
const sunDown = () => ['blue', 'night'].includes(condVal('time'));
const optLabel = (k, v) => (k === 'weather' && v === 'sunny' && sunDown())
  ? 'CLEAR'
  : (FIELD[k].opts.find(o => o[0] === v) || [, '——'])[1];

const WX_BASE = { sunny: 15, partly: 14, overcast: 13, heavy: 12, stormy: 11 };
const TIME_ADJ = { midday: 0, golden: -2, blue: -6, night: 0 };
const SEASON_ADJ = { summer: 0.3, winter: -0.3 };
const NIGHT_EV = 4; // lit street at night
// solar elevation (deg) → stops relative to high sun
const ELEV_ADJ = [[-8, -7], [-4, -5], [0, -3], [6, -1.5], [15, -0.7], [30, 0], [90, 0]];

function interp(pts, x) {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    if (x <= x1) {
      const [x0, y0] = pts[i - 1];
      return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
    }
  }
  return pts[pts.length - 1][1];
}
function seasonFor(date, lat) {
  const m = date.getMonth();
  const north = m >= 2 && m <= 4 ? 'spring' : m >= 5 && m <= 7 ? 'summer' : m >= 8 && m <= 10 ? 'autumn' : 'winter';
  if (lat >= 0) return north;
  return { spring: 'autumn', summer: 'winter', autumn: 'spring', winter: 'summer' }[north];
}
function guessTimeCat(d = new Date()) {
  const h = d.getHours();
  return h >= 21 || h < 5 ? 'night' : 'midday';
}

/* ---------- State ---------- */
const STORE = 'lomochrome.v2';
const state = { idx: { iso: 4, ap: 5, sh: 3 }, driver: 'ap', film: 'portra400', env: 'outdoor', dist: 'mid' };
try {
  const s = JSON.parse(localStorage.getItem(STORE)) || {};
  for (const c of CONTROLS) {
    const v = s.idx?.[c.key];
    if (Number.isInteger(v) && v >= 0 && v < c.vals.length) state.idx[c.key] = v;
  }
  if (s.driver === 'ap' || s.driver === 'sh') state.driver = s.driver;
  if (FILMS.some(f => f.id === s.film)) state.film = s.film;
  if (FIELD.env.opts.some(o => o[0] === s.env)) state.env = s.env;
  if (FIELD.dist.opts.some(o => o[0] === s.dist)) state.dist = s.dist;
} catch { /* fresh roll */ }
state.cond = {
  weather: { auto: true, manual: 'sunny' },
  time:    { auto: true, manual: guessTimeCat() },
  season:  { auto: true, manual: seasonFor(new Date(), 1) },
};
function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify({ idx: state.idx, driver: state.driver, film: state.film, env: state.env, dist: state.dist }));
  } catch { /* private mode */ }
}

const live = {
  geo: 'pending', lat: null, lon: null, place: null,
  elev: null, timeCat: null, season: null, sunTimes: null,
  weather: null, cloud: null, code: null, vis: null, snow: false, updated: null, wxError: false,
};

const liveVal = k => ({ weather: live.weather, time: live.timeCat, season: live.season })[k] ?? null;
const isLive = k => k in state.cond && state.cond[k].auto && liveVal(k) != null;
const condVal = k => (k === 'env' || k === 'dist') ? state[k] : isLive(k) ? liveVal(k) : state.cond[k].manual;
const curEV = () => evOf(state.idx.iso, state.idx.ap, state.idx.sh);
const follower = () => (state.driver === 'ap' ? 'sh' : 'ap');

/* ---------- Scene light value (EV at ISO 100) ---------- */
function sceneEV() {
  const w = condVal('weather'), t = condVal('time'), s = condVal('season');
  let ev = WX_BASE[w];
  let night = 0;
  if (isLive('time') && live.elev != null) {
    const e = live.elev;
    night = e <= -12 ? 1 : e < -8 ? (-8 - e) / 4 : 0;
    ev += interp(ELEV_ADJ, Math.max(e, -8));
  } else {
    ev += TIME_ADJ[t];
    if (t === 'night') night = 1;
  }
  ev += SEASON_ADJ[s] || 0;
  if (isLive('weather')) {
    if (live.snow) ev += 1;
    if (live.vis != null && live.vis < 1000) ev -= 0.7;
    else if (live.vis != null && live.vis < 4000) ev -= 0.3;
  }
  ev = ev * (1 - night) + NIGHT_EV * night;
  switch (state.env) {
    case 'shade': ev -= 3 * (1 - night); break;
    case 'backlit': ev -= 1.5; break;
    case 'indoorNat': ev = Math.max(ev - 6, 3); break;
    case 'indoorArt': ev = 6.5; break;
  }
  ev += { close: -0.3, far: 0.3 }[state.dist] || 0;
  return Math.round(ev * 10) / 10;
}

/* ---------- The follow rule ---------- */
// The dial you didn't touch moves to whatever gives the best exposure.
function follow(scene) {
  const k = follower();
  const bias = LAT[filmById(state.film).kind].bias;
  let best = state.idx[k], bestCost = Infinity;
  CTL[k].vals.forEach((_, j) => {
    const idx = { ...state.idx, [k]: j };
    const cost = Math.abs(scene - evOf(idx.iso, idx.ap, idx.sh) - bias);
    if (cost < bestCost - 1e-9) { bestCost = cost; best = j; }
  });
  state.idx[k] = best;
}

function setIdx(key, i) {
  i = clamp(i, 0, CTL[key].vals.length - 1);
  if (key !== 'iso') state.driver = key; // touching a dial makes it the one you set
  if (i === state.idx[key] && key === 'iso') return;
  state.idx[key] = i;
  save();
  refresh();
}

/* ---------- Build: film dropdown ---------- */
const swatchVars = f => `--c-bg:${f.bg};--c-band:${f.band};--c-ink:${f.ink}`;
function buildFilms() {
  const btn = $('#filmBtn'), list = $('#films');
  list.innerHTML = FILMS.map(f => `
    <li class="film-opt" role="option" id="film-${f.id}" data-id="${f.id}" aria-selected="false">
      <span class="swatch" style="${swatchVars(f)}" aria-hidden="true">${f.iso}</span>
      <span class="fo-text"><span class="fo-brand">${f.brand} · ${f.proc}</span><span class="fo-name">${f.name} ${f.iso}</span></span>
      <span class="fo-iso">ISO ${f.iso}/${din(f.iso)}°</span>
    </li>`).join('');
  const opts = [...list.children];
  let active = 0;
  const setActive = i => {
    active = (i + opts.length) % opts.length;
    opts.forEach((o, j) => o.classList.toggle('active', j === active));
    list.setAttribute('aria-activedescendant', opts[active].id);
    opts[active].scrollIntoView({ block: 'nearest' });
  };
  const open = () => {
    list.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    setActive(FILMS.findIndex(f => f.id === state.film));
    list.focus();
  };
  const close = (refocus = true) => {
    list.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    if (refocus) btn.focus();
  };
  const pick = id => {
    const f = filmById(id);
    state.film = f.id;
    state.idx.iso = ISO_NUM.indexOf(f.iso);
    save();
    close();
    refresh();
  };
  btn.addEventListener('click', () => (list.hidden ? open() : close()));
  btn.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(); }
  });
  list.addEventListener('click', e => {
    const o = e.target.closest('.film-opt');
    if (o) pick(o.dataset.id);
  });
  list.addEventListener('keydown', e => {
    const k = e.key;
    if (k === 'ArrowDown') setActive(active + 1);
    else if (k === 'ArrowUp') setActive(active - 1);
    else if (k === 'Home') setActive(0);
    else if (k === 'End') setActive(opts.length - 1);
    else if (k === 'Enter' || k === ' ') pick(opts[active].dataset.id);
    else if (k === 'Escape') close();
    else if (k === 'Tab') { close(false); return; }
    else return;
    e.preventDefault();
  });
  document.addEventListener('pointerdown', e => {
    if (!list.hidden && !e.target.closest('.film-pick')) close(false);
  });
}

/* ---------- Build: meter scale ---------- */
const scalePct = x => (clamp(x, -3, 3) + 3) / 6 * 100;
function buildScale() {
  const ticks = $('#ticks'), labels = $('#scaleLabels');
  for (let n = -9; n <= 9; n++) {
    const t = document.createElement('i');
    t.className = 'tick' + (n % 3 === 0 ? ' major' : '');
    t.style.left = scalePct(n / 3) + '%';
    ticks.append(t);
  }
  for (let n = -3; n <= 3; n++) {
    const s = document.createElement('span');
    s.textContent = n === 0 ? '0' : (n > 0 ? '+' : MINUS) + Math.abs(n);
    s.style.left = scalePct(n) + '%';
    labels.append(s);
  }
}

/* ---------- Build: controls ---------- */
function buildControls() {
  const host = $('#controls');
  for (const c of CONTROLS) {
    const row = document.createElement('div');
    row.className = 'ctl';
    row.dataset.key = c.key;
    row.innerHTML = `
      <div class="ctl-head"><h3 class="ctl-label">${c.label}</h3><span class="auto-tag" hidden>AUTO · FOLLOWS THE LIGHT</span></div>
      <div class="dial">
        <button type="button" class="step dec" aria-label="${c.label} down">${MINUS}</button>
        <div class="dial-window" role="slider" tabindex="0" aria-label="${c.label}">
          <div class="dial-track">${c.vals.map((v, i) => `<span data-i="${i}">${v}</span>`).join('')}</div>
          <i class="dial-mark"></i>
        </div>
        <button type="button" class="step inc" aria-label="${c.label} up">+</button>
      </div>`;
    host.append(row);

    const k = c.key;
    row.querySelector('.dec').addEventListener('click', () => setIdx(k, state.idx[k] - 1));
    row.querySelector('.inc').addEventListener('click', () => setIdx(k, state.idx[k] + 1));

    // dial: drag like a lens ring, or tap a value
    const win = row.querySelector('.dial-window');
    let drag = null;
    win.addEventListener('pointerdown', e => {
      drag = { x: e.clientX, moved: false };
      win.setPointerCapture(e.pointerId);
    });
    win.addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) >= 34) {
        setIdx(k, state.idx[k] + (dx < 0 ? 1 : -1));
        drag.x = e.clientX;
        drag.moved = true;
      }
    });
    const end = e => {
      if (!drag) return;
      if (!drag.moved && e.type === 'pointerup') {
        const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-i]');
        if (hit && win.contains(hit)) setIdx(k, +hit.dataset.i);
      }
      drag = null;
    };
    win.addEventListener('pointerup', end);
    win.addEventListener('pointercancel', end);
    win.addEventListener('keydown', e => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { setIdx(k, state.idx[k] + 1); e.preventDefault(); }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { setIdx(k, state.idx[k] - 1); e.preventDefault(); }
    });
  }
}

function positionTrack(row) {
  const win = row.querySelector('.dial-window');
  const track = row.querySelector('.dial-track');
  const on = track.children[state.idx[row.dataset.key]];
  track.style.transform = `translateX(${win.clientWidth / 2 - (on.offsetLeft + on.offsetWidth / 2)}px)`;
}

/* ---------- Build: condition fields ---------- */
function buildFields() {
  const host = $('#fields');
  for (const f of FIELDS) {
    const row = document.createElement('div');
    row.className = 'field';
    row.dataset.key = f.key;
    row.innerHTML = `
      <div class="field-head">
        <span class="field-label">${f.label}</span>
        ${f.auto ? '<span class="badge-live" hidden>⟳ LIVE</span><button type="button" class="relink" hidden></button>' : ''}
      </div>
      <div class="opts" role="radiogroup" aria-label="${f.label}">
        ${f.opts.map(([v, l]) => `<button type="button" class="opt" role="radio" data-v="${v}" aria-checked="false">${l}</button>`).join('')}
      </div>`;
    host.append(row);
  }
  host.addEventListener('click', e => {
    const row = e.target.closest('.field');
    if (!row) return;
    const k = row.dataset.key;
    if (e.target.closest('.relink')) {
      state.cond[k].auto = true;
      refresh();
      return;
    }
    const opt = e.target.closest('.opt');
    if (!opt) return;
    if (FIELD[k].auto) {
      state.cond[k].auto = false; // tapping takes it off live data
      state.cond[k].manual = opt.dataset.v;
    } else {
      state[k] = opt.dataset.v;
      save();
    }
    refresh();
  });
}

/* ---------- Render ---------- */
function renderFields() {
  for (const row of document.querySelectorAll('.field')) {
    const k = row.dataset.key;
    const v = condVal(k);
    const onLive = isLive(k);
    if (FIELD[k].auto) {
      row.querySelector('.badge-live').hidden = !onLive;
      const rl = row.querySelector('.relink');
      const canRelink = !state.cond[k].auto && liveVal(k) != null;
      rl.hidden = !canRelink;
      if (canRelink) rl.textContent = '⟳ LIVE: ' + optLabel(k, liveVal(k));
    }
    for (const o of row.querySelectorAll('.opt')) {
      if (k === 'weather') o.textContent = optLabel(k, o.dataset.v);
      o.setAttribute('aria-checked', String(o.dataset.v === v));
      o.classList.toggle('live', onLive);
    }
  }
}

function renderControls() {
  const fk = follower();
  for (const row of document.querySelectorAll('.ctl')) {
    const k = row.dataset.key;
    const idx = state.idx[k];
    row.classList.toggle('follower', k === fk);
    row.querySelector('.auto-tag').hidden = k !== fk;
    row.querySelector('.dec').disabled = idx === 0;
    row.querySelector('.inc').disabled = idx === CTL[k].vals.length - 1;
    row.querySelector('.dial-window').setAttribute('aria-valuetext', CTL[k].vals[idx]);
    [...row.querySelector('.dial-track').children].forEach((s, i) => s.classList.toggle('on', i === idx));
    positionTrack(row);
  }

  const film = filmById(state.film);
  $('#filmName').textContent = `${film.brand} ${film.name} ${film.iso}`;
  const push = Math.round(Math.log2(ISO_NUM[state.idx.iso] / film.iso));
  const pp = $('#filmPush');
  pp.hidden = push === 0;
  pp.textContent = push > 0 ? `PUSH +${push}` : `PULL ${MINUS}${-push}`;
  const sw = $('#fbSwatch');
  sw.style.cssText = swatchVars(film);
  sw.textContent = film.iso;
  $('#fbK').textContent = `FILM STOCK · ${film.proc}`;
  $('#fbName').textContent = `${film.brand} ${film.name} ${film.iso}`;
  for (const o of document.querySelectorAll('.film-opt')) o.setAttribute('aria-selected', String(o.dataset.id === state.film));
}

let lastEVText = null;
function renderMeter(scene) {
  const lat = LAT[filmById(state.film).kind];
  const off = scene - curEV(); // + means more light than the scene needs
  // show both numbers on the selected ISO's scale (ISO 100 value + 1 per doubling)
  const shift = state.idx.iso - 2;
  const ev = curEV() + shift;
  $('#meterIso').textContent = ISO_NUM[state.idx.iso];

  const evEl = $('#evValue');
  const txt = fmtEV(ev);
  if (txt !== lastEVText) {
    evEl.textContent = txt;
    evEl.classList.remove('clk');
    void evEl.offsetWidth;
    evEl.classList.add('clk');
    lastEVText = txt;
  }
  $('#sceneEv').textContent = fmt1(scene + shift);

  const uL = scalePct(-lat.under), oL = scalePct(lat.over);
  Object.assign($('#zUnder').style, { left: '0%', width: uL + '%' });
  Object.assign($('#zOk').style, { left: uL + '%', width: (oL - uL) + '%' });
  Object.assign($('#zOver').style, { left: oL + '%', width: (100 - oL) + '%' });
  $('#needle').style.left = scalePct(off) + '%';

  const verdict = off > lat.over ? 'OVEREXPOSED' : off < -lat.under ? 'UNDEREXPOSED' : 'CORRECT';
  const st = $('#status');
  st.textContent = verdict;
  st.className = 'status ' + (verdict === 'CORRECT' ? 'ok' : 'bad');

  // only speak up when the follower has run out of travel
  const note = $('#offsetNote');
  note.hidden = verdict === 'CORRECT';
  if (!note.hidden) {
    const d = state.driver;
    note.textContent = `${CTL[follower()].label} IS AT ITS LIMIT. ` + (off < 0
      ? `FOR MORE LIGHT: ${d === 'sh' ? 'SLOW THE SHUTTER' : 'OPEN THE APERTURE'}, OR RAISE ISO.`
      : `FOR LESS LIGHT: ${d === 'sh' ? 'USE A FASTER SHUTTER' : 'STOP DOWN'}, OR LOWER ISO.`);
  }
}

function placeText() {
  if (live.geo === 'pending') return 'LOCATING';
  if (live.geo === 'denied') return 'NO FIX';
  if (live.place) return live.place;
  return `${Math.abs(live.lat).toFixed(2)}°${live.lat >= 0 ? 'N' : 'S'} ${Math.abs(live.lon).toFixed(2)}°${live.lon >= 0 ? 'E' : 'W'}`;
}
function renderHeader() {
  $('#batchCode').textContent = `${placeText()} · ${optLabel('weather', condVal('weather'))} · ${hhmm(new Date())}`;
  const state3 = live.geo === 'ok' && live.weather ? ' live' : live.geo === 'denied' ? ' off' : '';
  $('#liveDot').className = 'dot' + state3;
  $('#cmdDot').className = 'cmd-dot' + state3;
  $('#cmdScene').textContent = `${optLabel('weather', condVal('weather'))} · ${optLabel('time', condVal('time'))}`;
}

const WMO = { 0: 'CLEAR', 1: 'MAINLY CLEAR', 2: 'PARTLY CLOUDY', 3: 'OVERCAST', 45: 'FOG', 48: 'RIME FOG',
  51: 'LIGHT DRIZZLE', 53: 'DRIZZLE', 55: 'DENSE DRIZZLE', 56: 'FREEZING DRIZZLE', 57: 'FREEZING DRIZZLE',
  61: 'LIGHT RAIN', 63: 'RAIN', 65: 'HEAVY RAIN', 66: 'FREEZING RAIN', 67: 'FREEZING RAIN',
  71: 'LIGHT SNOW', 73: 'SNOW', 75: 'HEAVY SNOW', 77: 'SNOW GRAINS', 80: 'SHOWERS', 81: 'SHOWERS',
  82: 'VIOLENT SHOWERS', 85: 'SNOW SHOWERS', 86: 'SNOW SHOWERS', 95: 'THUNDERSTORM', 96: 'THUNDER & HAIL', 99: 'THUNDER & HAIL' };

function renderSolar() {
  const rows = [];
  const row = (k, v) => rows.push(`<dt>${k}</dt><dd>${v}</dd>`);
  if (live.geo === 'ok' && live.elev != null) {
    const t = live.sunTimes;
    const f = d => (d ? hhmm(d) : '——');
    row('SUN', `${live.elev >= 0 ? '+' : MINUS}${Math.abs(live.elev).toFixed(0)}° · ${live.elev > -0.833 ? 'ABOVE' : 'BELOW'} HORIZON`);
    row('RISE / SET', `${f(t.rise)} / ${f(t.set)}`);
    row('SKY', live.cloud != null ? `${live.cloud}% CLOUD · ${WMO[live.code] || '—'}` : live.wxError ? 'NO SIGNAL · RETRYING' : 'FETCHING…');
  }
  $('#solar').innerHTML = rows.join('');
  const u = live.updated;
  $('#wxStamp').textContent = u
    ? `'${String(u.getFullYear()).slice(2)} ${pad(u.getMonth() + 1)} ${pad(u.getDate())}  ${hhmm(u)}`
    : live.geo === 'denied' ? 'NOT TAKEN' : '-- -- --';
}

/* ---------- Exposure guide at the selected ISO ---------- */
// [scene, light value at ISO 100 (low), high]
const GUIDE_ROWS = [
  ['Snow, beach, bright sun', 16], ['Bright sun, hard shadows', 15], ['The full moon itself', 15],
  ['Hazy sun, soft shadows', 14], ['Bright overcast', 13], ['Heavy overcast · open shade', 12],
  ['Sunset · golden hour', 12, 13], ['Just after sunset', 10, 11], ['Neon & lit signs', 9, 10],
  ['Blue hour · floodlit stadium', 8, 9], ['Bright office · shopfronts', 8, 9], ['Home interior, lamps', 5, 7],
  ['Street at night', 4, 6], ['Candlelight close-up', 2, 4], ['Moonlit landscape', -3, -1],
];
function renderGuide() {
  const i = state.idx.iso, iso = ISO_NUM[i], shift = i - 2; // stops above ISO 100
  const n = v => (v < 0 ? MINUS : '') + Math.abs(v);
  $('#gIso').textContent = iso;
  $('#evTable').innerHTML = GUIDE_ROWS.map(([label, lo, hi]) => {
    const a = lo + shift, b = hi == null ? null : hi + shift;
    const v = b == null ? n(a) : (a < 0 || b < 0) ? `${n(a)} to ${n(b)}` : `${a}–${b}`;
    return `<tr><td>${label}</td><td>${v}</td></tr>`;
  }).join('');

  // shutter index giving a light value lv at aperture index a, at this ISO
  const shFor = (a, lv) => (a + 1) + 10 - (lv + shift);
  const inRange = sIdx => sIdx >= 0 && sIdx < CTL.sh.vals.length;
  const s16 = shFor(7, 15);
  const s16Text = inRange(s16) ? CTL.sh.vals[s16] : `1/${iso}`;
  $('#s16Ex').textContent = `ISO ${iso} → ${s16Text} @ f/16`;
  $('#s16Note').textContent = `Snow or bright sand: f/22. Shutter stays at ${s16Text} throughout.`
    + (inRange(s16) ? '' : ` That's faster than 1/1000, so use an ND filter or slower film.`);

  const combos = [7, 6, 5, 4, 3]
    .map(a => [a, shFor(a, 15)]).filter(([, sIdx]) => inRange(sIdx)).slice(0, 4)
    .map(([a, sIdx]) => `${CTL.ap.vals[a]} ${CTL.sh.vals[sIdx]}`);
  const basis = shift === 0 ? 'These are the standard ISO 100 values.'
    : `ISO 100 values ${shift > 0 ? '+' : MINUS}${Math.abs(shift)}, one per doubling of film speed.`;
  $('#gNote').innerHTML = `${basis}<br>`
    + (combos.length ? `Bright sun at ISO ${iso}: ${combos.join(' · ')}.` : `Bright sun at ISO ${iso} needs more than 1/1000 at f/16.`);
}

function refresh() {
  const scene = sceneEV();
  follow(scene);
  save();
  renderFields();
  renderControls();
  renderMeter(scene);
  renderHeader();
  renderSolar();
  renderGuide();
}

/* ---------- Sun (SunCalc core, inlined) ---------- */
const RAD = Math.PI / 180;
function sunAlt(date, lat, lon) {
  const d = date.valueOf() / 864e5 - 0.5 + 2440588 - 2451545;
  const M = RAD * (357.5291 + 0.98560028 * d);
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + RAD * 102.9372 + Math.PI;
  const e = RAD * 23.4397;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
  const H = RAD * (280.16 + 360.9856235 * d) - RAD * -lon - ra;
  const phi = RAD * lat;
  return Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H)) / RAD;
}
function sunTimes(date, lat, lon) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const step = 5 * 60e3, N = 288, H0 = -0.833;
  const alts = [];
  for (let k = 0; k <= N; k++) alts.push(sunAlt(new Date(+start + k * step), lat, lon) - H0);
  const cross = [];
  for (let k = 0; k < N; k++) {
    const a = alts[k], b = alts[k + 1];
    if ((a < 0) !== (b < 0)) cross.push({ t: new Date(+start + (k + a / (a - b)) * step), up: b > a });
  }
  return { rise: cross.find(c => c.up)?.t || null, set: cross.filter(c => !c.up).pop()?.t || null };
}
function updateSun() {
  if (live.lat == null) return;
  const now = new Date();
  live.elev = sunAlt(now, live.lat, live.lon);
  live.timeCat = live.elev > 6 ? 'midday' : live.elev > -4 ? 'golden' : live.elev > -8 ? 'blue' : 'night';
  live.season = seasonFor(now, live.lat);
  live.sunTimes = sunTimes(now, live.lat, live.lon);
}

/* ---------- Weather (Open-Meteo) ---------- */
const ORDER = ['sunny', 'partly', 'overcast', 'heavy', 'stormy'];
function mapWeather(cloud, code) {
  let w = cloud <= 20 ? 'sunny' : cloud <= 50 ? 'partly' : cloud <= 80 ? 'overcast' : 'heavy';
  const atLeast = x => { if (ORDER.indexOf(w) < ORDER.indexOf(x)) w = x; };
  const snow = (code >= 71 && code <= 77) || code === 85 || code === 86;
  if (code >= 95) w = 'stormy';
  else if (code === 45 || code === 48) atLeast('heavy');
  else if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) atLeast('heavy');
  else if ((code >= 51 && code <= 57) || snow) atLeast('overcast');
  return { w, snow };
}
async function fetchWeather() {
  if (live.lat == null) return;
  const url = 'https://api.open-meteo.com/v1/forecast'
    + `?latitude=${live.lat.toFixed(3)}&longitude=${live.lon.toFixed(3)}`
    + '&current=cloud_cover,weather_code,visibility&timezone=auto';
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(r.status);
    const c = (await r.json()).current;
    live.cloud = c.cloud_cover;
    live.code = c.weather_code;
    live.vis = c.visibility ?? null;
    const m = mapWeather(c.cloud_cover, c.weather_code);
    live.weather = m.w;
    live.snow = m.snow;
    live.updated = new Date();
    live.wxError = false;
  } catch {
    live.wxError = true;
  }
  refresh();
}
async function reverseGeocode() {
  try {
    const r = await fetch('https://api.bigdatacloud.net/data/reverse-geocode-client'
      + `?latitude=${live.lat.toFixed(3)}&longitude=${live.lon.toFixed(3)}&localityLanguage=en`);
    const j = await r.json();
    const name = j.city || j.locality || j.principalSubdivision || '';
    if (name) { live.place = name.toUpperCase(); renderHeader(); }
  } catch { /* coordinates will do */ }
}

/* ---------- Location ---------- */
function geoFail() {
  live.geo = 'denied';
  const n = $('#geoNote');
  n.textContent = 'Location unavailable — set conditions manually.';
  n.hidden = false;
  refresh();
}
function locate() {
  if (!('geolocation' in navigator)) return geoFail();
  navigator.geolocation.getCurrentPosition(p => {
    live.geo = 'ok';
    live.lat = p.coords.latitude;
    live.lon = p.coords.longitude;
    $('#geoNote').hidden = true;
    updateSun();
    refresh();
    fetchWeather();
    reverseGeocode();
  }, geoFail, { enableHighAccuracy: false, timeout: 15000, maximumAge: 10 * 60e3 });
}

/* ---------- Command bar + overlay sheets ---------- */
function setupSheets() {
  const scrim = $('#scrim');
  const buttons = [...document.querySelectorAll('.cmd')];
  let openId = null, returnFocus = null;

  const close = () => {
    if (!openId) return;
    $('#' + openId).hidden = true;
    scrim.hidden = true;
    document.documentElement.classList.remove('sheet-open');
    buttons.forEach(b => b.setAttribute('aria-expanded', 'false'));
    openId = null;
    returnFocus?.focus();
  };
  const open = (id, from) => {
    if (openId === id) return close(); // tapping the same tab again closes it
    if (openId) $('#' + openId).hidden = true;
    else returnFocus = from;
    openId = id;
    const sheet = $('#' + id);
    sheet.hidden = false;
    sheet.querySelector('.sheet-body').scrollTop = 0;
    scrim.hidden = false;
    document.documentElement.classList.add('sheet-open');
    buttons.forEach(b => b.setAttribute('aria-expanded', String(b.dataset.sheet === id)));
    sheet.querySelector('.sheet-close').focus({ preventScroll: true });
  };

  buttons.forEach(b => b.addEventListener('click', () => open(b.dataset.sheet, b)));
  scrim.addEventListener('click', close);
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && openId) close(); });
}

/* ---------- Boot ---------- */
buildFilms();
buildScale();
buildControls();
buildFields();
setupSheets();
refresh();
locate();

setInterval(() => { updateSun(); refresh(); }, 30e3);   // the sun moves, the clock ticks
setInterval(fetchWeather, 10 * 60e3);                   // passive weather refresh
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  updateSun();
  if (live.updated && Date.now() - live.updated > 10 * 60e3) fetchWeather();
  refresh();
});
window.addEventListener('resize', () => document.querySelectorAll('.ctl').forEach(positionTrack));
document.fonts?.ready.then(refresh);
