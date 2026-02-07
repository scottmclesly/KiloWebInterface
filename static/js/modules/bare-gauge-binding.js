/**
 * Bare Gauge Binding Module
 * Connects zen settings slot configuration to bare gauge DOM elements.
 *
 * - Reads zen config and applies metric labels/units to bare gauge title/unit elements
 * - Routes incoming telemetry values to the correct bare gauge based on slot config
 * - Hides gauges assigned to "none"
 * - Listens for zen:configChanged to re-apply on settings change
 */

import { getZenConfig, getMetricById, getButtonById, loadButtonsData } from './zen-settings.js';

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

// Tracks which slots have buttons: { [slot]: { buttonDef, currentState, buttonEl } }
let zenButtonSlots = {};

let initialized = false;

// ============================================================================
// DOM HELPERS
// ============================================================================

/**
 * Get the DOM elements for a bare gauge slot.
 * @param {number} slot - 1 through 12
 * @returns {{ container, title, value, unit, miniGauge, miniGaugeFill }|null}
 */
function getBareGaugeElements(slot) {
  const container = document.getElementById(`bare-gauge-${slot}`);
  if (!container) return null;
  return {
    container,
    title: container.querySelector('.bare-gauge-title'),
    value: document.getElementById(`bare-gauge-${slot}-value`),
    unit: document.getElementById(`bare-gauge-${slot}-unit`),
    miniGauge: container.querySelector('.bare-mini-gauge'),
    miniGaugeFill: container.querySelector('.bare-mini-gauge-fill')
  };
}

/**
 * Set the bare-mini-gauge-fill width proportionally.
 * @param {HTMLElement} fillEl - The .bare-mini-gauge-fill element
 * @param {number} value - Current value
 * @param {number[]|null} range - [min, max] or null for text-only metrics
 */
function setBareFill(fillEl, value, range) {
  if (!fillEl) return;
  if (!range) {
    fillEl.style.width = '0%';
    return;
  }
  const [min, max] = range;
  const num = Number(value);
  if (!Number.isFinite(num) || max === min) {
    fillEl.style.width = '0%';
    return;
  }
  const pct = Math.max(0, Math.min(100, ((num - min) / (max - min)) * 100));
  fillEl.style.width = `${pct.toFixed(1)}%`;
}

// ============================================================================
// BUTTON RENDERING
// ============================================================================

/**
 * Render a button element inside a bare-gauge slot.
 * @param {number} slot - Slot number (1-12)
 * @param {object} buttonDef - Button definition from buttons.json
 * @param {string} displayLabel - Label to show on button
 * @returns {HTMLButtonElement|null}
 */
