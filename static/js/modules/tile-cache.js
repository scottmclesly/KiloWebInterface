/**
 * Tile Cache Module
 * Manages ServiceWorker registration and tile pre-caching for offline map support
 */

// ============================================================================
// CONFIGURATION
// ============================================================================

const TILE_CACHE_CONFIG = Object.freeze({
  maxZoom: 18,
  minZoom: 10,
  serviceWorkerPath: '/static/sw-tile-cache.js',
  serviceWorkerScope: '/static/'
});

// Tile URL templates for different basemaps
const TILE_URL_TEMPLATES = Object.freeze({
  cartoDark: 'https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
  cartoVoyager: 'https://a.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
  osm: 'https://a.tile.openstreetmap.org/{z}/{x}/{y}.png',
  esriSatellite: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  openSeaMap: 'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png'
});

// ============================================================================
// STATE
// ============================================================================

let swRegistration = null;
let precacheInProgress = false;

// ============================================================================
// SERVICE WORKER REGISTRATION
// ============================================================================

/**
 * Register the tile cache ServiceWorker
 * @returns {Promise<boolean>} Whether registration was successful
 */
export async function registerTileCacheWorker() {
  if (!('serviceWorker' in navigator)) {
    console.warn('[TileCache] ServiceWorker not supported; offline tile caching disabled');
    return false;
  }

  try {
    swRegistration = await navigator.serviceWorker.register(
      TILE_CACHE_CONFIG.serviceWorkerPath,
      { scope: TILE_CACHE_CONFIG.serviceWorkerScope }
    );

    console.log('[TileCache] ServiceWorker registered successfully');

    // Listen for messages from the ServiceWorker
    navigator.serviceWorker.addEventListener('message', handleServiceWorkerMessage);

    return true;
  } catch (err) {
    console.error('[TileCache] ServiceWorker registration failed:', err);
    return false;
  }
}

/**
 * Handle messages from the ServiceWorker
 */
function handleServiceWorkerMessage(event) {
  const { type, ...data } = event.data || {};

  switch (type) {
    case 'PRECACHE_PROGRESS':
      window.dispatchEvent(new CustomEvent('tilecache:progress', {
        detail: { completed: data.completed, total: data.total }
      }));
      break;

    case 'PRECACHE_COMPLETE':
      precacheInProgress = false;
      window.dispatchEvent(new CustomEvent('tilecache:complete', {
        detail: { total: data.total }
      }));
      break;

    case 'CACHE_SIZE':
      window.dispatchEvent(new CustomEvent('tilecache:size', {
        detail: { size: data.size }
      }));
      break;
  }
}

// ============================================================================
// MISSION EXTENT CALCULATION
// ============================================================================

/**
 * Calculate the bounding extent of a mission based on waypoints
 * @param {Array<{lat: number, lng: number}>} waypoints - Array of waypoint coordinates
 * @returns {Object|null} Extent object with minLat, maxLat, minLng, maxLng
 */
export function calculateMissionExtent(waypoints) {
  if (!waypoints || waypoints.length === 0) return null;

  let minLat = Infinity, maxLat = -Infinity;
  let minLng = Infinity, maxLng = -Infinity;

  for (const wp of waypoints) {
    const lat = Number(wp.lat ?? wp.latitude ?? wp.gps_lat_deg);
    const lng = Number(wp.lng ?? wp.longitude ?? wp.gps_lng_deg);

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
    minLng = Math.min(minLng, lng);
    maxLng = Math.max(maxLng, lng);
  }

  if (!Number.isFinite(minLat)) return null;

  // Add 10% padding
  const latPad = (maxLat - minLat) * 0.1 || 0.01;
  const lngPad = (maxLng - minLng) * 0.1 || 0.01;

  return {
    minLat: minLat - latPad,
    maxLat: maxLat + latPad,
    minLng: minLng - lngPad,
    maxLng: maxLng + lngPad
  };
}

/**
 * Calculate extent around a single point with given radius
 * @param {number} lat - Center latitude
 * @param {number} lng - Center longitude
 * @param {number} radiusKm - Radius in kilometers
 * @returns {Object} Extent object
 */
export function calculatePointExtent(lat, lng, radiusKm = 5) {
  // Approximate degrees per km at given latitude
  const kmPerDegreeLat = 111.32;
  const kmPerDegreeLng = 111.32 * Math.cos(lat * Math.PI / 180);

  const latOffset = radiusKm / kmPerDegreeLat;
  const lngOffset = radiusKm / kmPerDegreeLng;

  return {
    minLat: lat - latOffset,
    maxLat: lat + latOffset,
    minLng: lng - lngOffset,
    maxLng: lng + lngOffset
  };
}

