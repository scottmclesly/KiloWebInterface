/* Moving map underlay powered by MapboxGL JS (primary) with Leaflet failover */

import { createAISLayer, restoreAISLayer } from './ais-layer.js';

// ============================================================================
// CONFIGURATION
// ============================================================================

const MAP_CONFIG = Object.freeze({
  defaultZoom: 16,
  fallbackCenter: [0, 0], // [lng, lat]
  boatIcon: Object.freeze({
    scale: 1,
    size: [64, 64]
  }),
  breadcrumb: Object.freeze({
    maxPoints: 500,
    strokeColor: 'rgba(255, 189, 10, 0.7)',
    strokeWidth: 2
  }),
  speedVector: Object.freeze({
    defaultTimeMin: 10,
    defaultColor: '#00FF88',
    strokeWidth: 3,
    minSpeedMs: 0.25,
    arrowAngleDeg: 25,
    arrowLengthRatio: 0.12
  })
});

// Mapbox-hosted style URLs (require Mapbox access token)
const MAPBOX_STYLES = Object.freeze({
  lightTerrain: 'mapbox://styles/mapbox/outdoors-v12',
  darkTerrain: 'mapbox://styles/mapbox/dark-v11',
  satellite: 'mapbox://styles/mapbox/satellite-streets-v12'
});

// Vector Charts configuration (requires API token from vectorcharts.com)
const VECTOR_CHARTS_CONFIG = Object.freeze({
  name: 'Vector Charts (Nautical)',
  styleUrl: 'https://api.vectorcharts.com/api/v1/styles/base.json',
  attribution: 'Vector Charts',
  storageKey: 'kiloVectorChartsToken',
  defaultTheme: 'night'
});

// Mapping of UI toggle keys → arrays of layer ID substrings in the VC style
// These prefixes match common S-57/IHO feature abbreviations used by Vector Charts
const VC_LAYER_GROUPS = Object.freeze({
  depthAreas:  ['depare', 'depcnt', 'depth_area', 'depth_contour', 'drgare', 'soundg'],
  buoyage:     ['boyage', 'buoy', 'beacon', 'bcn', 'litves', 'daymar'],
  lights:      ['light', 'signal', 'rtpbcn', 'radrfl', 'fogsig', 'lndmrk'],
  restricted:  ['resare', 'achbrt', 'restrict', 'mipare', 'ctnare', 'exezne', 'prcare'],
  landAreas:   ['lndare', 'coalne', 'slcons', 'land', 'coast', 'lakare', 'rivbnk', 'buisgl'],
  fairways:    ['fairwy', 'tsslpt', 'tss', 'dwrtcl', 'feryrt', 'rcrtcl', 'navlne'],
  anchorage:   ['achare', 'anchor', 'berths'],
  cables:      ['cblsub', 'cblare', 'cblohd', 'pipsol', 'pipare', 'pipohd'],
  wrecks:      ['wrecks', 'obstrn', 'uwtroc', 'hulkes', 'fshfac'],
  portInfra:   ['ponton', 'hulkes', 'morfac', 'pilbop', 'cranes', 'gatcon', 'drydoc', 'gridiron', 'slipwy'],
  tidal:       ['ts_', 'tidal', 'curent', 'wattur', 'tidway']
});

// Overlay raster tile sources
const OVERLAY_SOURCES = Object.freeze({
  enc: {
    name: 'ENC Nautical Charts',
    tiles: ['https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png'],
    attribution: 'OpenSeaMap contributors',
    defaultVisible: false
  },
  gebcoContours: {
    name: 'GEBCO Bathymetry',
    tiles: ['https://tiles.arcgis.com/tiles/C8EMgrsFcRFL6LrL/arcgis/rest/services/GEBCO_contours/MapServer/tile/{z}/{y}/{x}'],
    attribution: 'GEBCO, NOAA NCEI',
    maxZoom: 10,
    defaultVisible: false
  }
});

// Vector depth contour configuration (uses local proxy to bypass CORS)
const VECTOR_DEPTH_CONFIG = Object.freeze({
  proxyUrl: '/api/depth-contours',
  depthField: 'VALDCO',
  attribution: 'NOAA Office of Coast Survey',
  defaultVisible: false
});

// ============================================================================
// STATE
// ============================================================================

let activeEngine = null;         // 'mapbox' | 'leaflet'
let mapInstance = null;          // mapboxgl.Map or L.map
let boatMarker = null;           // mapboxgl.Marker or L.marker
let boatMarkerEl = null;         // HTMLElement for Mapbox marker
let breadcrumbPolyline = null;   // Leaflet polyline (fallback only)
let pendingState = null;
let lastHeadingDeg = null;
let lastKnownLngLat = null;
let viewMode = 'north-up';      // 'north-up' or 'head-up'
let followMode = true;           // Follow boat vs free pan
let breadcrumbPositions = [];
let currentBaseLayer = 'vectorChartsNight';
let loggedWarning = false;
let boatDraftMeters = 1.5;
let enable3D = false;
let pitch3D = 60;
let vcLayerVisibility = {};
let overlayVisibility = {};      // Track overlay visible states
let trailColor = 'rgba(255, 189, 10, 0.7)';  // Mutable trail color (MAP_CONFIG is frozen)
let trailDotted = false;                       // Mutable dotted state
let draftDangerColor = '#B41E1E';              // Draft warning shading color (hex)
let depthContoursVisible = false;
let vcStyleCache = {};           // Cache fetched VC style JSONs

// Speed vector state
let speedVectorVisible = true;
let speedVectorTimeMin = 10;
let speedVectorColor = '#00FF88';
let lastSpeedMs = 0;
let speedVectorLinePolyline = null;  // Leaflet fallback

// Boat icon configuration
const BOAT_ICON_URLS = Object.freeze({
  generic: '/static/images/boat.svg',
  kilo: '/static/images/kiloold-icon.svg',
  iron: '/static/images/iron-icon.svg',
  arrow: '/static/images/navigation-arrow-svgrepo-com.svg'
});
let currentBoatIconKey = 'iron';
let currentBoatIconUrl = BOAT_ICON_URLS.iron;

// ============================================================================
// TOKEN MANAGEMENT
// ============================================================================

function getMapboxToken() {
  try {
    return localStorage.getItem('kiloMapboxToken') || null;
  } catch { return null; }
}

