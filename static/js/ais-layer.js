/**
 * AIS Vessel Layer Manager for MapboxGL JS
 *
 * Manages AIS target visualization on the map including:
 * - GeoJSON source with circle + symbol layers
 * - Color coding by vessel type
 * - Stale target pruning and dimming
 * - Layer visibility toggle
 */

// ============================================================================
// CONFIGURATION
// ============================================================================

const AIS_CONFIG = Object.freeze({
  sourceId: 'ais-targets',
  circleLayerId: 'ais-vessel-circles',
  labelLayerId: 'ais-vessel-labels',

  // Stale target timeout (visual dimming, backend handles actual pruning)
  staleTimeoutMs: 600000, // 10 minutes default

  // Vessel type color mapping (AIS ship type codes)
  typeColors: Object.freeze({
    cargo: '#4CAF50',
    tanker: '#FF5722',
    passenger: '#2196F3',
    fishing: '#9C27B0',
    tug: '#795548',
    pleasure: '#00BCD4',
    highSpeed: '#F44336',
    sar: '#FFEB3B',
    military: '#607D8B',
    sailing: '#8BC34A',
    default: '#9E9E9E',
  }),

  storageKey: 'kiloAISConfig',
});

// ============================================================================
// STATE
// ============================================================================

let mapRef = null;           // Reference to the mapboxgl.Map instance
let aisTargets = new Map();  // mmsi -> { data, lastUpdate }
let lastPruneTime = 0;
let staleTimeoutMs = AIS_CONFIG.staleTimeoutMs;
let aisVisible = true;
let layerAdded = false;

// ============================================================================
// VESSEL TYPE HELPERS
// ============================================================================

function getVesselTypeCategory(shipType) {
  if (shipType >= 70 && shipType <= 79) return 'cargo';
  if (shipType >= 80 && shipType <= 89) return 'tanker';
  if (shipType >= 60 && shipType <= 69) return 'passenger';
  if (shipType === 30) return 'fishing';
  if ([31, 32, 52].includes(shipType)) return 'tug';
  if (shipType === 36) return 'sailing';
  if (shipType === 37) return 'pleasure';
  if (shipType >= 40 && shipType <= 49) return 'highSpeed';
  if (shipType === 51) return 'sar';
  if (shipType === 35) return 'military';
  return 'default';
}

function getVesselColor(shipType) {
  const category = getVesselTypeCategory(shipType);
  return AIS_CONFIG.typeColors[category] || AIS_CONFIG.typeColors.default;
}

function getVesselTypeName(shipType) {
  const category = getVesselTypeCategory(shipType);
  const names = {
    cargo: 'Cargo', tanker: 'Tanker', passenger: 'Passenger',
    fishing: 'Fishing', tug: 'Tug/Pilot', sailing: 'Sailing',
    pleasure: 'Pleasure', highSpeed: 'High-Speed', sar: 'SAR',
    military: 'Military', default: 'Vessel',
  };
  return names[category] || 'Vessel';
}

// ============================================================================
// LAYER MANAGEMENT
// ============================================================================

/**
 * Create AIS source and layers on the given MapboxGL map instance.
 * Called during initial map load and after every style change.
 * @param {mapboxgl.Map} map - The MapboxGL map instance
 */
function createAISLayer(map) {
  if (!map) return;
  mapRef = map;

  // Don't add if source already exists (e.g., if style didn't change)
  if (map.getSource(AIS_CONFIG.sourceId)) return;

  map.addSource(AIS_CONFIG.sourceId, {
    type: 'geojson',
    data: buildGeoJSON()
  });

  // Circle layer for vessel markers
  map.addLayer({
    id: AIS_CONFIG.circleLayerId,
    type: 'circle',
    source: AIS_CONFIG.sourceId,
    layout: {
      visibility: aisVisible ? 'visible' : 'none'
    },
    paint: {
      'circle-radius': [
        'case',
        ['get', 'isStale'], 6,
        8
      ],
      'circle-color': ['get', 'color'],
      'circle-opacity': [
        'case',
        ['get', 'isStale'], 0.4,
        0.9
      ],
      'circle-stroke-width': 1,
      'circle-stroke-color': [
        'case',
        ['get', 'isStale'], 'rgba(0,0,0,0.3)',
        'rgba(0,0,0,0.8)'
      ]
    }
  });

  // Label layer for vessel names
  map.addLayer({
    id: AIS_CONFIG.labelLayerId,
    type: 'symbol',
    source: AIS_CONFIG.sourceId,
    layout: {
      visibility: aisVisible ? 'visible' : 'none',
      'text-field': ['get', 'name'],
      'text-size': 10,
      'text-offset': [0, -1.5],
      'text-anchor': 'bottom',
      'text-optional': true,
      'text-allow-overlap': false,
      'icon-allow-overlap': true,
      'text-rotation-alignment': 'viewport',
      'text-pitch-alignment': 'viewport'
    },
    paint: {
      'text-color': '#ffffff',
      'text-halo-color': '#000000',
      'text-halo-width': 2,
      'text-opacity': [
        'case',
        ['get', 'isStale'], 0.4,
        1.0
      ]
    }
  });

  layerAdded = true;
}

/**
 * Restore AIS layers after a style change. Re-adds source and layers,
 * then refreshes with current target data.
 * @param {mapboxgl.Map} map - The MapboxGL map instance
 */
