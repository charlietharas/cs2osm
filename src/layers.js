// Layer catalogue: sidebar toggles + the MapLibre style layers they control.
// Every style layer lists the toggle keys it depends on; it is visible only
// when all of them are on. Toggling flips `visibility`, which is instant.

export const AREAS = [
  { key: 'zone_res', label: 'Residential', color: '#9fd18b' },
  { key: 'zone_com', label: 'Commercial', color: '#6fb1e8' },
  { key: 'zone_ind', label: 'Industrial', color: '#e9cb5d' },
  { key: 'zone_office', label: 'Office', color: '#b48ce0' },
  { key: 'zone_extract', label: 'Farmland / extraction', color: '#cdb98a' },
  { key: 'zone_other', label: 'Other land use', color: '#d4cfc4' },
  { key: 'services', label: 'Services & amenities', color: '#ea8f8f' },
  { key: 'park', label: 'Parks', color: '#5fa95a' },
  { key: 'water', label: 'Water', color: '#8ec5ea' },
  { key: 'transit_area', label: 'Transit stations', color: '#c7bde6' },
  { key: 'rail_area', label: 'Rail yards & depots', color: '#cbc5bd' },
  { key: 'utility', label: 'Substations', color: '#e0a36a' },
  { key: 'airport', label: 'Airport', color: '#d9d6e4' },
];

// base width at z14 (px)
export const ROADS = [
  { key: 'road_path', label: 'Paths & footways', color: '#a89f92', w: 0.5, dash: [2, 1.5], casing: false },
  { key: 'road_service', label: 'Service', color: '#ffffff', w: 0.8 },
  { key: 'road_local', label: 'Local streets', color: '#ffffff', w: 1.2 },
  { key: 'road_secondary', label: 'Secondary', color: '#fde69f', w: 1.9 },
  { key: 'road_primary', label: 'Primary', color: '#f8c66e', w: 2.2 },
  { key: 'road_trunk', label: 'Trunk', color: '#f39b5f', w: 2.6 },
  { key: 'road_motorway', label: 'Motorway', color: '#e2675a', w: 3 },
];

export const RAILS = [
  { key: 'rail_tram', label: 'Tram', color: '#b4579c', w: 1 },
  { key: 'rail_subway', label: 'Subway / metro', color: '#3b6fd8', w: 1.6 },
  { key: 'rail_train', label: 'Train', color: '#6d665f', w: 1.8 },
];

export const OTHER_LINES = [
  { key: 'power_line', label: 'Power lines', color: '#e08a2c' },
  { key: 'ferry', label: 'Ferry lanes', color: '#2b78c2' },
];

export const GROUPS = [
  { id: 'areas', title: 'Zoning & areas', items: AREAS.map((a) => ({ ...a, swatch: 'fill' })) },
  { id: 'roads', title: 'Roads', items: [...ROADS].reverse().map((r) => ({ ...r, swatch: 'line' })) },
  { id: 'rail', title: 'Rail', items: [...RAILS].reverse().map((r) => ({ ...r, swatch: 'line' })) },
  {
    id: 'misc', title: 'Infrastructure', items: [
      ...OTHER_LINES.map((r) => ({ ...r, swatch: 'line' })),
      { key: 'stop', label: 'Stops & platforms', color: '#33302c', swatch: 'dot' },
    ],
  },
  {
    id: 'display', title: 'Display', items: [
      { key: 'transit_view', label: 'Transit view' },
      { key: 'tunnels', label: 'Tunnels / underground', color: '#7a7570', swatch: 'dash' },
      { key: 'bridges', label: 'Bridges & elevated', color: '#4d4843', swatch: 'line' },
      { key: 'outlines', label: 'Lot outlines', color: '#8b857c', swatch: 'outline' },
      { key: 'lbl_streets', label: 'Street names' },
      { key: 'lbl_districts', label: 'District names' },
      { key: 'lbl_stations', label: 'Station names' },
    ],
  },
];

export const DEFAULT_OFF = new Set(['tunnels', 'power_line', 'transit_view']);

const W = (w) => ['interpolate', ['exponential', 2], ['zoom'], 10, w * 0.2, 14, w, 18, w * 9, 21, w * 60];

export const FONT_REG = ['Noto Sans Regular'];
export const FONT_MED = ['Noto Sans Medium'];