function setMapboxToken(token) {
  try {
    if (token) {
      localStorage.setItem('kiloMapboxToken', token);
    } else {
      localStorage.removeItem('kiloMapboxToken');
    }
    return true;
  } catch (err) {
    console.warn('[Map] Failed to store Mapbox token:', err);
    return false;
  }
}

function hasMapboxToken() {
  return Boolean(getMapboxToken());
}

function getVectorChartsToken() {
  try {
    return localStorage.getItem(VECTOR_CHARTS_CONFIG.storageKey) || null;
  } catch { return null; }
}

function setVectorChartsToken(token) {
  try {
    if (token) {
      localStorage.setItem(VECTOR_CHARTS_CONFIG.storageKey, token);
    } else {
      localStorage.removeItem(VECTOR_CHARTS_CONFIG.storageKey);
    }
    return true;
  } catch (err) {
    console.warn('[Map] Failed to store Vector Charts token:', err);
    return false;
  }
}

function hasVectorChartsToken() {
  return Boolean(getVectorChartsToken());
}

// ============================================================================
// PERSISTENCE HELPERS
// ============================================================================

function loadPersistedSettings() {
  try {
    const draft = localStorage.getItem('kiloBoatDraft');
    if (draft !== null) boatDraftMeters = parseFloat(draft) || 1.5;

    const mode3d = localStorage.getItem('kilo3DMode');
    if (mode3d) {
      const parsed = JSON.parse(mode3d);
      enable3D = parsed.enabled ?? false;
      pitch3D = parsed.pitch ?? 60;
    }

    const vcVis = localStorage.getItem('kiloVCLayerVisibility');
    if (vcVis) vcLayerVisibility = JSON.parse(vcVis);

    const savedBase = localStorage.getItem('kiloBaseLayer');
    if (savedBase) currentBaseLayer = savedBase;

    const savedFollow = localStorage.getItem('kiloFollowMode');
    if (savedFollow !== null) followMode = savedFollow !== 'false';

    const savedView = localStorage.getItem('kiloViewMode');
    if (savedView === 'north-up' || savedView === 'head-up') viewMode = savedView;

    const savedOverlays = localStorage.getItem('kiloOverlayVisibility');
    if (savedOverlays) overlayVisibility = JSON.parse(savedOverlays);

    const savedDepth = localStorage.getItem('kiloDepthContoursVisible');
    if (savedDepth !== null) depthContoursVisible = savedDepth === 'true';

    const savedDangerColor = localStorage.getItem('kiloDraftDangerColor');
    if (savedDangerColor) draftDangerColor = savedDangerColor;

    const svVisible = localStorage.getItem('kiloSpeedVectorVisible');
    if (svVisible !== null) speedVectorVisible = svVisible !== 'false';

    const svTime = localStorage.getItem('kiloSpeedVectorTime');
    if (svTime !== null) speedVectorTimeMin = parseFloat(svTime) || 10;

    const svColor = localStorage.getItem('kiloSpeedVectorColor');
    if (svColor) speedVectorColor = svColor;
  } catch {}
}

function loadBoatIconPreference() {
  try {
    const saved = localStorage.getItem('kiloBoatIcon');
    if (saved && BOAT_ICON_URLS[saved]) {
      currentBoatIconKey = saved;
      currentBoatIconUrl = BOAT_ICON_URLS[saved];
    }
  } catch {}
}

// ============================================================================
// VECTOR CHARTS STYLE MANAGEMENT
// ============================================================================

function isVectorChartsBase(key) {
  const k = key || currentBaseLayer;
  return k === 'vectorChartsDay' || k === 'vectorChartsNight';
}

/**
 * Fetch and cache Vector Charts style JSON with token + theme
 */
