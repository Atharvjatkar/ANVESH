/**
 * ANVESH (अन्वेषण) — Real-Time CAN Bus Simulator & Intrusion Detection Engine
 *
 * Models a Software-Defined Vehicle (SDV) 500 kbps CAN bus with authentic ECUs,
 * rolling alive counters, XOR-CRC checksums, physical signal encoding, and
 * four wire-level intrusion detectors:
 *   1. Flooding (rate & inter-arrival DoS)
 *   2. ID Spoofing (alive-counter discontinuity, CRC mismatch, phase collision)
 *   3. Replay (stale counter / duplicate historical frame sequence)
 *   4. Abnormal Injection (unauthorized diag/rogue IDs & physical bounds violation)
 */

export const ECU_CATALOG = {
  '0x0C0': {
    canId: '0x0C0',
    ecuName: 'EPS_Torque',
    domain: 'Chassis / Steering',
    nominalPeriodMs: 60,
    nominalHz: 16.7,
    dlc: 8,
  },
  '0x110': {
    canId: '0x110',
    ecuName: 'ECM_Powertrain',
    domain: 'Powertrain / Inverter',
    nominalPeriodMs: 75,
    nominalHz: 13.3,
    dlc: 8,
  },
  '0x1A0': {
    canId: '0x1A0',
    ecuName: 'ABS_WheelSpeed',
    domain: 'Braking / ESC',
    nominalPeriodMs: 90,
    nominalHz: 11.1,
    dlc: 8,
  },
  '0x220': {
    canId: '0x220',
    ecuName: 'ADAS_AEB_Cmd',
    domain: 'ADAS / Forward Radar',
    nominalPeriodMs: 140,
    nominalHz: 7.1,
    dlc: 8,
  },
  '0x2F0': {
    canId: '0x2F0',
    ecuName: 'BMS_BatteryState',
    domain: 'HV Battery',
    nominalPeriodMs: 220,
    nominalHz: 4.5,
    dlc: 8,
  },
  '0x3B0': {
    canId: '0x3B0',
    ecuName: 'BCM_BodyGateway',
    domain: 'Body / Central Gateway',
    nominalPeriodMs: 360,
    nominalHz: 2.8,
    dlc: 8,
  },
};

export const ATTACK_TYPES = ['FLOODING', 'ID_SPOOFING', 'REPLAY', 'ABNORMAL_INJECTION'];

