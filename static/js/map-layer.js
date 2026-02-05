/* Moving map underlay powered by OpenLayers */

import { createAISLayer } from './ais-layer.js';

// ============================================================================
// CONFIGURATION
// ============================================================================

const MAP_CONFIG = Object.freeze({
  defaultZoom: 16,
  fallbackCenter: [0, 0], // [lng, lat]
  boatIcon: Object.freeze({
    url: '/static/images/iron-icon.svg',
    scale: 1,
    size: [64, 64]
  }),
  breadcrumb: Object.freeze({
    maxPoints: 500,
    strokeColor: 'rgba(255, 189, 10, 0.7)',
    strokeWidth: 2
  })
});

// Base layer configurations (free tile services with global coverage)
const BASEMAP_SOURCES = Object.freeze({
  cartoDark: {
    name: 'CartoDB Dark',
    url: 'https://{a-d}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap &copy; CARTO'
  },
  cartoVoyager: {
    name: 'CartoDB Voyager',
    url: 'https://{a-d}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap &copy; CARTO'
  },
  osm: {
    name: 'OpenStreetMap',
    url: 'https://{a-c}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap contributors'
  },
  esriSatellite: {
    name: 'ESRI Satellite (land only)',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Esri, Maxar, Earthstar Geographics'
  }
});

// Vector Charts configuration (requires API token from vectorcharts.com)
// Uses Mapbox Vector Tiles via ol-mapbox-style library
const VECTOR_CHARTS_CONFIG = Object.freeze({
  name: 'Vector Charts (Nautical)',
  styleUrl: 'https://api.vectorcharts.com/api/v1/styles/base.json',
  attribution: 'Vector Charts',
  storageKey: 'kiloVectorChartsToken',
  // Available themes: 'day', 'night'
  defaultTheme: 'night'
});

// Overlay layer configurations (XYZ tile layers)
const OVERLAY_SOURCES = Object.freeze({
  enc: {
    name: 'ENC Nautical Charts',
    url: 'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png',
    attribution: 'OpenSeaMap contributors',
    type: 'xyz'
  },
  gebcoContours: {
    name: 'GEBCO Bathymetry',
    url: 'https://tiles.arcgis.com/tiles/C8EMgrsFcRFL6LrL/arcgis/rest/services/GEBCO_contours/MapServer/tile/{z}/{y}/{x}',
    attribution: 'GEBCO, NOAA NCEI',
    type: 'xyz',
    maxZoom: 10,
    defaultVisible: true  // GEBCO is default bathymetry
  }
});

// Vector depth contour configuration (uses local proxy to bypass CORS)
const VECTOR_DEPTH_CONFIG = Object.freeze({
  proxyUrl: '/api/depth-contours',
  depthField: 'VALDCO',
  attribution: 'NOAA Office of Coast Survey',
  defaultVisible: false  // NOAA vector is alternative to GEBCO
});

// ============================================================================
// STATE
// ============================================================================

let mapInstance = null;
let boatFeature = null;
let breadcrumbFeature = null;
let boatVectorSource = null;
let breadcrumbSource = null;
let pendingState = null;
let lastHeadingDeg = null;
let viewMode = 'north-up'; // 'north-up' or 'head-up'
let breadcrumbPositions = [];
let baseLayers = {};
let overlayLayers = {};
let currentBaseLayer = 'cartoDark';
let loggedOLWarning = false;
let vectorDepthLayer = null;
let vectorDepthSource = null;
let vectorChartsLayer = null;
let vectorChartsTheme = VECTOR_CHARTS_CONFIG.defaultTheme;
let vectorChartsLayerIds = []; // Track layers added by olms.apply() for cleanup

// Boat icon configuration (mutable for runtime changes)
const BOAT_ICON_URLS = Object.freeze({
  generic: '/static/images/boat.svg',
  kilo: '/static/images/kiloold-icon.svg',
  iron: '/static/images/iron-icon.svg',
  arrow: '/static/images/navigation-arrow-svgrepo-com.svg'
});
let currentBoatIconKey = 'iron'; // Default to Iron
let currentBoatIconUrl = BOAT_ICON_URLS.iron;

// ============================================================================
// UTILITIES
// ============================================================================

function ensureOLReady() {
  const ready = typeof ol !== 'undefined';
  if (!ready && !loggedOLWarning) {
    console.warn('OpenLayers not loaded; moving map layer disabled until it becomes available.');
    loggedOLWarning = true;
  }
  return ready;
}

