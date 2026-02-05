// ============================================================================
// GAMEPAD HANDLER MODULE - JOYSTICK SCHEMAS & PILOT HOLD
// ============================================================================

import { handleStatusIndicator, setZenThrottle, setZenRudder, updateZenGaugeIdValue } from './ui-telemetry.js';

// ============================================================================
// CONFIGURATION
// ============================================================================
export const GAMEPAD_CONFIG = {
    gearNeutralBand: { min: -10, max: 10 }, // throttle percent treated as neutral (-100 to 100)
    gearReleaseDeadzone: 0.05, // normalized axis magnitude needed to unlock pilot-hold (0–1)
    deadzone: 0.15, // normalized axis deadband for noisy sticks (0–1)
    throttleSensitivity: 2.5, // multiplier applied to throttle axis deltas
    steeringSensitivity: 3.0, // multiplier applied to steering axis deltas
    throttleLimitPercent: 100, // legacy: absolute throttle command when stick is fully deflected (0–100)
    throttleForwardLimitPercent: 100, // forward throttle command at full deflection (0–100)
    throttleReverseLimitPercent: 100, // reverse throttle command at full deflection (0–100)
    throttleOffsetPercent: 1, // minimum offset applied in forward/reverse to avoid 0% throttle (0–100)
    steeringLimitPercent: 100, // absolute steering command when stick is fully deflected (0–100)
    trimRate: 1, // percent-per-frame change when adjusting engine trim
    listingRate: 1, // percent-per-frame change when adjusting listing trim
    throttleVisualHalfPercent: 47.5, // percent span from neutral to track edge in the throttle UI
    throttleNeutralPercent: 50, // percent offset that represents the neutral point visually
    watchdogTimeoutMs: 3000, // max gap between controller samples before showing warning (ms)
    joystickIndicatorHideMs: 3000, // how long to show the joystick toast after connect (ms)
    gearPopupDurationMs: 500, // duration of the gear overlay animation (ms)
    vibration: {
        durationMs: 200, // rumble duration (ms)
        weakMagnitude: 0.5, // weak-rumble strength (0–1)
        strongMagnitude: 0.5 // strong-rumble strength (0–1)
    },
    throttleCollapseDelayMs: 1000, // idle time before auto-collapsing the throttle detail (ms)
    trimModalTimeoutMs: 1500, // inactivity timeout for the trim modal (ms)
    listingModalTimeoutMs: 500, // inactivity timeout for the listing modal (ms)
    axisRampMinPercentPerFrame: 0.5, // minimum percent change applied per frame when easing sticks
    pollFallbackDeltaMs: 16, // delta-time fallback (ms) when no previous poll timestamp exists
    rudderMaxDegrees: 35, // visual rudder deflection range in degrees
    statUpdateBlipMs: 300, // duration the telemetry stat highlight remains visible (ms)
    trimIndicatorBaseDeg: -15, // trim indicator baseline angle (deg)
    trimIndicatorSpanDeg: 30 // trim indicator arc sweep (deg)
};

if (typeof window !== 'undefined') {
    window.__kiloGamepadConfig = GAMEPAD_CONFIG;
}

const RUDDER_POINTER_ORIGIN = Object.freeze({ x: 144, y: 0 });

const JOYSTICK_PREFS_STORAGE_KEY = 'joystickPrefs';
const JOYSTICK_SCHEMA_ALLOWED = new Set(['springy', 'sticky', 'pilot-hold']);
const JOYSTICK_SCHEMA_DEFAULTS = Object.freeze({
    throttle: 'pilot-hold', // 'springy' | 'sticky' | 'pilot-hold'
    steering: 'pilot-hold'
});
const joystickSchemaState = {
    throttle: JOYSTICK_SCHEMA_DEFAULTS.throttle,
    steering: JOYSTICK_SCHEMA_DEFAULTS.steering
};

const PILOT_HOLD_BUTTONS = Object.freeze({
    throttle: 10, // Left stick press (L3)
    steering: 11  // Right stick press (R3)
});

const PILOT_HOLD_BASE_SCHEMA = Object.freeze({
    throttle: 'springy',
    steering: 'springy'
});

const SPRINGY_SCHEMA_CONFIG = Object.freeze({
    gearShiftHoldMs: 500,
    gearShiftThreshold: 0.07
});

const AXIS_RAMP_MS = Object.freeze({
    throttle: 3000,
    steering: 3000
});

export const gamepadControlState = {
    throttle: 0,
    steering: 0,
    engine_trim: 0,
    port_trim: 0,
    starboard_trim: 0
};

let steeringFeedbackAvailable = false;
let lastSteeringFeedbackDeg = null;

const pilotHoldState = {
    throttle: { isHeld: false, heldValue: 0 },
    steering: { isHeld: false, heldValue: 0 }
};

function normalizeJoystickSchemaValue(value) {
    if (typeof value !== 'string') return null;
    const normalized = value.toLowerCase().replace(/_/g, '-');
    return JOYSTICK_SCHEMA_ALLOWED.has(normalized) ? normalized : null;
}

function clearPilotHoldState(axis) {
    const state = pilotHoldState[axis];
    if (!state) return;
    state.isHeld = false;
    state.heldValue = 0;
}