export function toHexByte(n) {
  return (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

export function computeChecksum(canId, payload7) {
  const idNum = parseInt(canId, 16) & 0x7ff;
  let acc = (idNum & 0xff) ^ ((idNum >> 8) & 0x07) ^ 0x5a;
  for (let i = 0; i < 7; i++) {
    acc ^= payload7[i] & 0xff;
  }
  return acc & 0xff;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export class CanIdsEngine {
  constructor() {
    this.listeners = new Set();
    this.tickTimer = null;
    this.attackTimers = new Map();
    this.demoTimers = [];
    this.incidents = [];
    this.framesProcessed = 0;
    this.threatsDetected = 0;
    this.activeAttacks = {
      FLOODING: null,
      ID_SPOOFING: null,
      REPLAY: null,
      ABNORMAL_INJECTION: null,
    };
    this.demoState = {
      active: false,
      stepIndex: 0,
      totalSteps: 5,
      stepLabel: '',
      completed: false,
    };
    this.reset();
  }

  reset() {
    this.stop();
    this.running = false;
    this.demoState = {
      active: false,
      stepIndex: 0,
      totalSteps: 5,
      stepLabel: '',
      completed: false,
    };

    this.seq = 0;
    this.framesProcessed = 0;
    this.threatsDetected = 0;
    this.activeAttacks = {
      FLOODING: null,
      ID_SPOOFING: null,
      REPLAY: null,
      ABNORMAL_INJECTION: null,
    };

    // Vehicle physical simulation state
    this.simTick = 0;
    this.vehicleState = {
      speedKmh: 62.0,
      steeringDeg: 2.0,
      rpm: 2350,
      throttlePct: 28,
      socPct: 78,
      gear: 0x04, // Drive
      counters: {
        '0x0C0': 0,
        '0x110': 0,
        '0x1A0': 0,
        '0x220': 0,
        '0x2F0': 0,
        '0x3B0': 0,
      },
      lastScheduledAt: {},
    };

    // IDS per-ID detector state (purely derived from wire frames)
    this.idTrackers = new Map();
    this.knownLanes = Object.keys(ECU_CATALOG);
    this.incidents = [];
    this.incidentMap = new Map();
    this.incidentCounter = 0;

    // Buffers for UI hydration
    this.recentFrames = [];
    this.timelineFrames = [];
    this.activityBuckets = new Map(); // epochSecond -> { sec, normal, threat }
    this.lastNormalPayload = new Map(); // canId -> 8-byte int array
    this.capturedReplayPool = new Map(); // canId -> Array<8-byte int array>

    this.emit({ type: 'reset', snapshot: this.getSnapshot() });
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event) {
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    const now = Date.now();
    for (const id of Object.keys(ECU_CATALOG)) {
      if (!this.vehicleState.lastScheduledAt[id]) {
        this.vehicleState.lastScheduledAt[id] = now - Math.floor(Math.random() * 40);
      }
    }
    this.tickTimer = setInterval(() => this._schedulerTick(), 20);
    this.emit({ type: 'status', status: this.getStatus() });
  }

  stop() {
    this.running = false;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    for (const timer of this.attackTimers.values()) {
      clearInterval(timer);
    }
    this.attackTimers.clear();
    for (const timer of this.demoTimers) {
      clearTimeout(timer);
    }
    this.demoTimers = [];
    this.activeAttacks = {
      FLOODING: null,
      ID_SPOOFING: null,
      REPLAY: null,
      ABNORMAL_INJECTION: null,
    };
    if (this.demoState?.active) {
      this.demoState = { ...this.demoState, active: false };
    }
    this.emit({ type: 'status', status: this.getStatus() });
  }

  startGuidedDemo() {
    this.reset();
    this.start();
    this.demoState = {
      active: true,
      stepIndex: 1,
      totalSteps: 5,
      stepLabel: 'Baseline nominal SDV bus traffic',
      completed: false,
    };
    this.emit({ type: 'status', status: this.getStatus() });

    const schedule = (ms, fn) => {
      const t = setTimeout(fn, ms);
      this.demoTimers.push(t);
    };

    schedule(3800, () => {
      if (!this.running) return;
      this.demoState = {
        active: true,
        stepIndex: 2,
        totalSteps: 5,
        stepLabel: 'Injecting Arbitration Flooding (0x000)',
        completed: false,
      };
      this.triggerAttack('FLOODING', { canId: '0x000', durationMs: 3600 });
      this.emit({ type: 'status', status: this.getStatus() });
    });

    schedule(8200, () => {
      if (!this.running) return;
      this.demoState = {
        active: true,
        stepIndex: 3,
        totalSteps: 5,
        stepLabel: 'Injecting ID Spoofing on Powertrain (0x110)',
        completed: false,
      };
      this.triggerAttack('ID_SPOOFING', { canId: '0x110', durationMs: 4000 });
      this.emit({ type: 'status', status: this.getStatus() });
    });

    schedule(13000, () => {
      if (!this.running) return;
      this.demoState = {
        active: true,
        stepIndex: 4,
        totalSteps: 5,
        stepLabel: 'Injecting Replay Attack on ADAS AEB (0x220)',
        completed: false,
      };
      this.triggerAttack('REPLAY', { canId: '0x220', durationMs: 4000 });
      this.emit({ type: 'status', status: this.getStatus() });
    });

    schedule(17800, () => {
      if (!this.running) return;
      this.demoState = {
        active: true,
        stepIndex: 5,
        totalSteps: 5,
        stepLabel: 'Injecting Abnormal Diagnostic Frame (0x7DF)',
        completed: false,
      };
      this.triggerAttack('ABNORMAL_INJECTION', { canId: '0x7DF', durationMs: 4000 });
      this.emit({ type: 'status', status: this.getStatus() });
    });

    schedule(22400, () => {
      if (!this.running) return;
      this.demoState = {
        active: false,
        stepIndex: 5,
        totalSteps: 5,
        stepLabel: 'Guided demo complete — select an incident to investigate',
        completed: true,
      };
      this.emit({ type: 'status', status: this.getStatus() });
    });
  }

  _schedulerTick() {
    if (!this.running) return;
    const now = Date.now();
    this.simTick += 1;

    // Smoothly evolve vehicle physics
    const t = this.simTick * 0.05;
    this.vehicleState.speedKmh = clamp(62 + Math.sin(t * 0.35) * 6, 48, 78);
    this.vehicleState.steeringDeg = Math.sin(t * 0.6) * 8;
    this.vehicleState.rpm = Math.round(2200 + Math.sin(t * 0.35) * 240);
    this.vehicleState.throttlePct = Math.round(26 + Math.sin(t * 0.4) * 6);

    const emittedFrames = [];
    for (const [canId, ecu] of Object.entries(ECU_CATALOG)) {
      const last = this.vehicleState.lastScheduledAt[canId] || 0;
      if (now - last >= ecu.nominalPeriodMs) {
        this.vehicleState.lastScheduledAt[canId] = now;
        const bytes = this._encodeNominalFrame(canId);
        const frame = this.processFrame({ canId, bytes, timestamp: now });
        emittedFrames.push(frame);
      }
    }

    if (emittedFrames.length > 0) {
      this._emitBatch(emittedFrames);
    }
  }

  _encodeNominalFrame(canId) {
    const c = (this.vehicleState.counters[canId] + 1) & 0x0f;
    this.vehicleState.counters[canId] = c;
    const vs = this.vehicleState;
    let b = [0, 0, 0, 0, 0, 0, c, 0];

    if (canId === '0x0C0') {
      const angleRaw = Math.round((vs.steeringDeg + 540) * 10);
      const torqueRaw = Math.round(Math.sin(this.simTick * 0.03) * 25 + 128);
      b = [(angleRaw >> 8) & 0xff, angleRaw & 0xff, torqueRaw & 0xff, 0x01, 0x00, 0x20, 0x10 | c, 0];
    } else if (canId === '0x110') {
      const rpm = vs.rpm;
      b = [(rpm >> 8) & 0xff, rpm & 0xff, vs.throttlePct & 0xff, 0x58, 0x42, 0x01, 0x20 | c, 0];
    } else if (canId === '0x1A0') {
      const spd = Math.round(vs.speedKmh * 2);
      b = [spd & 0xff, spd & 0xff, spd & 0xff, spd & 0xff, 0x00, 0x02, 0x30 | c, 0];
    } else if (canId === '0x220') {
      // Nominal radar: TTC 4.8s (48 * 0.1s), decel 0.0 m/s^2, AEB standby
      b = [0x30, 0x00, 0x00, 0x01, 0x14, 0x00, 0x40 | c, 0];
    } else if (canId === '0x2F0') {
      // BMS: 78% SoC, 396V (0x018C), 42A, 31C
      b = [vs.socPct & 0xff, 0x01, 0x8c, 0x2a, 0x1f, 0x01, 0x50 | c, 0];
    } else if (canId === '0x3B0') {
      // BCM: Gear D (0x04), Doors locked (0x00), Indicators off
      b = [vs.gear, 0x00, 0x00, 0x10, 0x01, 0x00, 0x60 | c, 0];
    }

    b[7] = computeChecksum(canId, b);
    return b;
  }

  /**
   * Inject one of the 4 supported attacks onto the live bus.
   * Each attack alters real wire frames; the IDS detects them purely via processFrame().
   */
  triggerAttack(attackType, options = {}) {
    if (!ATTACK_TYPES.includes(attackType)) {
      throw new Error(`Unsupported attack type: ${attackType}`);
    }
    if (!this.running) {
      this.start();
    }

    // Stop any existing interval for this attack type
    this.stopAttack(attackType);

    const durationMs = clamp(Number(options.durationMs) || 4500, 1000, 15000);
    const canId = options.canId || this._defaultAttackTarget(attackType);
    const startedAt = Date.now();
    const endsAt = startedAt + durationMs;

    this.activeAttacks[attackType] = {
      attackType,
      canId,
      startedAt,
      endsAt,
    };

    const runBurst = () => {
      const now = Date.now();
      if (!this.running || now >= endsAt) {
        this.stopAttack(attackType);
        return;
      }

      const frames = [];
      if (attackType === 'FLOODING') {
        // High-priority DoS flood burst (multiple frames per 35ms interval)
        for (let i = 0; i < 4; i++) {
          const floodBytes =
            canId === '0x000'
              ? [0xff, 0xff, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef]
              : [0x9f, 0xff, 0x7f, 0x01, 0x00, 0x20, 0x10, 0xff];
          frames.push(this.processFrame({ canId, bytes: floodBytes, timestamp: now + i }));
        }
      } else if (attackType === 'ID_SPOOFING') {
        // Masquerade frame with corrupted RPM/torque & forged counter/CRC
        const spoofCounter = (this.vehicleState.counters[canId] + 7) & 0x0f;
        const base =
          canId === '0x0C0'
            ? [0x26, 0x40, 0xe8, 0x03, 0x00, 0x20, 0x10 | spoofCounter, 0x00]
            : [0x1c, 0x20, 0x64, 0x7f, 0x99, 0x02, 0x20 | spoofCounter, 0x00];
        base[7] = (computeChecksum(canId, base) ^ 0xa5) & 0xff; // bad CRC
        frames.push(this.processFrame({ canId, bytes: base, timestamp: now }));
      } else if (attackType === 'REPLAY') {
        // Replay an exact historical frame captured earlier on this CAN ID
        const pool = this.capturedReplayPool.get(canId);
        let replayed;
        if (pool && pool.length > 0) {
          replayed = [...pool[0]];
        } else {
          // Fallback deterministic historical capture if triggered in first 100ms
          replayed = [0x30, 0x00, 0x00, 0x01, 0x14, 0x00, 0x41, 0];
          replayed[7] = computeChecksum(canId, replayed);
        }
        frames.push(this.processFrame({ canId, bytes: replayed, timestamp: now }));
      } else if (attackType === 'ABNORMAL_INJECTION') {
        if (canId === '0x7DF' || !ECU_CATALOG[canId]) {
          // Unauthorized OBD-II UDS Diagnostic / ECU Reset injection while driving
          const diagBytes = [0x02, 0x11, 0x01, 0x00, 0x00, 0x00, 0x00, 0xaa];
          frames.push(this.processFrame({ canId: canId || '0x7DF', bytes: diagBytes, timestamp: now }));
        } else {
          // Valid CRC & incremented counter, but physically impossible emergency AEB/steering/unlock command
          const c = (this.vehicleState.counters[canId] + 1) & 0x0f;
          this.vehicleState.counters[canId] = c;
          let payload;
          if (canId === '0x220') {
            // Phantom AEB full brake (0xE8) while TTC says 5.2s (0x34)
            payload = [0x34, 0x01, 0xe8, 0xff, 0x14, 0x00, 0x40 | c, 0];
          } else if (canId === '0x1A0') {
            // Wheel speed jump to 220 km/h (0xDC * 1) while vehicle at 62 km/h
            payload = [0xdc, 0xdc, 0x10, 0xdc, 0x7f, 0x09, 0x30 | c, 0];
          } else {
            // BCM door unlock while driving
            payload = [0x04, 0x0f, 0x03, 0x10, 0x01, 0x00, 0x60 | c, 0];
          }
          payload[7] = computeChecksum(canId, payload);
          frames.push(this.processFrame({ canId, bytes: payload, timestamp: now }));
        }
      }

      if (frames.length > 0) {
        this._emitBatch(frames);
      }
    };

    const intervalMs =
      attackType === 'FLOODING'
        ? 45
        : attackType === 'ID_SPOOFING'
          ? 110
          : attackType === 'REPLAY'
            ? 140
            : 240;

    // Fire immediately once, then repeat for durationMs
    runBurst();
    const timer = setInterval(runBurst, intervalMs);
    this.attackTimers.set(attackType, timer);
    this.emit({ type: 'status', status: this.getStatus() });

    return this.activeAttacks[attackType];
  }

  stopAttack(attackType) {
    const timer = this.attackTimers.get(attackType);
    if (timer) {
      clearInterval(timer);
      this.attackTimers.delete(attackType);
    }
    if (this.activeAttacks[attackType]) {
      this.activeAttacks[attackType] = null;
      this.emit({ type: 'status', status: this.getStatus() });
    }
  }

  _defaultAttackTarget(attackType) {
    switch (attackType) {
      case 'FLOODING':
        return '0x000';
      case 'ID_SPOOFING':
        return '0x110';
      case 'REPLAY':
        return '0x220';
      case 'ABNORMAL_INJECTION':
        return '0x7DF';
      default:
        return '0x110';
    }
  }

  /**
   * Core wire-level IDS inspection pipeline.
   * Every frame enters here and is evaluated strictly on CAN ID, timing, and payload bytes.
   */
  processFrame({ canId, bytes, timestamp = Date.now() }) {
    const ecu = ECU_CATALOG[canId];
    const ecuName = ecu ? ecu.ecuName : canId === '0x000' ? 'BUS_ARB_FLOOD' : canId === '0x7DF' ? 'OBD_UDS_DIAG' : 'UNKNOWN_ECU';

    if (!this.knownLanes.includes(canId)) {
      this.knownLanes.push(canId);
    }

    let tracker = this.idTrackers.get(canId);
    if (!tracker) {
      tracker = {
        timestamps: [],
        lastTimestamp: null,
        lastCounter: null,
        recentPayloads: [],
        lastSpeedAvg: null,
        lastSteerAngle: null,
      };
      this.idTrackers.set(canId, tracker);
    }

    const dtMs = tracker.lastTimestamp !== null ? Math.max(1, timestamp - tracker.lastTimestamp) : ecu ? ecu.nominalPeriodMs : 100;
    tracker.lastTimestamp = timestamp;
    tracker.timestamps.push(timestamp);
    // Keep 1000 ms sliding window
    const cutoff = timestamp - 1000;
    while (tracker.timestamps.length > 0 && tracker.timestamps[0] < cutoff) {
      tracker.timestamps.shift();
    }

    const freqHz = Number((tracker.timestamps.length >= 2
      ? Math.max(tracker.timestamps.length, 1000 / Math.max(dtMs, 1))
      : 1000 / Math.max(dtMs, 1)
    ).toFixed(1));

    const payloadHex = bytes.map(toHexByte);
    const payloadKey = payloadHex.join('');

    // --- Detection Checks ---
    let detection = null;
    const nominalHz = ecu ? ecu.nominalHz : 0;
    const nominalPeriodMs = ecu ? ecu.nominalPeriodMs : 100;

    // 1. FLOODING check
    if (canId === '0x000' || (ecu && tracker.timestamps.length >= Math.max(5, Math.ceil(nominalHz * 2.5)) && dtMs < nominalPeriodMs * 0.45)) {
      detection = {
        attackType: 'FLOODING',
        severity: 'CRITICAL',
        title: `Bus Flooding / DoS on ${canId}`,
        reason:
          canId === '0x000'
            ? `Dominant arbitration ID 0x000 saturating bus at ${freqHz} Hz (dt=${dtMs}ms)`
            : `Frame rate ${freqHz} Hz exceeds ${nominalHz} Hz baseline by ${(freqHz / nominalHz).toFixed(1)}x`,
        changedByteIndices: [0, 1, 2, 3, 4, 5, 6, 7],
        byteAnnotations: [`Rate: ${freqHz} Hz vs ${nominalHz || 0} Hz nominal`, `Δt: ${dtMs} ms`],
      };
    }

    // 2. ABNORMAL INJECTION (unauthorized CAN ID)
    if (!detection && !ecu) {
      const isUdsReset = bytes[0] === 0x02 && (bytes[1] === 0x11 || bytes[1] === 0x10 || bytes[1] === 0x27);
      detection = {
        attackType: 'ABNORMAL_INJECTION',
        severity: isUdsReset ? 'HIGH' : 'MEDIUM',
        title: `Unauthorized ID ${canId} (${ecuName})`,
        reason: isUdsReset
          ? `Diagnostic UDS service 0x${toHexByte(bytes[1])} (ECU Reset/Session) injected during active drive`
          : `Unregistered arbitration ID ${canId} observed on operational powertrain/chassis bus`,
        changedByteIndices: [0, 1, 2, 7],
        byteAnnotations: [
          `Byte 0 (PCI Len): 0x${payloadHex[0]}`,
          `Byte 1 (UDS SID): 0x${payloadHex[1]}`,
          `Byte 2 (SubFn): 0x${payloadHex[2]}`,
        ],
      };
    }

    // 3. REPLAY check (exact historical frame or stale counter with valid CRC)
    if (!detection && ecu) {
      const expectedCrc = computeChecksum(canId, bytes);
      const actualCrc = bytes[7] & 0xff;
      const actualCounter = bytes[6] & 0x0f;
      const counterGap =
        tracker.lastCounter !== null ? (actualCounter - tracker.lastCounter + 16) % 16 : 1;
      const seenBefore = tracker.recentPayloads.includes(payloadKey);
      const staleCounter = tracker.lastCounter !== null && actualCounter === tracker.lastCounter;

      if (actualCrc === expectedCrc && (staleCounter || (seenBefore && counterGap !== 1))) {
        detection = {
          attackType: 'REPLAY',
          severity: 'HIGH',
          title: `Frame Replay on ${canId} (${ecu.ecuName})`,
          reason: seenBefore
            ? `Exact 8-byte payload [${payloadHex.join(' ')}] replayed out-of-sequence (counter ${actualCounter})`
            : `Stale alive counter (${actualCounter}) repeated without increment`,
          changedByteIndices: [6, 7],
          byteAnnotations: [
            `Byte 6 Alive: frozen/replayed at ${actualCounter} (expected ${(tracker.lastCounter + 1) & 0x0f})`,
            `Signature: ${payloadHex.slice(0, 4).join(' ')} matched captured frame`,
          ],
        };
      }
    }

    // 4. ID SPOOFING (CRC mismatch or non-replay alive counter discontinuity on known ECU)
    if (!detection && ecu) {
      const expectedCrc = computeChecksum(canId, bytes);
      const actualCrc = bytes[7] & 0xff;
      const actualCounter = bytes[6] & 0x0f;
      const counterGap =
        tracker.lastCounter !== null ? (actualCounter - tracker.lastCounter + 16) % 16 : 1;

      if (actualCrc !== expectedCrc) {
        detection = {
          attackType: 'ID_SPOOFING',
          severity: 'HIGH',
          title: `ID Spoofing on ${canId} (${ecu.ecuName})`,
          reason: `Checksum mismatch (got 0x${toHexByte(actualCrc)}, expected 0x${toHexByte(expectedCrc)}) and alive counter discontinuity (${tracker.lastCounter ?? '?'} → ${actualCounter})`,
          changedByteIndices: [0, 1, 2, 6, 7],
          byteAnnotations: [
            `Byte 6 Alive: ${actualCounter} (expected ${tracker.lastCounter !== null ? (tracker.lastCounter + 1) & 0x0f : 'seq'})`,
            `Byte 7 CRC: 0x${toHexByte(actualCrc)} ≠ expected 0x${toHexByte(expectedCrc)}`,
          ],
        };
      } else if (tracker.lastCounter !== null && counterGap > 1) {
        detection = {
          attackType: 'ID_SPOOFING',
          severity: 'HIGH',
          title: `Counter Jump / Masquerade on ${canId}`,
          reason: `Alive counter jumped from ${tracker.lastCounter} to ${actualCounter} (Δ=${counterGap}) with phase collision Δt=${dtMs}ms`,
          changedByteIndices: [6],
          byteAnnotations: [`Byte 6 Alive: ${tracker.lastCounter} → ${actualCounter} (Δ=${counterGap})`],
        };
      }
    }

    // 5. ABNORMAL INJECTION (Physical plausibility bounds on known ECU with valid CRC/counter)
    if (!detection && ecu) {
      if (canId === '0x220') {
        const ttcDeciSec = bytes[0];
        const decelRaw = bytes[2];
        if (decelRaw >= 0xc0 && ttcDeciSec >= 0x28) {
          detection = {
            attackType: 'ABNORMAL_INJECTION',
            severity: 'CRITICAL',
            title: `Phantom AEB Brake Injection on ${canId}`,
            reason: `Emergency decel command (0x${payloadHex[2]}) conflicts with clear radar TTC ${(ttcDeciSec / 10).toFixed(1)}s`,
            changedByteIndices: [1, 2, 3],
            byteAnnotations: [
              `Byte 0 (TTC): ${(ttcDeciSec / 10).toFixed(1)} s (no obstacle)`,
              `Byte 2 (Decel Req): 0x${payloadHex[2]} (max emergency braking)`,
            ],
          };
        }
      } else if (canId === '0x1A0') {
        const avg = (bytes[0] + bytes[1] + bytes[2] + bytes[3]) / 8; // km/h
        if (tracker.lastSpeedAvg !== null && Math.abs(avg - tracker.lastSpeedAvg) > 35) {
          detection = {
            attackType: 'ABNORMAL_INJECTION',
            severity: 'HIGH',
            title: `Implausible Wheel Speed Spike on ${canId}`,
            reason: `Wheel speed jumped from ${tracker.lastSpeedAvg.toFixed(0)} km/h to ${avg.toFixed(0)} km/h in ${dtMs}ms`,
            changedByteIndices: [0, 1, 2, 3],
            byteAnnotations: [`Bytes 0-3 Speed: ${avg.toFixed(0)} km/h vs prior ${tracker.lastSpeedAvg.toFixed(0)} km/h`],
          };
        }
      } else if (canId === '0x3B0') {
        if (bytes[1] === 0x0f && this.vehicleState.speedKmh > 20) {
          detection = {
            attackType: 'ABNORMAL_INJECTION',
            severity: 'MEDIUM',
            title: `Abnormal Door Unlock While Moving (${canId})`,
            reason: `Body gateway unlock mask 0x0F injected at ${this.vehicleState.speedKmh.toFixed(0)} km/h`,
            changedByteIndices: [1, 2],
            byteAnnotations: [`Byte 1 (Door Lock Mask): 0x0F (all unlocked at speed)`],
          };
        }
      }
    }

    // Update tracker baselines ONLY on clean normal frames so attackers don't poison baseline
    if (!detection && ecu) {
      tracker.lastCounter = bytes[6] & 0x0f;
      tracker.recentPayloads.push(payloadKey);
      if (tracker.recentPayloads.length > 12) {
        tracker.recentPayloads.shift();
      }
      this.lastNormalPayload.set(canId, [...payloadHex]);
      if (canId === '0x1A0') {
        tracker.lastSpeedAvg = (bytes[0] + bytes[1] + bytes[2] + bytes[3]) / 8;
      }
      const pool = this.capturedReplayPool.get(canId) || [];
      if (pool.length < 6) {
        pool.push([...bytes]);
        this.capturedReplayPool.set(canId, pool);
      }
    }

    // Record frame & counters
    this.seq += 1;
    this.framesProcessed += 1;
    if (detection) {
      this.threatsDetected += 1;
    }

    const sec = Math.floor(timestamp / 1000);
    let bucket = this.activityBuckets.get(sec);
    if (!bucket) {
      bucket = { sec, normal: 0, threat: 0 };
      this.activityBuckets.set(sec, bucket);
      // Prune buckets older than 90s
      const pruneBefore = sec - 90;
      for (const k of this.activityBuckets.keys()) {
        if (k < pruneBefore) this.activityBuckets.delete(k);
      }
    }
    if (detection) {
      bucket.threat += 1;
    } else {
      bucket.normal += 1;
    }

    const frame = {
      seq: this.seq,
      ts: timestamp,
      timeIso: new Date(timestamp).toISOString(),
      canId,
      ecuName,
      dlc: bytes.length,
      bytes: payloadHex,
      dtMs,
      freqHz,
      nominalHz,
      flagged: Boolean(detection),
      attackType: detection ? detection.attackType : null,
      severity: detection ? detection.severity : null,
      reason: detection ? detection.reason : 'Nominal timing & payload invariants',
    };

    this.recentFrames.unshift(frame);
    if (this.recentFrames.length > 120) {
      this.recentFrames.pop();
    }

    this.timelineFrames.push({
      seq: frame.seq,
      ts: frame.ts,
      canId: frame.canId,
      flagged: frame.flagged,
      attackType: frame.attackType,
      severity: frame.severity,
      freqHz: frame.freqHz,
      bytes: frame.bytes,
      reason: frame.reason,
    });
    // Trim timeline frames older than 20s or > 2500 items
    const tlCutoff = timestamp - 20000;
    while (
      this.timelineFrames.length > 2500 ||
      (this.timelineFrames.length > 0 && this.timelineFrames[0].ts < tlCutoff)
    ) {
      this.timelineFrames.shift();
    }

    let updatedIncident = null;
    if (detection) {
      updatedIncident = this._recordIncident(frame, detection);
    }

    frame._updatedIncident = updatedIncident;
    return frame;
  }

  _recordIncident(frame, detection) {
    const key = `${detection.attackType}:${frame.canId}`;
    let incident = this.incidentMap.get(key);
    const baseline = this.lastNormalPayload.get(frame.canId) || null;

    if (!incident) {
      this.incidentCounter += 1;
      incident = {
        id: `INC-${String(this.incidentCounter).padStart(3, '0')}`,
        attackType: detection.attackType,
        severity: detection.severity,
        canId: frame.canId,
        ecuName: frame.ecuName,
        title: detection.title,
        summary: detection.reason,
        firstSeen: frame.ts,
        lastSeen: frame.ts,
        hitCount: 1,
        peakFreqHz: frame.freqHz,
        nominalFreqHz: frame.nominalHz,
        evidenceBytes: [...frame.bytes],
        baselineBytes: baseline ? [...baseline] : null,
        changedByteIndices: detection.changedByteIndices,
        byteAnnotations: detection.byteAnnotations,
        investigated: false,
        investigatedAt: null,
        explanation: null,
      };
      this.incidentMap.set(key, incident);
      this.incidents.unshift(incident);
    } else {
      incident.lastSeen = frame.ts;
      incident.hitCount += 1;
      incident.peakFreqHz = Math.max(incident.peakFreqHz, frame.freqHz);
      incident.evidenceBytes = [...frame.bytes];
      if (!incident.baselineBytes && baseline) {
        incident.baselineBytes = [...baseline];
      }
      incident.summary = detection.reason;
      incident.byteAnnotations = detection.byteAnnotations;
      incident.changedByteIndices = detection.changedByteIndices;
      // Re-open if new hits arrive after previous investigation? Keep investigated status unless reopened, or clear investigated on fresh spike if >5s gap
      if (incident.investigated && frame.ts - (incident.investigatedAt || 0) > 2000) {
        incident.investigated = false;
        incident.investigatedAt = null;
      }
    }
    return { ...incident };
  }

  markInvestigated(incidentId, investigated = true) {
    const incident = this.incidents.find((inc) => inc.id === incidentId);
    if (!incident) return null;
    incident.investigated = Boolean(investigated);
    incident.investigatedAt = incident.investigated ? Date.now() : null;
    const copy = { ...incident };
    this.emit({ type: 'incident_updated', incident: copy });
    return copy;
  }

  setIncidentExplanation(incidentId, explanation) {
    const incident = this.incidents.find((inc) => inc.id === incidentId);
    if (!incident) return null;
    incident.explanation = explanation;
    const copy = { ...incident };
    this.emit({ type: 'incident_updated', incident: copy });
    return copy;
  }

  getActivity60s(now = Date.now()) {
    const currentSec = Math.floor(now / 1000);
    const out = [];
    for (let s = currentSec - 59; s <= currentSec; s++) {
      const b = this.activityBuckets.get(s);
      out.push({
        sec: s,
        normal: b ? b.normal : 0,
        threat: b ? b.threat : 0,
      });
    }
    return out;
  }

  getSeverityDistribution() {
    const counts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
    for (const inc of this.incidents) {
      if (counts[inc.severity] !== undefined) {
        counts[inc.severity] += 1;
      }
    }
    return counts;
  }

  getStatus() {
    return {
      running: this.running,
      demoState: { ...this.demoState },
      activeAttacks: { ...this.activeAttacks },
      framesProcessed: this.framesProcessed,
      threatsDetected: this.threatsDetected,
      severityDistribution: this.getSeverityDistribution(),
    };
  }

  getSnapshot() {
    const now = Date.now();
    return {
      status: this.getStatus(),
      lanes: this.knownLanes.map((canId) => ({
        canId,
        ecuName: ECU_CATALOG[canId]?.ecuName || (canId === '0x000' ? 'BUS_ARB_FLOOD' : canId === '0x7DF' ? 'OBD_UDS_DIAG' : 'UNKNOWN_ECU'),
        domain: ECU_CATALOG[canId]?.domain || 'Unauthorized / External',
        nominalHz: ECU_CATALOG[canId]?.nominalHz || 0,
      })),
      incidents: this.incidents.map((i) => ({ ...i })),
      recentFrames: this.recentFrames.slice(0, 80),
      timelineFrames: this.timelineFrames.filter((f) => f.ts >= now - 14000),
      activity60s: this.getActivity60s(now),
      serverTime: now,
    };
  }

  _emitBatch(frames) {
    const updatedIncidents = [];
    const seenIds = new Set();
    for (const f of frames) {
      if (f._updatedIncident && !seenIds.has(f._updatedIncident.id)) {
        seenIds.add(f._updatedIncident.id);
        updatedIncidents.push(f._updatedIncident);
      }
      delete f._updatedIncident;
    }

    this.emit({
      type: 'frames',
      frames,
      incidents: updatedIncidents,
      lanes: this.knownLanes.map((canId) => ({
        canId,
        ecuName: ECU_CATALOG[canId]?.ecuName || (canId === '0x000' ? 'BUS_ARB_FLOOD' : canId === '0x7DF' ? 'OBD_UDS_DIAG' : 'UNKNOWN_ECU'),
        domain: ECU_CATALOG[canId]?.domain || 'Unauthorized / External',
        nominalHz: ECU_CATALOG[canId]?.nominalHz || 0,
      })),
      status: this.getStatus(),
      activity60s: this.getActivity60s(),
      serverTime: Date.now(),
    });
  }
}
