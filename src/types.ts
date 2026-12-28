export type AttackType = 'FLOODING' | 'ID_SPOOFING' | 'REPLAY' | 'ABNORMAL_INJECTION';
export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type ConnectionState = 'connecting' | 'connected' | 'error';

export interface LanguageOption {
  code: string;
  label: string;
  nativeLabel: string;
}

export interface CanLane {
  canId: string;
  ecuName: string;
  domain: string;
  nominalHz: number;
}

export interface TimelineFrame {
  seq: number;
  ts: number;
  canId: string;
  flagged: boolean;
  attackType: AttackType | null;
  severity: Severity | null;
  freqHz: number;
  bytes: string[];
  reason: string;
}

export interface CanFrame {
  seq: number;
  ts: number;
  timeIso: string;
  canId: string;
  ecuName: string;
  dlc: number;
  bytes: string[];
  dtMs: number;
  freqHz: number;
  nominalHz: number;
  flagged: boolean;
  attackType: AttackType | null;
  severity: Severity | null;
  reason: string;
}

export interface ThreatExplanation {
  source: 'sarvam-ai' | 'built-in-fallback';
  model: string;
  fallbackReason: string | null;
  generatedAt: number;
  headline: string;
  mechanism: string;
  vehicleImpact: string;
  evidenceSummary: string;
  remediation: string[];
}

export interface BusPostureAnalysis {
  source: 'sarvam-ai' | 'built-in-fallback';
  model: string;
  fallbackReason: string | null;
  targetLanguage: string;
  generatedAt: number;
  riskLevel: string;
  executiveSummary: string;
  attackChainCorrelation: string;
  subsystemImpact: Array<{
    subsystem: string;
    status: 'NOMINAL' | 'COMPROMISED';
    detail: string;
  }>;
  priorityActions: string[];
}

export interface CopilotSuggestedCommand {
  action:
    | 'START_DEMO'
    | 'START_BUS'
    | 'STOP_BUS'
    | 'RESET_BUS'
    | 'INJECT_FLOODING'
    | 'INJECT_SPOOFING'
    | 'INJECT_REPLAY'
    | 'INJECT_ABNORMAL'
    | 'ANALYZE_BUS';
  label: string;
}

export interface CopilotMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  source?: 'sarvam-ai' | 'built-in-fallback';
  model?: string;
  fallbackReason?: string | null;
  suggestedCommand?: CopilotSuggestedCommand | null;
  ts: number;
}

export interface Incident {
  id: string;
  attackType: AttackType;
  severity: Severity;
  canId: string;
  ecuName: string;
  title: string;
  summary: string;
  firstSeen: number;
  lastSeen: number;
  hitCount: number;
  peakFreqHz: number;
  nominalFreqHz: number;
  evidenceBytes: string[];
  baselineBytes: string[] | null;
  changedByteIndices: number[];
  byteAnnotations: string[];
  investigated: boolean;
  investigatedAt: number | null;
  explanation: ThreatExplanation | null;
}

export interface ActivityBucket {
  sec: number;
  normal: number;
  threat: number;
}

export interface ActiveAttackInfo {
  attackType: AttackType;
  canId: string;
  startedAt: number;
  endsAt: number;
}

export interface DemoState {
  active: boolean;
  stepIndex: number;
  totalSteps: number;
  stepLabel: string;
  completed: boolean;
}

export interface EngineStatus {
  running: boolean;
  demoState: DemoState;
  activeAttacks: Record<AttackType, ActiveAttackInfo | null>;
  framesProcessed: number;
  threatsDetected: number;
  severityDistribution: Record<Severity, number>;
}

export interface SnapshotPayload {
  status: EngineStatus;
  lanes: CanLane[];
  incidents: Incident[];
  recentFrames: CanFrame[];
  timelineFrames: TimelineFrame[];
  activity60s: ActivityBucket[];
  serverTime: number;
}
