import { Activity, Layers3, Play, Square } from 'lucide-react';
import type { Counter, Mode, Snapshot } from '../types';
import { compact, formatElapsed, formatNumber } from '../api';

interface StatusStripProps {
  mode: Mode;
  state: Snapshot;
  dirty: boolean;
  ready: boolean;
  armed: boolean;
  owned: boolean;
  writeable: boolean;
  frozen: boolean;
  busy: string;
  enabledCount: number;
  validationCount: number;
  continuous: boolean;
  duration: number;
  onCompile: () => void;
  onRequestStart: () => void;
  onStop: () => void;
}

function summarizeDrops(streams: Counter[]) {
  let txPkts = 0;
  let rxPkts = 0;
  let dropPkts = 0;
  let dropPps = 0;
  let seqDropped = 0;
  let hasPkts = false;
  let hasRate = false;
  let hasSeq = false;

  for (const r of streams) {
    if (r.tx_packets != null && r.rx_packets != null) {
      hasPkts = true;
      txPkts += r.tx_packets;
      rxPkts += r.rx_packets;
      dropPkts += r.drop_packets ?? Math.max(0, r.tx_packets - r.rx_packets);
    }
    if (r.tx_pps != null && r.rx_pps != null) {
      hasRate = true;
      dropPps += r.drop_rate_pps ?? Math.max(0, r.tx_pps - r.rx_pps);
    }
    const seq = r.seq_dropped ?? (r.latency ? r.latency_errors?.dropped : undefined);
    if (seq != null) {
      hasSeq = true;
      seqDropped += seq;
    }
  }
  const lossPct = hasPkts && txPkts > 0 ? (dropPkts / txPkts) * 100 : null;
  return { hasPkts, hasRate, hasSeq, txPkts, rxPkts, dropPkts, dropPps, seqDropped, lossPct };
}

function formatLossPct(pct: number | null): string {
  if (pct == null) return '—';
  if (pct === 0) return '0%';
  if (pct < 0.001) return '<0.001%';
  if (pct < 0.1) return `${pct.toFixed(3)}%`;
  return `${pct.toFixed(2)}%`;
}