async function fetchVCStyle(theme) {
  const token = getVectorChartsToken();
  if (!token) {
    console.warn('[Map] No Vector Charts token configured');
    return null;
  }

  const cacheKey = `${theme}:${token}`;
  if (vcStyleCache[cacheKey]) return JSON.parse(JSON.stringify(vcStyleCache[cacheKey]));

  try {
    const url = `${VECTOR_CHARTS_CONFIG.styleUrl}?token=${token}&theme=${theme}`;
    console.log('[Map] Fetching Vector Charts style, theme:', theme);
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${resp.statusText}`);
    const styleJson = await resp.json();

    // Transform URLs to include token
    const addToken = (u) => {
      if (u && u.includes('vectorcharts.com') && !u.includes('token=')) {
        return u + (u.includes('?') ? '&' : '?') + 'token=' + token;
      }
      return u;
    };

    if (styleJson.sprite) styleJson.sprite = addToken(styleJson.sprite);
    if (styleJson.glyphs) styleJson.glyphs = addToken(styleJson.glyphs);
    if (styleJson.sources) {
      for (const srcId in styleJson.sources) {
        const src = styleJson.sources[srcId];
        if (src.tiles) src.tiles = src.tiles.map(addToken);
        if (src.url) src.url = addToken(src.url);
      }
    }

    vcStyleCache[cacheKey] = styleJson;
    return JSON.parse(JSON.stringify(styleJson));
  } catch (err) {
    console.error('[Map] Failed to fetch Vector Charts style:', err);
    return null;
  }
}

/**
 * Get the Mapbox style for a given base layer key
 */
async function getStyleForBaseLayer(key) {
  if (key === 'vectorChartsDay') return await fetchVCStyle('day');
  if (key === 'vectorChartsNight') return await fetchVCStyle('night');
  return MAPBOX_STYLES[key] || MAPBOX_STYLES.darkTerrain;
}

// ============================================================================
// MAPBOX ENGINE
// ============================================================================

function tryInitMapbox(container) {
  if (typeof mapboxgl === 'undefined') {
    console.warn('[Map] MapboxGL JS not loaded');
    return false;
  }

  const token = getMapboxToken();
  if (!token) {
    console.warn('[Map] No Mapbox access token configured');
    return false;
  }

  if (!mapboxgl.supported()) {
    console.warn('[Map] WebGL not supported, falling back to Leaflet');
    return false;
  }

  mapboxgl.accessToken = token;

  try {
    // Determine initial style
    const initStyle = isVectorChartsBase() ? MAPBOX_STYLES.darkTerrain : (MAPBOX_STYLES[currentBaseLayer] || MAPBOX_STYLES.darkTerrain);

    mapInstance = new mapboxgl.Map({
      container: container,
      style: initStyle,
      center: MAP_CONFIG.fallbackCenter,
      zoom: MAP_CONFIG.defaultZoom,
      attributionControl: false,
      interactive: true,
      fadeDuration: 0
    });

    // Start in follow mode — disable interactions so handlers exist but are inactive
    mapInstance.dragPan.disable();
    mapInstance.scrollZoom.disable();
    mapInstance.touchZoomRotate.disable();
    mapInstance.doubleClickZoom.disable();
    mapInstance.dragRotate.disable();
    mapInstance.keyboard.disable();

    mapInstance.on('load', async () => {
      console.log('[Map] MapboxGL map loaded');
      addCustomLayers();

      // If initial base is VC, switch to it now that the map is ready
      if (isVectorChartsBase()) {
        await switchBaseLayer(currentBaseLayer);
      }

      // Apply pending state
      if (pendingState) {
        mbApplyState(pendingState);
        pendingState = null;
      }
    });

    activeEngine = 'mapbox';
    console.log('[Map] MapboxGL initialized');
    return true;
  } catch (err) {
    console.error('[Map] MapboxGL initialization failed:', err);
    mapInstance = null;
    return false;
  }
}

// ============================================================================
// CUSTOM LAYERS (re-added after every style change)
// ============================================================================

function addCustomLayers() {
  if (!mapInstance || activeEngine !== 'mapbox') return;

  addBoatMarker();
  addBreadcrumbLayer();
  addSpeedVectorLayer();
  addOverlayRasterSources();
  addDepthContoursLayer();
  createAISLayer(mapInstance);

  // Apply persisted states
  applyVCLayerVisibility();
  applyBoatDraftShading();
  if (enable3D) apply3DTerrain(true);
}

/**
 * Called on style.load after base layer switch to restore all custom layers
 */
function restoreCustomLayers() {
  if (!mapInstance || activeEngine !== 'mapbox') return;

  // Re-add breadcrumb source+layer
  addBreadcrumbLayer();
  // Restore breadcrumb data
  if (breadcrumbPositions.length > 0) {
    const src = mapInstance.getSource('breadcrumb');
    if (src) {
      src.setData({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: breadcrumbPositions }
      });
    }
  }

  // Re-add speed vector layer and restore from cached state
  addSpeedVectorLayer();
  if (lastKnownLngLat && Number.isFinite(lastHeadingDeg)) {
    updateSpeedVector(lastKnownLngLat, lastHeadingDeg);
  }

  addOverlayRasterSources();
  addDepthContoursLayer();
  restoreAISLayer(mapInstance);

  applyVCLayerVisibility();
  applyBoatDraftShading();
  if (enable3D) apply3DTerrain(true);
}

// ============================================================================
// BOAT MARKER
// ============================================================================

function addBoatMarker() {
  if (!mapInstance || activeEngine !== 'mapbox') return;

  // Remove existing marker if any
  if (boatMarker) {
    boatMarker.remove();
    boatMarker = null;
  }

  boatMarkerEl = document.createElement('img');
  boatMarkerEl.src = currentBoatIconUrl;
  boatMarkerEl.style.width = MAP_CONFIG.boatIcon.size[0] + 'px';
  boatMarkerEl.style.height = MAP_CONFIG.boatIcon.size[1] + 'px';
  boatMarkerEl.style.transformOrigin = 'center';
  boatMarkerEl.className = 'kilo-boat-marker';

  boatMarker = new mapboxgl.Marker({
    element: boatMarkerEl,
    pitchAlignment: 'map',
    rotationAlignment: 'map'
  })
  .setLngLat(lastKnownLngLat || MAP_CONFIG.fallbackCenter)
  .addTo(mapInstance);

  // Apply current heading
  updateBoatHeading(lastHeadingDeg);
}

function updateBoatHeading(headingDeg) {
  if (!boatMarker || !Number.isFinite(headingDeg)) return;
  // With rotationAlignment:'map', rotation is relative to the map surface.
  // Always set to heading — in head-up mode the map bearing compensates,
  // keeping the marker visually pointing up on screen.
  boatMarker.setRotation(headingDeg);
}

// ============================================================================
// BREADCRUMB TRAIL
// ============================================================================

function addBreadcrumbLayer() {
  if (!mapInstance || activeEngine !== 'mapbox') return;
  if (mapInstance.getSource('breadcrumb')) return; // Already exists

  mapInstance.addSource('breadcrumb', {
    type: 'geojson',
    data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] } }
  });

  mapInstance.addLayer({
    id: 'breadcrumb-trail',
    type: 'line',
    source: 'breadcrumb',
    paint: {
      'line-color': trailColor,
      'line-width': MAP_CONFIG.breadcrumb.strokeWidth,
      'line-dasharray': trailDotted ? [8, 12] : [1, 0],
      'line-opacity': 0.7
    }
  });
}

function updateBreadcrumb(coords) {
  breadcrumbPositions.push(coords);
  if (breadcrumbPositions.length > MAP_CONFIG.breadcrumb.maxPoints) {
    breadcrumbPositions.shift();
  }

  if (activeEngine === 'mapbox' && mapInstance) {
    const src = mapInstance.getSource('breadcrumb');
    if (src) {
      src.setData({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: breadcrumbPositions }
      });
    }
  } else if (activeEngine === 'leaflet' && breadcrumbPolyline) {
    breadcrumbPolyline.setLatLngs(breadcrumbPositions.map(c => [c[1], c[0]]));
  }
}

function clearBreadcrumb() {
  breadcrumbPositions = [];
  if (activeEngine === 'mapbox' && mapInstance) {
    const src = mapInstance.getSource('breadcrumb');
    if (src) {
      src.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: [] } });
    }
  } else if (activeEngine === 'leaflet' && breadcrumbPolyline) {
    breadcrumbPolyline.setLatLngs([]);
  }
}

// ============================================================================
// SPEED VECTOR
// ============================================================================

/**
 * Compute the endpoint of the speed vector.
 * @param {number} lat - Current latitude (degrees)
 * @param {number} lng - Current longitude (degrees)
 * @param {number} headingDeg - Heading in degrees (0=North, clockwise)
 * @param {number} speedMs - Speed in m/s
 * @param {number} timeMin - Look-ahead time in minutes
 * @param {Object} [envOffset] - Future: {speedMs, bearingDeg} for wind/current
 * @returns {[number, number]} [endLng, endLat]
 */
function computeSpeedVectorEndpoint(lat, lng, headingDeg, speedMs, timeMin, envOffset = null) {
  const timeSec = timeMin * 60;
  let distance = speedMs * timeSec;
  let effectiveHeadingDeg = headingDeg;

  // Extensibility: vector addition for wind/current offset
  if (envOffset && Number.isFinite(envOffset.speedMs)) {
    const headRad = headingDeg * Math.PI / 180;
    const envRad = (envOffset.bearingDeg || 0) * Math.PI / 180;
    const totalVx = speedMs * Math.sin(headRad) + envOffset.speedMs * Math.sin(envRad);
    const totalVy = speedMs * Math.cos(headRad) + envOffset.speedMs * Math.cos(envRad);
    const effectiveSpeed = Math.sqrt(totalVx * totalVx + totalVy * totalVy);
    effectiveHeadingDeg = Math.atan2(totalVx, totalVy) * 180 / Math.PI;
    if (effectiveHeadingDeg < 0) effectiveHeadingDeg += 360;
    distance = effectiveSpeed * timeSec;
  }

  const headRad = effectiveHeadingDeg * Math.PI / 180;
  const latRad = lat * Math.PI / 180;
  const endLat = lat + (distance * Math.cos(headRad)) / 111320;
  const endLng = lng + (distance * Math.sin(headRad)) / (111320 * Math.cos(latRad));
  return [endLng, endLat];
}

function addSpeedVectorLayer() {
  if (!mapInstance || activeEngine !== 'mapbox') return;
  if (mapInstance.getSource('speed-vector')) return;

  mapInstance.addSource('speed-vector', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] }
  });

  mapInstance.addLayer({
    id: 'speed-vector-line',
    type: 'line',
    source: 'speed-vector',
    layout: {
      visibility: speedVectorVisible ? 'visible' : 'none',
      'line-cap': 'round',
      'line-join': 'round'
    },
    paint: {
      'line-color': speedVectorColor,
      'line-width': MAP_CONFIG.speedVector.strokeWidth,
      'line-opacity': 0.85
    }
  });
}

function updateSpeedVector(coords, headingDeg) {
  if (!mapInstance || activeEngine !== 'mapbox') return;
  const src = mapInstance.getSource('speed-vector');
  if (!src) return;

  if (!speedVectorVisible || !Number.isFinite(headingDeg) ||
      lastSpeedMs < MAP_CONFIG.speedVector.minSpeedMs) {
    src.setData({ type: 'FeatureCollection', features: [] });
    return;
  }

  const [lng, lat] = coords;
  const [endLng, endLat] = computeSpeedVectorEndpoint(
    lat, lng, headingDeg, lastSpeedMs, speedVectorTimeMin
  );

  const features = [
    {
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[lng, lat], [endLng, endLat]] }
    }
  ];

  // Chevron arrowhead at endpoint
  const distance = lastSpeedMs * speedVectorTimeMin * 60;
  const arrowLength = distance * MAP_CONFIG.speedVector.arrowLengthRatio;
  if (arrowLength > 10) {
    const backAngle = (headingDeg + 180) % 360;
    const angleDeg = MAP_CONFIG.speedVector.arrowAngleDeg;
    const latRad = endLat * Math.PI / 180;

    const arm1Rad = (backAngle - angleDeg) * Math.PI / 180;
    const arm2Rad = (backAngle + angleDeg) * Math.PI / 180;

    const arm1Lat = endLat + (arrowLength * Math.cos(arm1Rad)) / 111320;
    const arm1Lng = endLng + (arrowLength * Math.sin(arm1Rad)) / (111320 * Math.cos(latRad));
    const arm2Lat = endLat + (arrowLength * Math.cos(arm2Rad)) / 111320;
    const arm2Lng = endLng + (arrowLength * Math.sin(arm2Rad)) / (111320 * Math.cos(latRad));

    features.push({
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [[arm1Lng, arm1Lat], [endLng, endLat], [arm2Lng, arm2Lat]]
      }
    });
  }

  src.setData({ type: 'FeatureCollection', features });
}

function updateSpeedVectorLeaflet(lat, lng, headingDeg) {
  if (!mapInstance || activeEngine !== 'leaflet') return;

  if (speedVectorLinePolyline) {
    speedVectorLinePolyline.remove();
    speedVectorLinePolyline = null;
  }

  if (!speedVectorVisible || !Number.isFinite(headingDeg) ||
      lastSpeedMs < MAP_CONFIG.speedVector.minSpeedMs) return;

  const [endLng, endLat] = computeSpeedVectorEndpoint(
    lat, lng, headingDeg, lastSpeedMs, speedVectorTimeMin
  );

  speedVectorLinePolyline = L.polyline(
    [[lat, lng], [endLat, endLng]],
    { color: speedVectorColor, weight: MAP_CONFIG.speedVector.strokeWidth, opacity: 0.85 }
  ).addTo(mapInstance);
}

// ============================================================================
// RASTER OVERLAY LAYERS
// ============================================================================

function addOverlayRasterSources() {
  if (!mapInstance || activeEngine !== 'mapbox') return;

  for (const [key, config] of Object.entries(OVERLAY_SOURCES)) {
    const srcId = `overlay-${key}-source`;
    const layerId = `overlay-${key}-layer`;

    if (mapInstance.getSource(srcId)) continue;

    const sourceOpts = {
      type: 'raster',
      tiles: config.tiles,
      tileSize: 256,
      attribution: config.attribution
    };
    if (config.maxZoom) sourceOpts.maxzoom = config.maxZoom;

    mapInstance.addSource(srcId, sourceOpts);

    const isVisible = overlayVisibility[key] !== undefined
      ? overlayVisibility[key]
      : (config.defaultVisible ?? true);

    mapInstance.addLayer({
      id: layerId,
      type: 'raster',
      source: srcId,
      layout: { visibility: isVisible ? 'visible' : 'none' },
      paint: { 'raster-opacity': 0.8 }
    });
  }
}

// ============================================================================
// VECTOR DEPTH CONTOURS (NOAA via backend proxy)
// ============================================================================

let depthContoursLoaded = false;

function addDepthContoursLayer() {
  if (!mapInstance || activeEngine !== 'mapbox') return;
  if (mapInstance.getSource('noaa-depth-source')) return;

  mapInstance.addSource('noaa-depth-source', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] }
  });

  mapInstance.addLayer({
    id: 'noaa-depth-lines',
    type: 'line',
    source: 'noaa-depth-source',
    layout: { visibility: depthContoursVisible ? 'visible' : 'none' },
    paint: {
      'line-color': [
        'interpolate', ['linear'], ['get', 'VALDCO'],
        0, '#00ffff',
        3, '#00e5ff',
        5, '#00ccff',
        10, '#0099ff',
        20, '#0066ff',
        50, '#0044cc'
      ],
      'line-width': [
        'interpolate', ['linear'], ['get', 'VALDCO'],
        0, 2.5,
        5, 2,
        10, 1.5,
        20, 1.2,
        50, 1,
        100, 0.8
      ],
      'line-opacity': 0.9
    }
  });

  mapInstance.addLayer({
    id: 'noaa-depth-labels',
    type: 'symbol',
    source: 'noaa-depth-source',
    layout: {
      visibility: depthContoursVisible ? 'visible' : 'none',
      'symbol-placement': 'line',
      'text-field': ['concat', ['to-string', ['round', ['get', 'VALDCO']]], 'm'],
      'text-size': 10,
      'text-max-angle': 30,
      'text-rotation-alignment': 'viewport',
      'text-pitch-alignment': 'viewport'
    },
    paint: {
      'text-color': '#ffffff',
      'text-halo-color': '#000000',
      'text-halo-width': 2
    }
  });

  // Load depth contours when map moves
  if (!depthContoursLoaded) {
    mapInstance.on('moveend', loadDepthContoursForView);
    depthContoursLoaded = true;
  }

  if (depthContoursVisible) loadDepthContoursForView();
}

function loadDepthContoursForView() {
  if (!mapInstance || !depthContoursVisible) return;

  const bounds = mapInstance.getBounds();
  const url = new URL(VECTOR_DEPTH_CONFIG.proxyUrl, window.location.origin);
  url.searchParams.set('minX', bounds.getWest().toFixed(6));
  url.searchParams.set('minY', bounds.getSouth().toFixed(6));
  url.searchParams.set('maxX', bounds.getEast().toFixed(6));
  url.searchParams.set('maxY', bounds.getNorth().toFixed(6));

  fetch(url)
    .then(r => r.ok ? r.json() : null)
    .then(geojson => {
      if (!geojson || geojson.error) return;
      const src = mapInstance?.getSource('noaa-depth-source');
      if (src && geojson.features) {
        src.setData(geojson);
        console.log(`[Map] Loaded ${geojson.features.length} depth contour features`);
      }
    })
    .catch(err => console.warn('[Map] Error loading depth contours:', err));
}

// ============================================================================
// BASE LAYER SWITCHING
// ============================================================================

async function switchBaseLayer(key) {
  if (!mapInstance || activeEngine !== 'mapbox') return;

  const style = await getStyleForBaseLayer(key);
  if (!style) {
    console.error('[Map] Could not get style for base layer:', key);
    return;
  }

  currentBaseLayer = key;
  try { localStorage.setItem('kiloBaseLayer', key); } catch {}

  // Listen for style load to restore custom layers
  mapInstance.once('style.load', () => {
    console.log('[Map] Style loaded for base layer:', key);
    restoreCustomLayers();

    // Re-center on boat if in follow mode
    if (followMode && lastKnownLngLat) {
      mapInstance.setCenter(lastKnownLngLat);
    }
  });

  mapInstance.setStyle(style);
}

// ============================================================================
// VECTOR CHARTS LAYER TOGGLES
// ============================================================================

function setVCLayerGroupVisible(groupKey, visible) {
  vcLayerVisibility[groupKey] = visible;
  try { localStorage.setItem('kiloVCLayerVisibility', JSON.stringify(vcLayerVisibility)); } catch {}

  if (!mapInstance || activeEngine !== 'mapbox' || !isVectorChartsBase()) return;
  applyVCGroupVisibility(groupKey, visible);
}

function applyVCGroupVisibility(groupKey, visible) {
  const prefixes = VC_LAYER_GROUPS[groupKey];
  if (!prefixes || !mapInstance) return;

  const style = mapInstance.getStyle();
  if (!style || !style.layers) return;

  style.layers.forEach(layer => {
    const id = layer.id.toLowerCase();
    if (prefixes.some(p => id.includes(p))) {
      try {
        mapInstance.setLayoutProperty(layer.id, 'visibility', visible ? 'visible' : 'none');
      } catch {}
    }
  });
}

function applyVCLayerVisibility() {
  if (!isVectorChartsBase()) return;
  for (const [groupKey, visible] of Object.entries(vcLayerVisibility)) {
    if (visible === false) {
      applyVCGroupVisibility(groupKey, false);
    }
  }
}

// ============================================================================
// BOAT DRAFT WARNING SHADING
// ============================================================================

function hexToRgba(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function setBoatDraft(meters) {
  if (!Number.isFinite(meters) || meters < 0) return;
  boatDraftMeters = meters;
  try { localStorage.setItem('kiloBoatDraft', String(meters)); } catch {}
  applyBoatDraftShading();
}

function setDraftDangerColor(hexColor) {
  if (!hexColor || typeof hexColor !== 'string') return;
  draftDangerColor = hexColor;
  try { localStorage.setItem('kiloDraftDangerColor', hexColor); } catch {}
  applyBoatDraftShading();
}

function applyBoatDraftShading() {
  if (!mapInstance || activeEngine !== 'mapbox' || !isVectorChartsBase()) return;

  const style = mapInstance.getStyle();
  if (!style || !style.layers) return;

  const dangerRgba = hexToRgba(draftDangerColor, 0.55);
  const cautionRgba = hexToRgba(draftDangerColor, 0.25);

  // Target depth area fill layers — shade shallow areas darker
  style.layers.forEach(layer => {
    const id = layer.id.toLowerCase();
    if ((id.includes('depare') || id.includes('depth_area')) && layer.type === 'fill') {
      try {
        // Use expression: if DRVAL1 (min depth) < draft → warning overlay
        mapInstance.setPaintProperty(layer.id, 'fill-color', [
          'case',
          ['all',
            ['has', 'DRVAL1'],
            ['<', ['to-number', ['get', 'DRVAL1'], 999], boatDraftMeters]
          ],
          dangerRgba,
          ['has', 'DRVAL1'],
          // Keep depths slightly below draft as caution
          ['case',
            ['<', ['to-number', ['get', 'DRVAL1'], 999], boatDraftMeters * 1.5],
            cautionRgba,
            ['coalesce', ['get', 'fill-color'], 'rgba(0,0,0,0)']
          ],
          ['coalesce', ['get', 'fill-color'], 'rgba(0,0,0,0)']
        ]);
      } catch {
        // Layer may not support this expression; skip silently
      }
    }
  });
}

// ============================================================================
// VIEW MODES
// ============================================================================

function setViewMode(mode) {
  if (mode !== 'north-up' && mode !== 'head-up') return;
  viewMode = mode;
  try { localStorage.setItem('kiloViewMode', mode); } catch {}

  if (!mapInstance) return;

  if (activeEngine === 'mapbox') {
    if (mode === 'north-up') {
      mapInstance.setBearing(0);
    } else if (Number.isFinite(lastHeadingDeg)) {
      mapInstance.setBearing(lastHeadingDeg);
    }
    updateBoatHeading(lastHeadingDeg);
  }
}

function getViewMode() {
  return viewMode;
}

// ============================================================================
// FOLLOW / FREE PAN
// ============================================================================

function setFollowMode(follow) {
  followMode = follow;
  try { localStorage.setItem('kiloFollowMode', String(follow)); } catch {}

  const container = document.getElementById('moving-map-layer');
  if (!container) return;

  if (activeEngine === 'mapbox' && mapInstance) {
    if (follow) {
      mapInstance.dragPan.disable();
      mapInstance.scrollZoom.disable();
      mapInstance.touchZoomRotate.disable();
      mapInstance.doubleClickZoom.disable();
      mapInstance.dragRotate.disable();
      mapInstance.keyboard.disable();
      container.classList.remove('map-interactive');

      // Re-center on boat
      if (lastKnownLngLat) {
        mapInstance.flyTo({ center: lastKnownLngLat, duration: 500 });
      }
    } else {
      mapInstance.dragPan.enable();
      mapInstance.scrollZoom.enable();
      mapInstance.touchZoomRotate.enable();
      mapInstance.doubleClickZoom.enable();
      mapInstance.dragRotate.enable();
      mapInstance.keyboard.enable();
      container.classList.add('map-interactive');
    }
  } else if (activeEngine === 'leaflet' && mapInstance) {
    if (follow) {
      mapInstance.dragging.disable();
      mapInstance.scrollWheelZoom.disable();
      mapInstance.touchZoom.disable();
      container.classList.remove('map-interactive');
      if (lastKnownLngLat) {
        mapInstance.setView([lastKnownLngLat[1], lastKnownLngLat[0]]);
      }
    } else {
      mapInstance.dragging.enable();
      mapInstance.scrollWheelZoom.enable();
      mapInstance.touchZoom.enable();
      container.classList.add('map-interactive');
    }
  }

  // Toggle body class so CSS can let events pass through main content to map
  document.body.classList.toggle('map-free-pan', !follow);

  // Update icon state
  const icon = document.getElementById('follow-mode-trigger');
  if (icon) icon.classList.toggle('options-icon--active', follow);
}

// ============================================================================
// 3D TERRAIN MODE
// ============================================================================

function set3DMode(enabled, pitch) {
  enable3D = enabled;
  if (Number.isFinite(pitch)) pitch3D = pitch;
  try { localStorage.setItem('kilo3DMode', JSON.stringify({ enabled, pitch: pitch3D })); } catch {}

  if (activeEngine === 'mapbox' && mapInstance) {
    apply3DTerrain(enabled);
  }
}

function apply3DTerrain(enabled) {
  if (!mapInstance || activeEngine !== 'mapbox') return;

  if (enabled) {
    if (!mapInstance.getSource('mapbox-dem')) {
      mapInstance.addSource('mapbox-dem', {
        type: 'raster-dem',
        url: 'mapbox://mapbox.mapbox-terrain-dem-v1',
        tileSize: 512,
        maxzoom: 14
      });
    }
    mapInstance.setTerrain({ source: 'mapbox-dem', exaggeration: 1.5 });
    mapInstance.setPitch(pitch3D);
  } else {
    mapInstance.setTerrain(null);
    mapInstance.setPitch(0);
  }

  // Adjust ENC raster overlay opacity — flat raster labels look jarring in 3D
  const encLayerId = 'overlay-enc-layer';
  if (mapInstance.getLayer(encLayerId)) {
    mapInstance.setPaintProperty(encLayerId, 'raster-opacity', enabled ? 0.5 : 0.8);
  }
}

// ============================================================================
// MAPBOX STATE APPLICATION
// ============================================================================

function mbApplyState({ lat, lng, heading, speedMs }) {
  const coords = [lng, lat];
  lastKnownLngLat = coords;

  if (Number.isFinite(speedMs)) lastSpeedMs = speedMs;

  // Update boat position
  if (boatMarker) {
    boatMarker.setLngLat(coords);
  }

  // Update breadcrumb trail
  updateBreadcrumb(coords);

  // Update heading
  if (Number.isFinite(heading)) {
    lastHeadingDeg = heading;
    updateBoatHeading(heading);

    if (viewMode === 'head-up') {
      mapInstance.setBearing(heading);
    }
  }

  // Update speed vector
  updateSpeedVector(coords, lastHeadingDeg);

  // Center map on vessel if following
  if (followMode) {
    mapInstance.setCenter(coords);
  }
}

// ============================================================================
// LEAFLET FALLBACK
// ============================================================================

async function loadLeaflet() {
  return new Promise((resolve, reject) => {
    // Load CSS
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(link);

    // Load JS
    const script = document.createElement('script');
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.onload = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });
}

async function initLeafletFallback(container) {
  try {
    await loadLeaflet();
  } catch (err) {
    console.error('[Map] Failed to load Leaflet:', err);
    return false;
  }

  if (typeof L === 'undefined') {
    console.error('[Map] Leaflet not available after loading');
    return false;
  }

  mapInstance = L.map(container, {
    center: [MAP_CONFIG.fallbackCenter[1], MAP_CONFIG.fallbackCenter[0]],
    zoom: MAP_CONFIG.defaultZoom,
    zoomControl: false,
    attributionControl: false,
    dragging: false,
    scrollWheelZoom: false,
    touchZoom: false,
    doubleClickZoom: false
  });

  // CartoDB Dark as default (works without token)
  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png', {
    attribution: '&copy; CARTO',
    subdomains: 'abcd'
  }).addTo(mapInstance);

  // Boat marker
  const icon = L.icon({
    iconUrl: currentBoatIconUrl,
    iconSize: MAP_CONFIG.boatIcon.size,
    iconAnchor: [MAP_CONFIG.boatIcon.size[0] / 2, MAP_CONFIG.boatIcon.size[1] / 2]
  });
  boatMarker = L.marker(
    [MAP_CONFIG.fallbackCenter[1], MAP_CONFIG.fallbackCenter[0]],
    { icon, rotationAngle: 0 }
  ).addTo(mapInstance);

  // Breadcrumb polyline
  breadcrumbPolyline = L.polyline([], {
    color: MAP_CONFIG.breadcrumb.strokeColor,
    weight: MAP_CONFIG.breadcrumb.strokeWidth,
    opacity: 0.7
  }).addTo(mapInstance);

  activeEngine = 'leaflet';
  console.log('[Map] Leaflet fallback initialized');
  return true;
}

function lfApplyState({ lat, lng, heading, speedMs }) {
  const latlng = [lat, lng];
  lastKnownLngLat = [lng, lat];

  if (Number.isFinite(speedMs)) lastSpeedMs = speedMs;

  if (boatMarker) {
    boatMarker.setLatLng(latlng);
    if (Number.isFinite(heading)) {
      lastHeadingDeg = heading;
      // Rotate the inner <img> so we don't overwrite Leaflet's translate3d on the wrapper
      const el = boatMarker.getElement?.();
      const img = el?.querySelector('img');
      if (img) {
        img.style.transformOrigin = 'center';
        img.style.transform = `rotate(${heading}deg)`;
      }
    }
  }

  updateBreadcrumb([lng, lat]);
  updateSpeedVectorLeaflet(lat, lng, lastHeadingDeg);

  if (followMode && mapInstance) {
    mapInstance.setView(latlng, mapInstance.getZoom(), { animate: false });
  }
}

// ============================================================================
// BOAT ICON
// ============================================================================

function setBoatIcon(iconKey) {
  const url = BOAT_ICON_URLS[iconKey];
  if (!url) return;

  currentBoatIconKey = iconKey;
  currentBoatIconUrl = url;
  try { localStorage.setItem('kiloBoatIcon', iconKey); } catch {}

  if (activeEngine === 'mapbox' && boatMarkerEl) {
    boatMarkerEl.src = url;
  } else if (activeEngine === 'leaflet' && boatMarker) {
    boatMarker.setIcon(L.icon({
      iconUrl: url,
      iconSize: MAP_CONFIG.boatIcon.size,
      iconAnchor: [MAP_CONFIG.boatIcon.size[0] / 2, MAP_CONFIG.boatIcon.size[1] / 2]
    }));
  }
}

function getBoatIcon() {
  return currentBoatIconKey;
}

// ============================================================================
// OVERLAY MANAGEMENT
// ============================================================================

function setOverlayVisible(key, visible) {
  // Handle NOAA depth contours
  if (key === 'depthContours') {
    depthContoursVisible = visible;
    try { localStorage.setItem('kiloDepthContoursVisible', String(visible)); } catch {}

    if (activeEngine === 'mapbox' && mapInstance) {
      const vis = visible ? 'visible' : 'none';
      if (mapInstance.getLayer('noaa-depth-lines')) {
        mapInstance.setLayoutProperty('noaa-depth-lines', 'visibility', vis);
      }
      if (mapInstance.getLayer('noaa-depth-labels')) {
        mapInstance.setLayoutProperty('noaa-depth-labels', 'visibility', vis);
      }
      if (visible) loadDepthContoursForView();
    }
    return;
  }

  // Standard raster overlays
  overlayVisibility[key] = visible;
  try { localStorage.setItem('kiloOverlayVisibility', JSON.stringify(overlayVisibility)); } catch {}

  if (activeEngine === 'mapbox' && mapInstance) {
    const layerId = `overlay-${key}-layer`;
    if (mapInstance.getLayer(layerId)) {
      mapInstance.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
    }
  }
}

// ============================================================================
// LAYER INFO HELPERS
// ============================================================================

function setBaseLayer(key) {
  if (activeEngine === 'mapbox') {
    switchBaseLayer(key);
  }
  // Leaflet fallback doesn't support multiple base layers (stays on CartoDB Dark)
}

function getAvailableBaseLayers() {
  return [
    { key: 'vectorChartsDay', name: 'Vector Charts Day', active: currentBaseLayer === 'vectorChartsDay' },
    { key: 'vectorChartsNight', name: 'Vector Charts Night', active: currentBaseLayer === 'vectorChartsNight' },
    { key: 'lightTerrain', name: 'Light Terrain', active: currentBaseLayer === 'lightTerrain' },
    { key: 'darkTerrain', name: 'Dark Terrain', active: currentBaseLayer === 'darkTerrain' },
    { key: 'satellite', name: 'Satellite', active: currentBaseLayer === 'satellite' }
  ];
}

function getAvailableOverlays() {
  return Object.entries(OVERLAY_SOURCES).map(([key, config]) => ({
    key,
    name: config.name,
    visible: overlayVisibility[key] !== undefined ? overlayVisibility[key] : (config.defaultVisible ?? true)
  }));
}

// Kept for backward compatibility — maps old theme calls to base layer switch
function setVectorChartsTheme(theme) {
  if (theme === 'day') setBaseLayer('vectorChartsDay');
  else if (theme === 'night') setBaseLayer('vectorChartsNight');
}

// ============================================================================
// TRAIL CUSTOMIZATION
// ============================================================================

function setTrailColor(color) {
  trailColor = color;
  if (activeEngine === 'mapbox' && mapInstance && mapInstance.getLayer('breadcrumb-trail')) {
    mapInstance.setPaintProperty('breadcrumb-trail', 'line-color', color);
  }
  if (activeEngine === 'leaflet' && breadcrumbPolyline) {
    breadcrumbPolyline.setStyle({ color });
  }
}

function setTrailDotted(dotted) {
  trailDotted = dotted;
  if (activeEngine === 'mapbox' && mapInstance && mapInstance.getLayer('breadcrumb-trail')) {
    mapInstance.setPaintProperty('breadcrumb-trail', 'line-dasharray', dotted ? [8, 12] : [1, 0]);
  }
  if (activeEngine === 'leaflet' && breadcrumbPolyline) {
    breadcrumbPolyline.setStyle({ dashArray: dotted ? '8, 12' : null });
  }
}

// ============================================================================
// SPEED VECTOR SETTERS
// ============================================================================

function setSpeedVectorVisible(visible) {
  speedVectorVisible = visible;
  try { localStorage.setItem('kiloSpeedVectorVisible', String(visible)); } catch {}

  if (activeEngine === 'mapbox' && mapInstance) {
    const vis = visible ? 'visible' : 'none';
    if (mapInstance.getLayer('speed-vector-line')) {
      mapInstance.setLayoutProperty('speed-vector-line', 'visibility', vis);
    }
    if (visible && lastKnownLngLat && Number.isFinite(lastHeadingDeg)) {
      updateSpeedVector(lastKnownLngLat, lastHeadingDeg);
    }
  }
  if (activeEngine === 'leaflet') {
    if (!visible && speedVectorLinePolyline) {
      speedVectorLinePolyline.remove();
      speedVectorLinePolyline = null;
    }
  }
}

function setSpeedVectorTime(minutes) {
  const val = parseFloat(minutes);
  if (!Number.isFinite(val) || val <= 0) return;
  speedVectorTimeMin = val;
  try { localStorage.setItem('kiloSpeedVectorTime', String(val)); } catch {}

  if (lastKnownLngLat && Number.isFinite(lastHeadingDeg)) {
    if (activeEngine === 'mapbox') updateSpeedVector(lastKnownLngLat, lastHeadingDeg);
    else if (activeEngine === 'leaflet') updateSpeedVectorLeaflet(lastKnownLngLat[1], lastKnownLngLat[0], lastHeadingDeg);
  }
}

function setSpeedVectorColor(color) {
  speedVectorColor = color;
  try { localStorage.setItem('kiloSpeedVectorColor', color); } catch {}

  if (activeEngine === 'mapbox' && mapInstance && mapInstance.getLayer('speed-vector-line')) {
    mapInstance.setPaintProperty('speed-vector-line', 'line-color', color);
  }
  if (activeEngine === 'leaflet' && speedVectorLinePolyline) {
    speedVectorLinePolyline.setStyle({ color });
  }
}

// ============================================================================
// PUBLIC API
// ============================================================================

export function initializeMovingMapLayer() {
  if (mapInstance) return;

  const container = document.getElementById('moving-map-layer');
  if (!container) {
    console.warn('Missing #moving-map-layer container; skipping map init.');
    return;
  }

  loadBoatIconPreference();
  loadPersistedSettings();

  const mapboxOk = tryInitMapbox(container);
  if (!mapboxOk) {
    console.log('[Map] MapboxGL not available, trying Leaflet fallback...');
    initLeafletFallback(container);
  }

  // Apply initial follow mode state
  if (!followMode) {
    // Defer to allow map to initialize
    setTimeout(() => setFollowMode(false), 500);
  }

  // Expose control functions globally (same API as before + new functions)
  window.__kiloSetBaseLayer = setBaseLayer;
  window.__kiloSetOverlayVisible = setOverlayVisible;
  window.__kiloSetViewMode = setViewMode;
  window.__kiloGetAvailableBaseLayers = getAvailableBaseLayers;
  window.__kiloGetAvailableOverlays = getAvailableOverlays;
  window.__kiloGetViewMode = getViewMode;
  window.__kiloClearBreadcrumb = clearBreadcrumb;
  // Vector Charts API
  window.__kiloGetVectorChartsToken = getVectorChartsToken;
  window.__kiloSetVectorChartsToken = setVectorChartsToken;
  window.__kiloHasVectorChartsToken = hasVectorChartsToken;
  window.__kiloSetVectorChartsTheme = setVectorChartsTheme;
  // Boat Icon API
  window.__kiloSetBoatIcon = setBoatIcon;
  window.__kiloGetBoatIcon = getBoatIcon;
  // Trail API
  window.__kiloSetTrailColor = setTrailColor;
  window.__kiloSetTrailDotted = setTrailDotted;
  // NEW: Follow Mode
  window.__kiloSetFollowMode = setFollowMode;
  window.__kiloGetFollowMode = () => followMode;
  // NEW: VC Layer Group Toggles
  window.__kiloSetVCLayerGroupVisible = setVCLayerGroupVisible;
  // NEW: Boat Draft
  window.__kiloSetBoatDraft = setBoatDraft;
  window.__kiloGetBoatDraft = () => boatDraftMeters;
  window.__kiloSetDraftDangerColor = setDraftDangerColor;
  window.__kiloGetDraftDangerColor = () => draftDangerColor;
  // NEW: 3D Mode
  window.__kiloSet3DMode = set3DMode;
  // NEW: Mapbox Token
  window.__kiloGetMapboxToken = getMapboxToken;
  window.__kiloSetMapboxToken = setMapboxToken;
  window.__kiloHasMapboxToken = hasMapboxToken;
  // NEW: Engine info
  window.__kiloGetMapEngine = () => activeEngine;
  // VC Layer toggle visibility (for Settings to query)
  window.__kiloGetVCLayerVisibility = () => ({ ...vcLayerVisibility });
  // Speed Vector
  window.__kiloSetSpeedVectorVisible = setSpeedVectorVisible;
  window.__kiloGetSpeedVectorVisible = () => speedVectorVisible;
  window.__kiloSetSpeedVectorTime = setSpeedVectorTime;
  window.__kiloGetSpeedVectorTime = () => speedVectorTimeMin;
  window.__kiloSetSpeedVectorColor = setSpeedVectorColor;
  window.__kiloGetSpeedVectorColor = () => speedVectorColor;

  console.log('[Map] Map layer initialized, engine:', activeEngine);
}

export function updateMapFromMavlink(msg = {}) {
  const lat = Number(msg.gps_lat_deg);
  const lng = Number(msg.gps_lng_deg);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

  const headingRaw = Number(msg.heading_deg ?? msg.imu_yaw_deg);
  const heading = Number.isFinite(headingRaw) ? headingRaw : null;
  const speedMs = Number(msg.gps_speed_ms);
  const state = { lat, lng, heading, speedMs: Number.isFinite(speedMs) ? speedMs : undefined };

  if (!mapInstance) {
    pendingState = state;
    return;
  }

  if (activeEngine === 'mapbox') {
    mbApplyState(state);
  } else if (activeEngine === 'leaflet') {
    lfApplyState(state);
  }
}

export function invalidateMovingMapSize() {
  if (!mapInstance) return;
  requestAnimationFrame(() => {
    try {
      if (activeEngine === 'mapbox') {
        mapInstance.resize();
      } else if (activeEngine === 'leaflet') {
        mapInstance.invalidateSize();
      }
    } catch (err) {
      console.warn('Failed to update map size', err);
    }
  });
}

// Additional exports for external access
export { setBaseLayer, setOverlayVisible, setViewMode, getViewMode, clearBreadcrumb };