function setJoystickSchema(axis, mode, { assumeNormalized = false } = {}) {
    if (!Object.prototype.hasOwnProperty.call(joystickSchemaState, axis)) return false;
    const next = assumeNormalized ? mode : normalizeJoystickSchemaValue(mode);
    if (!next) return false;
    if (joystickSchemaState[axis] === next) return false;
    joystickSchemaState[axis] = next;
    clearPilotHoldState(axis);
    if (axis === 'steering') {
        updatePilotHoldIndicator();
    }
    return true;
}

function applyJoystickSchemaPrefs(prefs = {}, { ensureDefaults = false } = {}) {
    const hasPrefs = prefs && typeof prefs === 'object';
    Object.keys(joystickSchemaState).forEach((axis) => {
        const value = hasPrefs ? normalizeJoystickSchemaValue(prefs[axis]) : null;
        if (value) {
            setJoystickSchema(axis, value, { assumeNormalized: true });
        } else if (ensureDefaults) {
            setJoystickSchema(axis, JOYSTICK_SCHEMA_DEFAULTS[axis], { assumeNormalized: true });
        }
    });
}

function loadJoystickSchemaPrefs() {
    try {
        if (typeof window === 'undefined' || !window.localStorage) return null;
    } catch {
        return null;
    }
    try {
        const raw = window.localStorage.getItem(JOYSTICK_PREFS_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return typeof parsed === 'object' && parsed !== null ? parsed : null;
    } catch (error) {
        console.warn('Failed to read joystick prefs from storage:', error);
        return null;
    }
}

function synchronizeJoystickSchemaPrefs() {
    const stored = loadJoystickSchemaPrefs();
    if (stored) {
        applyJoystickSchemaPrefs(stored, { ensureDefaults: true });
    } else {
        applyJoystickSchemaPrefs(JOYSTICK_SCHEMA_DEFAULTS, { ensureDefaults: true });
    }

    if (typeof window !== 'undefined') {
        window.addEventListener('joystick:configChanged', (event) => {
            applyJoystickSchemaPrefs(event?.detail || {});
        });
    }
}

// Ensure schema state matches persisted toggle selections
synchronizeJoystickSchemaPrefs();

let gamepadIndex = null;
let gearCrossingLockout = false;
let enteredNeutralFrom = null;
let lastThrottleAxis = 0;
let lastSteeringAxis = 0;

const previousButtonStates = new Map();

let springyThrottleGear = 'N';
let springyShiftCandidate = null;
let springyRequiresRecenter = false;

let lastGamepadActivity = Date.now();
let lastPollTimestamp = null;

// ============================================================================
// INITIALIZATION
// ============================================================================
export function initializeGamepadHandler() {
    window.addEventListener('gamepadconnected', (event) => {
        if (gamepadIndex === null) {
            gamepadIndex = event.gamepad.index;
            lastGamepadActivity = Date.now();
            console.log('✅ Gamepad connected at index', gamepadIndex);

            handleStatusIndicator('joystick-indicator', true);

            startGamepadPolling();
        }
    });

    window.addEventListener('gamepaddisconnected', (event) => {
        if (event.gamepad.index === gamepadIndex) {
            console.log('❌ Gamepad disconnected');
            gamepadIndex = null;
            resetSpringyThrottleState();
            gamepadControlState.throttle = 0;
            gamepadControlState.steering = 0;

            handleStatusIndicator('joystick-indicator', false);
        }
    });

    if (navigator.getGamepads) {
        const pads = navigator.getGamepads();
        for (let i = 0; i < pads.length; i++) {
            if (pads[i]) {
                gamepadIndex = i;
                console.log('✅ Gamepad already connected at index', i);
                handleStatusIndicator('joystick-indicator', true);
                startGamepadPolling();
                break;
            }
        }
    }
}

// ============================================================================
// HELPERS
// ============================================================================
function applyDeadzone(value) {
    if (Math.abs(value) < GAMEPAD_CONFIG.deadzone) return 0;
    const sign = Math.sign(value);
    const magnitude = (Math.abs(value) - GAMEPAD_CONFIG.deadzone) / (1 - GAMEPAD_CONFIG.deadzone);
    return sign * magnitude;
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function normalizePercent(value, fallback = 100) {
    const numeric = Number(value);
    const base = Number.isFinite(numeric) ? numeric : fallback;
    return clamp(Math.abs(base), 0, 100);
}

function getAxisLimitPair(axis) {
    if (axis === 'throttle') {
        const legacy = normalizePercent(GAMEPAD_CONFIG.throttleLimitPercent, 100);
        const forward = normalizePercent(GAMEPAD_CONFIG.throttleForwardLimitPercent, legacy);
        const reverse = normalizePercent(GAMEPAD_CONFIG.throttleReverseLimitPercent, legacy);
        return { pos: forward, neg: reverse };
    }

    const limit = normalizePercent(GAMEPAD_CONFIG.steeringLimitPercent, 100);
    return { pos: limit, neg: limit };
}

function getAxisMaxLimit(axis) {
    const { pos, neg } = getAxisLimitPair(axis);
    return Math.max(pos, neg);
}

function clampAxisToLimit(axis, value) {
    const { pos, neg } = getAxisLimitPair(axis);
    const numeric = Number(value);
    const safeValue = Number.isFinite(numeric) ? numeric : 0;
    const bound = safeValue >= 0 ? pos : neg;
    return clamp(safeValue, -bound, bound);
}

function applyThrottleOffset(throttle, gear) {
    const offset = normalizePercent(GAMEPAD_CONFIG.throttleOffsetPercent, 0);
    const safeThrottle = clampAxisToLimit('throttle', throttle);
    if (!offset) return safeThrottle;
    const { pos, neg } = getAxisLimitPair('throttle');

    if (gear === 'F') {
        const adjusted = Math.max(offset, Math.max(0, safeThrottle));
        return clamp(adjusted, 0, pos);
    }
    if (gear === 'R') {
        const adjusted = Math.max(offset, Math.abs(Math.min(0, safeThrottle)));
        return -clamp(adjusted, 0, neg);
    }
    return safeThrottle;
}

function setRudderPointerRotation(pointerEl, angleDeg) {
    if (!pointerEl) return;
    const clampedAngle = clamp(angleDeg, -GAMEPAD_CONFIG.rudderMaxDegrees, GAMEPAD_CONFIG.rudderMaxDegrees);
    const visualAngle = -clampedAngle;
    pointerEl.setAttribute('transform', `rotate(${visualAngle}, ${RUDDER_POINTER_ORIGIN.x}, ${RUDDER_POINTER_ORIGIN.y})`);
}

function updateRudderStatFromDegrees(angleDeg) {
    const steeringValue = document.getElementById('rudder-angle-value');
    if (steeringValue) {
        const rounded = Math.round(angleDeg);
        steeringValue.textContent = rounded;
        const boatStat = document.getElementById('boat-rudder-stat');
        if (boatStat) {
            boatStat.classList.add('updating');
            setTimeout(() => boatStat.classList.remove('updating'), GAMEPAD_CONFIG.statUpdateBlipMs);
        }
    }
}

function formatAxisValue(value) {
    const rounded = Math.round(value);
    return `${rounded > 0 ? '+' : ''}${rounded}`;
}

function getAxisRampDelta(axis, deltaMs) {
    const rampMs = AXIS_RAMP_MS[axis];
    if (!rampMs || rampMs <= 0 || !deltaMs) return Infinity;
    const limit = getAxisMaxLimit(axis);
    return Math.max(GAMEPAD_CONFIG.axisRampMinPercentPerFrame, (deltaMs / rampMs) * limit);
}

function applySpringyCommand(axis, desiredValue, deltaMs) {
    const { pos, neg } = getAxisLimitPair(axis);
    desiredValue = clamp(Math.round(desiredValue), -neg, pos);
    const currentValue = clampAxisToLimit(axis, gamepadControlState[axis]);
    const deltaLimit = getAxisRampDelta(axis, deltaMs);

    let nextValue;
    if (!isFinite(deltaLimit)) {
        nextValue = desiredValue;
    } else {
        const diff = desiredValue - currentValue;
        nextValue = Math.abs(diff) <= deltaLimit ? desiredValue : currentValue + Math.sign(diff) * deltaLimit;
    }

    let roundedNext = Math.round(clamp(nextValue, -neg, pos));
    if (roundedNext === currentValue && desiredValue !== currentValue) {
        roundedNext = clamp(currentValue + Math.sign(desiredValue - currentValue), -neg, pos);
    }
    if (roundedNext === currentValue) return;

    gamepadControlState[axis] = roundedNext;
    if (axis === 'throttle') {
        updateThrottleUI(gamepadControlState.throttle);
    } else if (axis === 'steering') {
        updateSteeringUI(gamepadControlState.steering);
    }
}

function getConfiguredSchema(axis) {
    return joystickSchemaState[axis] ?? 'sticky';
}

function resolveAxisBehavior(axis) {
    const schema = getConfiguredSchema(axis);
    if (schema === 'pilot-hold') {
        return PILOT_HOLD_BASE_SCHEMA[axis] ?? 'sticky';
    }
    return schema;
}

function axisSupportsPilotHold(axis) {
    return getConfiguredSchema(axis) === 'pilot-hold';
}

function isPilotHoldActive(axis) {
    return axisSupportsPilotHold(axis) && pilotHoldState[axis]?.isHeld;
}

function togglePilotHold(axis) {
    const state = pilotHoldState[axis];
    if (!state) return;
    state.isHeld = !state.isHeld;
    if (state.isHeld) {
        state.heldValue = clampAxisToLimit(axis, gamepadControlState[axis] ?? 0);
        console.log(`Pilot Hold: ${axis} locked at ${formatAxisValue(state.heldValue)}`);
    } else {
        console.log(`Pilot Hold: ${axis} released`);
    }

    if (axis === 'steering') {
        updatePilotHoldIndicator();
    }
}

function handleAxisButtons(gamepad, axisInputs) {
    Object.entries(PILOT_HOLD_BUTTONS).forEach(([axis, index]) => {
        const key = `${axis}-${index}`;
        const buttonState = gamepad.buttons[index];
        const isPressed = !!buttonState?.pressed;
        const wasPressed = previousButtonStates.get(key) || false;
        const axisValue = axisInputs[axis] ?? 0;

        if (isPressed && !wasPressed) {
            if (axisSupportsPilotHold(axis)) {
                const state = pilotHoldState[axis];
                if (!state.isHeld) {
                    togglePilotHold(axis);
                } else if (Math.abs(axisValue) <= GAMEPAD_CONFIG.gearReleaseDeadzone) {
                    togglePilotHold(axis);
                } else {
                    console.log(`Pilot Hold: ${axis} release requires centering the stick`);
                }
            } else if (resolveAxisBehavior(axis) === 'sticky') {
                if (axis === 'throttle') {
                    gamepadControlState.throttle = 0;
                    gearCrossingLockout = false;
                    enteredNeutralFrom = null;
                    updateThrottleUI(gamepadControlState.throttle);
                } else if (axis === 'steering') {
                    gamepadControlState.steering = 0;
                    updateSteeringUI(gamepadControlState.steering);
                }
                console.log(`Sticky reset: ${axis} forced to 0 via stick press`);
            }
        }

        previousButtonStates.set(key, isPressed);
    });
}

function ensurePilotHoldIndicatorStyles() {
    if (document.getElementById('pilot-hold-style')) return;
    const style = document.createElement('style');
    style.id = 'pilot-hold-style';
    style.textContent = `
        #rudder-pointer.pilot-hold-active,
        #rudder-pointer.pilot-hold-active * {
            stroke: #ff3333 !important;
            fill: #ff3333 !important;
            stroke-width: 3px !important;
        }
    `;
    document.head.appendChild(style);
}

function updatePilotHoldIndicator() {
    const rudderPointer = document.getElementById('rudder-pointer');
    if (!rudderPointer) return;
    const active = axisSupportsPilotHold('steering') && !!pilotHoldState.steering?.isHeld;
    ensurePilotHoldIndicatorStyles();
    rudderPointer.classList.toggle('pilot-hold-active', active);
}

function getGearFromValue(throttle) {
    const { min, max } = GAMEPAD_CONFIG.gearNeutralBand;
    if (throttle >= min && throttle <= max) return 'N';
    if (throttle > max) return 'F';
    return 'R';
}

function getDisplayedThrottleGear() {
    if (resolveAxisBehavior('throttle') === 'springy') {
        return springyThrottleGear;
    }
    return getGearFromValue(gamepadControlState.throttle);
}

export function getThrottleGearState() {
    return getDisplayedThrottleGear();
}

export function getThrottleCommandWithOffset() {
    const gear = getDisplayedThrottleGear();
    return applyThrottleOffset(gamepadControlState.throttle, gear);
}

function triggerThrottleIndicatorRing(indicator) {
    const ring = indicator?.querySelector('.throttle-ring');
    if (!ring) return;
    ring.classList.remove('animate');
    // force reflow to restart animation
    void ring.offsetWidth;
    ring.classList.add('animate');
    ring.addEventListener('animationend', () => ring.classList.remove('animate'), { once: true });
}

function showGearPopup(gear) {
    const indicator = document.getElementById('throttle-indicator');
    const indicatorText = indicator?.querySelector('.throttle-char');
    if (!indicator || !indicatorText) return;

    delete indicator.dataset.gearHold;
    indicatorText.textContent = gear;
    indicator.style.opacity = '';
    indicator.classList.add('show');
    triggerThrottleIndicatorRing(indicator);
    setTimeout(() => indicator.classList.remove('show'), GAMEPAD_CONFIG.gearPopupDurationMs);
}

function renderGearShiftProgress(gear, progress) {
    const indicator = document.getElementById('throttle-indicator');
    const indicatorText = indicator?.querySelector('.throttle-char');
    if (!indicator || !indicatorText) return;

    indicator.dataset.gearHold = 'true';
    indicatorText.textContent = gear;
    indicator.classList.add('show');
    indicator.style.opacity = `${clamp(progress, 0, 1)}`;
    triggerThrottleIndicatorRing(indicator);
}

function clearGearShiftProgress() {
    const indicator = document.getElementById('throttle-indicator');
    if (!indicator) return;
    indicator.style.opacity = '';
    if (indicator.dataset.gearHold === 'true') {
        delete indicator.dataset.gearHold;
        indicator.classList.remove('show');
    }
}

function vibrateGamepad() {
    if (gamepadIndex === null) return;
    const gamepad = navigator.getGamepads()[gamepadIndex];
    if (gamepad && gamepad.vibrationActuator) {
        gamepad.vibrationActuator.playEffect('dual-rumble', {
            startDelay: 0,
            duration: GAMEPAD_CONFIG.vibration.durationMs,
            weakMagnitude: GAMEPAD_CONFIG.vibration.weakMagnitude,
            strongMagnitude: GAMEPAD_CONFIG.vibration.strongMagnitude
        });
    }
}

function resetSpringyThrottleState() {
    springyThrottleGear = 'N';
    springyShiftCandidate = null;
    springyRequiresRecenter = false;
    clearGearShiftProgress();
}

// ============================================================================
// WATCHDOG
// ============================================================================
function checkGamepadWatchdog() {
    if (gamepadIndex !== null) {
        const now = Date.now();
        if (now - lastGamepadActivity > GAMEPAD_CONFIG.watchdogTimeoutMs) {
            console.warn('⚠️ Gamepad watchdog timeout - attempting reconnect');
            const pads = navigator.getGamepads();
            let found = false;
            for (let i = 0; i < pads.length; i++) {
                if (pads[i]) {
                    gamepadIndex = i;
                    lastGamepadActivity = now;
                    found = true;
                    console.log('✅ Gamepad reconnected at index', i);
                    break;
                }
            }

            if (!found) {
                console.error('❌ Gamepad watchdog - failsafe activated');
                gamepadControlState.throttle = 0;
                gamepadControlState.steering = 0;
                resetSpringyThrottleState();
                gamepadIndex = null;
            }
        }
    }
}

// ============================================================================
// THROTTLE WRAPPER
// ============================================================================
let throttleCollapseTimeout = null;

function expandThrottleWrapper() {
    const wrapper = document.querySelector('.throttle-wrapper');
    if (!wrapper) return;
    wrapper.classList.add('expanded');
    if (throttleCollapseTimeout) clearTimeout(throttleCollapseTimeout);
    throttleCollapseTimeout = setTimeout(() => wrapper.classList.remove('expanded'), GAMEPAD_CONFIG.throttleCollapseDelayMs);
}

// ============================================================================
// POLLING
// ============================================================================
function pollGamepad() {
    checkGamepadWatchdog();

    if (gamepadIndex === null) {
        requestAnimationFrame(pollGamepad);
        return;
    }

    const gamepad = navigator.getGamepads()[gamepadIndex];
    if (!gamepad) {
        requestAnimationFrame(pollGamepad);
        return;
    }

    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const deltaMs = lastPollTimestamp === null
        ? GAMEPAD_CONFIG.pollFallbackDeltaMs
        : Math.max(1, nowPerf - lastPollTimestamp);
    lastPollTimestamp = nowPerf;
    lastGamepadActivity = Date.now();

    const leftStickY = applyDeadzone(gamepad.axes[1]);
    const rightStickX = applyDeadzone(gamepad.axes[2]);

    handleAxisButtons(gamepad, { throttle: leftStickY, steering: rightStickX });

    processThrottleAxis(leftStickY, deltaMs);
    lastThrottleAxis = leftStickY;

    processSteeringAxis(rightStickX, deltaMs);
    lastSteeringAxis = rightStickX;

    if (gamepad.buttons[5].pressed) {
        gamepadControlState.engine_trim = Math.min(100, gamepadControlState.engine_trim + GAMEPAD_CONFIG.trimRate);
        updateEngineTrimUI(gamepadControlState.engine_trim);
        showTrimModal();
    }

    if (gamepad.buttons[7].pressed) {
        gamepadControlState.engine_trim = Math.max(0, gamepadControlState.engine_trim - GAMEPAD_CONFIG.trimRate);
        updateEngineTrimUI(gamepadControlState.engine_trim);
        showTrimModal();
    }

    if (gamepad.buttons[12].pressed) {
        updateListingUI(
            gamepadControlState.port_trim + GAMEPAD_CONFIG.listingRate,
            gamepadControlState.starboard_trim + GAMEPAD_CONFIG.listingRate
        );
        showListingModal();
    }

    if (gamepad.buttons[13].pressed) {
        updateListingUI(
            gamepadControlState.port_trim - GAMEPAD_CONFIG.listingRate,
            gamepadControlState.starboard_trim - GAMEPAD_CONFIG.listingRate
        );
        showListingModal();
    }

    if (gamepad.buttons[14].pressed) {
        updateListingUI(
            gamepadControlState.port_trim + GAMEPAD_CONFIG.listingRate,
            gamepadControlState.starboard_trim - GAMEPAD_CONFIG.listingRate
        );
        showListingModal();
    }

    if (gamepad.buttons[15].pressed) {
        updateListingUI(
            gamepadControlState.port_trim - GAMEPAD_CONFIG.listingRate,
            gamepadControlState.starboard_trim + GAMEPAD_CONFIG.listingRate
        );
        showListingModal();
    }

    requestAnimationFrame(pollGamepad);
}

function startGamepadPolling() {
    console.log('🎮 Starting gamepad polling loop');
    pollGamepad();
}

// ============================================================================
// AXIS PROCESSING
// ============================================================================
function processThrottleAxis(leftStickY, deltaMs) {
    if (axisSupportsPilotHold('throttle') && isPilotHoldActive('throttle')) {
        const heldValue = clampAxisToLimit('throttle', Math.round(pilotHoldState.throttle.heldValue ?? 0));
        if (gamepadControlState.throttle !== heldValue) {
            gamepadControlState.throttle = heldValue;
            updateThrottleUI(gamepadControlState.throttle);
        }
        return;
    }

    const schema = resolveAxisBehavior('throttle');
    if (schema === 'springy') {
        updateThrottleSpringy(leftStickY, deltaMs);
    } else {
        updateThrottleSticky(leftStickY, deltaMs);
    }
}

function processSteeringAxis(rightStickX, deltaMs) {
    if (axisSupportsPilotHold('steering') && isPilotHoldActive('steering')) {
        const heldValue = clampAxisToLimit('steering', Math.round(pilotHoldState.steering.heldValue ?? 0));
        if (gamepadControlState.steering !== heldValue) {
            gamepadControlState.steering = heldValue;
            updateSteeringUI(gamepadControlState.steering);
        }
        return;
    }

    const schema = resolveAxisBehavior('steering');
    if (schema === 'springy') {
        updateSteeringSpringy(rightStickX, deltaMs);
    } else {
        updateSteeringSticky(rightStickX, deltaMs);
    }
}

function updateThrottleSticky(leftStickY, deltaMs) {
    const { pos, neg } = getAxisLimitPair('throttle');
    const currentValue = clampAxisToLimit('throttle', gamepadControlState.throttle);
    const currentGear = getGearFromValue(currentValue);
    const { min: neutralMin, max: neutralMax } = GAMEPAD_CONFIG.gearNeutralBand;

    if (gearCrossingLockout && Math.abs(leftStickY) < GAMEPAD_CONFIG.gearReleaseDeadzone) {
        gearCrossingLockout = false;
        enteredNeutralFrom = null;
        console.log('✅ Gear lockout RELEASED - stick returned to center');
    }

    if (leftStickY === 0 || gearCrossingLockout) return;

    const deltaLimit = getAxisRampDelta('throttle', deltaMs);
    const delta = clamp(-leftStickY * GAMEPAD_CONFIG.throttleSensitivity, -deltaLimit, deltaLimit);
    let newThrottle = clamp(currentValue + delta, -neg, pos);

    const crossesForwardToReverse = currentGear === 'F' && newThrottle <= neutralMax;
    const crossesReverseToForward = currentGear === 'R' && newThrottle >= neutralMin;
    if (crossesForwardToReverse || crossesReverseToForward) {
        const boundaryValue = crossesForwardToReverse ? neutralMax : neutralMin;
        gearCrossingLockout = true;
        enteredNeutralFrom = currentGear;
        vibrateGamepad();
        console.log(
            `⚠️ Sticky safeguard: attempted direct ${currentGear}→${crossesForwardToReverse ? 'R' : 'F'} shift. ` +
            'Release the stick to center before changing gears.'
        );
        gamepadControlState.throttle = Math.round(boundaryValue);
        updateThrottleUI(gamepadControlState.throttle);
        return;
    }

    const newGear = getGearFromValue(newThrottle);

    if (currentGear !== 'N' && newGear === 'N') {
        enteredNeutralFrom = currentGear;
        console.log(`ℹ️ Entered NEUTRAL from ${currentGear}`);
    }

    if (currentGear === 'N' && newGear !== 'N' && enteredNeutralFrom && enteredNeutralFrom !== newGear) {
        gearCrossingLockout = true;
        vibrateGamepad();
        console.log(`⚠️ GEAR CROSSING BLOCKED! Entered neutral from ${enteredNeutralFrom}, attempting ${newGear}. Release stick to center to shift.`);
        return;
    }

    let roundedThrottle = Math.round(newThrottle);
    if (roundedThrottle === currentValue && delta !== 0) {
        roundedThrottle = clamp(currentValue + Math.sign(delta), -neg, pos);
    }
    gamepadControlState.throttle = roundedThrottle;

    if (currentGear !== newGear) {
        showGearPopup(newGear);
    }

    if (currentGear === 'N' && newGear !== 'N' && enteredNeutralFrom === newGear) {
        enteredNeutralFrom = null;
    }

    updateThrottleUI(gamepadControlState.throttle);
}

function updateThrottleSpringy(leftStickY, deltaMs) {
    const normalized = clamp(-leftStickY, -1, 1);
    const { pos, neg } = getAxisLimitPair('throttle');
    const scale = normalized >= 0 ? pos : neg;
    const scaled = clamp(Math.round(normalized * scale), -neg, pos);

    handleSpringyGearLifecycle(normalized, Date.now());

    let desiredCommand = 0;
    if (!springyShiftCandidate && !springyRequiresRecenter) {
        if (springyThrottleGear === 'F') {
            desiredCommand = Math.max(0, scaled);
        } else if (springyThrottleGear === 'R') {
            desiredCommand = Math.min(0, scaled);
        }
    }

    applySpringyCommand('throttle', desiredCommand, deltaMs);
}

function handleSpringyGearLifecycle(normalizedValue, timestamp) {
    const magnitude = Math.abs(normalizedValue);
    const deadzone = GAMEPAD_CONFIG.gearReleaseDeadzone;
    const threshold = SPRINGY_SCHEMA_CONFIG.gearShiftThreshold;
    const direction = magnitude === 0 ? 0 : normalizedValue > 0 ? 1 : -1;

    if (springyRequiresRecenter) {
        if (magnitude <= deadzone) {
            springyRequiresRecenter = false;
            updateThrottleUI(gamepadControlState.throttle);
        } else {
            return;
        }
    }

    if (direction === 0) {
        if (springyShiftCandidate) {
            clearGearShiftProgress();
            springyShiftCandidate = null;
            updateThrottleUI(gamepadControlState.throttle);
        }
        return;
    }

    const target = getSpringyShiftTarget(direction);
    if (!target) {
        if (springyShiftCandidate) {
            clearGearShiftProgress();
            springyShiftCandidate = null;
            updateThrottleUI(gamepadControlState.throttle);
        }
        return;
    }

    if (!springyShiftCandidate) {
        if (magnitude >= threshold) {
            springyShiftCandidate = { target, startedAt: timestamp };
            renderGearShiftProgress(target, 0);
            updateThrottleUI(gamepadControlState.throttle);
        }
        return;
    }

    if (springyShiftCandidate.target !== target) {
        springyShiftCandidate = null;
        clearGearShiftProgress();
        updateThrottleUI(gamepadControlState.throttle);
        return;
    }

    if (magnitude <= deadzone) {
        springyShiftCandidate = null;
        clearGearShiftProgress();
        updateThrottleUI(gamepadControlState.throttle);
        return;
    }

    if (magnitude < threshold) {
        springyShiftCandidate.startedAt = timestamp;
        renderGearShiftProgress(target, 0);
        updateThrottleUI(gamepadControlState.throttle);
        return;
    }

    const elapsed = timestamp - springyShiftCandidate.startedAt;
    const holdMs = SPRINGY_SCHEMA_CONFIG.gearShiftHoldMs;
    const progress = clamp(elapsed / holdMs, 0, 1);
    renderGearShiftProgress(target, progress);

    if (elapsed >= holdMs) {
        clearGearShiftProgress();
        if (springyThrottleGear !== target) {
            springyThrottleGear = target;
            showGearPopup(target);
            updateThrottleUI(gamepadControlState.throttle);
        } else {
            showGearPopup(target);
        }
        springyShiftCandidate = null;
        springyRequiresRecenter = true;
        updateThrottleUI(gamepadControlState.throttle);
    }
}

function getSpringyShiftTarget(direction) {
    if (springyThrottleGear === 'N') return direction > 0 ? 'F' : 'R';
    if (springyThrottleGear === 'F' && direction < 0) return 'N';
    if (springyThrottleGear === 'R' && direction > 0) return 'N';
    return null;
}

function updateSteeringSticky(rightStickX, deltaMs) {
    if (rightStickX === 0) return;
    const { pos } = getAxisLimitPair('steering');
    const limit = pos;
    const currentSteering = clampAxisToLimit('steering', gamepadControlState.steering);
    const delta = rightStickX * GAMEPAD_CONFIG.steeringSensitivity;
    const deltaLimit = getAxisRampDelta('steering', deltaMs);
    const limitedDelta = clamp(delta, -deltaLimit, deltaLimit);

    let newSteering = clamp(currentSteering + limitedDelta, -limit, limit);
    let roundedSteering = Math.round(newSteering);
    if (roundedSteering === currentSteering && delta !== 0) {
        roundedSteering = clamp(currentSteering + Math.sign(delta), -limit, limit);
    }
    gamepadControlState.steering = roundedSteering;
    updateSteeringUI(gamepadControlState.steering);
}

function updateSteeringSpringy(rightStickX, deltaMs) {
    const { pos } = getAxisLimitPair('steering');
    const limit = pos;
    const scaled = clamp(Math.round(rightStickX * limit), -limit, limit);
    applySpringyCommand('steering', scaled, deltaMs);
}

// ============================================================================
// UI EXPORTS
// ============================================================================
export function updateThrottleUI(throttle) {
    const limitedThrottle = clampAxisToLimit('throttle', throttle);
    const displayThrottle = getThrottleDisplayValue(limitedThrottle);
    const gearLetter = resolveAxisBehavior('throttle') === 'springy'
        ? springyThrottleGear
        : getGearFromValue(limitedThrottle);

    const gearFill = document.getElementById('gear-fill');
    if (gearFill) {
        const visualPercent = displayThrottle / 100;
        const visualOffset = visualPercent * GAMEPAD_CONFIG.throttleVisualHalfPercent;
        gearFill.style.height = `${Math.abs(visualOffset)}%`;
        if (visualOffset > 0) {
            gearFill.style.bottom = `${GAMEPAD_CONFIG.throttleNeutralPercent}%`;
            gearFill.style.top = 'auto';
        } else {
            gearFill.style.top = `${GAMEPAD_CONFIG.throttleNeutralPercent}%`;
            gearFill.style.bottom = 'auto';
        }
    }

    const gearThumb = document.querySelector('.gear-thumb');
    if (gearThumb) {
        const visualPercent = displayThrottle / 100;
        const visualOffset = visualPercent * GAMEPAD_CONFIG.throttleVisualHalfPercent;
        const thumbPos = GAMEPAD_CONFIG.throttleNeutralPercent + visualOffset;
        gearThumb.style.bottom = `${thumbPos}%`;
    }

    const gearThumbText = gearThumb?.querySelector('.gear-thumb-text');
    const textN = gearThumbText?.querySelector('.text-n');
    const textNeutral = gearThumbText?.querySelector('.text-neutral');

    if (textN && textNeutral) {
        const percentValue = Math.round(Math.abs(limitedThrottle));
        if (gearLetter === 'N') {
            textN.textContent = 'N';
            textNeutral.textContent = 'NEUTRAL';
        } else {
            textN.textContent = gearLetter;
            textNeutral.textContent = `${percentValue}%`;
        }
    }

    setZenThrottle(displayThrottle, -100, 100);
    updateZenGaugeIdValue('zen-gear', gearLetter);

    expandThrottleWrapper();
}

function getThrottleDisplayValue(throttle) {
    const { pos, neg } = getAxisLimitPair('throttle');
    const limit = Math.max(pos, neg);
    if (limit <= 0) return 0;

    const limited = clampAxisToLimit('throttle', throttle);
    const deflection = clamp(
        (limited / (limited >= 0 ? pos || 100 : neg || 100)) * 100,
        -100,
        100
    );

    if (resolveAxisBehavior('throttle') !== 'springy') {
        return deflection;
    }

    const neutralEdge = GAMEPAD_CONFIG.gearNeutralBand.max;

    if (springyShiftCandidate) {
        return springyShiftCandidate.target === 'F' ? neutralEdge : -neutralEdge;
    }

    if (springyThrottleGear === 'F' && Math.abs(deflection) < neutralEdge) {
        return neutralEdge;
    }

    if (springyThrottleGear === 'R' && Math.abs(deflection) < neutralEdge) {
        return -neutralEdge;
    }

    return deflection;
}

export function updateSteeringUI(steering) {
    const percent = clampAxisToLimit('steering', Number(steering));
    const degrees = clamp(
        ((Number.isFinite(percent) ? percent : 0) / 100) * GAMEPAD_CONFIG.rudderMaxDegrees,
        -GAMEPAD_CONFIG.rudderMaxDegrees,
        GAMEPAD_CONFIG.rudderMaxDegrees
    );
    const rudderPointer = document.getElementById('rudder-pointer');
    if (rudderPointer) {
        setRudderPointerRotation(rudderPointer, degrees);
    }

    const rudderInput = document.getElementById('rudder-input');
    if (rudderInput) {
        rudderInput.value = Math.round(degrees);
    }

    if (!steeringFeedbackAvailable) {
        updateRudderStatFromDegrees(degrees);
    }

    setZenRudder(percent, -100, 100);

    updatePilotHoldIndicator();
}

export function updateSteeringFeedbackUI(steeringAngleDeg) {
    const numericAngle = Number(steeringAngleDeg);
    if (!Number.isFinite(numericAngle)) return;

    const clampedDegrees = clamp(
        numericAngle,
        -GAMEPAD_CONFIG.rudderMaxDegrees,
        GAMEPAD_CONFIG.rudderMaxDegrees
    );

    const feedbackPointer = document.getElementById('rudder-feedback-pointer');
    if (feedbackPointer) {
        setRudderPointerRotation(feedbackPointer, clampedDegrees);
        feedbackPointer.dataset.feedbackActive = 'true';
    }

    steeringFeedbackAvailable = true;
    const changed = lastSteeringFeedbackDeg !== clampedDegrees;
    lastSteeringFeedbackDeg = clampedDegrees;
    if (changed) {
        updateRudderStatFromDegrees(clampedDegrees);
    }
}

export function updateEngineTrimUI(trim) {
    const trimValue = Math.round(Math.max(0, Math.min(100, trim)));

    const trimValueEl = document.getElementById('trim-value');
    if (trimValueEl) {
        trimValueEl.textContent = trimValue;
        const boatStat = document.getElementById('boat-trim-stat');
        if (boatStat) {
            boatStat.classList.add('updating');
            setTimeout(() => boatStat.classList.remove('updating'), GAMEPAD_CONFIG.statUpdateBlipMs);
        }
    }

    const trimFill = document.getElementById('trim-fill');
    if (trimFill) {
        trimFill.style.height = `${trimValue}%`;
    }

    const trimThumb = document.getElementById('trim-thumb');
    if (trimThumb && trimThumb.parentElement) {
        const parentHeight = trimThumb.parentElement.offsetHeight;
        const thumbHeight = trimThumb.offsetHeight;
        if (parentHeight > 0 && thumbHeight > 0) {
            const travelRange = parentHeight - thumbHeight;
            const positionPercent = 1 - trimValue / 100;
            const thumbTop = travelRange * positionPercent + thumbHeight / 2;
            trimThumb.style.top = `${thumbTop}px`;
        }
    }

    const trimReadout = document.getElementById('trim-readout');
    if (trimReadout) {
        trimReadout.textContent = trimValue;
    }

    const trimPointer = document.querySelector('.trim-pointer-img');
    if (trimPointer) {
        const base = GAMEPAD_CONFIG.trimIndicatorBaseDeg;
        const span = GAMEPAD_CONFIG.trimIndicatorSpanDeg;
        const rotation = base + span - (trimValue / 100) * span;
        trimPointer.style.transform = `rotate(${rotation}deg)`;
    }
}

export function updateListingUI(portTrim, starboardTrim) {
    const clampTrim = (value) => Math.max(-100, Math.min(100, Math.round(value ?? 0)));
    const nextPort = clampTrim(portTrim);
    const nextStarboard = clampTrim(starboardTrim);

    gamepadControlState.port_trim = nextPort;
    gamepadControlState.starboard_trim = nextStarboard;

    const setters = window.__kiloTrimtabSetters;
    setters?.port?.(nextPort);
    setters?.starboard?.(nextStarboard);

    console.log(`Listing Updated: Port=${nextPort}, Stbd=${nextStarboard}`);
}

// ============================================================================
// MODALS
// ============================================================================
let trimModalTimeout = null;

function showTrimModal() {
    const backdrop = document.getElementById('trim-modal-backdrop');
    const container = document.getElementById('trim-modal-container');
    if (backdrop && container) {
        backdrop.style.display = 'block';
        container.style.display = 'block';
    }

    if (trimModalTimeout) clearTimeout(trimModalTimeout);
    trimModalTimeout = setTimeout(() => {
        if (backdrop && container) {
            backdrop.style.display = 'none';
            container.style.display = 'none';
        }
    }, GAMEPAD_CONFIG.trimModalTimeoutMs);
}

let listingModalTimeout = null;

function showListingModal() {
    const backdrop = document.getElementById('trimtab-modal-backdrop');
    const container = document.getElementById('trimtab-modal-container');
    if (backdrop && container) {
        backdrop.style.display = 'block';
        container.style.display = 'block';
    }

    if (listingModalTimeout) clearTimeout(listingModalTimeout);
    listingModalTimeout = setTimeout(() => {
        if (backdrop && container) {
            backdrop.style.display = 'none';
            container.style.display = 'none';
        }
    }, GAMEPAD_CONFIG.listingModalTimeoutMs);
}
