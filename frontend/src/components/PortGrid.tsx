import { Cable, CheckSquare, LockKeyhole, Unplug } from 'lucide-react';
import type { Mode, Port } from '../types';

interface PortGridProps {
  mode: Mode;
  connected: boolean;
  ports: Port[];
  selected: number[];
  owned: number[];
  allSelectedOwned: boolean;
  writeable: boolean;
  frozen: boolean;
  busy: string;
  onTogglePort: (portId: number) => void;
  onSelectLinked: () => void;
  onAcquire: () => void;
  onRelease: () => void;
}

export default function PortGrid({
  mode,
  connected,
  ports,
  selected,
  owned,
  allSelectedOwned,
  writeable,
  frozen,
  busy,
  onTogglePort,
  onSelectLinked,
  onAcquire,
  onRelease,
}: PortGridProps) {
  const linkedCount = ports.filter((p) => p.link).length;

  return (
    <section className="panel ports-panel" aria-label="Chassis and port reservation">
      <div className="section-head">
        <div className="section-title">
          <span className="eyebrow">01 · CHASSIS &amp; PORT OWNERSHIP</span>
          <h3>
            Test interfaces
            <span className="badge-count">
              {connected ? `${linkedCount}/${ports.length} linked` : '0 ports'}
            </span>
          </h3>
        </div>

        <div className="button-group">
          {connected && linkedCount > 0 && (
            <button
              type="button"
              className="button small ghost"
              disabled={frozen}
              onClick={onSelectLinked}
            >
              <CheckSquare size={14} aria-hidden="true" />
              <span>Select linked</span>
            </button>
          )}
          <button
            type="button"
            className={`button small ${writeable && !allSelectedOwned && selected.length > 0 ? 'primary' : ''}`}
            disabled={!writeable || frozen || selected.length === 0 || allSelectedOwned}
            onClick={onAcquire}
          >
            <LockKeyhole size={14} aria-hidden="true" />
            <span>
              {busy === 'acquire'
                ? 'Acquiring…'
                : allSelectedOwned
                  ? 'Ports acquired'
                  : mode === 'ASTF'
                    ? 'Acquire engine'
                    : `Acquire (${selected.length})`}
            </span>
          </button>
          <button
            type="button"
            className="button small ghost"
            disabled={!writeable || frozen || owned.length === 0}
            onClick={onRelease}
          >
            <Unplug size={14} aria-hidden="true" />
            <span>Release</span>
          </button>
        </div>
      </div>

      {!connected ? (
        <div className="empty-state">
          <Cable size={22} aria-hidden="true" />
          <div>
            <strong>No engine connected</strong>
            <p>Choose Demo engine or Live TRex SDK in the top bar and click Connect to inspect NICs.</p>
          </div>
        </div>
      ) : (
        <div className="port-grid" role="group" aria-label="Test port selection">
          {ports.map((port) => {
            const isSelected = selected.includes(port.id);
            const isTx = port.state === 'TRANSMITTING';
            return (
              <label
                key={port.id}
                className={`port-card ${isSelected ? 'selected' : ''} ${port.link ? 'is-up' : 'is-down'} ${port.owned ? 'is-owned' : ''}`}
              >
                <div className="port-card-top">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    disabled={frozen}
                    aria-label={`Select Port ${port.id}`}
                    onChange={() => onTogglePort(port.id)}
                  />
                  <span className="port-id">P{port.id}</span>
                  <span className="port-speed mono">
                    {port.speed} <small>GbE</small>
                  </span>
                  <span className={`link-badge ${port.link ? 'up' : 'down'}`}>
                    <span className="led" aria-hidden="true" />
                    {port.link ? 'LINK UP' : 'NO LINK'}
                  </span>
                </div>

                <div className="port-meta mono">
                  <span title="PCI address">{port.pci}</span>
                  <span title="MAC address">{port.mac}</span>
                  {port.source_ip && (
                    <>
                      <span className="port-l3">
                        IPv4 {port.source_ip} → {port.gateway ?? '—'}
                      </span>
                      <span className={port.gateway_mac ? 'port-gw' : 'port-gw unresolved'}>
                        GW MAC {port.gateway_mac ?? 'unresolved'}
                      </span>
                    </>
                  )}
                </div>

                <div className={`port-card-foot ${isTx ? 'tx' : port.owned ? 'owned' : ''}`}>
                  <span className="port-state-label">{port.state}</span>
                  <span className="port-owner-label">
                    {port.owned ? 'Owned by session' : 'Available'}
                  </span>
                </div>
              </label>
            );
          })}
        </div>
      )}

      <div className="section-foot">
        <span>
          {allSelectedOwned
            ? 'Ports reserved. Configure traffic items below, then Compile.'
            : mode === 'ASTF'
              ? 'ASTF reserves the entire engine. Select complete even/odd port pairs (e.g. P0 + P1).'
              : 'Select linked test ports and Acquire. Existing ownership is never forced.'}
        </span>
        <span>Engine-configured test NICs only</span>
      </div>
    </section>
  );
}
