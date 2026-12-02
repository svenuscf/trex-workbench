import { CheckCircle2, Circle, LockKeyhole, Play, Square } from 'lucide-react';
import type { Limits, Mode, Snapshot } from '../types';
import { formatElapsed } from '../api';

interface RunControlProps {
  mode: Mode;
  state: Snapshot;
  selectedPorts: number[];
  duration: number;
  continuous: boolean;
  arpKeepalive: boolean;
  limits: Limits;
  dirty: boolean;
  owned: boolean;
  ready: boolean;
  armed: boolean;
  frozen: boolean;
  busy: string;
  validationCount: number;
  onChangeContinuous: (continuous: boolean) => void;
  onChangeArpKeepalive: (enabled: boolean) => void;
  onChangeDuration: (duration: number) => void;
  onChangeArmed: (armed: boolean) => void;
  onRequestStart: () => void;
  onStop: () => void;
}

const DURATION_PRESETS = [5, 10, 30, 60];

export default function RunControl({
  mode,
  state,
  selectedPorts,
  duration,
  continuous,
  arpKeepalive,
  limits,
  dirty,
  owned,
  ready,
  armed,
  frozen,
  busy,
  validationCount,
  onChangeContinuous,
  onChangeArpKeepalive,
  onChangeDuration,
  onChangeArmed,
  onRequestStart,
  onStop,
}: RunControlProps) {
  const elapsed = state.elapsed ?? 0;
  const activeDuration = state.profile?.duration ?? duration;
  const progressPct = state.profile?.continuous
    ? state.running
      ? 100
      : 0
    : Math.min(100, (elapsed / Math.max(1, activeDuration)) * 100);

  const steps = [
    { label: 'Engine connected', done: state.connected },
    { label: 'Test ports acquired', done: owned },
    {
      label: 'Profile compiled',
      done: !dirty && Boolean(state.profile) && validationCount === 0,
    },
    { label: 'Run armed', done: armed || state.running },
  ];

  return (
    <section className="panel run-panel" aria-label="Run execution controls">
      <div className="section-head">
        <div className="section-title">
          <span className="eyebrow">03 · RUN CONTROL</span>
          <h3>{state.running ? 'Test in progress' : 'Execution & safety gate'}</h3>
        </div>
        <span className={`run-pill ${state.running ? 'running' : 'idle'}`}>
          {state.running ? 'RUNNING' : 'IDLE'}
        </span>
      </div>

      <div className="run-body">
        <div className="run-mode-row">
          <div className="segmented" role="group" aria-label="Run mode">
            <button
              type="button"
              className={!continuous ? 'active' : ''}
              aria-pressed={!continuous}
              disabled={frozen}
              onClick={() => onChangeContinuous(false)}
            >
              Timed
            </button>
            <button
              type="button"
              className={continuous ? 'active' : ''}
              aria-pressed={continuous}
              disabled={frozen}
              onClick={() => onChangeContinuous(true)}
            >
              Continuous
            </button>
          </div>

          {!continuous && (
            <div className="duration-controls">
              <div className="preset-group" role="group" aria-label="Duration presets">
                {DURATION_PRESETS.map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    className={`preset-btn mono ${duration === sec ? 'active' : ''}`}
                    disabled={frozen}
                    onClick={() => onChangeDuration(sec)}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
              <label className="duration-input">
                <span className="sr-only">Duration (seconds)</span>
                <input
                  type="number"
                  min={1}
                  max={limits.duration}
                  aria-label="Duration (seconds)"
                  className="mono"
                  value={duration}
                  disabled={frozen}
                  onChange={(e) => onChangeDuration(Number(e.target.value))}
                />
                <span>s</span>
              </label>
            </div>
          )}
        </div>

        {continuous && (
          <>
            <p className="continuous-note">
              Continuous passes <code>duration=-1</code> and runs until Stop. Closing this browser
              tab does not stop traffic; graceful backend shutdown does.
            </p>
            {mode === 'STL' && (
              <label className="check-line">
                <input
                  type="checkbox"
                  checked={arpKeepalive}
                  disabled={frozen}
                  onChange={(e) => onChangeArpKeepalive(e.target.checked)}
                />
                <span>Auto gateway ARP keepalive (every 30 s)</span>
                <small>prevents DUT ARP timeout</small>
              </label>
            )}
          </>
        )}

        <ol className="checklist" aria-label="Pre-flight checklist">
          {steps.map((step) => (
            <li key={step.label} className={step.done ? 'done' : ''}>
              {step.done ? (
                <CheckCircle2 size={14} aria-hidden="true" />
              ) : (
                <Circle size={14} aria-hidden="true" />
              )}
              <span>{step.label}</span>
            </li>
          ))}
        </ol>

        <div className="run-summary">
          <div>
            <span>Selected ports</span>
            <strong className="mono">
              {selectedPorts.length ? selectedPorts.map((p) => `P${p}`).join(' + ') : 'None'}
            </strong>
          </div>
          <div>
            <span>Run mode</span>
            <strong className="mono">
              {continuous ? 'Continuous' : `${duration} s timed`}
            </strong>
          </div>
          <div>
            <span>Elapsed</span>
            <strong className="mono">
              {state.running
                ? state.profile?.continuous
                  ? formatElapsed(elapsed)
                  : `${formatElapsed(elapsed)} / ${activeDuration}s`
                : '—'}
            </strong>
          </div>
        </div>

        <div className="progress-track" role="progressbar" aria-valuenow={Math.round(progressPct)} aria-valuemin={0} aria-valuemax={100}>
          <div
            className={state.running && state.profile?.continuous ? 'indeterminate' : ''}
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <label className={`arm-box ${armed ? 'armed' : ''}`}>
          <input
            type="checkbox"
            checked={armed}
            disabled={!ready || state.running}
            onChange={(e) => onChangeArmed(e.target.checked)}
          />
          <span>
            {state.driver === 'demo'
              ? 'Arm this synthetic demo run'
              : 'I confirm these are isolated, authorized lab test ports'}
          </span>
        </label>

        <div className="run-buttons">
          <button
            type="button"
            className="button start"
            disabled={!ready || !armed || state.running || Boolean(busy)}
            onClick={onRequestStart}
          >
            <Play size={15} aria-hidden="true" />
            <span>Start {mode} run</span>
          </button>
          <button
            type="button"
            className="button stop"
            disabled={!state.running || Boolean(busy)}
            onClick={onStop}
          >
            <Square size={14} aria-hidden="true" />
            <span>{busy === 'stop' ? 'Stopping…' : 'Stop run'}</span>
          </button>
        </div>

        <p className="run-result">{state.last_result}</p>

        {state.driver === 'live' && !state.live_enabled && (
          <div className="locked-banner">
            <LockKeyhole size={14} aria-hidden="true" />
            <span>
              Live writes are locked on the backend. Restart with{' '}
              <code>TREX_GUI_ALLOW_LIVE_TRAFFIC=1</code> on an isolated lab path to enable controls.
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
