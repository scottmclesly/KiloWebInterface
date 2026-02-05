/**
 * AIS Vessel Layer Manager for OpenLayers
 *
 * Manages AIS target visualization on the map including:
 * - Vector layer with rotatable vessel icons
 * - Color coding by vessel type
 * - Stale target pruning
 * - Layer visibility toggle
 */

/* global ol */

// ============================================================================
// CONFIGURATION
// ============================================================================

const AIS_CONFIG = Object.freeze({
  // Layer configuration
  layerZIndex: 90, // Between breadcrumb (50) and own vessel (100)

  // Stale target timeout (visual dimming, backend handles actual pruning)
  staleTimeoutMs: 600000, // 10 minutes default

  // Icon configuration
  iconRadius: 10,
  iconRadiusSmall: 7,

  // Vessel type color mapping (AIS ship type codes)
  // https://api.vtexplorer.com/docs/ref-aistypes.html
  typeColors: Object.freeze({
    // Cargo (70-79)
    cargo: '#4CAF50', // Green
    // Tanker (80-89)
    tanker: '#FF5722', // Orange
    // Passenger (60-69)
    passenger: '#2196F3', // Blue
    // Fishing (30)
    fishing: '#9C27B0', // Purple
    // Tug (31-32, 52)
    tug: '#795548', // Brown
    // Pleasure craft (36-37)
    pleasure: '#00BCD4', // Cyan
    // High-speed craft (40-49)
    highSpeed: '#F44336', // Red
    // SAR (51)
    sar: '#FFEB3B', // Yellow
    // Military (35)
    military: '#607D8B', // Blue-gray
    // Sailing (36)
    sailing: '#8BC34A', // Light green
    // Default / Unknown
    default: '#9E9E9E', // Gray
  }),

  // localStorage key for AIS settings
  storageKey: 'kiloAISConfig',
});

// ============================================================================
// STATE
// ============================================================================

let aisVectorSource = null;
let aisVectorLayer = null;
let aisTargets = new Map(); // mmsi -> { feature, data, lastUpdate }
let lastPruneTime = 0;
let staleTimeoutMs = AIS_CONFIG.staleTimeoutMs;

// ============================================================================
// VESSEL TYPE HELPERS
// ============================================================================

/**
 * Get vessel category from AIS ship type code.
 * @param {number} shipType - AIS ship type code (0-99)
 * @returns {string} Category name for color lookup
 */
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

/**
 * Get color for vessel based on ship type.
 * @param {number} shipType - AIS ship type code
 * @returns {string} Hex color code
 */
function getVesselColor(shipType) {
  const category = getVesselTypeCategory(shipType);
  return AIS_CONFIG.typeColors[category] || AIS_CONFIG.typeColors.default;
}

/**
 * Get human-readable vessel type name.
 * @param {number} shipType - AIS ship type code
 * @returns {string} Type name
 */
function getVesselTypeName(shipType) {
  const category = getVesselTypeCategory(shipType);
  const names = {
    cargo: 'Cargo',
    tanker: 'Tanker',
    passenger: 'Passenger',
    fishing: 'Fishing',
    tug: 'Tug/Pilot',
    sailing: 'Sailing',
    pleasure: 'Pleasure',
    highSpeed: 'High-Speed',
    sar: 'SAR',
    military: 'Military',
    default: 'Vessel',
  };
  return names[category] || 'Vessel';
}

// ============================================================================
// STYLE FACTORY
// ============================================================================

/**
 * Create OpenLayers style for an AIS vessel.
 * Uses a triangle shape rotated by COG, colored by ship type.
 *
 * @param {object} target - AIS target data
 * @param {boolean} isSelected - Whether the target is selected/hovered
 * @returns {ol.style.Style} OpenLayers style
 */
function createAISVesselStyle(target, isSelected = false) {
  const color = getVesselColor(target.ship_type || 0);
  const rotation = Number.isFinite(target.cog) ? (target.cog * Math.PI) / 180 : 0;

  // Calculate age for opacity (dim stale targets)
  const age = Date.now() - (target.timestamp || 0) * 1000;
  const isStale = age > staleTimeoutMs;
  const opacity = isStale ? 0.4 : 1.0;

  // Adjust size based on selection state
  const radius = isSelected ? AIS_CONFIG.iconRadius + 4 : AIS_CONFIG.iconRadius;
  const strokeWidth = isSelected ? 2 : 1;

  // Create triangle pointing up (will be rotated by COG)
  const style = new ol.style.Style({
    image: new ol.style.RegularShape({
      points: 3,
      radius: radius,
      rotation: rotation,
      fill: new ol.style.Fill({
        color: hexToRgba(color, opacity),
      }),
      stroke: new ol.style.Stroke({
        color: isStale ? 'rgba(0,0,0,0.3)' : 'rgba(0,0,0,0.8)',
        width: strokeWidth,
      }),
    }),
  });

  // Add vessel name label if selected or zoomed in
  if (isSelected && target.name) {
    style.setText(
      new ol.style.Text({
        text: target.name,
        font: '12px sans-serif',
        offsetY: -20,
        fill: new ol.style.Fill({ color: '#ffffff' }),
        stroke: new ol.style.Stroke({ color: '#000000', width: 3 }),
        padding: [2, 4, 2, 4],
      })
    );
  }

  return style;
}

/**
 * Style function for the AIS layer.
 * @param {ol.Feature} feature - OpenLayers feature
 * @returns {ol.style.Style} Style for the feature
 */
function aisStyleFunction(feature) {
  const aisData = feature.get('aisData');
  const isSelected = feature.get('selected') || false;
  return createAISVesselStyle(aisData, isSelected);
}