function createBoatStyle(headingDeg) {
  const rotation = Number.isFinite(headingDeg) ? (headingDeg * Math.PI) / 180 : 0;
  return new ol.style.Style({
    image: new ol.style.Icon({
      src: currentBoatIconUrl,
      scale: MAP_CONFIG.boatIcon.scale,
      rotation: rotation,
      rotateWithView: viewMode === 'head-up'
    })
  });
}

function createBreadcrumbStyle() {
  return new ol.style.Style({
    stroke: new ol.style.Stroke({
      color: MAP_CONFIG.breadcrumb.strokeColor,
      width: MAP_CONFIG.breadcrumb.strokeWidth
    })
  });
}

// ============================================================================
// VECTOR CHARTS (NAUTICAL)
// ============================================================================

/**
 * Get Vector Charts API token from localStorage
 * @returns {string|null} The stored token or null
 */
function getVectorChartsToken() {
  try {
    return localStorage.getItem(VECTOR_CHARTS_CONFIG.storageKey) || null;
  } catch {
    return null;
  }
}

/**
 * Set Vector Charts API token in localStorage
 * @param {string|null} token - The token to store, or null to remove
 */
function setVectorChartsToken(token) {
  try {
    if (token) {
      localStorage.setItem(VECTOR_CHARTS_CONFIG.storageKey, token);
    } else {
      localStorage.removeItem(VECTOR_CHARTS_CONFIG.storageKey);
    }
    // Refresh the layer if it exists
    if (vectorChartsLayer && mapInstance) {
      updateVectorChartsLayer();
    }
    return true;
  } catch (err) {
    console.warn('[Map] Failed to store Vector Charts token:', err);
    return false;
  }
}

/**
 * Check if Vector Charts is available (token exists)
 * @returns {boolean}
 */
function hasVectorChartsToken() {
  return Boolean(getVectorChartsToken());
}

/**
 * Set Vector Charts theme (day/night)
 * @param {string} theme - 'day' or 'night'
 */
function setVectorChartsTheme(theme) {
  if (theme !== 'day' && theme !== 'night') return;
  vectorChartsTheme = theme;
  if (vectorChartsLayer && mapInstance) {
    updateVectorChartsLayer();
  }
}

/**
 * Create Vector Charts layer group placeholder
 * Actual rendering is done via ol-mapbox-style when layer is activated
 */
function createVectorChartsLayer() {
  // Create a layer group that will hold the Vector Charts layers
  vectorChartsLayer = new ol.layer.Group({
    visible: false,
    properties: { layerKey: 'vectorCharts' }
  });

  return vectorChartsLayer;
}

/**
 * Apply Vector Charts style to the map using ol-mapbox-style
 * @returns {Promise<boolean>} Whether the style was applied successfully
 */
async function applyVectorChartsStyle() {
  if (!mapInstance || !vectorChartsLayer) return false;

  const token = getVectorChartsToken();
  if (!token) {
    console.log('[Map] Vector Charts token not configured');
    return false;
  }

  // Check if olms is available
  if (typeof olms === 'undefined') {
    console.warn('[Map] ol-mapbox-style library not loaded');
    return false;
  }

  try {
    // Fetch the style JSON with token and theme
    const styleUrl = `${VECTOR_CHARTS_CONFIG.styleUrl}?token=${token}&theme=${vectorChartsTheme}`;
    console.log('[Map] Fetching Vector Charts style with theme:', vectorChartsTheme);

    const response = await fetch(styleUrl);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const styleJson = await response.json();

    // Transform URLs in the style to include the token
    // Vector Charts requires token on tile/sprite/glyph requests
    const transformUrl = (url) => {
      if (url && url.includes('vectorcharts.com') && !url.includes('token=')) {
        return url + (url.includes('?') ? '&' : '?') + 'token=' + token;
      }
      return url;
    };

    // Add token to sprite and glyphs URLs
    if (styleJson.sprite) {
      styleJson.sprite = transformUrl(styleJson.sprite);
    }
    if (styleJson.glyphs) {
      styleJson.glyphs = transformUrl(styleJson.glyphs);
    }

    // Add token to all source tile URLs
    if (styleJson.sources) {
      for (const sourceId in styleJson.sources) {
        const source = styleJson.sources[sourceId];
        if (source.tiles) {
          source.tiles = source.tiles.map(transformUrl);
        }
        if (source.url) {
          source.url = transformUrl(source.url);
        }
      }
    }

    // Clear existing layers in the group
    vectorChartsLayer.getLayers().clear();

    // Track layers before olms.apply() so we can clean up later
    const layersBefore = mapInstance.getLayers().getArray().slice();

    // Apply the style using olms
    // Use transformRequest for any additional URL transformations at runtime
    await olms.apply(mapInstance, styleJson, {
      target: vectorChartsLayer,
      transformRequest: (url, type) => {
        if (url && url.includes('vectorcharts.com') && !url.includes('token=')) {
          return new Request(url + (url.includes('?') ? '&' : '?') + 'token=' + token);
        }
        return new Request(url);
      }
    });

    // Track which layers were added by olms (for cleanup when switching basemaps)
    const layersAfter = mapInstance.getLayers().getArray();
    vectorChartsLayerIds = layersAfter
      .filter(layer => !layersBefore.includes(layer))
      .map(layer => ol.util.getUid(layer));

    console.log('[Map] Vector Charts style applied successfully, tracked', vectorChartsLayerIds.length, 'new layers');
    return true;
  } catch (err) {
    console.error('[Map] Failed to apply Vector Charts style:', err);
    return false;
  }
}

