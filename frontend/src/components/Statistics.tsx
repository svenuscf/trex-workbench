import { Fragment, useMemo, useState } from 'react';
import { ArrowUpDown, Check, ChevronDown, ChevronRight, Copy, Search } from 'lucide-react';
import type { Counter, Driver, Mode } from '../types';
import { formatBitrate, formatNumber } from '../api';
import LatencyHistogram from './LatencyHistogram';

interface StatisticsProps {
  ports: Counter[];
  streams: Counter[];
  mode: Mode;
  source: Driver;
}

type Tab = 'ports' | 'streams';
type SortKey =
  | 'id'
  | 'tx_pps'
  | 'rx_pps'
  | 'tx_bps'
  | 'rx_bps'
  | 'tx_packets'
  | 'rx_packets'
  | 'drop_packets'
  | 'drop_rate_pps'
  | 'cps'
  | 'active_flows'
  | 'sessions_opened'
  | 'session_drops'
  | 'latency_us';

function formatFixed(value: number | null | undefined, scale = 1, digits = 1): string {
  if (value == null || Number.isNaN(value)) return '—';
  return new Intl.NumberFormat('en', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value / scale);
}

function deriveStreamMetrics(r: Counter) {
  const dropPkts =
    r.drop_packets ??
    (r.tx_packets != null && r.rx_packets != null
      ? Math.max(0, r.tx_packets - r.rx_packets)
      : null);
  const lossPct =
    r.loss_pct ??
    (dropPkts != null && r.tx_packets != null && r.tx_packets > 0
      ? (dropPkts / r.tx_packets) * 100
      : null);
  const dropRatePps =
    r.drop_rate_pps ??
    (r.tx_pps != null && r.rx_pps != null ? Math.max(0, r.tx_pps - r.rx_pps) : null);
  const dropRatePct =
    dropRatePps != null && r.tx_pps != null && r.tx_pps > 0
      ? (dropRatePps / r.tx_pps) * 100
      : null;

  const errs = r.latency_errors ?? {};
  const seqDropped =
    r.seq_dropped ?? (r.latency && typeof errs.dropped === 'number' ? errs.dropped : null);
  const ooo = typeof errs.out_of_order === 'number' ? errs.out_of_order : 0;
  const dup = typeof errs.dup === 'number' ? errs.dup : 0;

  const rawLat = (
    r.raw as { latency?: { latency?: { total_min?: number; total_max?: number } } } | null
  )?.latency?.latency;
  const latMin = r.latency_min_us ?? (r.rx_packets ? rawLat?.total_min ?? null : null);
  const latMax = r.latency_max_us ?? (r.rx_packets ? rawLat?.total_max ?? null : null);

  return { dropPkts, lossPct, dropRatePps, dropRatePct, seqDropped, ooo, dup, latMin, latMax };
}

function formatPct(pct: number | null): string {
  if (pct == null) return '—';
  if (pct === 0) return '0.00%';
  if (pct < 0.001) return '<0.001%';
  if (pct < 0.1) return `${pct.toFixed(3)}%`;
  return `${pct.toFixed(2)}%`;
}

