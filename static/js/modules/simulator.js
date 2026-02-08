/**
 * Kilo USV Simulator Module
 *
 * Generates realistic telemetry messages simulating a patrol mission
 * around Miami port. Injects messages via window.__kiloControlDebugMessage()
 * so the main WebSocket pipeline is completely untouched.
 *
 * Toggle from Screen 3 (Setup) — mutes real WS messages while active.
 */

// ============================================================================
// MIAMI PORT PATROL ROUTE — deep-water channel loop
// Headings are computed dynamically from waypoint-to-waypoint bearing.
// ============================================================================

const PATROL_ROUTE = [
  // Rickenbacker Causeway area — start of loop
  { lat: 25.7383, lng: -80.2096, speed_ms: 3.5, depth: 5.0 },
  // Virginia Key approach
  { lat: 25.7473, lng: -80.2020, speed_ms: 3.8, depth: 6.0 },
  // Biscayne Bay south — heading toward port
  { lat: 25.7575, lng: -80.1866, speed_ms: 4.0, depth: 8.0 },
  // Port of Miami main channel
  { lat: 25.7703, lng: -80.1797, speed_ms: 2.5, depth: 12.0 },
  // Dodge Island west
  { lat: 25.7766, lng: -80.1828, speed_ms: 2.0, depth: 11.0 },
  // Dodge Island north
  { lat: 25.7782, lng: -80.1827, speed_ms: 2.0, depth: 10.0 },
  // MacArthur Causeway
  { lat: 25.7826, lng: -80.1804, speed_ms: 2.5, depth: 7.0 },
  // South Beach offshore — heading southeast
  { lat: 25.7711, lng: -80.1515, speed_ms: 4.0, depth: 8.0 },
  // South Beach mid — continuing south
  { lat: 25.7688, lng: -80.1464, speed_ms: 4.2, depth: 9.0 },
  // Government Cut vicinity
  { lat: 25.7701, lng: -80.1422, speed_ms: 3.5, depth: 12.0 },
  // Miami Beach mid — heading north
  { lat: 25.7866, lng: -80.1471, speed_ms: 4.5, depth: 6.0 },
  // Indian Creek
  { lat: 25.7888, lng: -80.1514, speed_ms: 4.0, depth: 5.0 },
  // Biscayne Bay central
  { lat: 25.7852, lng: -80.1589, speed_ms: 3.5, depth: 4.0 },
  // Venetian Causeway area
  { lat: 25.7873, lng: -80.1652, speed_ms: 3.0, depth: 4.5 },
  // Star Island / Palm Island
  { lat: 25.7885, lng: -80.1734, speed_ms: 3.0, depth: 5.0 },
  // Downtown Miami waterfront
  { lat: 25.7890, lng: -80.1808, speed_ms: 2.5, depth: 6.0 },
  // Edgewater
  { lat: 25.7911, lng: -80.1807, speed_ms: 3.5, depth: 5.0 },
  // Upper Biscayne Bay
  { lat: 25.8102, lng: -80.1769, speed_ms: 5.0, depth: 4.0 },
  // Broad Causeway / North Bay Village
  { lat: 25.8428, lng: -80.1706, speed_ms: 5.0, depth: 3.5 },
  // Haulover area
  { lat: 25.8476, lng: -80.1712, speed_ms: 4.5, depth: 4.0 },
  // Bal Harbour
  { lat: 25.8508, lng: -80.1684, speed_ms: 4.0, depth: 5.0 },
  // Haulover Inlet approach
  { lat: 25.8555, lng: -80.1636, speed_ms: 3.0, depth: 8.0 },
  // Haulover Inlet ocean side
  { lat: 25.8554, lng: -80.1596, speed_ms: 3.0, depth: 10.0 },
  // Turning south — return leg
  { lat: 25.8507, lng: -80.1583, speed_ms: 3.5, depth: 9.0 },
];

// Mission waypoints (subset of route for mission_current_wp tracking)
const MISSION_WAYPOINTS = [
  { lat: 25.7383, lng: -80.2096 },  // WP0: Rickenbacker start
  { lat: 25.7703, lng: -80.1797 },  // WP1: Port of Miami
  { lat: 25.7701, lng: -80.1422 },  // WP2: Government Cut
  { lat: 25.8102, lng: -80.1769 },  // WP3: Upper Biscayne Bay
  { lat: 25.8555, lng: -80.1636 },  // WP4: Haulover Inlet
];

