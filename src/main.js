import * as maplibregl from 'maplibre-gl';
import mlWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { GROUPS, DEFAULT_OFF, buildLayers } from './layers.js';

const $ = (s, el = document) => el.querySelector(s);
const worker = new Worker(new URL('./parse.worker.js', import.meta.url), { type: 'module' });

maplibregl.setWorkerUrl(mlWorkerUrl);

const STYLE_LAYERS = buildLayers();
const toggles = {};
for (const g of GROUPS) for (const it of g.items) toggles[it.key] = !DEFAULT_OFF.has(it.key);
toggles.routes = true;
// ---------- persisted UI state ----------
const STATE_KEY = 'cityosm.state';
const state = (() => {
  try { return JSON.parse(localStorage.getItem(STATE_KEY)) || {}; } catch { return {}; }
})();
if (!state.toggles) state.toggles = JSON.parse(localStorage.getItem('cityosm.toggles') || '{}'); // migrate
state.hiddenLines ||= [];   // route relation ids ('r123'), stable across reloads
state.collapsed ||= [];     // sidebar section ids
state.views ||= {};         // file name -> { center, zoom }
let saveTimer = null;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    state.toggles = toggles;
    if (meta) state.hiddenLines = meta.routes.filter((r) => hiddenRoutes.has(r.rid)).map((r) => r.oid);
    state.collapsed = [...document.querySelectorAll('.grp.collapsed')].map((g) => g.dataset.grp);
    state.panelClosed = document.body.classList.contains('nopanel');
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  }, 200);
}
let currentFile = null;
if (state.panelClosed) document.body.classList.add('nopanel');

Object.assign(toggles, state.toggles);
toggles.routes = true;

const GROUP_ORDER = ['display', 'areas', 'roads', 'rail', 'misc'];
const MODE = { subway: 'Metro', train: 'Train', tram: 'Tram', bus: 'Bus', ferry: 'Ferry', other: 'Line' };
const MODE_PREFIX = { subway: 'M', train: 'R', tram: 'T', bus: 'B', ferry: 'F' };
const MODE_ORDER = ['subway', 'train', 'tram', 'bus', 'ferry'];
const modeRank = (m) => (MODE_ORDER.indexOf(m) + 1) || 99;
const byModeThenRef = (a, b) => modeRank(a.route) - modeRank(b.route) || a.ref.localeCompare(b.ref, undefined, { numeric: true });
const EMPTY = { type: 'FeatureCollection', features: [] };

let meta = null;
let hiddenRoutes = new Set();
let blobUrls = [];
let selectedRoute = null;

const map = new maplibregl.Map({
  container: 'map',
  style: {
    version: 8,
    glyphs: 'https://protomaps.github.io/basemaps-assets/fonts/{fontstack}/{range}.pbf',
    sources: {},
    layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#ede9e1' } }],
  },
  center: [0, 0],
  zoom: 12,
  maxZoom: 20,
  dragRotate: false,
  pitchWithRotate: false,
  touchPitch: false,
  fadeDuration: 0,
  attributionControl: false,
  renderWorldCopies: false,
});
map.touchZoomRotate.disableRotation();
map.keyboard.disableRotation();
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
const mapReady = new Promise((r) => map.on('load', r));

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- sidebar ----------
function swatch(it) {
  if (!it.color) return '<span class="sw sw-none"></span>';
  return `<span class="sw sw-${it.swatch}" style="--c:${it.color}"></span>`;
}

function badge(r, small = false) {
  const txt = (MODE_PREFIX[r.route] || '') + (r.ref || '');
  return small
    ? `<button class="badge sm" style="--c:${r.color}" data-goto-rid="${r.rid}" title="${esc(r.name)}">${esc(txt)}</button>`
    : `<span class="badge" style="--c:${r.color}">${esc(txt || '•')}</span>`;
}