/**
 * Update Vector Charts layer (re-apply style with new token/theme)
 */
async function updateVectorChartsLayer() {
  if (!vectorChartsLayer) return;

  const token = getVectorChartsToken();
  if (!token) {
    vectorChartsLayer.setVisible(false);
    return;
  }

  // Re-apply the style
  const success = await applyVectorChartsStyle();
  if (!success) {
    vectorChartsLayer.setVisible(false);
  }

  console.log('[Map] Vector Charts layer updated with theme:', vectorChartsTheme);
}

// ============================================================================
// VECTOR DEPTH CONTOURS
// ============================================================================

/**
 * Create style for depth contour feature based on depth value
 */
function createDepthContourStyle(feature) {
  const depth = feature.get('VALDCO');
  if (!Number.isFinite(depth)) return null;

  // Color gradient based on depth (shallow = cyan, deep = dark blue)
  let color, width;
  if (depth <= 3) {
    color = '#00ffff'; // Cyan - very shallow (danger)
    width = 2.5;
  } else if (depth <= 5) {
    color = '#00e5ff';
    width = 2;
  } else if (depth <= 10) {
    color = '#00ccff';
    width = 1.5;
  } else if (depth <= 20) {
    color = '#0099ff';
    width = 1.2;
  } else if (depth <= 50) {
    color = '#0066ff';
    width = 1;
  } else {
    color = '#0044cc';
    width = 0.8;
  }

  return new ol.style.Style({
    stroke: new ol.style.Stroke({
      color: color,
      width: width
    }),
    text: new ol.style.Text({
      text: depth.toFixed(1) + 'm',
      font: '10px sans-serif',
      fill: new ol.style.Fill({ color: '#ffffff' }),
      stroke: new ol.style.Stroke({ color: '#000000', width: 2 }),
      placement: 'line',
      maxAngle: Math.PI / 6,
      overflow: true
    })
  });
}

/**
 * Load vector depth contours for given extent via local proxy
 * Uses OpenLayers loader signature with success/failure callbacks
 * Note: 'this' refers to the ol.source.Vector instance when called by OpenLayers
 */
function loadVectorDepthContours(extent, resolution, projection, success, failure) {
  const source = this; // 'this' is the Vector source in OpenLayers loaders

  // Transform extent to WGS84
  const [minX, minY, maxX, maxY] = ol.proj.transformExtent(extent, projection, 'EPSG:4326');

  // Use local proxy to bypass CORS
  const url = new URL(VECTOR_DEPTH_CONFIG.proxyUrl, window.location.origin);
  url.searchParams.set('minX', minX.toFixed(6));
  url.searchParams.set('minY', minY.toFixed(6));
  url.searchParams.set('maxX', maxX.toFixed(6));
  url.searchParams.set('maxY', maxY.toFixed(6));

  console.log('[Map] Fetching depth contours for extent:', { minX, minY, maxX, maxY });

  fetch(url)
    .then(response => {
      if (!response.ok) {
        console.warn('[Map] Depth contour fetch failed:', response.status);
        if (failure) failure();
        return null;
      }
      return response.json();
    })
    .then(geojson => {
      if (!geojson) return;

      // Check for proxy error
      if (geojson.error) {
        console.warn('[Map] Depth contour proxy error:', geojson.error);
        if (failure) failure();
        return;
      }

      if (geojson.features && geojson.features.length > 0) {
        const features = new ol.format.GeoJSON().readFeatures(geojson, {
          featureProjection: projection
        });
        source.addFeatures(features);
        console.log(`[Map] Loaded ${features.length} depth contour features`);
        if (success) success(features);
      } else {
        console.log('[Map] No depth contour features in extent');
        if (success) success([]);
      }
    })
    .catch(err => {
      console.warn('[Map] Error loading depth contours:', err);
      if (failure) failure();
    });
}