// ============================================================================
// AIS VESSEL DEFINITIONS
// ============================================================================

const AIS_VESSELS = [
  {
    mmsi: 367000001, name: 'MIAMI CARGO I', ship_type: 70,
    route: [
      { lat: 25.7650, lng: -80.0900, cog: 270, sog: 4.0 },
      { lat: 25.7645, lng: -80.1100, cog: 268, sog: 3.8 },
      { lat: 25.7640, lng: -80.1350, cog: 272, sog: 3.5 },
      { lat: 25.7638, lng: -80.1550, cog: 270, sog: 2.0 },
    ]
  },
  {
    mmsi: 367000002, name: 'CORAL PRINCESS', ship_type: 60,
    route: [
      { lat: 25.7760, lng: -80.1750, cog: 90, sog: 1.0 },
      { lat: 25.7755, lng: -80.1680, cog: 95, sog: 2.5 },
      { lat: 25.7740, lng: -80.1550, cog: 110, sog: 3.0 },
      { lat: 25.7730, lng: -80.1400, cog: 105, sog: 4.0 },
    ]
  },
  {
    mmsi: 367000003, name: 'WINDCHASER', ship_type: 36,
    route: [
      { lat: 25.7800, lng: -80.1500, cog: 45, sog: 2.5 },
      { lat: 25.7840, lng: -80.1450, cog: 30, sog: 3.0 },
      { lat: 25.7860, lng: -80.1500, cog: 210, sog: 2.8 },
      { lat: 25.7820, lng: -80.1530, cog: 225, sog: 2.5 },
    ]
  },
  {
    mmsi: 367000004, name: 'PORTSIDE TUG', ship_type: 52,
    route: [
      { lat: 25.7660, lng: -80.1420, cog: 180, sog: 2.0 },
      { lat: 25.7640, lng: -80.1430, cog: 200, sog: 2.5 },
      { lat: 25.7625, lng: -80.1400, cog: 350, sog: 2.0 },
      { lat: 25.7650, lng: -80.1410, cog: 10, sog: 2.2 },
    ]
  },
  {
    mmsi: 367000005, name: 'LUCKY CATCH', ship_type: 30,
    route: [
      { lat: 25.7680, lng: -80.1250, cog: 170, sog: 0.5 },
      { lat: 25.7670, lng: -80.1255, cog: 185, sog: 0.3 },
      { lat: 25.7660, lng: -80.1248, cog: 5, sog: 0.4 },
      { lat: 25.7675, lng: -80.1245, cog: 350, sog: 0.6 },
    ]
  },
  {
    mmsi: 367000006, name: 'USCG SENTINEL', ship_type: 55,
    route: [
      { lat: 25.7580, lng: -80.1200, cog: 340, sog: 5.0 },
      { lat: 25.7650, lng: -80.1250, cog: 330, sog: 6.0 },
      { lat: 25.7720, lng: -80.1280, cog: 345, sog: 5.5 },
      { lat: 25.7650, lng: -80.1240, cog: 170, sog: 5.0 },
    ]
  },
];

// ============================================================================
// SEA STATE MODEL
// ============================================================================

class SeaState {
  constructor() {
    this.rollPeriod = 4.0;    // seconds
    this.pitchPeriod = 5.0;
    this.rollAmp = 3.0;       // degrees
    this.pitchAmp = 1.5;
    this.chopStart = 0;
    this.chopActive = false;
  }

  update(elapsedSec) {
    // Occasional chop burst every ~30s lasting ~5s
    if (!this.chopActive && Math.random() < 0.001) {
      this.chopActive = true;
      this.chopStart = elapsedSec;
    }
    if (this.chopActive && elapsedSec - this.chopStart > 5) {
      this.chopActive = false;
    }

    const ampMult = this.chopActive ? 2.0 : 1.0;
    const t = elapsedSec;

    const roll = this.rollAmp * ampMult *
      Math.sin(2 * Math.PI * t / this.rollPeriod) +
      (Math.random() - 0.5) * 0.5;

    const pitch = this.pitchAmp * ampMult *
      Math.sin(2 * Math.PI * t / this.pitchPeriod) +
      (Math.random() - 0.5) * 0.3;

    const accel = 9.81 + (Math.random() - 0.5) * 0.6 * ampMult;

    return { roll, pitch, accel };
  }
}

