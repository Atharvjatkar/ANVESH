import React, { useState } from 'react';
import { AlertTriangle, Square, Zap } from 'lucide-react';
import type { ActiveAttackInfo, AttackType } from '../types';
import type { UiStrings } from '../i18n/strings';

interface AttackLabProps {
  ui: UiStrings;
  activeAttacks: Record<AttackType, ActiveAttackInfo | null>;
  onTriggerAttack: (attackType: AttackType, canId: string) => Promise<void>;
  onStopAttack: (attackType: AttackType) => Promise<void>;
}

interface AttackSpec {
  attackType: AttackType;
  labelKey: 'floodingLabel' | 'spoofingLabel' | 'replayLabel' | 'abnormalLabel';
  descKey: 'floodingDesc' | 'spoofingDesc' | 'replayDesc' | 'abnormalDesc';
  targets: Array<{ canId: string; label: string }>;
}

const ATTACK_SPECS: AttackSpec[] = [
  {
    attackType: 'FLOODING',
    labelKey: 'floodingLabel',
    descKey: 'floodingDesc',
    targets: [
      { canId: '0x000', label: '0x000 · Dominant Arb Flood' },
      { canId: '0x0C0', label: '0x0C0 · EPS Steering Flood' },
    ],
  },
  {
    attackType: 'ID_SPOOFING',
    labelKey: 'spoofingLabel',
    descKey: 'spoofingDesc',
    targets: [
      { canId: '0x110', label: '0x110 · ECM Powertrain' },
      { canId: '0x0C0', label: '0x0C0 · EPS Torque' },
    ],
  },
  {
    attackType: 'REPLAY',
    labelKey: 'replayLabel',
    descKey: 'replayDesc',
    targets: [
      { canId: '0x220', label: '0x220 · ADAS AEB Cmd' },
      { canId: '0x110', label: '0x110 · ECM Powertrain' },
    ],
  },
  {
    attackType: 'ABNORMAL_INJECTION',
    labelKey: 'abnormalLabel',
    descKey: 'abnormalDesc',
    targets: [
      { canId: '0x7DF', label: '0x7DF · OBD UDS ECU Reset' },
      { canId: '0x220', label: '0x220 · Phantom AEB Slam' },
      { canId: '0x1A0', label: '0x1A0 · Wheel Speed Spike' },
      { canId: '0x3B0', label: '0x3B0 · Unlock at Speed' },
    ],
  },
];

export const AttackLab: React.FC<AttackLabProps> = ({
  ui,
  activeAttacks,
  onTriggerAttack,
  onStopAttack,
}) => {
  const [selectedTargets, setSelectedTargets] = useState<Record<AttackType, string>>({
    FLOODING: '0x000',
    ID_SPOOFING: '0x110',
    REPLAY: '0x220',
    ABNORMAL_INJECTION: '0x7DF',
  });
  const [pendingType, setPendingType] = useState<AttackType | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleTrigger = async (spec: AttackSpec) => {
    setErrorMsg(null);
    setPendingType(spec.attackType);
    try {
      await onTriggerAttack(spec.attackType, selectedTargets[spec.attackType]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Attack injection failed');
    } finally {
      setPendingType(null);
    }
  };

  const handleStop = async (attackType: AttackType) => {
    setErrorMsg(null);
    setPendingType(attackType);
    try {
      await onStopAttack(attackType);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to stop attack');
    } finally {
      setPendingType(null);
    }
  };

  return (
    <section className="instrument-section" aria-label="Attack Lab">
      <div className="section-header">
        <div className="section-title-group">
          <h2 className="section-title">{ui.attackLabTitle}</h2>
          <span className="section-meta">{ui.attackLabMeta}</span>
        </div>
      </div>

      {errorMsg && (
        <div className="error-banner">
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={14} /> {errorMsg}
          </span>
          <button type="button" className="btn btn-ghost" onClick={() => setErrorMsg(null)}>
            Dismiss
          </button>
        </div>
      )}

      <div className="attack-grid">
        {ATTACK_SPECS.map((spec) => {
          const active = activeAttacks[spec.attackType];
          const isBusy = pendingType === spec.attackType;

          return (
            <div key={spec.attackType} className={`attack-module ${active ? 'active' : ''}`}>
              <div>
                <div className="attack-mod-head">
                  <span className="attack-mod-title">{ui[spec.labelKey]}</span>
                  {active && <span className="sev-tag threat">ACTIVE · {active.canId}</span>}
                </div>
                <p className="attack-mod-desc" style={{ marginTop: 6 }}>
                  {ui[spec.descKey]}
                </p>
              </div>

              <div className="attack-controls-row">
                <select
                  aria-label={`${ui[spec.labelKey]} target CAN ID`}
                  className="target-select"
                  value={selectedTargets[spec.attackType]}
                  disabled={Boolean(active)}
                  onChange={(e) =>
                    setSelectedTargets((prev) => ({
                      ...prev,
                      [spec.attackType]: e.target.value,
                    }))
                  }
                >
                  {spec.targets.map((t) => (
                    <option key={t.canId} value={t.canId}>
                      {t.label}
                    </option>
                  ))}
                </select>

                {active ? (
                  <button
                    type="button"
                    className="btn btn-threat"
                    disabled={isBusy}
                    onClick={() => handleStop(spec.attackType)}
                  >
                    <Square size={12} /> {ui.stop}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-threat"
                    disabled={isBusy}
                    onClick={() => handleTrigger(spec)}
                  >
                    <Zap size={12} /> {ui.inject}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
