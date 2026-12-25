// Parses an OSM XML export off the main thread and turns it into GeoJSON
// (as JSON strings, so the main thread can hand them to MapLibre as blob URLs
// without ever deserialising them itself).

const ATTR = /([\w:.-]+)="([^"]*)"/g;
const ENT = /&(amp|lt|gt|quot|apos|#x[0-9a-fA-F]+|#\d+);/g;
const ELEM = /<(\/?)(node|way|relation|nd|tag|member)\b([^>]*)>/g;

const dec = (v) =>
  v.indexOf('&') < 0
    ? v
    : v.replace(ENT, (_, e) =>
        e === 'amp' ? '&' : e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : e === 'apos' ? "'"
          : String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));

function attrs(s) {
  const o = {};
  ATTR.lastIndex = 0;
  let m;
  while ((m = ATTR.exec(s))) o[m[1]] = m[2];
  return o;
}

const round = (x) => Math.round(x * 1e7) / 1e7;

// tags kept per element, looked up on demand by the inspector
let tagStore = new Map();

function classifyWay(t, closed) {
  const h = t.highway;
  if (h) {
    const base = h.replace(/_link$/, '');
    const c = {
      motorway: 'road_motorway', trunk: 'road_trunk', primary: 'road_primary',
      secondary: 'road_secondary', tertiary: 'road_secondary',
      residential: 'road_local', road: 'road_local', unclassified: 'road_local', living_street: 'road_local',
      service: 'road_service',
      footway: 'road_path', pedestrian: 'road_path', path: 'road_path', cycleway: 'road_path', steps: 'road_path',
    }[base] || 'road_local';
    return ['line', c];
  }
  const r = t.railway;
  if (r === 'rail' || r === 'narrow_gauge' || r === 'light_rail') return ['line', 'rail_train'];
  if (r === 'tram') return ['line', 'rail_tram'];
  if (r === 'subway' || r === 'monorail') return ['line', 'rail_subway'];
  if (t.power === 'line' || t.power === 'minor_line') return ['line', 'power_line'];
  if (t['seamark:type'] === 'ferry_route' || t.route === 'ferry') return ['line', 'ferry'];
  if (!closed) return null;

  if (t.natural === 'water' || t.waterway) return ['area', 'water'];
  if (t.aeroway) return ['area', 'airport'];
  if (t.leisure) return ['area', 'park'];
  if (t.public_transport === 'station' || r === 'station' || t.amenity === 'bus_station') return ['area', 'transit_area'];
  if (t.power === 'substation') return ['area', 'utility'];
  const lu = t.landuse;
  if (lu === 'residential') return ['area', 'zone_res'];
  if (lu === 'commercial' || lu === 'retail') return ['area', 'zone_com'];
  if (lu === 'industrial') return ['area', 'zone_ind'];
  if (lu === 'farmland' || lu === 'farmyard' || lu === 'quarry' || lu === 'forest' || lu === 'meadow') return ['area', 'zone_extract'];
  if (lu === 'railway' || r === 'depot') return ['area', 'rail_area'];
  if (t.office) return ['area', 'zone_office'];
  if (t.amenity || t.tourism || t.shop) return ['area', 'services'];
  if (lu) return ['area', 'zone_other'];
  return null;
}

function signedArea(ring) {
  let a = 0;
  for (let i = 0, n = ring.length - 1; i < n; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return a / 2;
}
// outer rings counter-clockwise, holes clockwise (RFC 7946)
const wind = (ring, ccw) => ((signedArea(ring) > 0) === ccw ? ring : ring.slice().reverse());

function pointInRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function centroid(ring) {
  let x = 0, y = 0;
  const n = Math.max(1, ring.length - 1);
  for (let i = 0; i < n; i++) { x += ring[i][0]; y += ring[i][1]; }
  return [round(x / n), round(y / n)];
}

const ROUTE_COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#0fa3b1', '#f032e6', '#469990',
  '#9a6324', '#800000', '#6b8e23', '#000075', '#ff6f91', '#2a9d8f', '#e9c46a', '#7b2cbf'];

