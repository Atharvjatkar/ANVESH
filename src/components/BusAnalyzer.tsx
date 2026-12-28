import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Play, Sparkles } from 'lucide-react';
import type { CanLane, ConnectionState, TimelineFrame } from '../types';
import type { UiStrings } from '../i18n/strings';
import { formatClockMs } from '../utils/format';

interface BusAnalyzerProps {
  ui: UiStrings;
  lanes: CanLane[];
  timelineFrames: TimelineFrame[];
  running: boolean;
  framesProcessed: number;
  connectionState: ConnectionState;
  onStart: () => void;
  onStartDemo: () => void;
  onSelectCanId: (canId: string) => void;
}

const WINDOW_MS = 12000;
const AXIS_HEIGHT = 28;
const LANE_HEIGHT = 42;

export const BusAnalyzer: React.FC<BusAnalyzerProps> = ({
  ui,
  lanes,
  timelineFrames,
  running,
  framesProcessed,
  connectionState,
  onStart,
  onStartDemo,
  onSelectCanId,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [hoveredFrame, setHoveredFrame] = useState<TimelineFrame | null>(null);
  const [canvasWidth, setCanvasWidth] = useState<number>(800);

  // Store latest timestamp when stopped so waveform freezes cleanly for inspection
  const anchorTimeRef = useRef<number>(Date.now());
  useEffect(() => {
    if (timelineFrames.length > 0) {
      anchorTimeRef.current = Math.max(
        anchorTimeRef.current,
        timelineFrames[timelineFrames.length - 1].ts
      );
    }
  }, [timelineFrames]);

  // Compute live Hz & threat presence per lane directly from captured timeline frames
  const laneStats = useMemo(() => {
    const map = new Map<string, { hz: number; hasThreat: boolean }>();
    for (const lane of lanes) {
      map.set(lane.canId, { hz: 0, hasThreat: false });
    }
    const latestCutoff = (running ? Date.now() : anchorTimeRef.current) - 2500;
    for (let i = timelineFrames.length - 1; i >= 0; i--) {
      const f = timelineFrames[i];
      const existing = map.get(f.canId) || { hz: 0, hasThreat: false };
      if (existing.hz === 0 && f.ts >= latestCutoff) {
        existing.hz = f.freqHz;
      }
      if (f.flagged && f.ts >= latestCutoff - 4500) {
        existing.hasThreat = true;
      }
      map.set(f.canId, existing);
    }
    return map;
  }, [lanes, timelineFrames, running]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setCanvasWidth(Math.max(240, Math.floor(entry.contentRect.width)));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const totalHeight = AXIS_HEIGHT + Math.max(1, lanes.length) * LANE_HEIGHT;

  useEffect(() => {
    let rafId = 0;

    const draw = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = window.devicePixelRatio || 1;
      const w = canvasWidth;
      const h = totalHeight;

      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      // Light Apple-clean background
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);

      const nowTs = running
        ? Date.now()
        : timelineFrames.length > 0
          ? timelineFrames[timelineFrames.length - 1].ts
          : Date.now();
      const startTs = nowTs - WINDOW_MS;

      // Top time axis bar
      ctx.fillStyle = '#fafafa';
      ctx.fillRect(0, 0, w, AXIS_HEIGHT);
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, AXIS_HEIGHT - 0.5);
      ctx.lineTo(w, AXIS_HEIGHT - 0.5);
      ctx.stroke();

      // Vertical grid lines every 2 seconds
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textBaseline = 'middle';
      for (let secOffset = 10; secOffset >= 0; secOffset -= 2) {
        const x = ((WINDOW_MS - secOffset * 1000) / WINDOW_MS) * w;
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.05)';
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, AXIS_HEIGHT);
        ctx.lineTo(Math.round(x) + 0.5, h);
        ctx.stroke();

        ctx.fillStyle = '#86868b';
        const label = secOffset === 0 ? 'NOW' : `-${secOffset}s`;
        const textX = secOffset === 0 ? Math.max(4, x - 26) : Math.max(4, x + 4);
        ctx.fillText(label, textX, AXIS_HEIGHT / 2);
      }

      // Lane separators & center baselines
      const laneIndexMap = new Map<string, number>();
      lanes.forEach((lane, idx) => {
        laneIndexMap.set(lane.canId, idx);
        const yTop = AXIS_HEIGHT + idx * LANE_HEIGHT;
        const yMid = yTop + LANE_HEIGHT / 2;

        ctx.strokeStyle = 'rgba(15, 23, 42, 0.05)';
        ctx.beginPath();
        ctx.moveTo(0, yTop + LANE_HEIGHT - 0.5);
        ctx.lineTo(w, yTop + LANE_HEIGHT - 0.5);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(8, 145, 178, 0.16)';
        ctx.beginPath();
        ctx.moveTo(0, yMid + 0.5);
        ctx.lineTo(w, yMid + 0.5);
        ctx.stroke();
      });

      // Draw ONE mark per CAN frame: normal in cyan, flagged in red
      // Draw normal marks first, then flagged marks on top so threats are never occluded
      for (let pass = 0; pass < 2; pass++) {
        const drawFlaggedPass = pass === 1;
        for (let i = 0; i < timelineFrames.length; i++) {
          const frame = timelineFrames[i];
          if (frame.flagged !== drawFlaggedPass) continue;
          if (frame.ts < startTs || frame.ts > nowTs + 150) continue;

          const laneIdx = laneIndexMap.get(frame.canId);
          if (laneIdx === undefined) continue;

          const x = ((frame.ts - startTs) / WINDOW_MS) * w;
          const yTop = AXIS_HEIGHT + laneIdx * LANE_HEIGHT;

          if (frame.flagged) {
            // Flagged frame: crisp red mark + top indicator cap
            ctx.fillStyle = '#dc2626';
            ctx.fillRect(Math.round(x) - 1, yTop + 4, 2.5, LANE_HEIGHT - 8);
            ctx.fillStyle = '#ef4444';
            ctx.fillRect(Math.round(x) - 2, yTop + 2, 4.5, 3);
          } else {
            // Normal frame: crisp ocean cyan mark
            ctx.fillStyle = 'rgba(8, 145, 178, 0.85)';
            ctx.fillRect(Math.round(x), yTop + 10, 1.5, LANE_HEIGHT - 20);
          }
        }
      }

      // Highlight hovered frame reticle
      if (hoveredFrame && hoveredFrame.ts >= startTs) {
        const laneIdx = laneIndexMap.get(hoveredFrame.canId);
        if (laneIdx !== undefined) {
          const x = ((hoveredFrame.ts - startTs) / WINDOW_MS) * w;
          const yTop = AXIS_HEIGHT + laneIdx * LANE_HEIGHT;
          ctx.strokeStyle = hoveredFrame.flagged ? '#dc2626' : '#1d1d1f';
          ctx.lineWidth = 1.25;
          ctx.strokeRect(Math.round(x) - 4, yTop + 3, 8, LANE_HEIGHT - 6);
        }
      }

      ctx.restore();
      if (running) {
        rafId = requestAnimationFrame(draw);
      }
    };

    draw();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [lanes, timelineFrames, running, canvasWidth, totalHeight, hoveredFrame]);

  const handlePointer = (e: React.MouseEvent<HTMLCanvasElement>, click = false) => {
    const canvas = canvasRef.current;
    if (!canvas || timelineFrames.length === 0) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    if (py < AXIS_HEIGHT) {
      setHoveredFrame(null);
      return;
    }

    const laneIdx = Math.floor((py - AXIS_HEIGHT) / LANE_HEIGHT);
    const lane = lanes[laneIdx];
    if (!lane) {
      setHoveredFrame(null);
      return;
    }

    const nowTs = running
      ? Date.now()
      : timelineFrames[timelineFrames.length - 1]?.ts || Date.now();
    const startTs = nowTs - WINDOW_MS;
    const targetTs = startTs + (px / rect.width) * WINDOW_MS;
    const toleranceMs = (14 / rect.width) * WINDOW_MS;

    let best: TimelineFrame | null = null;
    let bestDist = Infinity;
    for (let i = timelineFrames.length - 1; i >= 0; i--) {
      const f = timelineFrames[i];
      if (f.canId !== lane.canId) continue;
      const dist = Math.abs(f.ts - targetTs);
      if (dist <= toleranceMs) {
        // Prefer flagged frame if equidistant
        if (!best || (f.flagged && !best.flagged) || (f.flagged === best.flagged && dist < bestDist)) {
          best = f;
          bestDist = dist;
        }
      }
    }
    setHoveredFrame(best);
    if (click && best && best.flagged) {
      onSelectCanId(best.canId);
    }
  };

  return (
    <section className="instrument-section" aria-label="Bus Analyzer">
      <div className="section-header">
        <div className="section-title-group">
          <h2 className="section-title">{ui.busAnalyzerTitle}</h2>
          <span className="section-meta">{ui.busAnalyzerMeta}</span>
        </div>
        <div className="analyzer-legend">
          <span className="legend-item">
            <span className="legend-tick cyan" /> {ui.normalFrame}
          </span>
          <span className="legend-item">
            <span className="legend-tick red" /> {ui.flaggedThreat}
          </span>
        </div>
      </div>

      <div className="surface-card">
      <div className="analyzer-body">
        <div className="analyzer-lanes-rail">
          <div className="lane-axis-spacer mono">CAN ID / Hz</div>
          {lanes.map((lane) => {
            const st = laneStats.get(lane.canId);
            const isThreat = Boolean(st?.hasThreat);
            return (
              <div
                key={lane.canId}
                className={`lane-label-row ${isThreat ? 'threat-lane' : ''}`}
                title={`${lane.canId} · ${lane.ecuName} (${lane.domain})`}
              >
                <div className="lane-id-block">
                  <span className="lane-can-id mono">{lane.canId}</span>
                  <span className="lane-ecu-name">{lane.ecuName}</span>
                </div>
                <span className="lane-hz mono">
                  {st && st.hz > 0 ? `${st.hz.toFixed(0)}Hz` : '--'}
                </span>
              </div>
            );
          })}
        </div>

        <div className="analyzer-canvas-wrap" ref={wrapRef}>
          <canvas
            ref={canvasRef}
            className="analyzer-canvas"
            style={{ height: `${totalHeight}px` }}
            onMouseMove={(e) => handlePointer(e, false)}
            onMouseLeave={() => setHoveredFrame(null)}
            onClick={(e) => handlePointer(e, true)}
          />

          {connectionState === 'connecting' && framesProcessed === 0 && (
            <div className="state-overlay">
              <div className="state-title mono">{ui.initializingBus}</div>
              <div className="state-desc">
                Connecting to real-time 500 kbps CAN bus telemetry stream.
              </div>
            </div>
          )}

          {connectionState !== 'connecting' && framesProcessed === 0 && (
            <div className="state-overlay">
              <div className="state-title mono">{ui.busIdleTitle}</div>
              <div className="state-desc">{ui.busIdleDesc}</div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
                <button type="button" className="btn btn-cyan" onClick={onStart}>
                  <Play size={13} /> {ui.startCapture}
                </button>
                <button type="button" className="btn" onClick={onStartDemo}>
                  <Sparkles size={13} /> {ui.guidedDemo}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="analyzer-probe-bar mono">
        {hoveredFrame ? (
          <>
            <span>
              PROBE: {formatClockMs(hoveredFrame.ts)} ·{' '}
              <strong style={{ color: hoveredFrame.flagged ? 'var(--red)' : 'var(--cyan)' }}>
                {hoveredFrame.canId}
              </strong>{' '}
              · [{hoveredFrame.bytes.join(' ')}] · {hoveredFrame.freqHz} Hz
            </span>
            <span style={{ color: hoveredFrame.flagged ? 'var(--red-text)' : 'var(--text-secondary)' }}>
              {hoveredFrame.flagged
                ? `${hoveredFrame.attackType}: ${hoveredFrame.reason} (click mark to inspect)`
                : hoveredFrame.reason}
            </span>
          </>
        ) : (
          <>
            <span>{ui.hoverHint}</span>
            <span>{lanes.length} Active CAN IDs</span>
          </>
        )}
      </div>
      </div>
    </section>
  );
};
