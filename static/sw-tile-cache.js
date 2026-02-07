/**
 * ServiceWorker for caching map tiles offline
 * Kilo USV Control Dashboard
 */

const TILE_CACHE_NAME = 'kilo-map-tiles-v1';
const TILE_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// Tile URL patterns to intercept and cache
const TILE_URL_PATTERNS = [
  /tiles\.openseamap\.org/,
  /tiles\.arcgis\.com/,
  /api\.mapbox\.com\/v4/,
  /api\.mapbox\.com\/styles\/v1/,
  /api\.vectorcharts\.com/
];

/**
 * Check if a URL is a map tile we should cache
 */
function isTileRequest(url) {
  return TILE_URL_PATTERNS.some(pattern => pattern.test(url));
}

/**
 * Install event - skip waiting to activate immediately
 */
self.addEventListener('install', (event) => {
  console.log('[TileCache SW] Installing...');
  self.skipWaiting();
});

/**
 * Activate event - claim clients and clean old caches
 */
self.addEventListener('activate', (event) => {
  console.log('[TileCache SW] Activating...');
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      cleanOldCaches()
    ])
  );
});

/**
 * Clean up old cache versions
 */
async function cleanOldCaches() {
  const cacheNames = await caches.keys();
  const oldCaches = cacheNames.filter(name =>
    name.startsWith('kilo-map-tiles-') && name !== TILE_CACHE_NAME
  );
  return Promise.all(oldCaches.map(name => caches.delete(name)));
}

/**
 * Fetch event - intercept tile requests and serve from cache when available
 */
self.addEventListener('fetch', (event) => {
  const url = event.request.url;

  // Only handle tile requests
  if (!isTileRequest(url)) {
    return;
  }

  event.respondWith(cacheFirstStrategy(event.request));
});

/**
 * Cache-first strategy: return cached response if available, otherwise fetch and cache
 */
async function cacheFirstStrategy(request) {
  const cache = await caches.open(TILE_CACHE_NAME);

  // Try cache first
  const cachedResponse = await cache.match(request);
  if (cachedResponse) {
    // Return cached response, but also refresh in background if stale
    refreshTileInBackground(request, cache);
    return cachedResponse;
  }

  // Not in cache, fetch from network
  try {
    const networkResponse = await fetch(request);

    // Only cache successful responses
    if (networkResponse.ok) {
      // Clone because response can only be consumed once
      cache.put(request, networkResponse.clone());
    }

    return networkResponse;
  } catch (error) {
    console.warn('[TileCache SW] Fetch failed for:', request.url);
    // Return a transparent tile placeholder for failed requests
    return createPlaceholderResponse();
  }
}

/**
 * Refresh a tile in the background if it might be stale
 */
async function refreshTileInBackground(request, cache) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(request, response);
    }
  } catch (error) {
    // Silently fail - we have cached version
  }
}

/**
 * Create a transparent 256x256 tile placeholder
 */
function createPlaceholderResponse() {
  // 1x1 transparent PNG
  const transparentPng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82
  ]);

  return new Response(transparentPng, {
    status: 200,
    statusText: 'OK',
    headers: {
      'Content-Type': 'image/png',
      'Content-Length': transparentPng.length.toString()
    }
  });
}

/**
 * Message handler for pre-caching tiles
 */
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'PRECACHE_TILES') {
    const { tiles, onProgress } = event.data;
    event.waitUntil(precacheTiles(tiles, event.source));
  }

  if (event.data && event.data.type === 'CLEAR_CACHE') {
    event.waitUntil(clearTileCache());
  }

  if (event.data && event.data.type === 'GET_CACHE_SIZE') {
    event.waitUntil(getCacheSize().then(size => {
      event.source.postMessage({ type: 'CACHE_SIZE', size });
    }));
  }
});

/**
 * Pre-cache a list of tile URLs
 */
async function precacheTiles(tileUrls, client) {
  const cache = await caches.open(TILE_CACHE_NAME);
  let completed = 0;
  const total = tileUrls.length;

  for (const url of tileUrls) {
    try {
      // Check if already cached
      const cached = await cache.match(url);
      if (!cached) {
        const response = await fetch(url);
        if (response.ok) {
          await cache.put(url, response);
        }
      }
    } catch (err) {
      console.warn('[TileCache SW] Failed to cache tile:', url);
    }

    completed++;

    // Send progress updates every 10 tiles
    if (completed % 10 === 0 || completed === total) {
      client?.postMessage({
        type: 'PRECACHE_PROGRESS',
        completed,
        total
      });
    }
  }

  client?.postMessage({
    type: 'PRECACHE_COMPLETE',
    total: completed
  });
}

/**
 * Clear all cached tiles
 */
async function clearTileCache() {
  await caches.delete(TILE_CACHE_NAME);
  console.log('[TileCache SW] Cache cleared');
}

/**
 * Get approximate cache size
 */
async function getCacheSize() {
  const cache = await caches.open(TILE_CACHE_NAME);
  const keys = await cache.keys();
  let totalSize = 0;

  for (const request of keys) {
    const response = await cache.match(request);
    if (response) {
      const blob = await response.clone().blob();
      totalSize += blob.size;
    }
  }

  return totalSize;
}
