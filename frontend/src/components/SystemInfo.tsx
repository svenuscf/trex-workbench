import { Download } from 'lucide-react';
import type { Snapshot } from '../types';

interface SystemInfoProps {
  state: Snapshot;
}

export function SystemInfo({ state }: SystemInfoProps) {
  const limits = state.limits ?? { pps: 14880952, mbps: 10000, percent: 100, duration: 300 };

  return (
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

        <dt>Allowed lab networks</dt>
        <dd className="mono">
          IPv4: 10.0.0.0/8 · 172.16.0.0/12 · 20.0.0.0/24 · 239.0.0.0/8 (UDP dst) · 192.168/16 blocked
          <br />
          IPv6: fd00::/8 · 2001:db8::/32 · ff05::/16 (UDP dst)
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