/**
 * Create vector depth contour layer
 */
function createVectorDepthLayer() {
  console.log('[Map] Creating vector depth contour layer');

  vectorDepthSource = new ol.source.Vector({
    loader: loadVectorDepthContours,
    strategy: ol.loadingstrategy.bbox
  });

  vectorDepthLayer = new ol.layer.Vector({
    source: vectorDepthSource,
    style: createDepthContourStyle,
    visible: VECTOR_DEPTH_CONFIG.defaultVisible,
    opacity: 0.9,
    zIndex: 40,
    properties: { layerKey: 'depthContours' }
  });

  console.log('[Map] Vector depth layer created, visible:', VECTOR_DEPTH_CONFIG.defaultVisible);
  return vectorDepthLayer;
}

// ============================================================================
// LAYER MANAGEMENT
// ============================================================================

function createBaseLayer(key) {
  const config = BASEMAP_SOURCES[key];
  if (!config) return null;

  console.log(`[Map] Creating base layer: ${key} with URL: ${config.url}`);

  return new ol.layer.Tile({
    source: new ol.source.XYZ({
      url: config.url,
      attributions: config.attribution,
      crossOrigin: 'anonymous'
    }),
    visible: key === currentBaseLayer,
    properties: { layerKey: key }
  });
}

function createOverlayLayer(key) {
  const config = OVERLAY_SOURCES[key];
  if (!config) return null;

  console.log(`[Map] Creating overlay layer: ${key}, defaultVisible: ${config.defaultVisible ?? true}`);

  // XYZ tile layer
  const sourceOptions = {
    url: config.url,
    attributions: config.attribution,
    crossOrigin: 'anonymous'
  };

  // Add maxZoom if specified (e.g., for GEBCO)
  if (config.maxZoom) {
    sourceOptions.maxZoom = config.maxZoom;
  }

  return new ol.layer.Tile({
    source: new ol.source.XYZ(sourceOptions),
    visible: config.defaultVisible ?? true,
    opacity: 0.8,
    properties: { layerKey: key }
  });
}

function setBaseLayer(key) {
  console.log(`[Map] setBaseLayer called with key: ${key}`);
  console.log(`[Map] Available base layers:`, Object.keys(baseLayers));

  if (!mapInstance) {
    console.error(`[Map] Map not initialized yet`);
    return;
  }

  // Handle Vector Charts as a special basemap
  if (key === 'vectorCharts') {
    if (!hasVectorChartsToken()) {
      console.warn('[Map] Cannot switch to Vector Charts: no API token configured');
      return;
    }
    // Hide all standard base layers
    Object.values(baseLayers).forEach(layer => layer.setVisible(false));
    // Apply and show Vector Charts
    if (vectorChartsLayer) {
      // Apply the Mapbox style and show the layer
      applyVectorChartsStyle().then(success => {
        if (success) {
          vectorChartsLayer.setVisible(true);
          console.log('[Map] Switched to Vector Charts basemap');
        } else {
          console.error('[Map] Failed to load Vector Charts style');
        }
      });
    }
    currentBaseLayer = key;
    return;
  }

  // Standard basemap handling
  if (!BASEMAP_SOURCES[key]) {
    console.error(`[Map] Unknown base layer key: ${key}`);
    return;
  }

  currentBaseLayer = key;

  // Hide Vector Charts if switching to standard basemap
  if (vectorChartsLayer) {
    vectorChartsLayer.setVisible(false);
    // Also clear the layers inside the group to free resources
    vectorChartsLayer.getLayers().clear();

    // Remove any layers added directly to map by olms
    if (vectorChartsLayerIds.length > 0) {
      console.log('[Map] Removing', vectorChartsLayerIds.length, 'Vector Charts layers from map');
      const mapLayers = mapInstance.getLayers();
      vectorChartsLayerIds.forEach(uid => {
        const layer = mapLayers.getArray().find(l => ol.util.getUid(l) === uid);
        if (layer) {
          mapLayers.remove(layer);
        }
      });
      vectorChartsLayerIds = [];
    }
  }

  Object.entries(baseLayers).forEach(([layerKey, layer]) => {
    const shouldBeVisible = layerKey === key;
    console.log(`[Map] Setting layer ${layerKey} visible: ${shouldBeVisible}`);
    layer.setVisible(shouldBeVisible);
  });
}