function renderButtonInSlot(slot, buttonDef, displayLabel) {
  const container = document.getElementById(`bare-gauge-${slot}`);
  if (!container) return null;

  container.dataset.bareType = 'button';
  container.dataset.bareMetric = buttonDef.id;

  const existing = container.querySelector('.zen-slot-btn');
  if (existing) existing.remove();

  const btn = document.createElement('button');
  btn.className = 'zen-slot-btn';
  btn.type = 'button';
  btn.dataset.zenButtonId = buttonDef.id;
  btn.dataset.zenSlot = String(slot);

  if (buttonDef.icon) {
    const icon = document.createElement('img');
    icon.className = 'zen-btn-icon';
    icon.src = buttonDef.icon;
    icon.alt = '';
    icon.draggable = false;
    btn.appendChild(icon);
  }

  const label = document.createElement('span');
  label.className = 'zen-btn-label';
  label.textContent = displayLabel;
  btn.appendChild(label);

  container.appendChild(btn);
  return btn;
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
  zenButtonSlots = {};
  const block = document.getElementById('bare-gauges-block');
  const legacyScale = block?.dataset?.bareScale === 'legacy';
  const leftSlots = [1, 3, 5, 7, 9, 11];
  const rightSlots = [2, 4, 6, 8, 10, 12];

  const isSlotConfigured = (slotConfig) => {
    if (!slotConfig) return false;
    if (slotConfig.type === 'button') return Boolean(slotConfig.button);
    return Boolean(slotConfig.metric && slotConfig.metric !== 'none');
  };
  const isSlotEnabled = (slotConfig) => {
    if (!slotConfig) return false;
    if (typeof slotConfig.enabled === 'boolean') return slotConfig.enabled;
    return isSlotConfigured(slotConfig);
  };

  const buildLegacyMap = (slots) => {
    const activeSlots = slots.filter((slot) => isSlotEnabled(config.slots?.[slot]));
    return slots.reduce((acc, targetSlot, idx) => {
      const sourceSlot = activeSlots[idx];
      if (sourceSlot) acc[targetSlot] = sourceSlot;
      return acc;
    }, {});
  };

  const legacyMap = legacyScale
    ? { ...buildLegacyMap(leftSlots), ...buildLegacyMap(rightSlots) }
    : null;

  for (let slot = 1; slot <= TOTAL_SLOTS; slot++) {
    const sourceSlot = legacyMap ? legacyMap[slot] : slot;
    const slotConfig = sourceSlot ? config.slots?.[sourceSlot] : null;
    const els = getBareGaugeElements(slot);
    if (!els) continue;
    const slotEnabled = legacyScale ? Boolean(sourceSlot) : isSlotEnabled(slotConfig);
    els.container.dataset.bareSlotActive = slotEnabled ? 'true' : 'false';

    // Clean up any existing button in this slot
    const existingBtn = els.container.querySelector('.zen-slot-btn');
    if (existingBtn) existingBtn.remove();
    els.container.dataset.bareType = '';

    if (legacyScale && !slotEnabled) {
      els.container.dataset.bareMetric = 'none';
      if (els.title) els.title.textContent = '';
      if (els.value) els.value.textContent = '--';
      if (els.unit) els.unit.textContent = '';
      setBareFill(els.miniGaugeFill, 0, [0, 100]);
      continue;
    }

    // ===== Handle button slots =====
    if (slotConfig?.type === 'button' && slotConfig.button) {
      const buttonDef = getButtonById(slotConfig.button);
      if (!buttonDef) {
        els.container.dataset.bareMetric = 'none';
        if (els.title) els.title.textContent = '';
        if (els.value) els.value.textContent = '--';
        if (els.unit) els.unit.textContent = '';
        setBareFill(els.miniGaugeFill, 0, [0, 100]);
        continue;
      }

      const displayLabel = slotConfig.customLabel?.trim() || buttonDef.label || '';
      const btnEl = renderButtonInSlot(slot, buttonDef, displayLabel);
      if (btnEl) {
        zenButtonSlots[slot] = { buttonDef, currentState: 0, buttonEl: btnEl };
        btnEl.addEventListener('click', () => handleZenButtonClick(slot, buttonDef, btnEl));
      }
      continue;
    }

    // ===== Handle metric slots (unchanged) =====
    if (!slotConfig || slotConfig.metric === 'none') {
      els.container.dataset.bareMetric = 'none';
      if (els.title) els.title.textContent = '';
      if (els.value) els.value.textContent = '--';
      if (els.unit) els.unit.textContent = '';
      setBareFill(els.miniGaugeFill, 0, [0, 100]);
      continue;
    }

    const metricDef = getMetricById(slotConfig.metric);
    if (!metricDef) {
      els.container.dataset.bareMetric = 'none';
      if (els.title) els.title.textContent = '';
      if (els.value) els.value.textContent = '--';
      if (els.unit) els.unit.textContent = '';
      setBareFill(els.miniGaugeFill, 0, [0, 100]);
      continue;
    }

    // Apply label (custom label overrides metric label)
    const displayLabel = slotConfig.customLabel?.trim() || metricDef.label || '';
    if (els.title) els.title.textContent = displayLabel;
    if (els.unit) els.unit.textContent = metricDef.unit || '';
    if (els.value) els.value.textContent = '--';
    els.container.dataset.bareMetric = metricDef.id;
    setBareFill(els.miniGaugeFill, 0, [0, 100]);

    // Hide mini-gauge bar if showBar is disabled for this slot
    if (els.miniGauge) {
      els.miniGauge.style.display = slotConfig.showBar !== false ? '' : 'none';
    }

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
      setBareFill(els.miniGaugeFill, displayValue, mapEntry.range);
    }
  }
}

// ============================================================================
// ZEN BUTTON CLICK HANDLERS
// ============================================================================

/**
 * Dispatch the correct action when a zen slot button is clicked.
 */
function handleZenButtonClick(slot, buttonDef, btnEl) {
  const action = buttonDef.action;
  if (!action) return;

  switch (action.type) {
    case 'm20relay.set':
      handleM20RelayAction(slot, buttonDef, btnEl, action);
      break;
    case 'm20relay.navlights':
      handleNavLightsAction(slot, buttonDef, btnEl, action);
      break;
    case 'modal.open':
      handleModalAction(action);
      break;
    case 'drawer.open':
      handleDrawerAction(action);
      break;
    case 'kill.all':
      handleKillAllAction(buttonDef);
      break;
    case 'payload.release':
      handlePayloadAction(buttonDef, action);
      break;
    case 'camera.toggle':
      handleCameraToggleAction(slot, btnEl);
      break;
    case 'ais.set':
      handleAisAction(slot, buttonDef, btnEl);
      break;
    default:
      console.warn(`[BareGaugeBinding] Unknown action type: ${action.type}`);
  }
}