function restoreAISLayer(map) {
  if (!map) return;
  mapRef = map;
  layerAdded = false;
  createAISLayer(map);
}

/**
 * Build GeoJSON FeatureCollection from current AIS targets.
 */
function buildGeoJSON() {
  const now = Date.now();
  const features = [];

  aisTargets.forEach((entry, mmsi) => {
    const t = entry.data;
    if (!Number.isFinite(t.lat) || !Number.isFinite(t.lon)) return;

    features.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [t.lon, t.lat]
      },
      properties: {
        mmsi: mmsi,
        name: t.name || '',
        cog: t.cog || 0,
        sog: t.sog || 0,
        color: getVesselColor(t.ship_type || 0),
        typeName: getVesselTypeName(t.ship_type || 0),
        isStale: (now - entry.lastUpdate) > staleTimeoutMs
      }
    });
  });

  return { type: 'FeatureCollection', features };
}

/**
 * Push current target data to the map source.
 */
function refreshMapSource() {
  if (!mapRef || !layerAdded) return;
  const src = mapRef.getSource(AIS_CONFIG.sourceId);
  if (src) {
    src.setData(buildGeoJSON());
  }
}

// ============================================================================
// TARGET MANAGEMENT
// ============================================================================

function updateAISTargets(targets) {
  if (!Array.isArray(targets)) return;

  const now = Date.now();

  targets.forEach((target) => {
    if (!target.mmsi || !Number.isFinite(target.lat) || !Number.isFinite(target.lon)) return;
    if (target.lat === 0 && target.lon === 0) return;

    aisTargets.set(target.mmsi, {
      data: target,
      lastUpdate: now,
    });
  });

  // Prune stale targets every 60 seconds
  if (now - lastPruneTime > 60000) {
    pruneStaleTargets();
    lastPruneTime = now;
  }

  refreshMapSource();
}

function pruneStaleTargets() {
  const now = Date.now();
  const staleMMSIs = [];

  aisTargets.forEach((entry, mmsi) => {
    if (now - entry.lastUpdate > staleTimeoutMs) {
      staleMMSIs.push(mmsi);
    }
  });

  staleMMSIs.forEach((mmsi) => aisTargets.delete(mmsi));

  if (staleMMSIs.length > 0) {
    console.log(`[AIS] Pruned ${staleMMSIs.length} stale targets`);
  }
}

function setAISLayerVisible(visible) {
  aisVisible = visible;
  if (!mapRef) return;

  const vis = visible ? 'visible' : 'none';
  if (mapRef.getLayer(AIS_CONFIG.circleLayerId)) {
    mapRef.setLayoutProperty(AIS_CONFIG.circleLayerId, 'visibility', vis);
  }
  if (mapRef.getLayer(AIS_CONFIG.labelLayerId)) {
    mapRef.setLayoutProperty(AIS_CONFIG.labelLayerId, 'visibility', vis);
  }
  console.log(`[AIS] Layer visibility: ${visible}`);
}

function getAISLayerVisible() {
  return aisVisible;
}

function getAISTargetCount() {
  return aisTargets.size;
}

function getAISTargets() {
  return Array.from(aisTargets.values()).map((entry) => entry.data);
}

function getAISTarget(mmsi) {
  const entry = aisTargets.get(mmsi);
  return entry ? entry.data : null;
}

function clearAISTargets() {
  aisTargets.clear();
  refreshMapSource();
  console.log('[AIS] Cleared all targets');
}

function setAISStaleTimeout(timeoutMinutes) {
  staleTimeoutMs = timeoutMinutes * 60 * 1000;
  console.log(`[AIS] Stale timeout set to ${timeoutMinutes} minutes`);
}

// ============================================================================
// CONFIGURATION PERSISTENCE
// ============================================================================

function loadAISConfig() {
  try {
    const raw = localStorage.getItem(AIS_CONFIG.storageKey);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    console.warn('[AIS] Failed to load config from localStorage:', e);
    return null;
  }
}

function saveAISConfig(config) {
  try {
    localStorage.setItem(AIS_CONFIG.storageKey, JSON.stringify(config));
    return true;
  } catch (e) {
    console.warn('[AIS] Failed to save config to localStorage:', e);
    return false;
  }
}

// ============================================================================
// GLOBAL EXPORTS
// ============================================================================

window.__kiloUpdateAISTargets = updateAISTargets;
window.__kiloSetAISLayerVisible = setAISLayerVisible;
window.__kiloGetAISLayerVisible = getAISLayerVisible;
window.__kiloGetAISTargetCount = getAISTargetCount;
window.__kiloGetAISTargets = getAISTargets;
window.__kiloGetAISTarget = getAISTarget;
window.__kiloClearAISTargets = clearAISTargets;
window.__kiloSetAISStaleTimeout = setAISStaleTimeout;
window.__kiloLoadAISConfig = loadAISConfig;
window.__kiloSaveAISConfig = saveAISConfig;

// ES6 exports for module usage
export {
  createAISLayer,
  restoreAISLayer,
  updateAISTargets,
  setAISLayerVisible,
  getAISLayerVisible,
  getAISTargetCount,
  getAISTargets,
  getAISTarget,
  clearAISTargets,
  setAISStaleTimeout,
  loadAISConfig,
  saveAISConfig,
  getVesselTypeName,
  getVesselColor,
  AIS_CONFIG,
};