function setOverlayVisible(key, visible) {
  console.log(`[Map] setOverlayVisible called: key=${key}, visible=${visible}`);

  // Handle vector depth contours layer
  if (key === 'depthContours') {
    if (vectorDepthLayer) {
      console.log('[Map] Setting depth contours layer visible:', visible);
      vectorDepthLayer.setVisible(visible);
      // Force a refresh of the source if enabling
      if (visible && vectorDepthSource) {
        vectorDepthSource.refresh();
      }
    } else {
      console.warn('[Map] vectorDepthLayer not initialized');
    }
    return;
  }
  // Handle other overlay layers
  if (!overlayLayers[key]) {
    console.warn(`[Map] Unknown overlay key: ${key}`);
    return;
  }
  overlayLayers[key].setVisible(visible);
}

function getAvailableBaseLayers() {
  return Object.entries(BASEMAP_SOURCES).map(([key, config]) => ({
    key,
    name: config.name,
    active: key === currentBaseLayer
  }));
}

function getAvailableOverlays() {
  return Object.entries(OVERLAY_SOURCES).map(([key, config]) => ({
    key,
    name: config.name,
    visible: overlayLayers[key]?.getVisible() ?? true
  }));
}

// ============================================================================
// VIEW MODES
// ============================================================================

function setViewMode(mode) {
  if (mode !== 'north-up' && mode !== 'head-up') return;

  viewMode = mode;

  if (!mapInstance) return;

  if (mode === 'north-up') {
    mapInstance.getView().setRotation(0);
  } else if (mode === 'head-up' && Number.isFinite(lastHeadingDeg)) {
    mapInstance.getView().setRotation((-lastHeadingDeg * Math.PI) / 180);
  }

  // Update boat icon style
  if (boatFeature) {
    boatFeature.setStyle(createBoatStyle(lastHeadingDeg));
  }
}

function getViewMode() {
  return viewMode;
}

// ============================================================================
// BREADCRUMB TRAIL
// ============================================================================

function updateBreadcrumb(coords) {
  if (!breadcrumbSource) return;

  const projCoords = ol.proj.fromLonLat(coords);
  breadcrumbPositions.push(projCoords);

  // Limit trail length
  if (breadcrumbPositions.length > MAP_CONFIG.breadcrumb.maxPoints) {
    breadcrumbPositions.shift();
  }

  if (!breadcrumbFeature) {
    breadcrumbFeature = new ol.Feature({
      geometry: new ol.geom.LineString(breadcrumbPositions)
    });
    breadcrumbFeature.setStyle(createBreadcrumbStyle());
    breadcrumbSource.addFeature(breadcrumbFeature);
  } else {
    breadcrumbFeature.getGeometry().setCoordinates(breadcrumbPositions);
  }
}

function clearBreadcrumb() {
  breadcrumbPositions = [];
  if (breadcrumbFeature && breadcrumbSource) {
    breadcrumbSource.removeFeature(breadcrumbFeature);
    breadcrumbFeature = null;
  }
}

// ============================================================================
// BOAT ICON
// ============================================================================

/**
 * Set the boat icon displayed on the map
 * @param {string} iconKey - One of: 'generic', 'kilo', 'iron', 'arrow'
 */
function setBoatIcon(iconKey) {
  const url = BOAT_ICON_URLS[iconKey];
  if (!url) {
    console.warn('Unknown boat icon key:', iconKey);
    return;
  }

  currentBoatIconKey = iconKey;
  currentBoatIconUrl = url;

  // Save preference to localStorage
  try {
    localStorage.setItem('kiloBoatIcon', iconKey);
  } catch {}

  // Update the boat feature style if it exists
  if (boatFeature) {
    boatFeature.setStyle(createBoatStyle(lastHeadingDeg));
  }
}

/**
 * Get the current boat icon key
 * @returns {string} The current icon key
 */
function getBoatIcon() {
  return currentBoatIconKey;
}

/**
 * Load boat icon preference from localStorage
 */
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
// MAP STATE APPLICATION
// ============================================================================

