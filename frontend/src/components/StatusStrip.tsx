import { Activity, Layers3, Play, Square } from 'lucide-react';
import type { Mode, Snapshot } from '../types';
import { compact, formatElapsed } from '../api';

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

        <div className="kpi-cell">
          <span className="kpi-label">{mode === 'STL' ? 'Mean latency' : 'Active flows'}</span>
          <strong className="kpi-value mono">
            {mode === 'STL'
              ? stats?.latency_us == null
                ? '—'
                : `${stats.latency_us.toFixed(2)} µs`
              : compact(stats?.active_flows)}
          </strong>
          <small className="kpi-sub">
            {mode === 'STL' ? 'UDP PG latency' : 'Client TCP flows'}
          </small>
        </div>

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
              <span>
                {busy === 'apply'
                  ? 'Compiling…'
                  : `Compile (${enabledCount})`}
              </span>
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