function parse(text) {
  const t0 = performance.now();
  const nodeIdx = new Map();
  const lons = [], lats = [];
  const taggedNodes = [];
  const ways = new Map();
  const rels = [];
  tagStore = new Map();

  let cur = null;
  let m;
  ELEM.lastIndex = 0;
  while ((m = ELEM.exec(text))) {
    const closing = m[1] === '/';
    const name = m[2];
    let body = m[3];
    if (closing) {
      if (cur && cur.type === name) {
        if (name === 'way') ways.set(cur.id, cur);
        else if (name === 'relation') rels.push(cur);
        else if (cur.tags) taggedNodes.push(cur);
        cur = null;
      }
      continue;
    }
    const selfClose = body.endsWith('/');
    if (selfClose) body = body.slice(0, -1);
    const a = attrs(body);
    switch (name) {
      case 'node': {
        const id = +a.id;
        nodeIdx.set(id, lons.length);
        lons.push(+a.lon); lats.push(+a.lat);
        if (!selfClose) cur = { type: 'node', id, tags: null };
        break;
      }
      case 'way':
        cur = { type: 'way', id: +a.id, nds: [], tags: null };
        if (selfClose) { ways.set(cur.id, cur); cur = null; }
        break;
      case 'relation':
        cur = { type: 'relation', id: +a.id, members: [], tags: null };
        if (selfClose) { rels.push(cur); cur = null; }
        break;
      case 'nd':
        if (cur && cur.nds) cur.nds.push(+a.ref);
        break;
      case 'member':
        if (cur && cur.members) cur.members.push({ type: a.type, ref: +a.ref, role: a.role || '' });
        break;
      case 'tag':
        if (cur) (cur.tags || (cur.tags = {}))[dec(a.k)] = dec(a.v);
        break;
    }
  }
  const tParse = performance.now();

  const coord = (id) => {
    const i = nodeIdx.get(id);
    return i === undefined ? null : [round(lons[i]), round(lats[i])];
  };
  const wayCoords = (w) => {
    const out = [];
    for (const id of w.nds) { const c = coord(id); if (c) out.push(c); }
    return out;
  };

  const features = [];
  const counts = {};
  const bump = (c) => (counts[c] = (counts[c] || 0) + 1);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < lons.length; i++) {
    if (lons[i] < minX) minX = lons[i]; if (lons[i] > maxX) maxX = lons[i];
    if (lats[i] < minY) minY = lats[i]; if (lats[i] > maxY) maxY = lats[i];
  }

  const stations = [];
  const streets = []; // [lon, lat, name] vertices of named roads, for naming bare stops

  // ---- ways
  for (const w of ways.values()) {
    if (!w.tags) continue;
    const closed = w.nds.length > 3 && w.nds[0] === w.nds[w.nds.length - 1];
    const k = classifyWay(w.tags, closed);
    if (!k) continue;
    const coords = wayCoords(w);
    if (coords.length < 2) continue;
    const oid = 'w' + w.id;
    tagStore.set(oid, w.tags);
    const t = w.tags;
    const p = { oid, c: k[1] };
    if (t.name) p.name = t.name;
    if (k[0] === 'line') {
      if (t.highway && t.name) for (const c of coords) streets.push([c[0], c[1], t.name]);
      p.st = t.tunnel === 'yes' || +t.layer < 0 ? -1 : t.bridge === 'yes' ? 1 : 0;
      features.push({ type: 'Feature', properties: p, geometry: { type: 'LineString', coordinates: coords } });
    } else {
      if (coords.length < 4) continue;
      features.push({ type: 'Feature', properties: p, geometry: { type: 'Polygon', coordinates: [wind(coords, true)] } });
      if (t.name && (k[1] === 'transit_area' || k[1] === 'airport')) {
        if (k[1] === 'transit_area') stations.push({ name: t.name, xy: centroid(coords) });
        features.push({ type: 'Feature', properties: { oid, c: 'station_label', name: t.name, kind: k[1] }, geometry: { type: 'Point', coordinates: centroid(coords) } });
      }
    }
    bump(k[1]);
  }

  // ---- tagged nodes
  for (const n of taggedNodes) {
    const t = n.tags;
    let c = null;
    const p = { oid: 'n' + n.id };
    if (t.place) c = 'place';
    else if (t.highway === 'bus_stop' || t.public_transport === 'platform' || t.railway === 'platform' || t.highway === 'platform') {
      c = 'stop';
      p.mode = t.highway === 'bus_stop' || t.highway === 'platform' || t.bus === 'yes' ? 'bus' : 'rail';
    }
    if (!c) continue;
    const xy = coord(n.id);
    if (!xy) continue;
    tagStore.set(p.oid, t);
    p.c = c;
    if (t.name) p.name = t.name;
    features.push({ type: 'Feature', properties: p, geometry: { type: 'Point', coordinates: xy } });
    bump(c);
  }

  // ---- relations
  const routeFeatures = [];
  const routes = [];
  const allStops = []; // per route, every stop (both directions)
  const ntags = new Map(taggedNodes.map((n) => [n.id, n.tags]));
  for (const r of rels) {
    const t = r.tags || {};
    const oid = 'r' + r.id;
    tagStore.set(oid, t);
    if (t.type === 'multipolygon') {
      const outers = assembleRings(r.members.filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => ways.get(m.ref)), wayCoords);
      const inners = assembleRings(r.members.filter((m) => m.type === 'way' && m.role === 'inner').map((m) => ways.get(m.ref)), wayCoords);
      if (!outers.length) continue;
      const polys = outers.map((o) => [wind(o, true)]);
      for (const inner of inners) {
        const host = polys.find((poly) => pointInRing(inner[0], poly[0]));
        if (host) host.push(wind(inner, false));
      }
      const pseudo = { ...t };
      delete pseudo.type;
      const k = classifyWay(pseudo, true);
      if (!k) continue;
      features.push({ type: 'Feature', properties: { oid, c: k[1], ...(t.name ? { name: t.name } : {}) }, geometry: { type: 'MultiPolygon', coordinates: polys } });
      bump(k[1]);
    } else if (t.type === 'route') {
      const seen = new Set();
      const lines = [];
      const gaps = [];
      const stops = [];
      const stopInfo = [];
      // The export omits many member ways (~40%). Members are in travel
      // order, so bridge each hole with a straight segment between the
      // nearest ends of the ways either side of it.
      let prev = null; // endpoints of the last way that exists
      let gap = false;
      for (const mem of r.members) {
        if (mem.type === 'way' && !/platform|stop/.test(mem.role)) {
          const w = ways.get(mem.ref);
          const cs = w ? wayCoords(w) : null;
          if (!cs || cs.length < 2) { gap = true; continue; }
          const ends = [cs[0], cs[cs.length - 1]];
          if (prev) {
            let best = null, bd = Infinity;
            for (const p of prev) for (const q of ends) { const d = metres(p, q); if (d < bd) { bd = d; best = [p, q]; } }
            // skip if the other direction already bridged (roughly) the same hole
            const dup = gaps.some(([a, b]) =>
              (metres(a, best[0]) < 40 && metres(b, best[1]) < 40) || (metres(a, best[1]) < 40 && metres(b, best[0]) < 40));
            if ((gap || bd > 30) && bd > 1 && !dup) gaps.push(best);
          }
          prev = ends;
          gap = false;
          if (seen.has(mem.ref)) continue;
          seen.add(mem.ref);
          lines.push(cs);
        } else if (mem.type === 'node') {
          const xy = coord(mem.ref);
          if (xy) { stops.push(xy); stopInfo.push({ xy, ...stopName(xy, ntags.get(mem.ref), stations, streets) }); }
        }
      }
      // lines whose stops are missing from the export (ferries, air lines, …) are dropped entirely
      if (!stopInfo.length) continue;
      const idx = routes.length;
      const color = ROUTE_COLORS[idx % ROUTE_COLORS.length];
      const { shape, seq } = fold(stopInfo);
      allStops.push(stopInfo);
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      for (const l of lines) for (const [x, y] of l) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
      for (const [x, y] of stops) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
      routes.push({
        rid: idx, oid, name: t.name || `Route ${r.id}`, ref: t.ref || '', route: t.route || 'other', color,
        bbox: [bx0, by0, bx1, by1], shape,
        list: mergeDupes(seq.map(({ i, dir }) => ({ n: stopInfo[i].n, a: stopInfo[i].a, st: stopInfo[i].st, xy: stopInfo[i].xy, dir, x: [] }))),
      });
      if (lines.length) routeFeatures.push({ type: 'Feature', properties: { rid: idx, oid, color, kind: 'line' }, geometry: { type: 'MultiLineString', coordinates: lines } });
      if (gaps.length) routeFeatures.push({ type: 'Feature', properties: { rid: idx, oid, color, kind: 'gap' }, geometry: { type: 'MultiLineString', coordinates: gaps } });
      if (stops.length) routeFeatures.push({ type: 'Feature', properties: { rid: idx, oid, color, kind: 'stop' }, geometry: { type: 'MultiPoint', coordinates: stops } });
    }
  }
  // interchanges: other lines stopping at the same station / within 150 m
  for (const r of routes) {
    for (const s of r.list) {
      for (const o of routes) {
        if (o.rid === r.rid) continue;
        if (allStops[o.rid].some((q) => metres(q.xy, s.xy) < 150 || (s.st && q.st && q.n === s.n))) s.x.push(o.rid);
      }
    }
  }
  const tBuild = performance.now();

  return {
    osm: JSON.stringify({ type: 'FeatureCollection', features }),
    routes: JSON.stringify({ type: 'FeatureCollection', features: routeFeatures }),
    meta: {
      counts,
      routes,
      bbox: [minX, minY, maxX, maxY],
      stats: { nodes: lons.length, ways: ways.size, relations: rels.length, features: features.length },
      timing: { parse: Math.round(tParse - t0), build: Math.round(tBuild - tParse) },
    },
  };
}

