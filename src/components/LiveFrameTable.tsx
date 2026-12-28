import React from 'react';
import type { CanFrame } from '../types';
import type { UiStrings } from '../i18n/strings';
import { formatClockMs } from '../utils/format';

interface LiveFrameTableProps {
  ui: UiStrings;
  frames: CanFrame[];
  onSelectFrame: (frame: CanFrame) => void;
}

export const LiveFrameTable: React.FC<LiveFrameTableProps> = ({ ui, frames, onSelectFrame }) => {
  return (
    <div className="table-pane">
      <div className="section-header">
        <div className="section-title-group">
          <h2 className="section-title">{ui.liveFramesTitle}</h2>
        </div>
        <span className="section-meta mono">{frames.length} recent</span>
      </div>

      <div className="surface-card">
      {frames.length === 0 ? (
        <div className="inline-empty">
          <div className="state-title">{ui.frameBufferEmpty}</div>
          <div className="state-desc">{ui.frameBufferDesc}</div>
        </div>
      ) : (
        <div className="table-scroll">
          <table className="frame-table">
            <thead>
              <tr>
                <th>{ui.colTime}</th>
                <th>{ui.colId}</th>
                <th>{ui.colBytes}</th>
                <th>{ui.colFreq}</th>
                <th>{ui.colVerdict}</th>
              </tr>
            </thead>
            <tbody>
              {frames.map((frame) => (
                <tr
                  key={frame.seq}
                  className={frame.flagged ? 'row-threat' : 'row-normal'}
                  onClick={() => onSelectFrame(frame)}
                  style={{ cursor: frame.flagged ? 'pointer' : 'default' }}
                  title={frame.reason}
                >
                  <td className="mono" style={{ color: 'var(--text-secondary)' }}>
                    {formatClockMs(frame.ts)}
                  </td>
                  <td className="mono">
                    <span className={frame.flagged ? 'id-red' : 'id-cyan'}>{frame.canId}</span>{' '}
                    <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                      {frame.ecuName}
                    </span>
                  </td>
                  <td className="bytes-cell">{frame.bytes.join(' ')}</td>
                  <td className="mono">{frame.freqHz.toFixed(1)} Hz</td>
                  <td className="mono">
                    {frame.flagged ? (
                      <span className="sev-tag threat">{frame.attackType}</span>
                    ) : (
                      <span style={{ color: 'var(--cyan)', fontSize: 11 }}>NOMINAL</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      </div>
    </div>
  );
};
