import { useEffect, useRef } from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';
import type { Mode } from '../types';

interface SwitchEngineModalProps {
  currentMode: Mode;
  targetMode: Mode;
  switching: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function SwitchEngineModal({
  currentMode,
  targetMode,
  switching,
  onCancel,
  onConfirm,
}: SwitchEngineModalProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !switching) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel, switching]);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !switching) onCancel();
      }}
    >
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="switch-engine-title"
      >
        <div className="modal-head">
          <div className="modal-icon live" aria-hidden="true">
            <ShieldAlert size={18} />
          </div>
          <div>
            <span className="eyebrow">RESTART LIVE ENGINE MODE</span>
            <h2 id="switch-engine-title">
              Switch live TRex engine to {targetMode}?
            </h2>
          </div>
        </div>

        <p className="modal-lead">
          This will restart the TRex engine on the host from <strong>{currentMode}</strong> into{' '}
          <strong>{targetMode}</strong> mode via its configured engine launcher.
        </p>

        <div className="confirm-spec mono">
          <div>
            <span>Transition</span>
            <strong>
              {currentMode} → {targetMode}
            </strong>
          </div>
          <div>
            <span>Impact</span>
            <strong>Releases all TRex sessions &amp; port ownership</strong>
          </div>
          <div>
            <span>Expected delay</span>
            <strong>~5–15 seconds (DPDK re-init)</strong>
          </div>
        </div>

        <p className="modal-note">
          Once ready, the Workbench will automatically connect to live {targetMode}. Your current{' '}
          {currentMode} traffic items will be replaced with {targetMode} defaults.
        </p>

        <div className="modal-actions">
          <button
            ref={cancelRef}
            type="button"
            className="button"
            disabled={switching}
            onClick={onCancel}
          >
            Cancel (Esc)
          </button>
          <button
            type="button"
            className="button primary"
            disabled={switching}
            onClick={onConfirm}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span>
              {switching ? `Restarting TRex in ${targetMode}…` : `Switch engine to ${targetMode}`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
