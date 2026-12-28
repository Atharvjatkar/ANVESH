import React, { useState } from 'react';
import type { ActivityBucket } from '../types';
import type { UiStrings } from '../i18n/strings';
import { formatShortTime } from '../utils/format';

interface ActivityChart60sProps {
  ui: UiStrings;
  buckets: ActivityBucket[];
}

export const ActivityChart60s: React.FC<ActivityChart60sProps> = ({ ui, buckets }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const totalFramesInWindow = buckets.reduce((acc, b) => acc + b.normal + b.threat, 0);
  const maxVal = Math.max(
    10,
    ...buckets.map((b) => b.normal + b.threat)
  );

  const width = 560;
  const height = 160;
  const padLeft = 36;
  const padRight = 8;
  const padTop = 10;
  const padBottom = 22;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const barStep = plotW / Math.max(1, buckets.length);
  const barW = Math.max(3, barStep - 2);

  const hovered = hoveredIdx !== null ? buckets[hoveredIdx] : null;

  return (
    <div className="chart-pane">
      <div className="section-header">
        <div className="section-title-group">
          <h2 className="section-title">{ui.activityTitle}</h2>
        </div>
        <div className="analyzer-legend mono" style={{ fontSize: 12 }}>
          {hovered ? (
            <span>
              {formatShortTime(hovered.sec * 1000)} ·{' '}
              <span style={{ color: 'var(--cyan)' }}>{hovered.normal} norm</span> ·{' '}
              <span style={{ color: hovered.threat > 0 ? 'var(--red)' : 'var(--text-muted)' }}>
                {hovered.threat} threat
              </span>
            </span>
          ) : (
            <span>{totalFramesInWindow} frames / 60s</span>
          )}
        </div>
      </div>

      <div className="surface-card chart-body">
        {totalFramesInWindow === 0 ? (
          <div className="inline-empty" style={{ padding: '20px 10px' }}>
            <div className="state-title">{ui.noActivityTitle}</div>
            <div className="state-desc">{ui.noActivityDesc}</div>
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            style={{ width: '100%', height: 'auto', display: 'block' }}
            role="img"
            aria-label="60 second CAN bus frame activity chart"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            {/* Y-axis reference lines */}
            {[0, 0.5, 1].map((ratio) => {
              const y = padTop + plotH * (1 - ratio);
              const val = Math.round(maxVal * ratio);
              return (
                <g key={ratio}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="rgba(15,23,42,0.06)"
                    strokeWidth="1"
                  />
                  <text
                    x={padLeft - 6}
                    y={y + 3}
                    textAnchor="end"
                    fill="#86868b"
                    fontSize="10"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {val}
                  </text>
                </g>
              );
            })}

            {/* X-axis markers */}
            {[
              { idx: 0, label: '-60s' },
              { idx: 15, label: '-45s' },
              { idx: 30, label: '-30s' },
              { idx: 45, label: '-15s' },
              { idx: 59, label: 'NOW' },
            ].map((tick) => {
              const x = padLeft + tick.idx * barStep + barW / 2;
              return (
                <text
                  key={tick.label}
                  x={x}
                  y={height - 5}
                  textAnchor={tick.idx === 59 ? 'end' : tick.idx === 0 ? 'start' : 'middle'}
                  fill="#86868b"
                  fontSize="10"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {tick.label}
                </text>
              );
            })}

            {/* Stacked bars: Normal (cyan) + Threat (red) */}
            {buckets.map((b, idx) => {
              const x = padLeft + idx * barStep;
              const normalH = (b.normal / maxVal) * plotH;
              const threatH = (b.threat / maxVal) * plotH;
              const normalY = padTop + plotH - normalH;
              const threatY = normalY - threatH;
              const isHover = hoveredIdx === idx;

              return (
                <g
                  key={b.sec}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  style={{ cursor: 'crosshair' }}
                >
                  <rect
                    x={x}
                    y={padTop}
                    width={barStep}
                    height={plotH}
                    fill={isHover ? 'rgba(15,23,42,0.04)' : 'transparent'}
                  />
                  {b.normal > 0 && (
                    <rect
                      x={x}
                      y={normalY}
                      width={barW}
                      height={Math.max(1.5, normalH)}
                      rx={1.5}
                      fill="#0891b2"
                      fillOpacity={isHover ? 1 : 0.82}
                    />
                  )}
                  {b.threat > 0 && (
                    <rect
                      x={x}
                      y={threatY}
                      width={barW}
                      height={Math.max(2.5, threatH)}
                      rx={1.5}
                      fill="#dc2626"
                    />
                  )}
                </g>
              );
            })}
          </svg>
        )}
      </div>
    </div>
  );
};