function handleM20RelayAction(slot, buttonDef, btnEl, action) {
  if (!window.ws || window.ws.readyState !== WebSocket.OPEN) return;
  const slotState = zenButtonSlots[slot];
  if (!slotState) return;

  if (buttonDef.type === 'toggle') {
    const newState = slotState.currentState === 0 ? 1 : 0;
    const payload = { type: 'm20relay.set', bank: action.bank, switch: action.switch, state: newState };
    window.ws.send(JSON.stringify(payload));
    console.log('[ZenButton] Sent:', payload);
    slotState.currentState = newState;
    btnEl.classList.toggle('zen-btn-active', newState === 1);
  } else if (buttonDef.type === 'momentary') {
    const payload = { type: 'm20relay.set', bank: action.bank, switch: action.switch, state: 1 };
    window.ws.send(JSON.stringify(payload));
    console.log('[ZenButton] Sent:', payload);
    btnEl.classList.add('zen-btn-flash');
    setTimeout(() => btnEl.classList.remove('zen-btn-flash'), 250);
  }
}

function handleNavLightsAction(slot, buttonDef, btnEl, action) {
  if (!window.ws || window.ws.readyState !== WebSocket.OPEN) return;
  const slotState = zenButtonSlots[slot];
  if (!slotState) return;

  const states = buttonDef.states || ['off', 'anchor', 'all'];
  const currentIdx = slotState.currentState || 0;
  const nextIdx = (currentIdx + 1) % states.length;
  const nextMode = states[nextIdx];

  let anchorState = 0, navState = 0;
  if (nextMode === 'anchor') { anchorState = 1; }
  else if (nextMode === 'all' || nextMode === 'nav') { anchorState = 1; navState = 1; }

  const payload1 = { type: 'm20relay.set', bank: action.bank, switch: action.anchorSwitch, state: anchorState };
  const payload2 = { type: 'm20relay.set', bank: action.bank, switch: action.navSwitch, state: navState };
  window.ws.send(JSON.stringify(payload1));
  window.ws.send(JSON.stringify(payload2));
  console.log('[ZenButton] Nav lights:', nextMode);

  slotState.currentState = nextIdx;
  btnEl.classList.toggle('zen-btn-active', nextIdx !== 0);
  const labelEl = btnEl.querySelector('.zen-btn-label');
  if (labelEl) {
    const baseLabel = buttonDef.label || '';
    labelEl.textContent = nextIdx === 0 ? baseLabel : `${baseLabel} (${nextMode})`;
  }
}

function handleModalAction(action) {
  if (action.modal === 'trim-modal') {
    window.openTrimModal?.();
  } else if (action.modal === 'trim-tabs-modal') {
    const container = document.getElementById('trim-tabs-modal-container');
    const backdrop = document.getElementById('trim-tabs-modal-backdrop');
    if (container) container.style.display = 'block';
    if (backdrop) backdrop.style.display = 'block';
  } else if (action.modal === 'joystick-modal') {
    const trigger = document.getElementById('joystick-trigger');
    if (trigger) trigger.click();
  } else if (action.modal === 'anchor-modal') {
    const trigger = document.getElementById('anchor-modal');
    if (trigger) trigger.click();
  } else {
    console.warn(`[ZenButton] Unknown modal: ${action.modal}`);
  }
}

function handleDrawerAction(action) {
  const tab = document.querySelector(`.drawer-tab[data-tab="${action.tab}"]`);
  if (tab) tab.click();
}

function handleKillAllAction(buttonDef) {
  if (buttonDef.confirm) {
    if (!confirm('Are you sure you want to KILL ALL?')) return;
  }
  const existingBtn = document.getElementById('kill-all-button');
  if (existingBtn) existingBtn.click();
}

function handlePayloadAction(buttonDef, action) {
  if (buttonDef.requiresArm) {
    if (!confirm(`Release ${buttonDef.label}?`)) return;
  }
  const msg = 'STARTMSG' + action.canId + ',' + action.bit + 'ENDMSG';
  fetch('/button-click', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: msg
  }).catch(err => console.error('[ZenButton] Payload release error:', err));
}

function handleCameraToggleAction(slot, btnEl) {
  if (!window.ws || window.ws.readyState !== WebSocket.OPEN) return;
  const slotState = zenButtonSlots[slot];
  if (!slotState) return;
  const newState = slotState.currentState === 0 ? 1 : 0;
  window.ws.send(JSON.stringify({ type: 'camera.toggle', state: newState }));
  slotState.currentState = newState;
  btnEl.classList.toggle('zen-btn-active', newState === 1);
}