// ============================================================================
// UTILITY HELPERS
// ============================================================================

/** Linear interpolation */
function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** Interpolate heading handling 0/360 wrap */
function lerpHeading(a, b, t) {
  let diff = b - a;
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  return ((a + diff * t) % 360 + 360) % 360;
}

/** Haversine distance in meters */
function haversineM(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Bearing from point 1 to point 2 in degrees */
function bearing(lat1, lng1, lat2, lng2) {
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const lat1R = lat1 * Math.PI / 180;
  const lat2R = lat2 * Math.PI / 180;
  const y = Math.sin(dLng) * Math.cos(lat2R);
  const x = Math.cos(lat1R) * Math.sin(lat2R) -
    Math.sin(lat1R) * Math.cos(lat2R) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180 / Math.PI) + 360) % 360;
}

/** Small random noise */
function noise(range) {
  return (Math.random() - 0.5) * 2 * range;
}

// ============================================================================
// ROUTE NAVIGATOR
// ============================================================================

class RouteNavigator {
  constructor(route, loopDurationSec) {
    this.route = route;
    this.loopDuration = loopDurationSec;
    this.segmentCount = route.length;
    // Pre-compute bearing for each segment (current → next waypoint)
    this.segmentBearings = route.map((wp, i) => {
      const next = route[(i + 1) % route.length];
      return bearing(wp.lat, wp.lng, next.lat, next.lng);
    });
  }

  /** Returns interpolated position for a given elapsed time */
  getPosition(elapsedSec) {
    const loopTime = elapsedSec % this.loopDuration;
    const progress = loopTime / this.loopDuration; // 0..1

    const exactIdx = progress * this.segmentCount;
    const idx = Math.floor(exactIdx) % this.segmentCount;
    const nextIdx = (idx + 1) % this.segmentCount;
    const segT = exactIdx - Math.floor(exactIdx);

    const curr = this.route[idx];
    const next = this.route[nextIdx];

    // Heading: interpolate between this segment's bearing and the next
    const hdg = lerpHeading(
      this.segmentBearings[idx],
      this.segmentBearings[nextIdx],
      segT
    );

    return {
      lat: lerp(curr.lat, next.lat, segT),
      lng: lerp(curr.lng, next.lng, segT),
      heading: hdg,
      speed_ms: lerp(curr.speed_ms, next.speed_ms, segT),
      depth: lerp(curr.depth, next.depth, segT),
    };
  }
}

// ============================================================================
// AIS NAVIGATOR (simpler — moves each vessel along its own route)
// ============================================================================

class AISNavigator {
  constructor(vessels, loopDurationSec) {
    this.vessels = vessels;
    this.loopDuration = loopDurationSec;
  }

  getTargets(elapsedSec) {
    return this.vessels.map((v) => {
      const loopTime = elapsedSec % this.loopDuration;
      const progress = loopTime / this.loopDuration;
      const count = v.route.length;
      const exactIdx = progress * count;
      const idx = Math.floor(exactIdx) % count;
      const nextIdx = (idx + 1) % count;
      const segT = exactIdx - Math.floor(exactIdx);

      const curr = v.route[idx];
      const next = v.route[nextIdx];

      return {
        mmsi: v.mmsi,
        name: v.name,
        ship_type: v.ship_type,
        lat: lerp(curr.lat, next.lat, segT),
        lon: lerp(curr.lng, next.lng, segT),
        cog: lerpHeading(curr.cog, next.cog, segT),
        sog: lerp(curr.sog, next.sog, segT),
      };
    });
  }
}

// ============================================================================
// KILO SIMULATOR
// ============================================================================

const LOOP_DURATION_SEC = 900; // 15 minutes per patrol loop
const AIS_LOOP_DURATION_SEC = 480; // AIS vessels loop every 8 minutes