/**
 * Convert hex color to rgba with opacity.
 * @param {string} hex - Hex color code
 * @param {number} opacity - Opacity (0-1)
 * @returns {string} RGBA color string
 */
function hexToRgba(hex, opacity) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

// ============================================================================
// LAYER MANAGEMENT
// ============================================================================

/**
 * Create the AIS vector layer.
 * @returns {ol.layer.Vector} OpenLayers vector layer
 */
function createAISLayer() {
  aisVectorSource = new ol.source.Vector({
    features: [],
  });

  aisVectorLayer = new ol.layer.Vector({
    source: aisVectorSource,
    style: aisStyleFunction,
    visible: true, // Default visible
    zIndex: AIS_CONFIG.layerZIndex,
    properties: {
      layerKey: 'ais',
      title: 'AIS Vessels',
    },
  });

  return aisVectorLayer;
}

/**
 * Update AIS targets from backend broadcast.
 * @param {Array} targets - Array of AIS target objects
 */
function updateAISTargets(targets) {
  if (!aisVectorSource || !Array.isArray(targets)) {
    return;
  }

  const now = Date.now();
  const updatedMMSIs = new Set();

  targets.forEach((target) => {
    // Validate required fields
    if (!target.mmsi || !Number.isFinite(target.lat) || !Number.isFinite(target.lon)) {
      return;
    }

    // Skip invalid coordinates
    if (target.lat === 0 && target.lon === 0) {
      return;
    }

    updatedMMSIs.add(target.mmsi);

    // Transform to map projection (Web Mercator)
    const coords = ol.proj.fromLonLat([target.lon, target.lat]);

    const existing = aisTargets.get(target.mmsi);

    if (existing) {
      // Update existing feature
      existing.feature.getGeometry().setCoordinates(coords);
      existing.feature.set('aisData', target);
      existing.lastUpdate = now;
      existing.data = target;
      existing.feature.changed(); // Trigger style refresh
    } else {
      // Create new feature
      const feature = new ol.Feature({
        geometry: new ol.geom.Point(coords),
        aisData: target,
        mmsi: target.mmsi,
      });

      aisTargets.set(target.mmsi, {
        feature: feature,
        data: target,
        lastUpdate: now,
      });

      aisVectorSource.addFeature(feature);
    }
  });

  // Prune stale targets (every 60 seconds)
  if (now - lastPruneTime > 60000) {
    pruneStaleTargets();
    lastPruneTime = now;
  }
}

/**
 * Remove targets that haven't been updated recently.
 */
function pruneStaleTargets() {
  const now = Date.now();
  const staleMMSIs = [];

  aisTargets.forEach((entry, mmsi) => {
    const age = now - entry.lastUpdate;
    if (age > staleTimeoutMs) {
      staleMMSIs.push(mmsi);
    }
  });

  staleMMSIs.forEach((mmsi) => {
    const entry = aisTargets.get(mmsi);
    if (entry) {
      aisVectorSource.removeFeature(entry.feature);
      aisTargets.delete(mmsi);
    }
  });

  if (staleMMSIs.length > 0) {
    console.log(`[AIS] Pruned ${staleMMSIs.length} stale targets`);
  }
}

/**
 * Set AIS layer visibility.
 * @param {boolean} visible - Whether to show the layer
 */
function setAISLayerVisible(visible) {
  if (aisVectorLayer) {
    aisVectorLayer.setVisible(visible);
    console.log(`[AIS] Layer visibility: ${visible}`);
  }
}

/**
 * Get AIS layer visibility state.
 * @returns {boolean} True if layer is visible
 */
function getAISLayerVisible() {
  return aisVectorLayer?.getVisible() ?? false;
}

/**
 * Get the AIS vector layer instance.
 * @returns {ol.layer.Vector|null} The layer or null
 */
function getAISLayer() {
  return aisVectorLayer;
}

/**
 * Get current target count.
 * @returns {number} Number of active targets
 */
function getAISTargetCount() {
  return aisTargets.size;
}

/**
 * Get all current targets as array.
 * @returns {Array} Array of target data objects
 */
function getAISTargets() {
  return Array.from(aisTargets.values()).map((entry) => entry.data);
}

/**
 * Get a specific target by MMSI.
 * @param {number} mmsi - MMSI to look up
 * @returns {object|null} Target data or null
 */
function getAISTarget(mmsi) {
  const entry = aisTargets.get(mmsi);
  return entry ? entry.data : null;
}

/**
 * Clear all AIS targets from the layer.
 */
function clearAISTargets() {
  if (aisVectorSource) {
    aisVectorSource.clear();
    aisTargets.clear();
    console.log('[AIS] Cleared all targets');
  }
}

/**
 * Update the stale timeout value.
 * @param {number} timeoutMinutes - Timeout in minutes
 */
function setAISStaleTimeout(timeoutMinutes) {
  staleTimeoutMs = timeoutMinutes * 60 * 1000;
  console.log(`[AIS] Stale timeout set to ${timeoutMinutes} minutes`);
}

// ============================================================================
// CONFIGURATION PERSISTENCE
// ============================================================================

/**
 * Load AIS configuration from localStorage.
 * @returns {object|null} Stored configuration or null
 */
function loadAISConfig() {
  try {
    const raw = localStorage.getItem(AIS_CONFIG.storageKey);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    console.warn('[AIS] Failed to load config from localStorage:', e);
    return null;
  }
}

/**
 * Save AIS configuration to localStorage.
 * @param {object} config - Configuration to save
 * @returns {boolean} Success
 */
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

// Expose for websocket.js and other modules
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
  updateAISTargets,
  setAISLayerVisible,
  getAISLayerVisible,
  getAISLayer,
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