function handleAisAction(slot, buttonDef, btnEl) {
  if (!window.ws || window.ws.readyState !== WebSocket.OPEN) return;
  const slotState = zenButtonSlots[slot];
  if (!slotState) return;
  const states = buttonDef.states || ['off', 'silent', 'transmit'];
  const nextIdx = ((slotState.currentState || 0) + 1) % states.length;
  window.ws.send(JSON.stringify({ type: 'ais.set', mode: states[nextIdx] }));
  slotState.currentState = nextIdx;
  btnEl.classList.toggle('zen-btn-active', nextIdx !== 0);
  const labelEl = btnEl.querySelector('.zen-btn-label');
  if (labelEl) labelEl.textContent = `AIS: ${states[nextIdx].toUpperCase()}`;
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

/**
 * Handle m20relay.state messages for zen button slots.
 * Updates visual state of toggle buttons based on incoming relay state.
 */
export function onM20RelayStateForZenButtons(msg) {
  const bank = msg.bank;

  for (const [slot, entry] of Object.entries(zenButtonSlots)) {
    const { buttonDef, buttonEl } = entry;
    if (!buttonDef || !buttonEl) continue;
    const action = buttonDef.action;
    if (!action) continue;

    // Standard m20relay toggle/momentary
    if (action.type === 'm20relay.set' && action.bank === bank) {
      const key = `switch_${action.switch}`;
      if (msg[key] !== undefined) {
        const state = Number(msg[key]);
        if (!Number.isFinite(state)) continue;
        entry.currentState = state;
        if (buttonDef.type === 'toggle') {
          buttonEl.classList.toggle('zen-btn-active', state === 1);
        } else if (buttonDef.type === 'momentary' && state !== 0) {
          buttonEl.classList.add('zen-btn-flash');
          setTimeout(() => buttonEl.classList.remove('zen-btn-flash'), 250);
        }
      }
    }

    // Nav lights special case
    if (action.type === 'm20relay.navlights' && action.bank === bank) {
      const anchorKey = `switch_${action.anchorSwitch}`;
      const navKey = `switch_${action.navSwitch}`;
      if (msg[anchorKey] !== undefined || msg[navKey] !== undefined) {
        const anchorState = Number(msg[anchorKey] ?? 0);
        const navState = Number(msg[navKey] ?? 0);
        let modeIdx = 0;
        if (anchorState === 1 && navState === 1) modeIdx = 2;
        else if (anchorState === 1) modeIdx = 1;
        entry.currentState = modeIdx;
        buttonEl.classList.toggle('zen-btn-active', modeIdx !== 0);
        const labelEl = buttonEl.querySelector('.zen-btn-label');
        const states = buttonDef.states || ['off', 'anchor', 'all'];
        if (labelEl) {
          const baseLabel = buttonDef.label || '';
          labelEl.textContent = modeIdx === 0 ? baseLabel : `${baseLabel} (${states[modeIdx]})`;
        }
      }
    }
  }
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
  const block = document.getElementById('bare-gauges-block');
  const legacyScale = block?.dataset?.bareScale === 'legacy';
  for (let slot = 1; slot <= TOTAL_SLOTS; slot++) {
    const container = document.getElementById(`bare-gauge-${slot}`);
    if (!container) continue;

    if (legacyScale) {
      const slotActive = container.dataset.bareSlotActive !== 'false';
      if (!slotActive) {
        container.style.display = 'none';
        container.hidden = true;
        continue;
      }
      container.hidden = false;
      container.style.display = '';
      continue;
    }

    // Button slots are always visible
    if (container.dataset.bareType === 'button') {
      container.style.display = '';
    } else if (container.dataset.bareMetric === 'none') {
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
    observer.observe(block, { attributes: true, attributeFilter: ['data-bare-variant', 'data-bare-scale'] });
  }

  // Expose handlers as window globals (existing __kilo* pattern)
  window.__kiloOnMavlinkStateForBareGauges = onMavlinkStateForBareGauges;
  window.__kiloOnControlStateForBareGauges = onControlStateForBareGauges;
  window.__kiloOnRelayVoltageForBareGauges = onRelayVoltageForBareGauges;
  window.__kiloOnEngineParamsForBareGauges = onEngineParamsForBareGauges;
  window.__kiloOnM20RelayStateForZenButtons = onM20RelayStateForZenButtons;

  console.log('[BareGaugeBinding] Initialized');
}