class KiloSimulator {
  constructor() {
    this.timers = [];
    this.startTime = null;
    this.fuelLevel = 97.34;
    this.distanceTraveled = 0;
    this.missionWP = 0;
    this.engineHrs = 1247.3;
    this.fuelUsed = 0;
    this.lastPos = null;
    this.telemetryIntervalMs = 200; // mavlink update rate (configurable)

    this.nav = new RouteNavigator(PATROL_ROUTE, LOOP_DURATION_SEC);
    this.aisNav = new AISNavigator(AIS_VESSELS, AIS_LOOP_DURATION_SEC);
    this.seaState = new SeaState();
  }

  get elapsed() {
    return (Date.now() - this.startTime) / 1000;
  }

  start() {
    window.__kiloSimulatorActive = true;
    this.startTime = Date.now();
    this.fuelLevel = 97.34;
    this.distanceTraveled = 0;
    this.missionWP = 0;
    this.fuelUsed = 0;
    this.lastPos = null;

    // Schedule all message emitters at different intervals
    const t = this.telemetryIntervalMs;
    this.timers.push(setInterval(() => this.emitMavlink(), t));
    this.timers.push(setInterval(() => this.emitFuel(), 5000));
    this.timers.push(setInterval(() => this.emitDepth(), t * 4));
    this.timers.push(setInterval(() => this.emitDistanceToHome(), t * 2));
    this.timers.push(setInterval(() => this.emitHeartbeat(), 3000));
    this.timers.push(setInterval(() => this.emitPiState(), 5000));
    this.timers.push(setInterval(() => this.emitEngineState(), 3000));
    this.timers.push(setInterval(() => this.emitEngineParams(), 3000));
    this.timers.push(setInterval(() => this.emitEngineRpm(), 1000));
    this.timers.push(setInterval(() => this.emitAISTargets(), 4000));

    // Emit everything once immediately so UI populates instantly
    this.emitAll();
  }

  stop() {
    this.timers.forEach(clearInterval);
    this.timers = [];
    window.__kiloSimulatorActive = false;
  }

  /** Update telemetry rate and restart intervals if running */
  setTelemetryRate(ms) {
    this.telemetryIntervalMs = Math.max(50, Math.min(2000, ms));
    if (window.__kiloSimulatorActive) {
      // Restart with new rate — preserve simulation state
      this.timers.forEach(clearInterval);
      this.timers = [];
      const t = this.telemetryIntervalMs;
      this.timers.push(setInterval(() => this.emitMavlink(), t));
      this.timers.push(setInterval(() => this.emitFuel(), 5000));
      this.timers.push(setInterval(() => this.emitDepth(), t * 4));
      this.timers.push(setInterval(() => this.emitDistanceToHome(), t * 2));
      this.timers.push(setInterval(() => this.emitHeartbeat(), 3000));
      this.timers.push(setInterval(() => this.emitPiState(), 5000));
      this.timers.push(setInterval(() => this.emitEngineState(), 3000));
      this.timers.push(setInterval(() => this.emitEngineParams(), 3000));
      this.timers.push(setInterval(() => this.emitEngineRpm(), 1000));
      this.timers.push(setInterval(() => this.emitAISTargets(), 4000));
    }
  }

  emitAll() {
    this.emitMavlink();
    this.emitFuel();
    this.emitDepth();
    this.emitDistanceToHome();
    this.emitHeartbeat();
    this.emitPiState();
    this.emitEngineState();
    this.emitEngineParams();
    this.emitEngineRpm();
    this.emitAISTargets();
  }

  inject(payload) {
    window.__kiloControlDebugMessage?.(payload);
  }

