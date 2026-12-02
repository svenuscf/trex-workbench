import { useState } from 'react';
import { ChevronDown, ChevronRight, RadioTower, RefreshCw, LogOut } from 'lucide-react';
import type { Membership } from '../types';
import { formatClock } from '../api';
import { validateMulticastGroup } from '../validation';

interface ProtocolsProps {
  disabled: boolean;
  live: boolean;
  selectedPorts: number[];
  memberships: Membership[];
  busy: string;
  onResolveArp: () => Promise<unknown>;
  onJoinIgmp: (params: { group: string; interval: number; duration: number }) => Promise<unknown>;
  onLeaveIgmp: (params: { group: string; ports?: number[] }) => Promise<unknown>;
}

export default function Protocols({
  disabled,
  live,
  selectedPorts,
  memberships,
  busy,
  onResolveArp,
  onJoinIgmp,
  onLeaveIgmp,
}: ProtocolsProps) {
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState('239.1.1.1');
  const [interval, setInterval] = useState(30);
  const [duration, setDuration] = useState(300);

  const groupError = validateMulticastGroup(group);
  const intervalError =
    !Number.isFinite(interval) || interval < 5 || interval > 120
      ? 'Interval must be 5–120 s.'
      : null;
  const durationError =
    !Number.isFinite(duration) || duration < 5 || duration > 300
      ? 'Duration must be 5–300 s.'
      : null;
  const canJoin = !disabled && !groupError && !intervalError && !durationError;

  return (
    <section className={`panel protocols-panel ${open ? 'open' : ''}`} aria-label="Port protocols">
      <div className="protocols-bar">
        <button
          type="button"
          className="protocols-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? (
            <ChevronDown size={15} aria-hidden="true" />
          ) : (
            <ChevronRight size={15} aria-hidden="true" />
          )}
          <RadioTower size={15} aria-hidden="true" />
          <strong>Port protocols</strong>
          <span className="pill pill-muted">ARP: auto before STL start</span>
          <span className={`pill ${memberships.length > 0 ? 'pill-good' : 'pill-muted'}`}>
            IGMPv2: {memberships.length > 0 ? `${memberships.length} reporting` : 'idle'}
          </span>
        </button>

        <div className="button-group">
          <button
            type="button"
            className="button small"
            disabled={disabled || busy === 'arp'}
            onClick={() => void onResolveArp()}
            title="Refresh IPv4 gateway ARP on selected acquired ports"
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>{busy === 'arp' ? 'Resolving…' : 'Resolve ARP'}</span>
          </button>
          <button
            type="button"
            className="button small ghost"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? 'Hide' : 'Configure'}
          </button>
        </div>
      </div>

      {open && (
        <div className="protocols-body">
          <div className="protocols-grid">
            <div className="protocol-card">
              <div className="protocol-card-head">
                <h4>IGMPv2 unsolicited report generator</h4>
                <span className="mono-dim">
                  Target ports: {selectedPorts.length ? selectedPorts.map((p) => `P${p}`).join(', ') : 'none'}
                </span>
              </div>
              <div className="fields three">
                <label className="field">
                  <span>Multicast group</span>
                  <input
                    aria-label="IGMPv2 group"
                    className={groupError ? 'invalid' : ''}
                    value={group}
                    disabled={disabled}
                    onChange={(e) => setGroup(e.target.value)}
                  />
                  <small className={groupError ? 'field-error' : ''}>
                    {groupError ?? 'Lab scoped range: 239.0.0.0/8'}
                  </small>
                </label>

                <label className="field">
                  <span>Report interval (s)</span>
                  <input
                    type="number"
                    min={5}
                    max={120}
                    className={intervalError ? 'invalid' : ''}
                    value={interval}
                    disabled={disabled}
                    onChange={(e) => setInterval(Number(e.target.value))}
                  />
                  <small className={intervalError ? 'field-error' : ''}>
                    {intervalError ?? '5–120 s after 1 s repeat'}
                  </small>
                </label>

                <label className="field">
                  <span>Session duration (s)</span>
                  <input
                    type="number"
                    min={5}
                    max={300}
                    className={durationError ? 'invalid' : ''}
                    value={duration}
                    disabled={disabled}
                    onChange={(e) => setDuration(Number(e.target.value))}
                  />
                  <small className={durationError ? 'field-error' : ''}>
                    {durationError ?? 'Auto-sends Leave on expiry (max 300 s)'}
                  </small>
                </label>
              </div>

              <div className="protocol-actions">
                <button
                  type="button"
                  className="button small primary"
                  disabled={!canJoin || busy === 'igmp/join'}
                  onClick={() => void onJoinIgmp({ group, interval, duration })}
                >
                  {busy === 'igmp/join' ? 'Joining…' : 'Join group'}
                </button>
                <button
                  type="button"
                  className="button small"
                  disabled={disabled || !memberships.some((m) => m.group === group)}
                  onClick={() => void onLeaveIgmp({ group })}
                >
                  Leave group on selected
                </button>
              </div>

              <p className="protocol-caveat">
                {live
                  ? 'Sends real RFC 2236 reports on selected, acquired, untagged IPv4 lab ports.'
                  : 'Synthetic protocol demo; no packets leave the host.'}{' '}
                Unsolicited packet generation only — incoming queries, report suppression, and DUT multicast
                forwarding are not verified. Independent of benchmark Start/Stop.
              </p>
            </div>

            <div className="protocol-card">
              <div className="protocol-card-head">
                <h4>Active memberships ({memberships.length})</h4>
                <span className="mono-dim">Max 32 port/group pairs</span>
              </div>

              {memberships.length > 0 ? (
                <div className="table-scroll">
                  <table className="data-table compact-table">
                    <thead>
                      <tr>
                        <th>Port / Source</th>
                        <th>Group</th>
                        <th>Reports</th>
                        <th>Expires</th>
                        <th aria-label="Action" />
                      </tr>
                    </thead>
                    <tbody>
                      {memberships.map((m) => (
                        <tr key={`${m.port}-${m.group}`}>
                          <td className="mono">
                            <strong>P{m.port}</strong> · {m.source}
                          </td>
                          <td className="mono">{m.group}</td>
                          <td className="mono">{m.reports}</td>
                          <td className="mono">{formatClock(m.expires)}</td>
                          <td className="cell-actions">
                            <button
                              type="button"
                              className="button tiny ghost"
                              disabled={disabled}
                              aria-label={`Leave ${m.group} on Port ${m.port}`}
                              onClick={() => void onLeaveIgmp({ group: m.group, ports: [m.port] })}
                            >
                              <LogOut size={12} aria-hidden="true" />
                              <span>Leave</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="empty-inline">
                  No active IGMPv2 schedules. Join a group to start periodic unsolicited reports; Leave,
                  expiry, Release, or graceful shutdown stops reporting.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
