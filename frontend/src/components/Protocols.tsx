import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  LogOut,
  Play,
  RadioTower,
  RefreshCw,
  Square,
} from 'lucide-react';
import type { ArpScheduleItem, Membership } from '../types';
import { formatClock } from '../api';
import { validateMulticastGroup } from '../validation';

interface ProtocolsProps {
  disabled: boolean;
  live: boolean;
  running: boolean;
  selectedPorts: number[];
  memberships: Membership[];
  arpSchedules: ArpScheduleItem[];
  busy: string;
  onResolveArp: (announceStreams: boolean) => Promise<unknown>;
  onStartPeriodicArp: (params: {
    interval: number;
    duration: number | null;
    announce_streams: boolean;
  }) => Promise<unknown>;
  onStopPeriodicArp: (ports?: number[]) => Promise<unknown>;
  onJoinIgmp: (params: {
    group: string;
    interval: number;
    duration: number;
    vlan: number | null;
  }) => Promise<unknown>;
  onLeaveIgmp: (params: { group: string; ports?: number[] }) => Promise<unknown>;
}

export default function Protocols({
  disabled,
  live,
  running,
  selectedPorts,
  memberships,
  arpSchedules,
  busy,
  onResolveArp,
  onStartPeriodicArp,
  onStopPeriodicArp,
  onJoinIgmp,
  onLeaveIgmp,
}: ProtocolsProps) {
  const [open, setOpen] = useState(false);

  // ARP / GARP periodic controls
  const [arpInterval, setArpInterval] = useState(30);
  const [arpContinuous, setArpContinuous] = useState(true);
  const [arpDuration, setArpDuration] = useState(300);
  const [announceStreams, setAnnounceStreams] = useState(true);

  // IGMPv2 controls
  const [group, setGroup] = useState('239.1.1.1');
  const [igmpVlan, setIgmpVlan] = useState<string>('');
  const [interval, setInterval] = useState(30);
  const [duration, setDuration] = useState(300);

  const groupError = validateMulticastGroup(group);
  const vlanNum = igmpVlan.trim() === '' ? null : Number(igmpVlan);
  const vlanError =
    vlanNum !== null && (!Number.isInteger(vlanNum) || vlanNum < 1 || vlanNum > 4094)
      ? 'VLAN 1–4094 or blank.'
      : null;
  const intervalError =
    !Number.isFinite(interval) || interval < 5 || interval > 120 ? '5–120 s.' : null;
  const durationError =
    !Number.isFinite(duration) || duration < 5 || duration > 300 ? '5–300 s.' : null;
  const arpIntervalError =
    !Number.isFinite(arpInterval) || arpInterval < 5 || arpInterval > 120 ? '5–120 s.' : null;
  const arpDurationError =
    !arpContinuous && (!Number.isFinite(arpDuration) || arpDuration < 5 || arpDuration > 86400)
      ? '5–86,400 s.'
      : null;

  const canJoin = !disabled && !groupError && !vlanError && !intervalError && !durationError;
  const canStartArp =
    !disabled && !arpIntervalError && !arpDurationError && selectedPorts.length > 0;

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
          <span className={`pill ${arpSchedules.length > 0 ? 'pill-good' : 'pill-muted'}`}>
            ARP/GARP:{' '}
            {arpSchedules.length > 0
              ? `${arpSchedules.length} periodic (${arpSchedules[0].interval}s)`
              : 'auto pre-run'}
          </span>
          <span className={`pill ${memberships.length > 0 ? 'pill-good' : 'pill-muted'}`}>
            IGMPv2: {memberships.length > 0 ? `${memberships.length} reporting` : 'idle'}
          </span>
        </button>

        <div className="button-group">
          <button
            type="button"
            className="button small"
            disabled={disabled || running || busy === 'arp'}
            onClick={() => void onResolveArp(announceStreams)}
            title="Resolve gateway ARP (incl. stream VLANs) and send stream GARP on selected acquired ports"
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
            {/* Card 1: ARP & Periodic GARP Keepalive */}
            <div className="protocol-card">
              <div className="protocol-card-head">
                <h4>Gateway ARP &amp; periodic GARP keepalive</h4>
                <span className="mono-dim">
                  Ports: {selectedPorts.length ? selectedPorts.map((p) => `P${p}`).join(', ') : 'none'}
                </span>
              </div>

              <div className="fields two">
                <label className="field">
                  <span>Keepalive interval (s)</span>
                  <input
                    type="number"
                    min={5}
                    max={120}
                    aria-label="ARP keepalive interval"
                    className={`mono ${arpIntervalError ? 'invalid' : ''}`}
                    value={arpInterval}
                    disabled={disabled}
                    onChange={(e) => setArpInterval(Number(e.target.value))}
                  />
                  <small className={arpIntervalError ? 'field-error' : ''}>
                    {arpIntervalError ?? '5–120 s periodic refresh'}
                  </small>
                </label>

                <label className="field">
                  <span>Keepalive duration</span>
                  <div className="frame-size-row">
                    <label className="check-line compact-check">
                      <input
                        type="checkbox"
                        checked={arpContinuous}
                        disabled={disabled}
                        onChange={(e) => setArpContinuous(e.target.checked)}
                      />
                      <span>Until Stop</span>
                    </label>
                    {!arpContinuous && (
                      <input
                        type="number"
                        min={5}
                        max={86400}
                        aria-label="ARP keepalive duration"
                        className={`mono ${arpDurationError ? 'invalid' : ''}`}
                        value={arpDuration}
                        disabled={disabled}
                        onChange={(e) => setArpDuration(Number(e.target.value))}
                      />
                    )}
                  </div>
                  <small className={arpDurationError ? 'field-error' : ''}>
                    {arpDurationError ??
                      (arpContinuous ? 'Runs until Stop / Release' : '5–86,400 s bounded timer')}
                  </small>
                </label>
              </div>

              <label className="check-line">
                <input
                  type="checkbox"
                  checked={announceStreams}
                  disabled={disabled}
                  onChange={(e) => setAnnounceStreams(e.target.checked)}
                />
                <span>Include enabled IPv4 stream source IPs</span>
                <small>GW-ARP + GARP</small>
              </label>

              <div className="protocol-actions">
                <button
                  type="button"
                  className="button small primary"
                  disabled={!canStartArp || busy === 'arp/schedule'}
                  onClick={() =>
                    void onStartPeriodicArp({
                      interval: arpInterval,
                      duration: arpContinuous ? null : arpDuration,
                      announce_streams: announceStreams,
                    })
                  }
                >
                  <Play size={12} aria-hidden="true" />
                  <span>{busy === 'arp/schedule' ? 'Starting…' : 'Start periodic ARP'}</span>
                </button>
                <button
                  type="button"
                  className="button small"
                  disabled={disabled || arpSchedules.length === 0}
                  onClick={() => void onStopPeriodicArp()}
                >
                  <Square size={11} aria-hidden="true" />
                  <span>Stop all</span>
                </button>
              </div>

              <p className="protocol-caveat">
                Sends gateway-targeted ARP requests (tpa=gateway) plus GARP via push_packets while
                running so switches (e.g. Junos) refresh or re-learn ARP entries instead of aging
                them out during long tests.
              </p>

              {arpSchedules.length > 0 ? (
                <div className="table-scroll">
                  <table className="data-table compact-table">
                    <thead>
                      <tr>
                        <th>Port / Source</th>
                        <th>Every</th>
                        <th>Cycles / Probes</th>
                        <th>Expires</th>
                        <th aria-label="Action" />
                      </tr>
                    </thead>
                    <tbody>
                      {arpSchedules.map((a) => (
                        <tr key={a.port}>
                          <td className="mono">
                            <strong>P{a.port}</strong> · {a.source}
                            {a.auto_run && <span className="flows-chip">auto</span>}
                          </td>
                          <td className="mono">{a.interval}s</td>
                          <td className="mono">
                            {a.cycles} / {a.garps_sent}
                          </td>
                          <td className="mono">
                            {a.expires == null ? 'Until Stop' : formatClock(a.expires)}
                          </td>
                          <td className="cell-actions">
                            <button
                              type="button"
                              className="button tiny ghost"
                              disabled={disabled}
                              aria-label={`Stop periodic ARP on Port ${a.port}`}
                              onClick={() => void onStopPeriodicArp([a.port])}
                            >
                              <Square size={11} aria-hidden="true" />
                              <span>Stop</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="empty-inline">
                  No periodic ARP keepalive active (pre-start gateway ARP + stream GARP still runs automatically).
                </div>
              )}
            </div>

            {/* Card 2: Periodic IGMPv2 Multicast Reports */}
            <div className="protocol-card">
              <div className="protocol-card-head">
                <h4>Periodic IGMPv2 multicast reports</h4>
                <span className="mono-dim">{memberships.length} / 32 active</span>
              </div>

              <div className="fields four">
                <label className="field">
                  <span>Multicast group</span>
                  <input
                    aria-label="IGMPv2 group"
                    className={`mono ${groupError ? 'invalid' : ''}`}
                    value={group}
                    disabled={disabled}
                    onChange={(e) => setGroup(e.target.value)}
                  />
                  <small className={groupError ? 'field-error' : ''}>
                    {groupError ?? '239.0.0.0/8'}
                  </small>
                </label>

                <label className="field">
                  <span>802.1Q VLAN</span>
                  <input
                    type="number"
                    min={1}
                    max={4094}
                    placeholder="Untagged"
                    aria-label="IGMPv2 VLAN"
                    className={`mono ${vlanError ? 'invalid' : ''}`}
                    value={igmpVlan}
                    disabled={disabled}
                    onChange={(e) => setIgmpVlan(e.target.value)}
                  />
                  <small className={vlanError ? 'field-error' : ''}>
                    {vlanError ?? 'Optional tag'}
                  </small>
                </label>

                <label className="field">
                  <span>Interval (s)</span>
                  <input
                    type="number"
                    min={5}
                    max={120}
                    className={`mono ${intervalError ? 'invalid' : ''}`}
                    value={interval}
                    disabled={disabled}
                    onChange={(e) => setInterval(Number(e.target.value))}
                  />
                  <small className={intervalError ? 'field-error' : ''}>
                    {intervalError ?? '5–120 s'}
                  </small>
                </label>

                <label className="field">
                  <span>Duration (s)</span>
                  <input
                    type="number"
                    min={5}
                    max={300}
                    className={`mono ${durationError ? 'invalid' : ''}`}
                    value={duration}
                    disabled={disabled}
                    onChange={(e) => setDuration(Number(e.target.value))}
                  />
                  <small className={durationError ? 'field-error' : ''}>
                    {durationError ?? 'Max 300 s'}
                  </small>
                </label>
              </div>

              <div className="protocol-actions">
                <button
                  type="button"
                  className="button small primary"
                  disabled={!canJoin || busy === 'igmp/join'}
                  onClick={() =>
                    void onJoinIgmp({ group, interval, duration, vlan: vlanNum })
                  }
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
                  ? 'Sends periodic RFC 2236 reports on selected acquired lab ports.'
                  : 'Synthetic protocol demo; no packets leave the host.'}{' '}
                Repeats after 1 s then every {interval} s. Unsolicited generation only (no query
                tracking or DUT forwarding proof).
              </p>

              {memberships.length > 0 ? (
                <div className="table-scroll">
                  <table className="data-table compact-table">
                    <thead>
                      <tr>
                        <th>Port / Source</th>
                        <th>Group</th>
                        <th>Every / Sent</th>
                        <th>Expires</th>
                        <th aria-label="Action" />
                      </tr>
                    </thead>
                    <tbody>
                      {memberships.map((m) => (
                        <tr key={`${m.port}-${m.group}`}>
                          <td className="mono">
                            <strong>
                              P{m.port}
                              {m.vlan != null ? `.${m.vlan}` : ''}
                            </strong>{' '}
                            · {m.source}
                          </td>
                          <td className="mono">{m.group}</td>
                          <td className="mono">
                            {m.interval ?? '—'}s / {m.reports}
                          </td>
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
                  No active IGMPv2 schedules. Join a group to start periodic unsolicited reports.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