function renderSidebar() {
  const counts = meta ? meta.counts : {};
  const groups = GROUP_ORDER.map((id) => GROUPS.find((g) => g.id === id));
  const html = groups.map((g) => {
    const rows = g.items.map((it) => {
      const n = counts[it.key];
      return `<label class="row"><input type="checkbox" data-key="${it.key}" ${toggles[it.key] ? 'checked' : ''}>
        ${swatch(it)}<span class="lbl">${it.label}</span>${n != null ? `<span class="n">${n.toLocaleString()}</span>` : ''}</label>`;
    }).join('');
    return `<section class="grp${state.collapsed.includes(g.id) ? ' collapsed' : ''}" data-grp="${g.id}">
      <header><button class="caret" aria-label="collapse"></button><input type="checkbox" class="grp-all" data-grp="${g.id}"><h3>${g.title}</h3></header>
      <div class="rows">${rows}</div></section>`;
  }).join('');
  $('#groups').innerHTML = routesSection() + html;
  syncGroupBoxes();
}

function routesSection() {
  if (!meta || !meta.routes.length) return '';
  const byType = {};
  for (const r of meta.routes) if (r.list.length) (byType[r.route] ||= []).push(r);
  const order = ['subway', 'train', 'tram', 'bus', 'ferry'];
  const types = Object.keys(byType).sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  const sortRef = (a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }) || a.name.localeCompare(b.name);
  const body = types.map((t) => `<div class="rtype"><div class="rtype-h">
      <input type="checkbox" class="rtype-all" data-rtype="${t}">${MODE[t] || t} <span class="n">${byType[t].length}</span></div>
      ${byType[t].sort(sortRef).map((r) => `<div class="row route${selectedRoute === r.rid ? ' sel' : ''}"><input type="checkbox" data-rid="${r.rid}" ${hiddenRoutes.has(r.rid) ? '' : 'checked'}>
        <span class="sw sw-line" style="--c:${r.color}"></span><button class="lbl link" data-zoom-rid="${r.rid}" title="Show line">${esc(r.name)}</button>
        <span class="n">${r.list.length}</span></div>`).join('')}</div>`).join('');
  const total = types.reduce((s, t) => s + byType[t].length, 0);
  return `<section class="grp${state.collapsed.includes('routes') ? ' collapsed' : ''}" data-grp="routes">
    <header><button class="caret" aria-label="collapse"></button><input type="checkbox" class="routes-all"><h3>Transit lines</h3><span class="n">${total}</span></header>
    <div class="rows">${body}</div></section>`;
}

function syncGroupBoxes() {
  for (const box of document.querySelectorAll('.grp-all')) {
    const g = GROUPS.find((x) => x.id === box.dataset.grp);
    const on = g.items.filter((it) => toggles[it.key]).length;
    box.checked = on === g.items.length;
    box.indeterminate = on > 0 && on < g.items.length;
  }
  const ra = document.querySelector('.routes-all');
  if (ra) {
    const vis = meta.routes.filter((r) => r.list.length);
    const on = vis.filter((r) => !hiddenRoutes.has(r.rid)).length;
    ra.checked = on === vis.length;
    ra.indeterminate = on > 0 && on < vis.length;
  }
  for (const box of document.querySelectorAll('.rtype-all')) {
    const rs = meta.routes.filter((r) => r.route === box.dataset.rtype);
    const on = rs.filter((r) => !hiddenRoutes.has(r.rid)).length;
    box.checked = on === rs.length;
    box.indeterminate = on > 0 && on < rs.length;
  }
}

$('#groups').addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.key) {
    toggles[t.dataset.key] = t.checked;
  } else if (t.classList.contains('grp-all')) {
    const g = GROUPS.find((x) => x.id === t.dataset.grp);
    for (const it of g.items) toggles[it.key] = t.checked;
    for (const cb of t.closest('.grp').querySelectorAll('.rows input')) cb.checked = t.checked;
  } else if (t.dataset.rid != null) {
    const rid = +t.dataset.rid;
    t.checked ? hiddenRoutes.delete(rid) : hiddenRoutes.add(rid);
    applyRouteFilter();
  } else if (t.classList.contains('routes-all')) {
    hiddenRoutes = t.checked ? new Set() : new Set(meta.routes.map((r) => r.rid));
    for (const cb of t.closest('.grp').querySelectorAll('.rows input')) cb.checked = t.checked;
    applyRouteFilter();
  } else if (t.classList.contains('rtype-all')) {
    for (const r of meta.routes) if (r.route === t.dataset.rtype) t.checked ? hiddenRoutes.delete(r.rid) : hiddenRoutes.add(r.rid);
    for (const cb of t.closest('.rtype').querySelectorAll('input[data-rid]')) cb.checked = t.checked;
    applyRouteFilter();
  }
  saveState();
  syncGroupBoxes();
  applyVisibility();
  applyTransitView();
});