const metres = (a, b) => Math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * 110574);

// Platform nodes carry asset names ("Underground Subway Station") or addresses
// ("90 Fernbrook Street"); prefer the name of the nearest station area.
function stopName(xy, tags, stations, streets) {
  const asset = (tags && tags.name) || '';
  let best = null, bd = Infinity;
  for (const s of stations) {
    const d = metres(xy, s.xy);
    if (d < bd) { bd = d; best = s; }
  }
  if (best && bd <= (/^\d/.test(asset) ? 120 : 350)) return { n: best.name, a: asset, st: true };
  if (asset && !/\b(stop|shelter|platform|stand)s?\b/i.test(asset)) return { n: asset, a: '', st: false };
  // generic asset name: use the nearest named street instead
  let sn = null, sd = Infinity;
  for (const v of streets) {
    const d = metres(xy, v);
    if (d < sd) { sd = d; sn = v[2]; }
  }
  if (sn && sd <= 150) return { n: sn, a: asset, st: false };
  return { n: asset || 'Stop', a: '', st: false };
}

// Collapse consecutive stops at the same station (e.g. two platforms).
function mergeDupes(list) {
  const out = [];
  for (const s of list) {
    const p = out[out.length - 1];
    if (p && s.st && p.st && p.n === s.n) { if (p.dir !== s.dir) p.dir = 0; continue; }
    out.push(s);
  }
  return out;
}

