import { useState } from 'react';
import { AlertTriangle, Download, Globe, Plus, RotateCcw, ShieldCheck, X } from 'lucide-react';
import type { NetworkPolicy, Snapshot } from '../types';
import { DEFAULT_NETWORK_POLICY } from '../validation';

interface SystemInfoProps {
  state: Snapshot;
  writeable?: boolean;
  busy?: string;
  onUpdateNetworkPolicy?: (body: {
    session_allow_cidrs: string[];
    allow_public: boolean;
    confirmation?: string | null;
  }) => Promise<unknown>;
}

export function SystemInfo({
  state,
  writeable = false,
  busy = '',
  onUpdateNetworkPolicy,
}: SystemInfoProps) {
  const limits = state.limits ?? { pps: 14880952, mbps: 10000, percent: 100, duration: 300 };
  const policy: NetworkPolicy = state.network_policy ?? DEFAULT_NETWORK_POLICY;
  const [cidrInput, setCidrInput] = useState('');
  const [confirmPublicOpen, setConfirmPublicOpen] = useState(false);

  const sessionCidrs = [...policy.session_allow_v4, ...policy.session_allow_v6];
  const envAllowCidrs = [...policy.env_allow_v4, ...policy.env_allow_v6];
  const denyCidrs = [...policy.deny_v4, ...policy.deny_v6];
  const canEditPolicy =
    Boolean(onUpdateNetworkPolicy) &&
    policy.session_override_allowed &&
    writeable &&
    !state.running &&
    !busy;

  async function handleAddCidrs() {
    if (!onUpdateNetworkPolicy) return;
    const tokens = cidrInput
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (tokens.length === 0) return;
    const merged = Array.from(new Set([...sessionCidrs, ...tokens]));
    const res = await onUpdateNetworkPolicy({
      session_allow_cidrs: merged,
      allow_public: policy.allow_public,
      confirmation: policy.allow_public ? 'ALLOW_PUBLIC' : null,
    });
    if (res) setCidrInput('');
  }

  async function handleRemoveCidr(cidr: string) {
    if (!onUpdateNetworkPolicy) return;
    await onUpdateNetworkPolicy({
      session_allow_cidrs: sessionCidrs.filter((c) => c !== cidr),
      allow_public: policy.allow_public,
      confirmation: policy.allow_public ? 'ALLOW_PUBLIC' : null,
    });
  }

  async function handleSetAllowPublic(enable: boolean) {
    if (!onUpdateNetworkPolicy) return;
    await onUpdateNetworkPolicy({
      session_allow_cidrs: sessionCidrs,
      allow_public: enable,
      confirmation: enable ? 'ALLOW_PUBLIC' : null,
    });
    setConfirmPublicOpen(false);
  }

  async function handleResetPolicy() {
    if (!onUpdateNetworkPolicy) return;
    await onUpdateNetworkPolicy({
      session_allow_cidrs: [],
      allow_public: false,
      confirmation: null,
    });
    setConfirmPublicOpen(false);
  }

  return (
    <>
      <section className="panel system-panel" aria-label="Network address policy and custom prefixes">
        <div className="section-head">
          <div className="section-title">
            <span className="eyebrow">RFC GUARDRAILS &amp; ADDRESS ALLOWLIST</span>
            <h3>Network address policy</h3>
          </div>
          <div className="button-group">
            {policy.allow_public ? (
              <span className="pill pill-demo">
                <Globe size={12} aria-hidden="true" />
                Public IP override active
              </span>
            ) : policy.strict ? (
              <span className="pill pill-muted">Strict host allowlist</span>
            ) : (
              <span className="pill pill-good">
                <ShieldCheck size={12} aria-hidden="true" />
                RFC lab defaults
              </span>
            )}
            {(sessionCidrs.length > 0 || policy.allow_public) && canEditPolicy && (
              <button
                type="button"
                className="button tiny"
                onClick={() => void handleResetPolicy()}
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>Reset session overrides</span>
              </button>
            )}
          </div>
        </div>

        <div className="policy-grid">
          <div className="policy-block">
            <div className="policy-block-head">
              <strong>Allowed IPv4 networks</strong>
              <span className="mono-dim">Unicast + {policy.mcast_v4} (RFC 2365 UDP dst)</span>
            </div>
            <div className="policy-chips">
              {policy.default_v4.map((entry) => (
                <span key={entry.cidr} className="policy-chip mono" title={entry.rfc}>
                  <strong>{entry.cidr}</strong>
                  <span>{entry.rfc}</span>
                </span>
              ))}
              {policy.env_allow_v4.map((cidr) => (
                <span key={`env-${cidr}`} className="policy-chip env mono" title="Host TREX_GUI_ALLOW_CIDRS">
                  <strong>{cidr}</strong>
                  <span>Host env</span>
                </span>
              ))}
              {policy.session_allow_v4.map((cidr) => (
                <span key={`sess-${cidr}`} className="policy-chip custom mono">
                  <strong>{cidr}</strong>
                  <span>Session</span>
                  {canEditPolicy && (
                    <button
                      type="button"
                      className="chip-remove"
                      aria-label={`Remove ${cidr}`}
                      onClick={() => void handleRemoveCidr(cidr)}
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          </div>

          <div className="policy-block">
            <div className="policy-block-head">
              <strong>Allowed IPv6 networks</strong>
              <span className="mono-dim">Unicast + {policy.mcast_v6} (RFC 4291 UDP dst)</span>
            </div>
            <div className="policy-chips">
              {policy.default_v6.map((entry) => (
                <span key={entry.cidr} className="policy-chip mono" title={entry.rfc}>
                  <strong>{entry.cidr}</strong>
                  <span>{entry.rfc}</span>
                </span>
              ))}
              {policy.env_allow_v6.map((cidr) => (
                <span key={`env6-${cidr}`} className="policy-chip env mono" title="Host TREX_GUI_ALLOW_CIDRS">
                  <strong>{cidr}</strong>
                  <span>Host env</span>
                </span>
              ))}
              {policy.session_allow_v6.map((cidr) => (
                <span key={`sess6-${cidr}`} className="policy-chip custom mono">
                  <strong>{cidr}</strong>
                  <span>Session</span>
                  {canEditPolicy && (
                    <button
                      type="button"
                      className="chip-remove"
                      aria-label={`Remove ${cidr}`}
                      onClick={() => void handleRemoveCidr(cidr)}
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="policy-controls">
          <div className="policy-add-row">
            <label className="field" style={{ flex: 1 }}>
              <span>Allow custom / public prefix for this session (IPv4 or IPv6 CIDR)</span>
              <div className="ep-rate-inline">
                <input
                  aria-label="Custom session CIDR"
                  className="mono"
                  placeholder="e.g. 198.51.100.0/24 or 203.0.113.10/32 (comma-separated)"
                  value={cidrInput}
                  disabled={!canEditPolicy}
                  onChange={(e) => setCidrInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && cidrInput.trim()) {
                      e.preventDefault();
                      void handleAddCidrs();
                    }
                  }}
                />
                <button
                  type="button"
                  className="button small primary"
                  disabled={!canEditPolicy || !cidrInput.trim()}
                  onClick={() => void handleAddCidrs()}
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>Allow CIDR</span>
                </button>
              </div>
              <small>
                Applies to STL/ASTF endpoints, VXLAN VTEPs, Endpoint Groups, and BIRD BGP peers/routes.
                RFC reserved ranges (0/8, 127/8, 169.254/16, 240/4, fe80::/10) and host{' '}
                <code>TREX_GUI_DENY_CIDRS</code> can never be overridden.
              </small>
            </label>
          </div>

          <div className="policy-public-box">
            <div>
              <strong>Public IP test mode (session override)</strong>
              <p className="mono-dim" style={{ margin: '2px 0 0', fontSize: 11.5 }}>
                {policy.strict
                  ? 'Locked by host TREX_GUI_STRICT_ALLOW_CIDRS=1. Set TREX_GUI_ALLOW_CIDRS on the host.'
                  : policy.allow_public
                    ? 'Any routable public IPv4/IPv6 address is currently permitted for this session (RFC reserved & host deny blocks remain enforced).'
                    : 'Need to test with arbitrary public IPs beyond specific custom CIDRs? Enable temporary public IP access for this session.'}
              </p>
            </div>
            {!policy.strict && (
              <div className="button-group">
                {policy.allow_public ? (
                  <button
                    type="button"
                    className="button small"
                    disabled={!canEditPolicy}
                    onClick={() => void handleSetAllowPublic(false)}
                  >
                    Disable public override
                  </button>
                ) : confirmPublicOpen ? (
                  <>
                    <button
                      type="button"
                      className="button small"
                      onClick={() => setConfirmPublicOpen(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="button small start"
                      disabled={!canEditPolicy}
                      onClick={() => void handleSetAllowPublic(true)}
                    >
                      Confirm allow public IPs
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="button small"
                    disabled={!canEditPolicy}
                    onClick={() => setConfirmPublicOpen(true)}
                  >
                    <Globe size={13} aria-hidden="true" />
                    <span>Allow any public IP…</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {denyCidrs.length > 0 && (
            <div className="bgp-notice">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>
                <strong>Host-blocked networks (TREX_GUI_DENY_CIDRS):</strong>{' '}
                <code className="mono">{denyCidrs.join(', ')}</code> — always blocked regardless of
                session overrides.
              </span>
            </div>
          )}

          {policy.invalid_entries.length > 0 && (
            <div className="bgp-notice">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>
                Ignored invalid env CIDR entries: <code className="mono">{policy.invalid_entries.join(', ')}</code>
              </span>
            </div>
          )}

          <div className="policy-env-hint mono-dim">
            Persistent host gates: <code>TREX_GUI_ALLOW_CIDRS=&quot;cidr1,cidr2&quot;</code> ·{' '}
            <code>TREX_GUI_DENY_CIDRS=&quot;mgmt_cidr&quot;</code> ·{' '}
            <code>TREX_GUI_STRICT_ALLOW_CIDRS=1</code>
            {envAllowCidrs.length > 0 && ` (active host allow: ${envAllowCidrs.join(', ')})`}
          </div>
        </div>
      </section>

      <section className="panel system-panel" aria-label="Connection and operating model">
        <div className="section-head">
          <div className="section-title">
            <span className="eyebrow">OPERATING MODEL &amp; GUARDRAILS</span>
            <h3>Connection &amp; safety configuration</h3>
          </div>
        </div>

        <dl className="kv-list">
          <dt>Frontend access</dt>
          <dd>Loopback only (127.0.0.1) via SSH tunnel · single operator, single backend worker.</dd>

          <dt>TRex control plane</dt>
          <dd className="mono">
            Python SDK → localhost:4501 / 4500 · {state.connected ? state.engine : 'Not connected'} ({state.version})
          </dd>

          <dt>Live write lock</dt>
          <dd>
            {state.live_enabled
              ? 'Enabled (TREX_GUI_ALLOW_LIVE_TRAFFIC=1) — acquired lab ports may transmit.'
              : 'Locked (read-only default) — Demo engine works freely; live writes require explicit env opt-in.'}
          </dd>

          <dt>Engine mode control</dt>
          <dd>
            {state.engine_control
              ? 'Enabled (TREX_GUI_ENGINE_CONTROL=1) — UI can switch live TRex between STL and ASTF via the configured systemd or Docker Compose backend.'
              : 'Locked (default) — restart TRex manually on the host (-i --stl / -i --astf) to switch live modes.'}
          </dd>

          <dt>Safety rate caps</dt>
          <dd className="mono">
            STL: {limits.pps.toLocaleString()} pps / {limits.mbps} Mbps / {limits.percent}% per port ·
            ASTF: 10,000 CPS · Timed max: {limits.duration} s
          </dd>

          <dt>STL / ASTF modes</dt>
          <dd>
            STL supports IPv4/IPv6 (UDP, TCP, ICMP, ICMPv6), Continuous / Single Burst / Multi-Burst,
            VLAN-aware gateway ARP + stream GARP, and periodic ARP/IGMPv2. ASTF supports untagged IPv4
            TCP request/response templates. The GUI never starts TRex, binds NICs, or forces ownership.
          </dd>

          <dt>Reports &amp; honesty</dt>
          <dd>
            JSON snapshots tag demo vs. live and retain raw SDK counters. Missing counters always
            display — rather than zero.
          </dd>

          <dt>Scope limits</dt>
          <dd>
            PCAP replay, full query-responsive IGMP/EMU host state machines, IPv6 ND responder, and
            multi-user authentication are not yet implemented.
          </dd>
        </dl>
      </section>
    </>
  );
}

interface SessionCountersProps {
  state: Snapshot;
  busy: string;
  onExportReport: () => void;
}

export function SessionCounters({ state, busy, onExportReport }: SessionCountersProps) {
  const stats = state.metrics;
  const pgDrops = (state.stream_stats ?? []).reduce(
    (acc, r) =>
      r.tx_packets != null && r.rx_packets != null
        ? acc + (r.drop_packets ?? Math.max(0, r.tx_packets - r.rx_packets))
        : acc,
    0,
  );
  const pgTx = (state.stream_stats ?? []).reduce((acc, r) => acc + (r.tx_packets ?? 0), 0);
  const pgSeqDrops = (state.stream_stats ?? []).reduce(
    (acc, r) => acc + (r.seq_dropped ?? (r.latency ? r.latency_errors?.dropped ?? 0 : 0)),
    0,
  );
  const hasPg = (state.stream_stats ?? []).some((r) => r.tx_packets != null);

  return (
    <section className="panel counters-panel" aria-label="Session aggregate counters">
      <div className="section-head">
        <div className="section-title">
          <span className="eyebrow">AGGREGATE TOTALS</span>
          <h3>Session counters</h3>
        </div>
        <button
          type="button"
          className="button small"
          disabled={!state.connected || Boolean(busy)}
          onClick={onExportReport}
        >
          <Download size={14} aria-hidden="true" />
          <span>{busy === 'export' ? 'Exporting…' : 'Export JSON report'}</span>
        </button>
      </div>

      <div className="counter-grid four-col">
        <div className="counter-box">
          <span>Transmitted packets</span>
          <strong className="mono">{stats ? stats.tx_packets.toLocaleString() : '—'}</strong>
        </div>
        <div className="counter-box">
          <span>Received packets</span>
          <strong className="mono">{stats ? stats.rx_packets.toLocaleString() : '—'}</strong>
        </div>
        <div className="counter-box">
          <span>PG drops (Tx − Rx)</span>
          <strong className={`mono ${hasPg && pgDrops > 0 ? 'text-warn' : 'text-good'}`}>
            {hasPg
              ? `${pgDrops.toLocaleString()} (${pgTx > 0 ? ((pgDrops / pgTx) * 100).toFixed(3) : '0.000'}%)`
              : '—'}
          </strong>
          <small>Per-PG tagged streams; small running deltas can be in-flight frames.</small>
        </div>
        <div className="counter-box">
          <span>Sequence drops (latency PGs)</span>
          <strong className={`mono ${hasPg && pgSeqDrops > 0 ? 'text-danger' : 'text-good'}`}>
            {hasPg ? pgSeqDrops.toLocaleString() : '—'}
          </strong>
          <small>Exact sequence-gap drops reported by TRex latency engine.</small>
        </div>
      </div>

      <details className="raw-details">
        <summary>Raw engine counter snapshot</summary>
        <pre className="mono">{JSON.stringify(state.raw, null, 2)}</pre>
      </details>
    </section>
  );
}