$('#groups').addEventListener('click', (e) => {
  const caret = e.target.closest('.caret');
  if (caret) { caret.closest('.grp').classList.toggle('collapsed'); saveState(); }
  const z = e.target.closest('[data-zoom-rid]');
  if (z) {
    e.preventDefault();
    selectRoute(meta.routes[+z.dataset.zoomRid], true);
  }
});

// hovering a line in the sidebar previews it on the map
let hoverRid = null;
function setHoverRoute(rid) {
  if (rid === hoverRid || !map.getLayer('hover-route')) return;
  hoverRid = rid;
  const r = rid == null ? -1 : rid;
  map.setFilter('hover-route', ['all', ['==', ['get', 'rid'], r], ['==', ['get', 'kind'], 'line']]);
  map.setFilter('hover-route-gap', ['all', ['==', ['get', 'rid'], r], ['==', ['get', 'kind'], 'gap']]);
  map.setFilter('hover-route-stops', ['all', ['==', ['get', 'rid'], r], ['==', ['get', 'kind'], 'stop']]);
}
$('#groups').addEventListener('mouseover', (e) => {
  const row = e.target.closest('.row.route');
  setHoverRoute(row ? +row.querySelector('[data-rid]').dataset.rid : null);
});
$('#groups').addEventListener('mouseleave', () => setHoverRoute(null));

function applyVisibility() {
  if (!map.getSource('osm')) return;
  for (const l of STYLE_LAYERS) {
    if (!l.keys || !l.keys.length) continue;
    const vis = l.keys.every((k) => toggles[k]) ? 'visible' : 'none';
    if (map.getLayoutProperty(l.id, 'visibility') !== vis) map.setLayoutProperty(l.id, 'visibility', vis);
  }
}

// ---------- transit view: mute the base map so lines stand out ----------
const BG = [237, 233, 225];
function mute(hex) {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  const grey = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
  const out = c.map((v, i) => Math.round((grey + (v - grey) * 0.25) * 0.45 + BG[i] * 0.55));
  return '#' + out.map((v) => v.toString(16).padStart(2, '0')).join('');
}
const MUTE_PROPS = { fill: ['fill-color'], line: ['line-color'], circle: ['circle-color'] };
function applyTransitView() {
  if (!map.getSource('osm')) return;
  for (const l of STYLE_LAYERS) {
    if (l.source !== 'osm' || l.id.startsWith('sel') || l.id.startsWith('lbl')) continue;
    for (const prop of MUTE_PROPS[l.type] || []) {
      const orig = l.paint && l.paint[prop];
      if (typeof orig !== 'string' || !orig.startsWith('#')) continue;
      map.setPaintProperty(l.id, prop, toggles.transit_view ? mute(orig) : orig);
    }
  }
  if (map.getLayer('stops')) map.setPaintProperty('stops', 'circle-opacity', toggles.transit_view ? 0.35 : 1);
}

function applyRouteFilter() {
  const show = meta.routes.filter((r) => !hiddenRoutes.has(r.rid)).map((r) => r.rid);
  const inShow = ['in', ['get', 'rid'], ['literal', show]];
  map.setFilter('routes-line', ['all', ['==', ['get', 'kind'], 'line'], inShow]);
  map.setFilter('routes-gap', ['all', ['==', ['get', 'kind'], 'gap'], inShow]);
  map.setFilter('routes-stops', ['all', ['==', ['get', 'kind'], 'stop'], inShow]);
}

// ---------- panel toggle ----------
function togglePanel() {
  const closed = document.body.classList.toggle('nopanel');
  $('#panel-btn').title = closed ? 'Show panel (/)' : 'Hide panel (/)';
  map.resize();
  saveState();
}
$('#panel-btn').onclick = togglePanel;

// ---------- loading ----------
function setStatus(msg, busy = false) {
  $('#status').textContent = msg;
  document.body.classList.toggle('busy', busy);
}