  // ------------------------------------------------------------------
  // MAVLink state (GPS, attitude, heading, speed, mission)
  // ------------------------------------------------------------------
  emitMavlink() {
    const pos = this.nav.getPosition(this.elapsed);
    const sea = this.seaState.update(this.elapsed);

    // Track distance traveled
    if (this.lastPos) {
      this.distanceTraveled += haversineM(
        this.lastPos.lat, this.lastPos.lng, pos.lat, pos.lng
      );
    }
    this.lastPos = { lat: pos.lat, lng: pos.lng };

    // Mission waypoint progression
    if (this.missionWP < MISSION_WAYPOINTS.length - 1) {
      const wp = MISSION_WAYPOINTS[this.missionWP + 1];
      const dist = haversineM(pos.lat, pos.lng, wp.lat, wp.lng);
      if (dist < 80) this.missionWP++;
    }

    const now = new Date();
    const utc = now.toISOString().slice(11, 19);

    this.inject({
      type: 'mavlink.state',
      ap_connected: true,
      ap_mode: 'MANUAL',
      ap_armed: true,
      system_status: 4,
      gps_lat_deg: pos.lat + noise(0.00001),
      gps_lng_deg: pos.lng + noise(0.00001),
      altitude_msl_m: -0.06 + noise(0.02),
      heading_deg: pos.heading + noise(0.3),
      ap_voltage: 12.42 + noise(0.08),
      battery_current_a: 2.8 + pos.speed_ms * 0.5 + noise(0.3),
      pressure_pa: 101325 + noise(50),
      gps_satellites: 10 + Math.floor(noise(1.5)),
      gps_speed_ms: pos.speed_ms + noise(0.15),
      gps_ang_vel: noise(2),
      utc_time_str: utc,
      imu_roll_deg: sea.roll,
      imu_pitch_deg: sea.pitch,
      imu_yaw_deg: pos.heading + noise(0.5),
      imu_accel_ms2: sea.accel,
      home_distance_m: haversineM(
        pos.lat, pos.lng,
        MISSION_WAYPOINTS[0].lat, MISSION_WAYPOINTS[0].lng
      ),
      mission_current_wp: this.missionWP,
      mission_total_wp: MISSION_WAYPOINTS.length,
    });
  }

  // ------------------------------------------------------------------
  // Fuel gauge
  // ------------------------------------------------------------------
  emitFuel() {
    this.fuelLevel = Math.max(0, this.fuelLevel - 0.012 - noise(0.003));
    this.inject({
      type: 'fuel_gauge',
      percentage: parseFloat(this.fuelLevel.toFixed(2)),
    });
  }

  // ------------------------------------------------------------------
  // Depth
  // ------------------------------------------------------------------
  emitDepth() {
    const pos = this.nav.getPosition(this.elapsed);
    this.inject({
      type: 'depth',
      meters: parseFloat((pos.depth + noise(0.3)).toFixed(2)),
    });
  }

  // ------------------------------------------------------------------
  // Distance to home
  // ------------------------------------------------------------------
  emitDistanceToHome() {
    const pos = this.nav.getPosition(this.elapsed);
    const home = MISSION_WAYPOINTS[0];
    const dist = haversineM(pos.lat, pos.lng, home.lat, home.lng);
    const hdg = bearing(pos.lat, pos.lng, home.lat, home.lng);

    this.inject({
      type: 'distance_to_home',
      vector: parseFloat(dist.toFixed(1)),
      traveled: parseFloat(this.distanceTraveled.toFixed(1)),
      heading: parseFloat(hdg.toFixed(0)),
      units: 'm',
    });
  }

  // ------------------------------------------------------------------
  // Heartbeat
  // ------------------------------------------------------------------
  emitHeartbeat() {
    this.inject({
      type: 'heartbeat',
      ip: '192.168.10.111',
    });
  }

  // ------------------------------------------------------------------
  // Pi health status
  // ------------------------------------------------------------------
  emitPiState() {
    this.inject({
      type: 'pi1.state',
      Pi_name: 'UI PI',
      CPU_Temperature: 58 + noise(4),
      CPU_Load: 22 + noise(8),
      RAM_Load: 45 + noise(6),
      Disk_Load: 22 + noise(1),
      'Under-voltage_detected': false,
      Arm_frequency_capped: false,
      Currently_throttled: false,
      Soft_temperature_limit_active: false,
      'Under-voltage_has_occurred': false,
      Arm_frequency_capping_has_occurred: false,
      Throttling_has_occurred: false,
      Soft_temperature_limit_has_occurred: false,
    });
  }