export function buildLayers() {
  const L = [];
  L.push({ id: 'bg', type: 'background', paint: { 'background-color': '#ede9e1' } });

  // areas (big zones first, small/important on top)
  for (const a of AREAS) {
    L.push({
      id: `fill-${a.key}`, type: 'fill', source: 'osm', keys: [a.key],
      filter: ['==', ['get', 'c'], a.key],
      paint: { 'fill-color': a.color, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0.75, 16, 0.92], 'fill-antialias': false },
    });
  }
  L.push({
    id: 'lot-outlines', type: 'line', source: 'osm', keys: ['outlines'], minzoom: 14.5,
    filter: ['in', ['get', 'c'], ['literal', AREAS.map((a) => a.key)]],
    paint: { 'line-color': '#000', 'line-opacity': 0.18, 'line-width': ['interpolate', ['linear'], ['zoom'], 14.5, 0.3, 18, 1] },
  });

  const lineSets = [
    ...OTHER_LINES.map((o) => ({ ...o, kind: 'other' })),
  ];

  // structure layers: tunnels below, ground, bridges on top
  for (const [st, structKey] of [[-1, 'tunnels'], [0, null], [1, 'bridges']]) {
    const sf = st === 1 ? ['==', ['get', 'st'], 1] : ['==', ['get', 'st'], st];
    const sKeys = structKey ? [structKey] : [];
    const sid = st === -1 ? 't' : st === 1 ? 'b' : 'g';

    if (st === -1) {
      for (const r of [...ROADS, ...RAILS]) {
        L.push({
          id: `${sid}-${r.key}`, type: 'line', source: 'osm', keys: [r.key, ...sKeys],
          filter: ['all', ['==', ['get', 'c'], r.key], sf],
          layout: { 'line-cap': 'butt' },
          paint: { 'line-color': r.key.startsWith('road') ? '#8c8478' : r.color, 'line-opacity': 0.55, 'line-width': W(r.w * 0.8), 'line-dasharray': [1.5, 1] },
        });
      }
      continue;
    }

    // road casings
    for (const r of ROADS) {
      if (r.casing === false) continue;
      L.push({
        id: `${sid}-case-${r.key}`, type: 'line', source: 'osm', keys: [r.key, ...sKeys],
        filter: ['all', ['==', ['get', 'c'], r.key], sf],
        layout: { 'line-cap': st === 1 ? 'butt' : 'round', 'line-join': 'round' },
        paint: {
          'line-color': st === 1 ? '#57514b' : '#b3aca1',
          'line-width': ['interpolate', ['exponential', 2], ['zoom'], 10, r.w * 0.2 + 0.4, 14, r.w + 1.2, 18, r.w * 9 + 3, 21, r.w * 60 + 6],
        },
      });
    }
    for (const r of ROADS) {
      L.push({
        id: `${sid}-${r.key}`, type: 'line', source: 'osm', keys: [r.key, ...sKeys],
        filter: ['all', ['==', ['get', 'c'], r.key], sf],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': r.color, 'line-width': W(r.w), ...(r.dash ? { 'line-dasharray': r.dash } : {}) },
      });
    }
    for (const r of RAILS) {
      L.push({
        id: `${sid}-${r.key}`, type: 'line', source: 'osm', keys: [r.key, ...sKeys],
        filter: ['all', ['==', ['get', 'c'], r.key], sf],
        paint: { 'line-color': r.color, 'line-width': W(r.w) },
      });
      if (r.key === 'rail_train') {
        L.push({
          id: `${sid}-${r.key}-ties`, type: 'line', source: 'osm', keys: [r.key, ...sKeys], minzoom: 13,
          filter: ['all', ['==', ['get', 'c'], r.key], sf],
          paint: { 'line-color': '#fff', 'line-width': W(r.w * 0.45), 'line-dasharray': [3, 3] },
        });
      }
    }
  }

  for (const o of lineSets) {
    L.push({
      id: `line-${o.key}`, type: 'line', source: 'osm', keys: [o.key],
      filter: ['==', ['get', 'c'], o.key],
      paint: {
        'line-color': o.color, 'line-opacity': 0.8,
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 18, 2],
        'line-dasharray': o.key === 'ferry' ? [3, 2] : [6, 2],
      },
    });
  }

  // transit routes
  L.push({
    id: 'routes-line', type: 'line', source: 'routes', keys: ['routes'],
    filter: ['==', ['get', 'kind'], 'line'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-opacity': 0.85, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 2, 16, 4, 19, 7] },
  });
  // straight connectors across segments missing from the export
  L.push({
    id: 'routes-gap', type: 'line', source: 'routes', keys: ['routes'],
    filter: ['==', ['get', 'kind'], 'gap'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-opacity': 0.85, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 2, 16, 4, 19, 7], 'line-dasharray': [1, 0.8] },
  });
  L.push({
    id: 'routes-stops', type: 'circle', source: 'routes', keys: ['routes'], minzoom: 12,
    filter: ['==', ['get', 'kind'], 'stop'],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 2.5, 17, 5],
      'circle-color': '#fff', 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': 2,
    },
  });

  L.push({
    id: 'stops', type: 'circle', source: 'osm', keys: ['stop'], minzoom: 14,
    filter: ['==', ['get', 'c'], 'stop'],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 1.8, 18, 4.5],
      'circle-color': ['match', ['get', 'mode'], 'bus', '#1f7a8c', '#33302c'],
      'circle-stroke-color': '#fff', 'circle-stroke-width': 1,
    },
  });

  // selection highlight (filter updated on click)
  L.push({
    id: 'sel-fill', type: 'fill', source: 'osm', keys: [],
    filter: ['==', ['get', 'oid'], ''],
    paint: { 'fill-color': '#ff2d55', 'fill-opacity': 0.25 },
  });
  L.push({
    id: 'sel-line', type: 'line', source: 'osm', keys: [],
    filter: ['==', ['get', 'oid'], ''],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ff2d55', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 2.5, 18, 6] },
  });
  // sidebar hover preview (ignores visibility toggles)
  const hoverWidth = ['interpolate', ['linear'], ['zoom'], 11, 4, 16, 7, 19, 10];
  L.push({
    id: 'hover-route', type: 'line', source: 'routes', keys: [],
    filter: ['==', ['get', 'rid'], -1],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': hoverWidth, 'line-opacity': 0.5 },
  });
  L.push({
    id: 'hover-route-gap', type: 'line', source: 'routes', keys: [],
    filter: ['==', ['get', 'rid'], -1],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': hoverWidth, 'line-opacity': 0.5, 'line-dasharray': [1, 0.8] },
  });
  L.push({
    id: 'hover-route-stops', type: 'circle', source: 'routes', keys: [],
    filter: ['==', ['get', 'rid'], -1],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 3, 17, 5.5],
      'circle-color': '#fff', 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': 2,
      'circle-opacity': 0.7, 'circle-stroke-opacity': 0.7,
    },
  });
  L.push({
    id: 'sel-route', type: 'line', source: 'routes', keys: [],
    filter: ['==', ['get', 'rid'], -1],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 5, 16, 8, 19, 12], 'line-opacity': 1 },
  });
  L.push({
    id: 'sel-route-gap', type: 'line', source: 'routes', keys: [],
    filter: ['==', ['get', 'rid'], -1],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 5, 16, 8, 19, 12], 'line-opacity': 1, 'line-dasharray': [1, 0.8] },
  });

  // selected line: its stations, labelled, plus the hovered stop
  L.push({
    id: 'sel-stops', type: 'circle', source: 'sel-stops', keys: [],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, ['+', 3.5, ['*', 1.5, ['get', 'term']]], 17, ['+', 7, ['*', 2, ['get', 'term']]]],
      'circle-color': '#fff', 'circle-stroke-color': ['case', ['==', ['get', 'term'], 1], '#1d1b19', ['get', 'color']],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, 2, 17, 3.5],
    },
  });
  L.push({
    id: 'hl-stop', type: 'circle', source: 'hl', keys: [],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 10, 17, 16],
      'circle-color': ['get', 'color'], 'circle-opacity': 0.25,
      'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': 2.5,
    },
  });

  // labels
  const halo = { 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.4 };
  L.push({
    id: 'lbl-streets', type: 'symbol', source: 'osm', keys: ['lbl_streets'], minzoom: 14,
    filter: ['all', ['has', 'name'], ['>=', ['get', 'st'], 0], ['in', ['get', 'c'], ['literal', ROADS.map((r) => r.key).filter((k) => k !== 'road_path')]]],
    layout: {
      'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': FONT_REG,
      'text-size': ['interpolate', ['linear'], ['zoom'], 14, 10, 18, 13], 'symbol-spacing': 300, 'text-max-angle': 30,
    },
    paint: { 'text-color': '#3d3832', ...halo },
  });
  L.push({
    id: 'lbl-stations', type: 'symbol', source: 'osm', keys: ['lbl_stations'], minzoom: 12.5,
    filter: ['==', ['get', 'c'], 'station_label'],
    layout: { 'text-field': ['get', 'name'], 'text-font': FONT_MED, 'text-size': ['interpolate', ['linear'], ['zoom'], 12.5, 10, 17, 13] },
    paint: { 'text-color': '#4b3a86', ...halo },
  });
  L.push({
    id: 'lbl-districts', type: 'symbol', source: 'osm', keys: ['lbl_districts'],
    filter: ['==', ['get', 'c'], 'place'],
    layout: {
      'text-field': ['get', 'name'], 'text-font': FONT_MED, 'text-transform': 'uppercase', 'text-letter-spacing': 0.12,
      'text-size': ['interpolate', ['linear'], ['zoom'], 11, 11, 15, 16], 'text-max-width': 8,
    },
    paint: { 'text-color': '#2b2723', 'text-opacity': ['interpolate', ['linear'], ['zoom'], 16, 1, 17.5, 0.35], ...halo, 'text-halo-width': 2 },
  });

  L.push({
    id: 'lbl-sel-stops', type: 'symbol', source: 'sel-stops', keys: [],
    layout: {
      'text-field': ['get', 'name'], 'text-font': FONT_MED, 'text-size': ['interpolate', ['linear'], ['zoom'], 11, 11, 17, 14],
      'text-anchor': 'left', 'text-offset': [0.9, 0], 'text-justify': 'left',
      'text-variable-anchor-offset': ['literal', ['left', [0.9, 0], 'right', [-0.9, 0], 'top', [0, 0.9], 'bottom', [0, -0.9]]],
    },
    paint: { 'text-color': '#1d1b19', 'text-halo-color': '#fff', 'text-halo-width': 2 },
  });

  return L;
}