async function loadBuffer(buffer, name) {
  setStatus(`Parsing ${name}…`, true);
  const t0 = performance.now();
  const res = await new Promise((resolve, reject) => {
    const onMsg = (e) => {
      if (e.data.type === 'parsed' || e.data.type === 'error') {
        worker.removeEventListener('message', onMsg);
        e.data.type === 'error' ? reject(new Error(e.data.message)) : resolve(e.data);
      }
    };
    worker.addEventListener('message', onMsg);
    worker.postMessage({ type: 'parse', buffer }, [buffer]);
  });
  meta = res.meta;
  currentFile = name;
  hoverRid = null;
  const hiddenOids = new Set(state.hiddenLines);
  hiddenRoutes = new Set(meta.routes.filter((r) => hiddenOids.has(r.oid)).map((r) => r.rid));
  selectedRoute = null;
  await mapReady;

  blobUrls.forEach(URL.revokeObjectURL);
  const osmUrl = URL.createObjectURL(new Blob([res.osm], { type: 'application/json' }));
  const routesUrl = URL.createObjectURL(new Blob([res.routes], { type: 'application/json' }));
  blobUrls = [osmUrl, routesUrl];

  for (const l of STYLE_LAYERS) if (l.id !== 'bg' && map.getLayer(l.id)) map.removeLayer(l.id);
  for (const s of ['osm', 'routes', 'sel-stops', 'hl']) if (map.getSource(s)) map.removeSource(s);

  map.addSource('osm', { type: 'geojson', data: osmUrl, tolerance: 0.3, buffer: 32, maxzoom: 16 });
  map.addSource('routes', { type: 'geojson', data: routesUrl, tolerance: 0.3, maxzoom: 16 });
  map.addSource('sel-stops', { type: 'geojson', data: EMPTY });
  map.addSource('hl', { type: 'geojson', data: EMPTY });
  for (const l of STYLE_LAYERS) {
    if (l.id === 'bg') continue;
    const { keys, ...spec } = l;
    map.addLayer(spec);
  }
  applyVisibility();
  applyTransitView();

  const [x0, y0, x1, y1] = meta.bbox;
  const pad = Math.max(x1 - x0, y1 - y0) * 0.5;
  map.setMaxBounds([[x0 - pad, y0 - pad], [x1 + pad, y1 + pad]]);
  const v = state.views[name]; // read before fitBounds' moveend overwrites it
  map.fitBounds(meta.bbox, { padding: 20, duration: 0 });
  map.setMinZoom(Math.max(0, map.getZoom() - 1));
  if (v) map.jumpTo(v);
  applyRouteFilter();

  renderSidebar();
  clearSelection();
  const s = meta.stats;
  $('#fileinfo').innerHTML = `<b>${esc(name)}</b><div class="stats">${[[s.nodes, 'nodes'], [s.ways, 'ways'], [s.features, 'features'], [s.relations, 'relations']].map(([v, k]) => `${v.toLocaleString()} ${k}`).join(', ')}</div>
    <span class="dim">parsed in ${Math.round(performance.now() - t0)} ms</span>`;
  setStatus('');
  document.body.classList.add('loaded');
}

async function loadFile(file) {
  try { await loadBuffer(await file.arrayBuffer(), file.name); }
  catch (err) { console.error(err); setStatus(`Failed: ${err.message}`); }
}

$('#file').addEventListener('change', (e) => e.target.files[0] && loadFile(e.target.files[0]));
window.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drag'); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('drag'); });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('drag');
  const f = e.dataTransfer.files[0];
  if (f) loadFile(f);
});

// Auto-load ?src=… or a bundled export.osm if one is served next to the app.
(async () => {
  const src = new URLSearchParams(location.search).get('src') || 'export.osm';
  try {
    setStatus('Looking for export.osm…', true);
    const r = await fetch(src);
    if (!r.ok || (r.headers.get('content-type') || '').includes('text/html')) throw 0;
    await loadBuffer(await r.arrayBuffer(), src.split('/').pop());
  } catch {
    setStatus('Drop a .osm file anywhere, or use “Open”.');
  }
})();

// ---------- inspect ----------
const NO_PICK = new Set(['fill-water']);
const PICK_LAYERS = () => STYLE_LAYERS.filter((l) => l.type !== 'background' && l.keys && l.keys.length && !l.id.startsWith('lbl') && !NO_PICK.has(l.id) && map.getLayer(l.id)).map((l) => l.id);