// CS2 lists a route's stops as one cycle: out along the line and back again.
// Try every pair of terminals (t1, t2): align the outbound leg t1→t2 with the
// reversed return leg; stops within `tol` metres pair up, the rest are served
// in one direction only. If few stops go unpaired it's a line, else a loop.
// Returns seq: [{ i, dir }] where dir 0 = both ways, 1 = outbound only, -1 = return only.
function fold(stops, tol = 250) {
  const n = stops.length;
  const loop = { shape: 'loop', seq: stops.map((_, i) => ({ i, dir: 0 })) };
  if (n === 0) return { shape: 'line', seq: [] };
  if (n <= 2) return { shape: 'line', seq: stops.map((_, i) => ({ i, dir: 0 })) };
  const near = (a, b) => metres(stops[a].xy, stops[b].xy) <= tol;
  let best = null;
  for (let t1 = 0; t1 < n; t1++) {
    for (let d = 1; d < n; d++) {
      const t2 = (t1 + d) % n;
      const A = [], B = [];
      for (let k = 1; k < d; k++) A.push((t1 + k) % n);
      for (let k = 1; k < n - d; k++) B.push((t1 - k + n) % n);
      // edit-distance alignment, skip cost 1, match only if near
      const a = A.length, b = B.length;
      const D = Array.from({ length: a + 1 }, (_, i) => new Int16Array(b + 1).fill(0).map((_, j) => (i === 0 ? j : j === 0 ? i : 0)));
      for (let i = 1; i <= a; i++) for (let j = 1; j <= b; j++) {
        let v = Math.min(D[i - 1][j], D[i][j - 1]) + 1;
        if (near(A[i - 1], B[j - 1]) && D[i - 1][j - 1] < v) v = D[i - 1][j - 1];
        D[i][j] = v;
      }
      const skips = D[a][b];
      if (!best || skips < best.skips) best = { skips, t1, t2, A, B, D };
    }
  }
  if (best.skips > Math.max(2, Math.round(n * 0.2))) return loop;
  const { t1, t2, A, B, D } = best;
  const mid = [];
  let i = A.length, j = B.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && near(A[i - 1], B[j - 1]) && D[i][j] === D[i - 1][j - 1]) { mid.push({ i: A[i - 1], dir: 0 }); i--; j--; }
    else if (i > 0 && D[i][j] === D[i - 1][j] + 1) { mid.push({ i: A[i - 1], dir: 1 }); i--; }
    else { mid.push({ i: B[j - 1], dir: -1 }); j--; }
  }
  mid.reverse();
  return { shape: 'line', seq: [{ i: t1, dir: 0 }, ...mid, { i: t2, dir: 0 }] };
}

