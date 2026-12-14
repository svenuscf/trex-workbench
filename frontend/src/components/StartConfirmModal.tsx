import { useEffect, useRef } from 'react';
import { Play, ShieldAlert, Sparkles } from 'lucide-react';
import type { Driver, Mode, NetworkPolicy } from '../types';

interface StartConfirmModalProps {
  mode: Mode;
  driver: Driver;
  selectedPorts: number[];
  enabledCount: number;
  continuous: boolean;
  duration: number;
  networkPolicy?: NetworkPolicy;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function StartConfirmModal({
  mode,
  driver,
  selectedPorts,
  enabledCount,
  continuous,
  duration,
  networkPolicy,
  onCancel,
  onConfirm,
}: StartConfirmModalProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  const isDemo = driver === 'demo';

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="start-modal-title"
      >
        <div className="modal-head">
          <div className={`modal-icon ${isDemo ? 'demo' : 'live'}`} aria-hidden="true">
            {isDemo ? <Sparkles size={18} /> : <ShieldAlert size={18} />}
          </div>
          <div>
            <span className="eyebrow">
              {continuous ? 'CONFIRM CONTINUOUS RUN' : 'CONFIRM TIMED RUN'}
            </span>
            <h2 id="start-modal-title">
              Start {mode} {isDemo ? 'synthetic demo' : 'live traffic'}?
            </h2>
          </div>
        </div>

        <p className="modal-lead">
          {isDemo
            ? 'This will generate synthetic demo counters only. No packets leave the server.'
            : 'This will transmit real packets on your acquired lab interfaces.'}
        </p>

        <div className="confirm-spec mono">
          <div>
            <span>Ports</span>
            <strong>{selectedPorts.map((p) => `P${p}`).join(', ')}</strong>
          </div>
          <div>
            <span>Workload</span>
            <strong>
              {enabledCount} enabled {mode === 'STL' ? 'streams' : 'templates'}
            </strong>
          </div>
          <div>
            <span>Schedule</span>
            <strong>
              {continuous ? 'Continuous · runs until Stop' : `${duration} second timed limit`}
            </strong>
          </div>
          {(networkPolicy?.allow_public ||
            (networkPolicy?.session_allow_v4.length ?? 0) > 0 ||
            (networkPolicy?.session_allow_v6.length ?? 0) > 0) && (
            <div>
              <span>Address override</span>
              <strong className="text-warn">
                {networkPolicy?.allow_public
                  ? 'Public IP override active'
                  : `Custom CIDRs: ${[...(networkPolicy?.session_allow_v4 ?? []), ...(networkPolicy?.session_allow_v6 ?? [])].join(', ')}`}
              </strong>
            </div>
          )}
        </div>

        <p className="modal-note">
          {isDemo
            ? 'Demo counters must not be used as hardware benchmark results.'
            : 'Verify the connected DUT, destination subnets, and lab isolation before starting.'}
        </p>

        <div className="modal-actions">
          <button ref={cancelRef} type="button" className="button" onClick={onCancel}>
            Cancel (Esc)
          </button>
          <button type="button" className="button start" onClick={onConfirm}>
            <Play size={14} aria-hidden="true" />
            <span>Start run</span>
          </button>
        </div>
      </div>
    </div>
  );
}
