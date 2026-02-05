/**
 * Bare Gauge Binding Module
 * Connects zen settings slot configuration to bare gauge DOM elements.
 *
 * - Reads zen config and applies metric labels/units to bare gauge title/unit elements
 * - Routes incoming telemetry values to the correct bare gauge based on slot config
 * - Hides gauges assigned to "none"
 * - Listens for zen:configChanged to re-apply on settings change
 */

import { getZenConfig, getMetricById, loadButtonsData } from './zen-settings.js';

// ============================================================================
// TELEMETRY KEY MAP
// ============================================================================

/**
 * Maps buttons.json telemetryKey → message field, conversion, display range, precision.
 * 'source' is documentary only (routing is field-based).
 */
const TELEMETRY_KEY_MAP = Object.freeze({
  speed_over_ground: {
    field: 'gps_speed_ms',
    convert: (v) => v * 1.94384,   // m/s → knots
    range: [0, 60],
    precision: 1
  },
  speed_over_water: {
    field: 'gps_speed_ms',          // same source until SOW sensor wired
    convert: (v) => v * 1.94384,
    range: [0, 60],
    precision: 1
  },
  course_over_ground: {
    field: 'gps_heading_deg',
    convert: null,
    range: [0, 360],
    precision: 0
  },
  engine_rpm: {
    field: 'rpm',
    convert: null,
    range: [0, 6000],
    precision: 0
  },
  engine_temp: {
    field: 'engine_oil_temp',
    convert: (c) => c * 9 / 5 + 32, // Celsius → Fahrenheit
    range: [32, 302],
    precision: 0
  },
  fuel_level: {
    field: 'percentage',
    convert: null,
    range: [0, 100],
    precision: 0
  },
  battery_voltage: {
    field: 'volts',
    convert: null,
    range: [11.0, 14.5],
    precision: 1
  },
  op_mode: {
    field: 'ap_mode',
    convert: null,
    range: null,
    precision: null
  },
  depth: {
    field: 'depth_ft',
    convert: null,
    range: [0, 200],
    precision: 1
  },
  active_helm: {
    field: 'joystick_connected',
    convert: (v) => v ? 'Joystick' : 'Autopilot',
    range: null,
    precision: null
  },
  engine_trim: {
    field: 'engine_trim',
    convert: null,
    range: [-100, 100],
    precision: 0
  },
  travel_distance: {
    field: 'home_distance_m',
    convert: (m) => m * 0.000539957, // meters → nautical miles
    range: [0, 50],
    precision: 2
  },
  payload_auth: {
    field: null,
    convert: null,
    range: null,
    precision: null
  },
  status_message: {
    field: null,
    convert: null,
    range: null,
    precision: null
  }
});

// ============================================================================
// STATE
// ============================================================================

const TOTAL_SLOTS = 12;

// Reverse lookup rebuilt on each config change: field → [{ slot, mapEntry }]
let telemetryRouteMap = {};

let initialized = false;

// ============================================================================
// DOM HELPERS
// ============================================================================

/**
 * Get the DOM elements for a bare gauge slot.
 * @param {number} slot - 1 through 12
 * @returns {{ container, title, value, unit, line }|null}
 */
function getBareGaugeElements(slot) {
  const container = document.getElementById(`bare-gauge-${slot}`);
  if (!container) return null;
  return {
    container,
    title: container.querySelector('.bare-gauge-title'),
    value: document.getElementById(`bare-gauge-${slot}-value`),
    unit: document.getElementById(`bare-gauge-${slot}-unit`),
    line: container.querySelector('.bare-gauge-line')
  };
}

/**
 * Set the --bare-gauge-fill CSS variable proportionally.
 * @param {HTMLElement} lineEl - The .bare-gauge-line element
 * @param {number} value - Current value
 * @param {number[]|null} range - [min, max] or null for text-only metrics
 */
function setBareFill(lineEl, value, range) {
  if (!lineEl) return;
  if (!range) {
    lineEl.style.setProperty('--bare-gauge-fill', '0%');
    return;
  }
  const [min, max] = range;
  const num = Number(value);
  if (!Number.isFinite(num) || max === min) {
    lineEl.style.setProperty('--bare-gauge-fill', '0%');
    return;
  }
  const pct = Math.max(0, Math.min(100, ((num - min) / (max - min)) * 100));
  lineEl.style.setProperty('--bare-gauge-fill', `${pct.toFixed(1)}%`);
}

// ============================================================================
// CONFIG APPLICATION
// ============================================================================

/**
 * Read zen config and apply labels, units, visibility to all 12 bare gauges.
 * Rebuilds the telemetry route map.
 */
export function applyZenConfigToBareGauges() {
  const config = getZenConfig();
  telemetryRouteMap = {};

  for (let slot = 1; slot <= TOTAL_SLOTS; slot++) {
    const slotConfig = config.slots?.[slot];
    const els = getBareGaugeElements(slot);
    if (!els) continue;

    // Handle "none" or missing config
    if (!slotConfig || slotConfig.metric === 'none') {
      els.container.dataset.bareMetric = 'none';
      if (els.title) els.title.textContent = '';
      if (els.value) els.value.textContent = '--';
      if (els.unit) els.unit.textContent = '';
      setBareFill(els.line, 0, [0, 100]);
      continue;
    }

    const metricDef = getMetricById(slotConfig.metric);
    if (!metricDef) {
      els.container.dataset.bareMetric = 'none';
      if (els.title) els.title.textContent = '';
      if (els.value) els.value.textContent = '--';
      if (els.unit) els.unit.textContent = '';
      setBareFill(els.line, 0, [0, 100]);
      continue;
    }

    // Apply label (custom label overrides metric label)
    const displayLabel = slotConfig.customLabel?.trim() || metricDef.label || '';
    if (els.title) els.title.textContent = displayLabel;
    if (els.unit) els.unit.textContent = metricDef.unit || '';
    if (els.value) els.value.textContent = '--';
    els.container.dataset.bareMetric = metricDef.id;
    setBareFill(els.line, 0, [0, 100]);

    // Build route map entry
    const telemetryKey = metricDef.telemetryKey;
    if (telemetryKey && TELEMETRY_KEY_MAP[telemetryKey]) {
      const mapEntry = TELEMETRY_KEY_MAP[telemetryKey];
      const field = mapEntry.field;
      if (field) {
        if (!telemetryRouteMap[field]) telemetryRouteMap[field] = [];
        telemetryRouteMap[field].push({ slot, mapEntry });
      }
    }
  }

  reconcileBareGaugeVisibility();
}