export default function StatusStrip({
  mode,
  state,
  dirty,
  ready,
  armed,
  owned,
  writeable,
  frozen,
  busy,
  enabledCount,
  validationCount,
  continuous,
  duration,
  onCompile,
  onRequestStart,
  onStop,
}: StatusStripProps) {
  const stats = state.metrics;
  const elapsed = state.elapsed ?? 0;
  const targetDuration = state.profile?.duration ?? duration;
  const progressPct = state.profile?.continuous
    ? state.running
      ? 100
      : 0
    : Math.min(100, (elapsed / Math.max(1, targetDuration)) * 100);

  const txMbps = stats?.tx_bps != null ? stats.tx_bps / 1e6 : null;
  const rxMbps = stats?.rx_bps != null ? stats.rx_bps / 1e6 : null;
  const drops = summarizeDrops(state.stream_stats ?? []);

  const dropSeverity =
    !drops.hasPkts
      ? ''
      : (drops.hasSeq && drops.seqDropped > 0) || (drops.lossPct ?? 0) >= 0.05
        ? 'text-danger'
        : drops.dropPkts > 0
          ? 'text-warn'
          : 'text-good';

  const stepText = state.running
    ? state.profile?.continuous
      ? `Continuous · ${formatElapsed(elapsed)}`
      : `Timed · ${formatElapsed(elapsed)} / ${targetDuration}s`
    : !state.connected
      ? 'Step 1 · Connect'
      : !owned
        ? 'Step 2 · Acquire ports'
        : validationCount > 0
          ? `${validationCount} config ${validationCount === 1 ? 'issue' : 'issues'}`
          : dirty || !state.profile
            ? 'Step 3 · Compile'
            : !armed
              ? 'Step 4 · Arm run'
              : 'Ready to start';

  return (
    <section className="status-strip" aria-label="Live telemetry and run controls">
      <div className="kpi-row">
        <div className="kpi-cell">
          <span className="kpi-label">
            <span className="series-swatch tx" aria-hidden="true" />
            Tx L1
          </span>
          <strong className="kpi-value mono">{compact(txMbps, ' Mbps')}</strong>
          <small className="kpi-sub mono">{compact(stats?.tx_pps, ' pps')}</small>
        </div>

        <div className="kpi-cell">
          <span className="kpi-label">
            <span className="series-swatch rx" aria-hidden="true" />
            Rx L1
          </span>
          <strong className="kpi-value mono">{compact(rxMbps, ' Mbps')}</strong>
          <small className="kpi-sub mono">{compact(stats?.rx_pps, ' pps')}</small>
        </div>

        {mode === 'STL' ? (
          <>
            <div
              className="kpi-cell"
              title="Per-PG stream drops (Tx minus Rx packets and live drop rate). Small deltas during an active run can be packets in flight; Seq count reflects true sequence-gap drops on latency-enabled streams."
            >
              <span className="kpi-label">PG drops / rate</span>
              <strong className={`kpi-value mono ${dropSeverity}`}>
                {drops.hasPkts ? formatLossPct(drops.lossPct) : '—'}
              </strong>
              <small className="kpi-sub mono">
                {drops.hasPkts
                  ? `${compact(drops.dropPkts)} pkts${drops.hasRate ? ` · ${formatNumber(drops.dropPps, 1, 1)} pps` : ''}${drops.hasSeq ? ` · Seq ${drops.seqDropped}` : ''}`
                  : 'No PG counters'}
              </small>
            </div>

            <div className="kpi-cell">
              <span className="kpi-label">Mean latency</span>
              <strong className="kpi-value mono">
                {stats?.latency_us == null ? '—' : `${stats.latency_us.toFixed(2)} µs`}
              </strong>
              <small className="kpi-sub">Latency-enabled PGs</small>
            </div>
          </>
        ) : (
          <>
            <div
              className="kpi-cell"
              title="Live TCP sessions / connections per second (CPS) reported by TRex ASTF"
            >
              <span className="kpi-label">Sessions / sec</span>
              <strong className="kpi-value mono">
                {stats?.cps != null ? `${formatNumber(stats.cps, 1, 1)} CPS` : '—'}
              </strong>
              <small className="kpi-sub mono">
                {stats?.sessions_opened != null
                  ? `${compact(stats.sessions_opened)} opened · ${compact(stats.session_drops ?? 0)} drops`
                  : 'TCP connection rate'}
              </small>
            </div>

            <div
              className="kpi-cell"
              title="Total concurrent holding (open/active) TCP sessions on the ASTF engine"
            >
              <span className="kpi-label">Holding sessions</span>
              <strong className="kpi-value mono">{compact(stats?.active_flows)}</strong>
              <small className="kpi-sub mono">
                {stats?.established_flows != null
                  ? `${compact(stats.established_flows)} est · ${compact(stats.sessions_closed ?? 0)} closed`
                  : 'Active concurrent TCP'}
              </small>
            </div>
          </>
        )}

        <div className="kpi-cell">
          <span className="kpi-label">Engine CPU</span>
          <strong className="kpi-value mono">{stats ? `${stats.cpu.toFixed(1)}%` : '—'}</strong>
          <small className="kpi-sub">
            {state.running ? 'Transmitting' : state.connected ? 'Idle' : 'Offline'}
          </small>
        </div>
      </div>

      <div className="strip-actions">
        <div className="strip-state">
          <span className={`run-pill ${state.running ? 'running' : dirty ? 'draft' : 'compiled'}`}>
            {state.running && <Activity size={12} aria-hidden="true" />}
            {state.running ? 'RUNNING' : !state.connected ? 'OFFLINE' : dirty ? 'DRAFT' : 'COMPILED'}
          </span>
          <span className="strip-step">{stepText}</span>
          {state.running && (
            <div className="mini-progress" aria-hidden="true">
              <div
                className={state.profile?.continuous ? 'indeterminate' : ''}
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}
        </div>

        <div className="button-group">
          {!state.running && (
            <button
              type="button"
              className={`button small ${dirty && owned && validationCount === 0 ? 'primary' : ''}`}
              disabled={!writeable || !owned || frozen || validationCount > 0 || enabledCount === 0}
              onClick={onCompile}
              title={
                validationCount > 0
                  ? 'Fix configuration issues before compiling'
                  : `Compile ${enabledCount} enabled ${mode === 'STL' ? 'streams' : 'templates'}`
              }
            >
              <Layers3 size={14} aria-hidden="true" />
              <span>{busy === 'apply' ? 'Compiling…' : `Compile (${enabledCount})`}</span>
            </button>
          )}

          {state.running ? (
            <button
              type="button"
              className="button small stop"
              disabled={Boolean(busy)}
              onClick={onStop}
            >
              <Square size={13} aria-hidden="true" />
              <span>{busy === 'stop' ? 'Stopping…' : 'Stop run'}</span>
            </button>
          ) : (
            <button
              type="button"
              className="button small start"
              disabled={!ready || !armed || Boolean(busy)}
              onClick={onRequestStart}
              title={
                !ready
                  ? 'Acquire ports and compile configuration first'
                  : !armed
                    ? 'Tick the Arm confirmation in Run Control to enable Start'
                    : `Start ${continuous ? 'continuous' : `${duration}s`} ${mode} run`
              }
            >
              <Play size={13} aria-hidden="true" />
              <span>Start {mode}</span>
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