function setRouteEmphasis(rid) {
  const op = (on, off) => (rid == null ? on : ['case', ['==', ['get', 'rid'], rid], on, off]);
  map.setPaintProperty('routes-line', 'line-opacity', op(0.85, 0.12));
  // the selected line's connectors are drawn by sel-route-gap; hide its copy here so dashes don't stack
  map.setPaintProperty('routes-gap', 'line-opacity', rid == null ? 0.85 : ['case', ['==', ['get', 'rid'], rid], 0, 0.12]);
  map.setPaintProperty('routes-stops', 'circle-opacity', op(1, 0.15));
  map.setPaintProperty('routes-stops', 'circle-stroke-opacity', op(1, 0.15));
}

function clearSelection() {
  if (!map.getLayer('sel-fill')) return;
  map.setFilter('sel-fill', ['==', ['get', 'oid'], '']);
  map.setFilter('sel-line', ['==', ['get', 'oid'], '']);
  map.setFilter('sel-route', ['==', ['get', 'rid'], -1]);
  map.setFilter('sel-route-gap', ['==', ['get', 'rid'], -1]);
  map.getSource('sel-stops').setData(EMPTY);
  map.getSource('hl').setData(EMPTY);
  setRouteEmphasis(null);
  if (selectedRoute != null) { selectedRoute = null; markSelectedRow(); }
  $('#inspect').hidden = true;
  $('#inspect').className = '';
}

function markSelectedRow() {
  for (const el of document.querySelectorAll('.row.route')) el.classList.toggle('sel', +el.querySelector('[data-rid]').dataset.rid === selectedRoute);
}

function requestTags(oid) {
  return new Promise((resolve) => {
    const onMsg = (e) => {
      if (e.data.type === 'tags' && e.data.oid === oid) { worker.removeEventListener('message', onMsg); resolve(e.data.tags); }
    };
    worker.addEventListener('message', onMsg);
    worker.postMessage({ type: 'tags', oid });
  });
}

async function showInspector(oid, title) {
  const tags = (await requestTags(oid)) || {};
  const rows = Object.entries(tags).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');
  const el = $('#inspect');
  el.className = '';
  el.innerHTML = `<header><h3>${esc(title || tags.name || 'Feature')}</h3><button class="x" aria-label="Close">×</button></header>
    <table>${rows || '<tr><td class="dim">no tags</td></tr>'}</table>`;
  el.hidden = false;
}

// ---------- transit line diagram ----------
function routeCard(r) {
  const L = r.list;
  const rows = L.map((s, i) => {
    const term = r.shape === 'line' && (i === 0 || i === L.length - 1);
    const others = s.x.map((rid) => meta.routes[rid]).filter((o) => o.list.length).sort(byModeThenRef);
    const rowsByMode = [];
    for (const o of others) {
      const last = rowsByMode[rowsByMode.length - 1];
      if (last && last[0].route === o.route) last.push(o); else rowsByMode.push([o]);
    }
    const xs = rowsByMode.map((row) => `<div class="xrow">${row.map((o) => badge(o, true)).join('')}</div>`).join('');
    const dir = s.dir === 1 ? '<span class="dir" title="Outbound only">↓</span>'
      : s.dir === -1 ? '<span class="dir" title="Return only">↑</span>' : '';
    return `<li class="stop${term ? ' term' : ''}${xs ? ' xchg' : ''}${s.dir ? ' oneway' : ''}" data-i="${i}">
      <span class="dot"></span><div class="sname">${esc(s.n)}${dir}</div><div class="xfer">${xs}</div></li>`;
  }).join('');
  return `<header>${badge(r)}<div class="ttl"><h3>${esc(r.name)}</h3></div>
      <button class="x" aria-label="Close">×</button></header>
    ${L.length ? `<ol class="diagram ${r.shape}" style="--c:${r.color}">${rows}${r.shape === 'loop' ? '<li class="loopback"></li>' : ''}</ol>` : '<p class="dim">No stops in this line.</p>'}
`;
}