function applyStateToMap({ lat, lng, heading }) {
  if (!mapInstance || !boatFeature) return;

  const coords = [lng, lat];
  const projCoords = ol.proj.fromLonLat(coords);
  const zoom = mapInstance.getView().getZoom() || MAP_CONFIG.defaultZoom;

  // Update boat position
  boatFeature.getGeometry().setCoordinates(projCoords);

  // Update breadcrumb trail
  updateBreadcrumb(coords);

  // Update heading
  if (Number.isFinite(heading)) {
    lastHeadingDeg = heading;
    boatFeature.setStyle(createBoatStyle(heading));

    // Rotate view if in head-up mode
    if (viewMode === 'head-up') {
      mapInstance.getView().setRotation((-heading * Math.PI) / 180);
    }
  }

  // Center map on vessel
  mapInstance.getView().setCenter(projCoords);
}

// ============================================================================
// PUBLIC API
// ============================================================================

export function initializeMovingMapLayer() {
  if (mapInstance) return;
  if (!ensureOLReady()) return;

  const container = document.getElementById('moving-map-layer');
  if (!container) {
    console.warn('Missing #moving-map-layer container; skipping map init.');
    return;
  }

  // Load saved boat icon preference
  loadBoatIconPreference();

  // Create base layers
  Object.keys(BASEMAP_SOURCES).forEach(key => {
    baseLayers[key] = createBaseLayer(key);
  });

  // Create overlay layers (XYZ tiles)
  Object.keys(OVERLAY_SOURCES).forEach(key => {
    overlayLayers[key] = createOverlayLayer(key);
  });

  // Create vector depth contours layer
  const depthLayer = createVectorDepthLayer();

  // Create Vector Charts layer (requires API token)
  const vcLayer = createVectorChartsLayer();

  // Create AIS layer for vessel traffic
  const aisLayer = createAISLayer();

  // Create vector sources for vessel visualization
  boatVectorSource = new ol.source.Vector();
  breadcrumbSource = new ol.source.Vector();

  // Create boat feature at fallback position
  const fallbackCoords = ol.proj.fromLonLat(MAP_CONFIG.fallbackCenter);
  boatFeature = new ol.Feature({
    geometry: new ol.geom.Point(fallbackCoords)
  });
  boatFeature.setStyle(createBoatStyle(0));
  boatVectorSource.addFeature(boatFeature);

  // Create vessel vector layer
  const vesselLayer = new ol.layer.Vector({
    source: boatVectorSource,
    zIndex: 100
  });

  // Create breadcrumb vector layer
  const breadcrumbLayer = new ol.layer.Vector({
    source: breadcrumbSource,
    zIndex: 50
  });

  // Initialize map
  mapInstance = new ol.Map({
    target: container,
    layers: [
      // Base layers
      ...Object.values(baseLayers),
      // Vector Charts basemap (optional, requires token)
      ...(vcLayer ? [vcLayer] : []),
      // Overlay layers (XYZ tiles)
      ...Object.values(overlayLayers),
      // Vector depth contours (zIndex: 40)
      depthLayer,
      // Breadcrumb trail (zIndex: 50)
      breadcrumbLayer,
      // AIS vessel traffic (zIndex: 90)
      ...(aisLayer ? [aisLayer] : []),
      // Own vessel marker (zIndex: 100)
      vesselLayer
    ],
    view: new ol.View({
      center: fallbackCoords,
      zoom: MAP_CONFIG.defaultZoom,
      minZoom: 3,
      maxZoom: 20
    }),
    controls: [], // No default controls
    interactions: [] // No interactions (display-only)
  });

  // Apply pending state if telemetry arrived before map init
  if (pendingState) {
    applyStateToMap(pendingState);
    pendingState = null;
  }

  // Expose control functions globally for modal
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

  console.log('OpenLayers map initialized with', Object.keys(baseLayers).length, 'base layers');
}

export function updateMapFromMavlink(msg = {}) {
  const lat = Number(msg.gps_lat_deg);
  const lng = Number(msg.gps_lng_deg);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return;
  }

  const headingRaw = Number(msg.heading_deg ?? msg.imu_yaw_deg);
  const heading = Number.isFinite(headingRaw) ? headingRaw : null;
  const state = { lat, lng, heading };

  if (!mapInstance || !boatFeature) {
    pendingState = state;
    return;
  }

  applyStateToMap(state);
}

export function invalidateMovingMapSize() {
  if (!mapInstance) return;
  // Defer to next frame to let layout/style changes settle before resizing
  requestAnimationFrame(() => {
    try {
      mapInstance.updateSize();
    } catch (err) {
      console.warn('Failed to update map size', err);
    }
  });
}

// Additional exports for external access
export { setBaseLayer, setOverlayVisible, setViewMode, getViewMode, clearBreadcrumb };