  // ------------------------------------------------------------------
  // Engine state
  // ------------------------------------------------------------------
  emitEngineState() {
    const pos = this.nav.getPosition(this.elapsed);
    this.inject({
      type: 'engine.state',
      warming_mode: 0,
      trolling_mode: pos.speed_ms < 2.0 ? 1 : 0,
    });
  }

  // ------------------------------------------------------------------
  // Engine parameters
  // ------------------------------------------------------------------
  emitEngineParams() {
    const pos = this.nav.getPosition(this.elapsed);
    const throttleFactor = pos.speed_ms / 4.0; // normalized 0..1

    this.fuelUsed += 0.005 + throttleFactor * 0.01;
    this.engineHrs += 3 / 3600; // 3s per tick

    this.inject({
      type: 'engine_params.state',
      engine_coolant_temp: 85 + throttleFactor * 3 + noise(1),
      engine_oil_temp: 92 + throttleFactor * 3 + noise(1),
      engine_oil_pressure: 3.5 + throttleFactor * 0.3 + noise(0.15),
      exhaust_gas_temp: 350 + throttleFactor * 30 + noise(10),
      manifold_air_pressur: 101 + throttleFactor * 5 + noise(2),
      manifold_air_temp: 32 + throttleFactor * 3 + noise(1),
      gearbox_oil_pressure: 2.8 + throttleFactor * 0.2 + noise(0.1),
      fuel_rate_avg_time: 4.2 + throttleFactor * 3.5 + noise(0.3),
      fuel_rate_avg_dist: 1.8 + throttleFactor * 1.2 + noise(0.2),
      propeller_speed_low: 800 + throttleFactor * 1400 + noise(30),
      fuel_used: parseFloat(this.fuelUsed.toFixed(2)),
      traveled_distance: parseFloat((this.distanceTraveled / 1000).toFixed(2)),
      max_speed: 4.1,
      engine_hrs: parseFloat(this.engineHrs.toFixed(1)),
    });
  }

  // ------------------------------------------------------------------
  // Engine RPM
  // ------------------------------------------------------------------
  emitEngineRpm() {
    const pos = this.nav.getPosition(this.elapsed);
    const throttleFactor = pos.speed_ms / 5.0;
    this.inject({
      type: 'engine_rpm.state',
      rpm: Math.round(600 + throttleFactor * 2800 + noise(40)),
    });
  }

  // ------------------------------------------------------------------
  // AIS targets
  // ------------------------------------------------------------------
  emitAISTargets() {
    const targets = this.aisNav.getTargets(this.elapsed);
    this.inject({
      type: 'ais.targets',
      targets,
    });
  }
}

// ============================================================================
// SINGLETON + UI BINDING
// ============================================================================

let simulator = null;

export function initializeSimulator() {
  simulator = new KiloSimulator();

  const toggle = document.getElementById('sim-master-toggle');
  const status = document.getElementById('sim-status');
  if (!toggle || !status) return;

  const dot = status.querySelector('.sim-status-dot');
  const text = status.querySelector('.sim-status-text');

  // Frequency input
  const freqInput = document.getElementById('sim-telemetry-rate');
  if (freqInput) {
    freqInput.addEventListener('change', () => {
      const val = parseInt(freqInput.value, 10);
      if (Number.isFinite(val) && val >= 50) {
        simulator.setTelemetryRate(val);
      }
    });
  }

  toggle.addEventListener('click', () => {
    const isActive = toggle.getAttribute('aria-pressed') === 'true';

    if (isActive) {
      // Turn OFF
      simulator.stop();
      toggle.setAttribute('aria-pressed', 'false');
      toggle.classList.remove('active');
      status.classList.remove('active');
      if (text) text.textContent = 'Inactive';
    } else {
      // Read current rate from input
      if (freqInput) {
        const val = parseInt(freqInput.value, 10);
        if (Number.isFinite(val) && val >= 50) {
          simulator.telemetryIntervalMs = val;
        }
      }
      // Turn ON
      simulator.start();
      toggle.setAttribute('aria-pressed', 'true');
      toggle.classList.add('active');
      status.classList.add('active');
      if (text) text.textContent = 'Running — Miami Port Channel Loop';
    }
  });
}