function selectRoute(r, fit = false) {
  selectedRoute = r.rid;
  markSelectedRow();
  map.setFilter('sel-fill', ['==', ['get', 'oid'], '']);
  map.setFilter('sel-line', ['==', ['get', 'oid'], '']);
  map.setFilter('sel-route', ['all', ['==', ['get', 'rid'], r.rid], ['==', ['get', 'kind'], 'line']]);
  map.setFilter('sel-route-gap', ['all', ['==', ['get', 'rid'], r.rid], ['==', ['get', 'kind'], 'gap']]);
  setRouteEmphasis(r.rid);
  map.getSource('sel-stops').setData({
    type: 'FeatureCollection',
    features: r.list.map((s, i) => ({
      type: 'Feature',
      properties: { name: s.n, color: r.color, term: r.shape === 'line' && (i === 0 || i === r.list.length - 1) ? 1 : 0 },
      geometry: { type: 'Point', coordinates: s.xy },
    })),
  });
  map.getSource('hl').setData(EMPTY);
  const el = $('#inspect');
  el.className = 'route-card';
  el.innerHTML = routeCard(r);
  el.hidden = false;
  el.scrollTop = 0;
  if (fit) map.fitBounds(r.bbox, { padding: { top: 60, bottom: 60, left: 60, right: 380 }, duration: 400, maxZoom: 16 });
}

const inspectEl = $('#inspect');
inspectEl.addEventListener('click', (e) => {
  if (e.target.closest('.x')) return clearSelection();
  const g = e.target.closest('[data-goto-rid]');
  if (g) { setHoverRoute(null); return selectRoute(meta.routes[+g.dataset.gotoRid], true); }
  const st = e.target.closest('.stop');
  if (st && selectedRoute != null) {
    const s = meta.routes[selectedRoute].list[+st.dataset.i];
    map.easeTo({ center: s.xy, zoom: Math.max(map.getZoom(), 15.5), duration: 400 });
  }
});
inspectEl.addEventListener('mouseover', (e) => {
  const g = e.target.closest('[data-goto-rid]');
  setHoverRoute(g ? +g.dataset.gotoRid : null);
  const st = e.target.closest('.stop');
  if (!st || selectedRoute == null) return;
  const s = meta.routes[selectedRoute].list[+st.dataset.i];
  map.getSource('hl').setData({ type: 'Feature', properties: { color: meta.routes[selectedRoute].color }, geometry: { type: 'Point', coordinates: s.xy } });
});
inspectEl.addEventListener('mouseleave', () => {
  setHoverRoute(null);
  if (map.getSource('hl')) map.getSource('hl').setData(EMPTY);
});

const LABEL = Object.fromEntries(GROUPS.flatMap((g) => g.items.map((it) => [it.key, it.label])));

map.on('click', (e) => {
  if (!meta) return;
  const p = e.point;
  const feats = map.queryRenderedFeatures([[p.x - 4, p.y - 4], [p.x + 4, p.y + 4]], { layers: PICK_LAYERS() });
  if (!feats.length) return clearSelection();
  // when a line is selected, prefer it over other lines under the cursor
  const f = feats.find((x) => x.source === 'routes' && x.properties.rid === selectedRoute) || feats[0];
  if (f.source === 'routes') return selectRoute(meta.routes[f.properties.rid]);
  clearSelection();
  const oid = f.properties.oid;
  const isArea = f.layer.type === 'fill';
  map.setFilter('sel-fill', isArea ? ['==', ['get', 'oid'], oid] : ['==', ['get', 'oid'], '']);
  map.setFilter('sel-line', ['==', ['get', 'oid'], oid]);
  showInspector(oid, f.properties.name || LABEL[f.properties.c] || f.properties.c);
});

map.on('moveend', () => {
  if (!currentFile) return;
  const c = map.getCenter();
  state.views[currentFile] = { center: [c.lng, c.lat], zoom: map.getZoom() };
  saveState();
});

// cursor position in game-ish metres from map centre
const coordEl = $('#coords');
let pending = null;
map.on('mousemove', (e) => {
  if (pending) return;
  pending = requestAnimationFrame(() => {
    pending = null;
    const x = e.lngLat.lng * 111320, y = e.lngLat.lat * 110574;
    coordEl.textContent = `x ${Math.round(x).toLocaleString()} m · y ${Math.round(y).toLocaleString()} m · z${map.getZoom().toFixed(1)}`;
  });
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') clearSelection();
  if (e.key === '/' && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); togglePanel(); }
});

renderSidebar();