// ============================================================================
// TILE URL GENERATION
// ============================================================================

/**
 * Convert lat/lng to tile coordinates at given zoom level
 */
function latLngToTile(lat, lng, zoom) {
  const n = Math.pow(2, zoom);
  const x = Math.floor((lng + 180) / 360 * n);
  const latRad = lat * Math.PI / 180;
  const y = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n);
  return { x: Math.max(0, Math.min(n - 1, x)), y: Math.max(0, Math.min(n - 1, y)) };
}

/**
 * Generate all tile URLs within an extent for a given zoom range
 * @param {Object} extent - Bounding box
 * @param {string} urlTemplate - URL template with {z}, {x}, {y} placeholders
 * @param {number} minZoom - Minimum zoom level
 * @param {number} maxZoom - Maximum zoom level
 * @returns {Array<string>} Array of tile URLs
 */
function generateTileUrls(extent, urlTemplate, minZoom = TILE_CACHE_CONFIG.minZoom, maxZoom = TILE_CACHE_CONFIG.maxZoom) {
  const urls = [];

  for (let z = minZoom; z <= maxZoom; z++) {
    const topLeft = latLngToTile(extent.maxLat, extent.minLng, z);
    const bottomRight = latLngToTile(extent.minLat, extent.maxLng, z);

    for (let x = topLeft.x; x <= bottomRight.x; x++) {
      for (let y = topLeft.y; y <= bottomRight.y; y++) {
        const url = urlTemplate
          .replace('{z}', z)
          .replace('{x}', x)
          .replace('{y}', y);
        urls.push(url);
      }
    }
  }

  return urls;
}

/**
 * Estimate number of tiles for an extent
 */
export function estimateTileCount(extent, minZoom = TILE_CACHE_CONFIG.minZoom, maxZoom = TILE_CACHE_CONFIG.maxZoom) {
  let count = 0;

  for (let z = minZoom; z <= maxZoom; z++) {
    const topLeft = latLngToTile(extent.maxLat, extent.minLng, z);
    const bottomRight = latLngToTile(extent.minLat, extent.maxLng, z);

    const tilesX = bottomRight.x - topLeft.x + 1;
    const tilesY = bottomRight.y - topLeft.y + 1;
    count += tilesX * tilesY;
  }

  return count;
}

// ============================================================================
// PRE-CACHING API
// ============================================================================

/**
 * Pre-cache tiles for a mission area
 * @param {Object} extent - Bounding box to cache
 * @param {Array<string>} basemapKeys - Which basemaps to cache (default: all)
 * @returns {Promise<number>} Number of tiles queued for caching
 */
export async function precacheMissionArea(extent, basemapKeys = Object.keys(TILE_URL_TEMPLATES)) {
  if (!swRegistration?.active) {
    console.warn('[TileCache] ServiceWorker not ready');
    return 0;
  }

  if (precacheInProgress) {
    console.warn('[TileCache] Pre-cache already in progress');
    return 0;
  }

  precacheInProgress = true;

  // Collect all tile URLs
  const allTileUrls = [];
  for (const key of basemapKeys) {
    const template = TILE_URL_TEMPLATES[key];
    if (template) {
      const urls = generateTileUrls(extent, template);
      allTileUrls.push(...urls);
    }
  }

  // Send to ServiceWorker
  swRegistration.active.postMessage({
    type: 'PRECACHE_TILES',
    tiles: allTileUrls
  });

  return allTileUrls.length;
}

/**
 * Pre-cache tiles around current vessel position
 * @param {number} lat - Current latitude
 * @param {number} lng - Current longitude
 * @param {number} radiusKm - Radius to cache (default: 5km)
 */
export async function precacheCurrentArea(lat, lng, radiusKm = 5) {
  const extent = calculatePointExtent(lat, lng, radiusKm);
  return precacheMissionArea(extent, ['cartoDark']); // Only cache primary basemap
}

/**
 * Clear all cached tiles
 */
export async function clearTileCache() {
  if (!swRegistration?.active) return;

  swRegistration.active.postMessage({ type: 'CLEAR_CACHE' });
}

/**
 * Get current cache size
 */
export async function getCacheSize() {
  if (!swRegistration?.active) return 0;

  swRegistration.active.postMessage({ type: 'GET_CACHE_SIZE' });

  // Wait for response via event
  return new Promise((resolve) => {
    const handler = (event) => {
      resolve(event.detail.size);
      window.removeEventListener('tilecache:size', handler);
    };
    window.addEventListener('tilecache:size', handler);

    // Timeout after 5 seconds
    setTimeout(() => {
      window.removeEventListener('tilecache:size', handler);
      resolve(0);
    }, 5000);
  });
}

/**
 * Format bytes to human readable string
 */
export function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}