// ============================================================================
// TELEMETRY ROUTING
// ============================================================================

/**
 * Route a single telemetry field value to any bound bare gauges.
 * @param {string} field - Raw message field name (e.g. 'gps_speed_ms')
 * @param {*} rawValue - The raw value from the message
 */
function routeTelemetryToBareGauges(field, rawValue) {
  const routes = telemetryRouteMap[field];
  if (!routes) return;

  for (const { slot, mapEntry } of routes) {
    const els = getBareGaugeElements(slot);
    if (!els) continue;

    const displayValue = mapEntry.convert
      ? mapEntry.convert(rawValue)
      : rawValue;

    // Update value text
    if (els.value) {
      if (mapEntry.precision !== null && typeof displayValue === 'number') {
        els.value.textContent = Number.isFinite(displayValue)
          ? displayValue.toFixed(mapEntry.precision)
          : '--';
      } else {
        els.value.textContent = displayValue != null ? String(displayValue) : '--';
      }
    }

    // Update fill bar
    if (mapEntry.range && typeof displayValue === 'number') {
      setBareFill(els.line, displayValue, mapEntry.range);
    }
  }
}

// ============================================================================
// TELEMETRY MESSAGE HANDLERS
// ============================================================================

/** Handle mavlink.state messages */
export function onMavlinkStateForBareGauges(msg) {
  if (msg.gps_speed_ms !== undefined)       routeTelemetryToBareGauges('gps_speed_ms', msg.gps_speed_ms);
  if (msg.gps_heading_deg !== undefined)    routeTelemetryToBareGauges('gps_heading_deg', msg.gps_heading_deg);
  if (msg.home_distance_m !== undefined)    routeTelemetryToBareGauges('home_distance_m', msg.home_distance_m);
  if (msg.ap_mode !== undefined)            routeTelemetryToBareGauges('ap_mode', msg.ap_mode);
  if (msg.joystick_connected !== undefined) routeTelemetryToBareGauges('joystick_connected', msg.joystick_connected);
  if (msg.depth_ft !== undefined)           routeTelemetryToBareGauges('depth_ft', msg.depth_ft);
}

/** Handle control.state messages */
export function onControlStateForBareGauges(msg) {
  if (msg.rpm !== undefined)          routeTelemetryToBareGauges('rpm', msg.rpm);
  if (msg.engine_trim !== undefined)  routeTelemetryToBareGauges('engine_trim', msg.engine_trim);
}

/** Handle relay.voltage messages */
export function onRelayVoltageForBareGauges(msg) {
  if (msg.volts !== undefined) routeTelemetryToBareGauges('volts', msg.volts);
}

/** Handle engine_params.state messages */
export function onEngineParamsForBareGauges(msg) {
  if (msg.engine_oil_temp !== undefined) routeTelemetryToBareGauges('engine_oil_temp', msg.engine_oil_temp);
}

// ============================================================================
// VISIBILITY
// ============================================================================

/**
 * Reconcile bare gauge visibility.
 * Gauges with metric "none" are hidden via style.display.
 * Works alongside the variant toggle which uses .hidden attribute.
 */
function reconcileBareGaugeVisibility() {
  for (let slot = 1; slot <= TOTAL_SLOTS; slot++) {
    const container = document.getElementById(`bare-gauge-${slot}`);
    if (!container) continue;

    if (container.dataset.bareMetric === 'none') {
      container.style.display = 'none';
    } else {
      container.style.display = '';
    }
  }
}

// ============================================================================
// INITIALIZATION
// ============================================================================

/**
 * Initialize bare gauge binding.
 * Loads metric definitions, applies zen config, sets up event listeners.
 */
export async function initializeBareGaugeBinding() {
  if (initialized) return;
  initialized = true;

  // Load metric definitions from buttons.json
  await loadButtonsData();

  // Apply config to DOM
  applyZenConfigToBareGauges();

  // Re-apply when zen config changes in settings
  window.addEventListener('zen:configChanged', () => {
    applyZenConfigToBareGauges();
  });

  // Re-reconcile visibility when variant toggle changes gauge count
  const block = document.getElementById('bare-gauges-block');
  if (block) {
    const observer = new MutationObserver(() => reconcileBareGaugeVisibility());
    observer.observe(block, { attributes: true, attributeFilter: ['data-bare-variant'] });
  }

  // Expose handlers as window globals (existing __kilo* pattern)
  window.__kiloOnMavlinkStateForBareGauges = onMavlinkStateForBareGauges;
  window.__kiloOnControlStateForBareGauges = onControlStateForBareGauges;
  window.__kiloOnRelayVoltageForBareGauges = onRelayVoltageForBareGauges;
  window.__kiloOnEngineParamsForBareGauges = onEngineParamsForBareGauges;

  console.log('[BareGaugeBinding] Initialized');
}