// Join way segments into closed rings.
function assembleRings(wayList, wayCoords) {
  const segs = wayList.filter(Boolean).map((w) => w.nds.slice());
  const rings = [];
  while (segs.length) {
    let cur = segs.pop();
    while (cur[0] !== cur[cur.length - 1]) {
      const end = cur[cur.length - 1];
      let found = -1, rev = false;
      for (let i = 0; i < segs.length; i++) {
        if (segs[i][0] === end) { found = i; break; }
        if (segs[i][segs[i].length - 1] === end) { found = i; rev = true; break; }
      }
      if (found < 0) break;
      let s = segs.splice(found, 1)[0];
      if (rev) s = s.reverse();
      cur = cur.concat(s.slice(1));
    }
    if (cur.length >= 4 && cur[0] === cur[cur.length - 1]) {
      const cs = wayCoords({ nds: cur });
      if (cs.length >= 4) rings.push(cs);
    }
  }
  return rings;
}

self.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'parse') {
    try {
      const text = new TextDecoder().decode(msg.buffer);
      const res = parse(text);
      self.postMessage({ type: 'parsed', ...res });
    } catch (err) {
      self.postMessage({ type: 'error', message: String(err && err.stack || err) });
    }
  } else if (msg.type === 'tags') {
    self.postMessage({ type: 'tags', oid: msg.oid, tags: tagStore.get(msg.oid) || null });
  }
};