export default function Statistics({ ports, streams, mode, source }: StatisticsProps) {
  const [tab, setTab] = useState<Tab>('ports');
  const [portFilter, setPortFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('id');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'id' ? 'asc' : 'desc');
    }
  };

  const filteredStreams = useMemo(() => {
    const q = query.trim().toLowerCase();
    return streams.filter((row) => {
      if (mode === 'STL' && portFilter !== 'all' && row.port !== Number(portFilter)) {
        return false;
      }
      if (!q) return true;
      return (
        (row.name ?? '').toLowerCase().includes(q) ||
        String(row.pg_id ?? '').includes(q) ||
        (row.tg_name ?? '').toLowerCase().includes(q) ||
        `p${row.port ?? ''}`.includes(q)
      );
    });
  }, [streams, mode, portFilter, query]);

  const sortedPorts = useMemo(() => {
    const list = [...ports];
    list.sort((a, b) => {
      const av = (sortKey === 'id' ? a.port : a[sortKey as keyof Counter]) as
        | number
        | null
        | undefined;
      const bv = (sortKey === 'id' ? b.port : b[sortKey as keyof Counter]) as
        | number
        | null
        | undefined;
      return sortDir === 'asc' ? (av ?? -1) - (bv ?? -1) : (bv ?? -1) - (av ?? -1);
    });
    return list;
  }, [ports, sortKey, sortDir]);

  const sortedStreams = useMemo(() => {
    const list = [...filteredStreams];
    list.sort((a, b) => {
      const getVal = (row: Counter): number => {
        if (sortKey === 'id') return row.id ?? -1;
        if (sortKey === 'drop_packets') return deriveStreamMetrics(row).dropPkts ?? -1;
        if (sortKey === 'drop_rate_pps') return deriveStreamMetrics(row).dropRatePps ?? -1;
        return (row[sortKey as keyof Counter] as number | null | undefined) ?? -1;
      };
      return sortDir === 'asc' ? getVal(a) - getVal(b) : getVal(b) - getVal(a);
    });
    return list;
  }, [filteredStreams, sortKey, sortDir]);

  const maxPortTxBps = Math.max(1, ...ports.map((p) => p.tx_bps ?? 0));
  const maxStreamTxBps = Math.max(
    1,
    ...streams.map((s) => Math.max(s.tx_bps ?? 0, s.rx_bps ?? 0)),
  );

  const copyJson = (id: number, payload: unknown) => {
    navigator.clipboard
      ?.writeText(JSON.stringify(payload, null, 2))
      .then(() => {
        setCopiedId(id);
        setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
      })
      .catch(() => {});
  };

  const renderPortDelta = (tx?: number | null, rx?: number | null) => {
    if (tx == null || rx == null) return '—';
    const diff = tx - rx;
    if (diff === 0) return <span className="mono text-good">0</span>;
    return (
      <span
        className="mono text-muted"
        title="Raw port Tx minus Rx (includes background/control traffic; not a forwarding loss verdict)"
      >
        {diff > 0 ? `+${formatNumber(diff, 1, 0)}` : formatNumber(diff, 1, 0)}
      </span>
    );
  };

  const SortHeader = ({
    label,
    column,
    className = '',
    numeric = false,
  }: {
    label: string;
    column: SortKey;
    className?: string;
    numeric?: boolean;
  }) => (
    <th className={`${className} ${numeric ? 'col-num' : ''}`.trim()}>
      <button
        type="button"
        className={`sort-th ${sortKey === column ? 'active' : ''}`}
        onClick={() => toggleSort(column)}
      >
        <span>{label}</span>
        <ArrowUpDown size={11} aria-hidden="true" />
      </button>
    </th>
  );

  return (
    <section className="panel stats-panel" aria-label="Statistics workspace">
      <div className="section-head">
        <div className="section-title">
          <span className="eyebrow">
            04 · MEASUREMENTS / {source === 'demo' ? 'SYNTHETIC DEMO' : 'LIVE TRex SDK'}
          </span>
          <h3>Statistics workspace</h3>
        </div>

        <div className="stats-controls">
          <div className="segmented" role="tablist" aria-label="Statistics view">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'ports'}
              className={tab === 'ports' ? 'active' : ''}
              onClick={() => setTab('ports')}
            >
              Port counters ({ports.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'streams'}
              className={tab === 'streams' ? 'active' : ''}
              onClick={() => setTab('streams')}
            >
              {mode === 'STL' ? `Stream / PG (${streams.length})` : `Templates (${streams.length})`}
            </button>
          </div>
        </div>
      </div>

      <div className="stats-bar">
        <span className="stats-hint">
          {tab === 'ports'
            ? 'Port counters include all traffic seen by the NIC, including switch ARP/LLDP background frames.'
            : mode === 'STL'
              ? 'PG counters track only tagged stream traffic. Small Tx−Rx deltas while running can be frames in flight; Seq drops (when latency is enabled) track exact sequence gaps.'
              : 'ASTF template-group counters report client-side TCP sessions/sec (CPS), holding (active/established) sessions, opened/closed counts, and TCP drops/retransmits.'}
        </span>

        {tab === 'streams' && (
          <div className="stats-filters">
            <label className="search-field">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                placeholder={mode === 'STL' ? 'Filter name, PG, port…' : 'Filter template…'}
                aria-label="Filter stream statistics"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            {mode === 'STL' && (
              <select
                className="select-compact"
                aria-label="Statistics port filter"
                value={portFilter}
                onChange={(e) => setPortFilter(e.target.value)}
              >
                <option value="all">All Tx ports</option>
                {ports.map((p) => (
                  <option key={p.port} value={p.port!}>
                    Port {p.port}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
      </div>

      <div className="table-scroll">
        <table className="data-table stats-table fixed-stats-table">
          {tab === 'ports' ? (
            <colgroup>
              <col style={{ width: '6%' }} />
              <col style={{ width: '15%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '13%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '8%' }} />
              <col style={{ width: '8%' }} />
            </colgroup>
          ) : mode === 'STL' ? (
            <colgroup>
              <col style={{ width: '15.5%' }} />
              <col style={{ width: '7%' }} />
              <col style={{ width: '14.5%' }} />
              <col style={{ width: '12%' }} />
              <col style={{ width: '11%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '12.5%' }} />
              <col style={{ width: '9.5%' }} />
              <col style={{ width: '8%' }} />
            </colgroup>
          ) : (
            <colgroup>
              <col style={{ width: '15%' }} />
              <col style={{ width: '7%' }} />
              <col style={{ width: '13%' }} />
              <col style={{ width: '9%' }} />
              <col style={{ width: '9%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '9%' }} />
              <col style={{ width: '10.5%' }} />
              <col style={{ width: '10.5%' }} />
              <col style={{ width: '7%' }} />
            </colgroup>
          )}

          <thead>
            {tab === 'ports' ? (
              <tr>
                <SortHeader label="Port" column="id" />
                <th>Link / State</th>
                <SortHeader label="Tx pps" column="tx_pps" className="tx" numeric />
                <SortHeader label="Rx pps" column="rx_pps" className="rx" numeric />
                <SortHeader label="Tx L1" column="tx_bps" className="tx" numeric />
                <SortHeader label="Rx L1" column="rx_bps" className="rx" numeric />
                <SortHeader label="Tx pkts" column="tx_packets" numeric />
                <SortHeader label="Rx pkts" column="rx_packets" numeric />
                <th className="col-num">Tx − Rx Δ</th>
                <th className="col-num">Tx / Rx err</th>
              </tr>
            ) : mode === 'STL' ? (
              <tr>
                <SortHeader label="Stream / Tx port" column="id" />
                <th>PG / ID</th>
                <SortHeader label="Tx / Rx L1" column="tx_bps" className="tx" />
                <SortHeader label="Tx / Rx pps" column="tx_pps" />
                <SortHeader label="Tx / Rx pkts" column="tx_packets" />
                <SortHeader label="Drop rate" column="drop_rate_pps" numeric />
                <SortHeader label="Drops / Loss" column="drop_packets" numeric />
                <SortHeader label="Latency µs" column="latency_us" numeric />
                <th className="col-actions">Raw</th>
              </tr>
            ) : (
              <tr>
                <SortHeader label="Template group" column="id" />
                <th>Group</th>
                <SortHeader label="Tx / Rx L7" column="rx_bps" className="tx" />
                <SortHeader label="Sessions / s" column="cps" className="tx" numeric />
                <SortHeader label="Holding" column="active_flows" className="rx" numeric />
                <SortHeader label="Opened / Closed" column="sessions_opened" numeric />
                <SortHeader label="Drops / Retx" column="session_drops" numeric />
                <SortHeader label="Tx / Rx pkts" column="tx_packets" />
                <SortHeader label="Tx / Rx pps" column="tx_pps" />
                <th className="col-actions">Raw</th>
              </tr>
            )}
          </thead>

          <tbody>
            {tab === 'ports'
              ? sortedPorts.map((p) => {
                  const barPct =
                    p.tx_bps != null && p.tx_bps > 0
                      ? Math.min(100, (p.tx_bps / maxPortTxBps) * 100)
                      : 0;
                  return (
                    <tr key={p.port}>
                      <td className="mono">
                        <strong>P{p.port}</strong>
                      </td>
                      <td className="cell-ellipsis">
                        <span className={`link-badge ${p.link ? 'up' : 'down'}`}>
                          <span className="led" aria-hidden="true" />
                          {p.link ? 'UP' : 'DOWN'}
                        </span>
                        <span className="state-inline">{p.state}</span>
                      </td>
                      <td className="mono col-num">{formatFixed(p.tx_pps, 1, 1)}</td>
                      <td className="mono col-num">{formatFixed(p.rx_pps, 1, 1)}</td>
                      <td className="mono col-num">
                        <div className="bar-cell num-bar">
                          <span>{formatBitrate(p.tx_bps)}</span>
                          <div className="cell-bar tx" aria-hidden="true">
                            <div style={{ width: `${barPct}%` }} />
                          </div>
                        </div>
                      </td>
                      <td className="mono col-num">{formatBitrate(p.rx_bps)}</td>
                      <td className="mono col-num">{formatNumber(p.tx_packets, 1, 0)}</td>
                      <td className="mono col-num">{formatNumber(p.rx_packets, 1, 0)}</td>
                      <td className="col-num">{renderPortDelta(p.tx_packets, p.rx_packets)}</td>
                      <td className="mono col-num">
                        {formatNumber(p.tx_errors, 1, 0)} / {formatNumber(p.rx_errors, 1, 0)}
                      </td>
                    </tr>
                  );
                })
              : sortedStreams.map((r) => {
                  const rowId = r.id ?? 0;
                  const isOpen = expandedId === rowId;
                  const barPct =
                    r.tx_bps != null && r.tx_bps > 0
                      ? Math.min(100, (r.tx_bps / maxStreamTxBps) * 100)
                      : 0;
                  const m = deriveStreamMetrics(r);
                  const dropCls =
                    m.dropPkts == null
                      ? 'text-muted'
                      : (m.seqDropped != null && m.seqDropped > 0) || (m.lossPct ?? 0) >= 0.05
                        ? 'text-danger'
                        : m.dropPkts > 0
                          ? 'text-warn'
                          : 'text-good';
                  const rateCls =
                    m.dropRatePps == null
                      ? 'text-muted'
                      : (m.dropRatePct ?? 0) >= 0.05
                        ? 'text-danger'
                        : m.dropRatePps > 0.5
                          ? 'text-warn'
                          : 'text-good';

                  return (
                    <Fragment key={rowId}>
                      <tr className={isOpen ? 'selected-row' : ''}>
                        <td className="cell-ellipsis" title={r.name}>
                          <strong className="cell-name-clip">{r.name}</strong>
                          <small className="cell-sub">
                            {mode === 'STL' ? `Tx P${r.port}` : 'Client-side TCP'}
                          </small>
                        </td>
                        <td className="mono cell-ellipsis">
                          {mode === 'STL' ? `${r.pg_id} / ${r.stream_id ?? '—'}` : r.tg_name}
                        </td>
                        {mode === 'STL' ? (
                          <>
                            <td className="mono">
                              <div className="pair-stack">
                                <div className="bar-cell pair-bar">
                                  <span className="dir-tag tx">T</span>
                                  <strong className="tx">{formatBitrate(r.tx_bps)}</strong>
                                  <div className="cell-bar tx" aria-hidden="true">
                                    <div style={{ width: `${barPct}%` }} />
                                  </div>
                                </div>
                                <div className="bar-cell pair-bar">
                                  <span className="dir-tag rx">R</span>
                                  <strong className="rx">{formatBitrate(r.rx_bps)}</strong>
                                  <div className="cell-bar rx" aria-hidden="true">
                                    <div
                                      style={{
                                        width: `${r.rx_bps != null && r.rx_bps > 0 ? Math.min(100, (r.rx_bps / maxStreamTxBps) * 100) : 0}%`,
                                      }}
                                    />
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="mono">
                              <div className="pair-stack">
                                <div className="pair-line">
                                  <span className="dir-tag tx">T</span>
                                  <span>{formatFixed(r.tx_pps, 1, 1)}</span>
                                </div>
                                <div className="pair-line">
                                  <span className="dir-tag rx">R</span>
                                  <span>{formatFixed(r.rx_pps, 1, 1)}</span>
                                </div>
                              </div>
                            </td>
                            <td className="mono">
                              <div className="pair-stack">
                                <div className="pair-line">
                                  <span className="dir-tag tx">T</span>
                                  <span>{formatNumber(r.tx_packets, 1, 0)}</span>
                                </div>
                                <div className="pair-line">
                                  <span className="dir-tag rx">R</span>
                                  <span>{formatNumber(r.rx_packets, 1, 0)}</span>
                                </div>
                              </div>
                            </td>

                            <td className="mono col-num">
                              <div className={rateCls}>
                                <strong>
                                  {m.dropRatePps == null
                                    ? '—'
                                    : `${formatFixed(m.dropRatePps, 1, 1)} pps`}
                                </strong>
                              </div>
                              <small className="cell-sub">
                                {m.dropRatePct != null ? formatPct(m.dropRatePct) : '—'}
                              </small>
                            </td>

                            <td className="mono col-num">
                              <div className="drop-cell-top num-align">
                                {m.seqDropped != null && (
                                  <span
                                    className={`seq-pill ${m.seqDropped > 0 ? 'bad' : 'good'}`}
                                    title="Exact sequence-number gap drops reported by TRex latency engine"
                                  >
                                    Seq {m.seqDropped.toLocaleString()}
                                  </span>
                                )}
                                {m.ooo > 0 && (
                                  <span className="seq-pill warn" title="Out-of-order packets">
                                    OoO {m.ooo}
                                  </span>
                                )}
                                {m.dup > 0 && (
                                  <span className="seq-pill warn" title="Duplicate packets">
                                    Dup {m.dup}
                                  </span>
                                )}
                                <strong className={dropCls}>
                                  {m.dropPkts == null ? '—' : formatNumber(m.dropPkts, 1, 0)}
                                </strong>
                              </div>
                              <small className="cell-sub">
                                {m.lossPct != null ? `${formatPct(m.lossPct)} loss` : '—'}
                              </small>
                            </td>

                            <td className="mono col-num">
                              {r.latency === false ? (
                                <span
                                  className="lat-off-tag"
                                  title="PG latency measurement is disabled on this stream (enable via Stream Inspector → Framing, Rate & Burst or click LAT in Traffic Matrix)"
                                >
                                  Off
                                </span>
                              ) : r.latency_us == null ? (
                                <span
                                  className="text-muted"
                                  title="Latency enabled, awaiting received packets"
                                >
                                  — (no Rx)
                                </span>
                              ) : (
                                <div
                                  title={
                                    r.latency_p99_us != null
                                      ? `p50 ${formatFixed(r.latency_p50_us, 1, 1)} · p95 ${formatFixed(r.latency_p95_us, 1, 1)} · p99 ${formatFixed(r.latency_p99_us, 1, 1)} · p99.9 ${formatFixed(r.latency_p999_us, 1, 1)} µs (bucket-interpolated)`
                                      : undefined
                                  }
                                >
                                  <strong>
                                    {formatFixed(r.latency_us, 1, 1)} /{' '}
                                    {formatFixed(r.jitter_us, 1, 1)}
                                  </strong>
                                  {m.latMin != null && m.latMax != null && (
                                    <small className="cell-sub">
                                      {r.latency_p99_us != null
                                        ? `p99 ${formatNumber(r.latency_p99_us, 1, 0)} · `
                                        : ''}
                                      {formatNumber(m.latMin, 1, 0)}–{formatNumber(m.latMax, 1, 0)}{' '}
                                      µs
                                    </small>
                                  )}
                                </div>
                              )}
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="mono">
                              <div className="pair-stack">
                                <div className="bar-cell pair-bar">
                                  <span className="dir-tag tx">T</span>
                                  <strong className="tx">{formatBitrate(r.tx_bps)}</strong>
                                  <div className="cell-bar tx" aria-hidden="true">
                                    <div
                                      style={{
                                        width: `${r.tx_bps != null && r.tx_bps > 0 ? Math.min(100, (r.tx_bps / maxStreamTxBps) * 100) : 0}%`,
                                      }}
                                    />
                                  </div>
                                </div>
                                <div className="bar-cell pair-bar">
                                  <span className="dir-tag rx">R</span>
                                  <strong className="rx">{formatBitrate(r.rx_bps)}</strong>
                                  <div className="cell-bar rx" aria-hidden="true">
                                    <div
                                      style={{
                                        width: `${r.rx_bps != null && r.rx_bps > 0 ? Math.min(100, (r.rx_bps / maxStreamTxBps) * 100) : 0}%`,
                                      }}
                                    />
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="mono col-num">
                              <strong>
                                {r.cps == null ? '—' : `${formatFixed(r.cps, 1, 1)}`}
                              </strong>
                              <small className="cell-sub">CPS</small>
                            </td>
                            <td className="mono col-num">
                              <strong>{formatNumber(r.active_flows, 1, 0)}</strong>
                              <small className="cell-sub">
                                {r.established_flows != null
                                  ? `${formatNumber(r.established_flows, 1, 0)} est`
                                  : 'active'}
                              </small>
                            </td>
                            <td className="mono col-num">
                              <div>{formatNumber(r.sessions_opened, 1, 0)}</div>
                              <small className="cell-sub">
                                closed {formatNumber(r.sessions_closed, 1, 0)}
                              </small>
                            </td>
                            <td className="mono col-num">
                              <strong
                                className={
                                  r.session_drops == null
                                    ? 'text-muted'
                                    : r.session_drops > 0
                                      ? 'text-danger'
                                      : 'text-good'
                                }
                              >
                                {formatNumber(r.session_drops, 1, 0)}
                              </strong>
                              <small className="cell-sub">
                                retx {formatNumber(r.retransmits, 1, 0)}
                              </small>
                            </td>
                            <td className="mono">
                              <div className="pair-stack">
                                <div className="pair-line">
                                  <span className="dir-tag tx">T</span>
                                  <span>{formatNumber(r.tx_packets, 1, 0)}</span>
                                </div>
                                <div className="pair-line">
                                  <span className="dir-tag rx">R</span>
                                  <span>{formatNumber(r.rx_packets, 1, 0)}</span>
                                </div>
                              </div>
                            </td>
                            <td className="mono">
                              <div className="pair-stack">
                                <div className="pair-line">
                                  <span className="dir-tag tx">T</span>
                                  <span>{formatFixed(r.tx_pps, 1, 1)}</span>
                                </div>
                                <div className="pair-line">
                                  <span className="dir-tag rx">R</span>
                                  <span>{formatFixed(r.rx_pps, 1, 1)}</span>
                                </div>
                              </div>
                            </td>
                          </>
                        )}

                        <td className="col-actions">
                          <button
                            type="button"
                            className="button tiny ghost"
                            aria-expanded={isOpen}
                            onClick={() => setExpandedId(isOpen ? null : rowId)}
                          >
                            {isOpen ? (
                              <ChevronDown size={13} aria-hidden="true" />
                            ) : (
                              <ChevronRight size={13} aria-hidden="true" />
                            )}
                            <span>Inspect</span>
                          </button>
                        </td>
                      </tr>

                      {isOpen && (
                        <tr className="raw-inspect-row">
                          <td colSpan={mode === 'ASTF' ? 10 : 9}>
                            <div className="raw-inspect-box">
                              {mode === 'STL' && r.latency !== false && (
                                <LatencyHistogram
                                  streams={[r]}
                                  mode={mode}
                                  source={source}
                                  compact
                                />
                              )}
                              <div className="raw-inspect-head">
                                <strong>Raw counter payload · {r.name}</strong>
                                <button
                                  type="button"
                                  className="button tiny ghost"
                                  onClick={() => copyJson(rowId, r)}
                                >
                                  {copiedId === rowId ? (
                                    <>
                                      <Check size={12} aria-hidden="true" />
                                      <span>Copied</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy size={12} aria-hidden="true" />
                                      <span>Copy JSON</span>
                                    </>
                                  )}
                                </button>
                              </div>
                              <pre className="mono">{JSON.stringify(r, null, 2)}</pre>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
          </tbody>
        </table>
      </div>

      {(tab === 'ports' ? sortedPorts : sortedStreams).length === 0 && (
        <div className="empty-inline">
          {tab === 'ports'
            ? 'Connect an engine to read port counters.'
            : streams.length === 0
              ? 'Compile a traffic configuration to map measurements to streams.'
              : 'No stream measurements match the current filter.'}
        </div>
      )}

      <div className="section-foot">
        <span>
          — means unavailable · Port Δ includes background traffic; Stream PG Drop / Seq counters
          measure tagged test streams
        </span>
        <span>2 s polling · {source === 'demo' ? 'Synthetic demo' : 'Live TRex SDK'}</span>
      </div>
    </section>
  );
}
