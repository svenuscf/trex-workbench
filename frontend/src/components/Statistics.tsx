import { Fragment, useMemo, useState } from 'react';
import { ArrowUpDown, Check, ChevronDown, ChevronRight, Copy, Search } from 'lucide-react';
import type { Counter, Driver, Mode } from '../types';
import { formatNumber } from '../api';

interface StatisticsProps {
  ports: Counter[];
  streams: Counter[];
  mode: Mode;
  source: Driver;
}

type Tab = 'ports' | 'streams';
type SortKey = 'id' | 'tx_pps' | 'rx_pps' | 'tx_bps' | 'rx_bps' | 'tx_packets' | 'rx_packets' | 'latency_us';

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
      const av = (sortKey === 'id' ? a.port : a[sortKey]) ?? -1;
      const bv = (sortKey === 'id' ? b.port : b[sortKey]) ?? -1;
      return sortDir === 'asc' ? av - bv : bv - av;
    });
    return list;
  }, [ports, sortKey, sortDir]);

  const sortedStreams = useMemo(() => {
    const list = [...filteredStreams];
    list.sort((a, b) => {
      const av = (sortKey === 'id' ? a.id : a[sortKey]) ?? -1;
      const bv = (sortKey === 'id' ? b.id : b[sortKey]) ?? -1;
      return sortDir === 'asc' ? av - bv : bv - av;
    });
    return list;
  }, [filteredStreams, sortKey, sortDir]);

  const maxPortTxBps = Math.max(1, ...ports.map((p) => p.tx_bps ?? 0));
  const maxStreamTxPps = Math.max(1, ...streams.map((s) => s.tx_pps ?? 0));

  const copyJson = (id: number, payload: unknown) => {
    navigator.clipboard?.writeText(JSON.stringify(payload, null, 2)).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    }).catch(() => {});
  };

  const renderDelta = (tx?: number | null, rx?: number | null) => {
    if (tx == null || rx == null) return '—';
    const diff = tx - rx;
    if (diff === 0) return <span className="mono text-good">0</span>;
    return (
      <span className="mono text-muted" title="Raw Tx minus Rx counter difference (not a forwarding verdict)">
        {diff > 0 ? `+${formatNumber(diff, 1, 0)}` : formatNumber(diff, 1, 0)}
      </span>
    );
  };

  const SortHeader = ({
    label,
    column,
    className = '',
  }: {
    label: string;
    column: SortKey;
    className?: string;
  }) => (
    <th className={className}>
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
            ? 'Port counters include all traffic seen by the engine, including background/control frames.'
            : mode === 'STL'
              ? 'PG ID tracks Tx/Rx across receiving ports; stream ID is local to the transmitting port.'
              : 'ASTF template-group counters represent client-side TCP totals; per-template packet rates and latency are unavailable.'}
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
        <table className="data-table stats-table">
          <thead>
            {tab === 'ports' ? (
              <tr>
                <SortHeader label="Port" column="id" />
                <th>Link / State</th>
                <SortHeader label="Tx pps" column="tx_pps" className="tx" />
                <SortHeader label="Rx pps" column="rx_pps" className="rx" />
                <SortHeader label="Tx Mbps L1" column="tx_bps" className="tx" />
                <SortHeader label="Rx Mbps L1" column="rx_bps" className="rx" />
                <SortHeader label="Tx pkts" column="tx_packets" />
                <SortHeader label="Rx pkts" column="rx_packets" />
                <th>Tx − Rx Δ</th>
                <th>Tx / Rx err</th>
              </tr>
            ) : (
              <tr>
                <SortHeader
                  label={mode === 'STL' ? 'Stream / Tx port' : 'Template group'}
                  column="id"
                />
                <th>{mode === 'STL' ? 'PG ID / Stream ID' : 'Group name'}</th>
                <SortHeader label="Tx pps" column="tx_pps" className="tx" />
                <SortHeader label="Rx pps" column="rx_pps" className="rx" />
                <SortHeader label="Tx pkts" column="tx_packets" />
                <SortHeader label="Rx pkts" column="rx_packets" />
                <th>Tx − Rx Δ</th>
                <SortHeader
                  label={mode === 'STL' ? 'Mean / Jitter µs' : 'Active flows'}
                  column="latency_us"
                />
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
                      <td>
                        <span className={`link-badge ${p.link ? 'up' : 'down'}`}>
                          <span className="led" aria-hidden="true" />
                          {p.link ? 'UP' : 'DOWN'}
                        </span>
                        <span className="state-inline">{p.state}</span>
                      </td>
                      <td className="mono">{formatNumber(p.tx_pps)}</td>
                      <td className="mono">{formatNumber(p.rx_pps)}</td>
                      <td className="mono">
                        <div className="bar-cell">
                          <span>{formatNumber(p.tx_bps, 1e6)}</span>
                          <div className="cell-bar tx" aria-hidden="true">
                            <div style={{ width: `${barPct}%` }} />
                          </div>
                        </div>
                      </td>
                      <td className="mono">{formatNumber(p.rx_bps, 1e6)}</td>
                      <td className="mono">{formatNumber(p.tx_packets, 1, 0)}</td>
                      <td className="mono">{formatNumber(p.rx_packets, 1, 0)}</td>
                      <td>{renderDelta(p.tx_packets, p.rx_packets)}</td>
                      <td className="mono">
                        {formatNumber(p.tx_errors, 1, 0)} / {formatNumber(p.rx_errors, 1, 0)}
                      </td>
                    </tr>
                  );
                })
              : sortedStreams.map((r) => {
                  const rowId = r.id ?? 0;
                  const isOpen = expandedId === rowId;
                  const barPct =
                    r.tx_pps != null && r.tx_pps > 0
                      ? Math.min(100, (r.tx_pps / maxStreamTxPps) * 100)
                      : 0;
                  return (
                    <Fragment key={rowId}>
                      <tr className={isOpen ? 'selected-row' : ''}>
                        <td>
                          <strong>{r.name}</strong>
                          <small className="cell-sub">
                            {mode === 'STL' ? `Tx P${r.port}` : 'Client-side TCP'}
                          </small>
                        </td>
                        <td className="mono">
                          {mode === 'STL' ? `${r.pg_id} / ${r.stream_id ?? '—'}` : r.tg_name}
                        </td>
                        <td className="mono">
                          <div className="bar-cell">
                            <span>{formatNumber(r.tx_pps)}</span>
                            {r.tx_pps != null && (
                              <div className="cell-bar tx" aria-hidden="true">
                                <div style={{ width: `${barPct}%` }} />
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="mono">{formatNumber(r.rx_pps)}</td>
                        <td className="mono">{formatNumber(r.tx_packets, 1, 0)}</td>
                        <td className="mono">{formatNumber(r.rx_packets, 1, 0)}</td>
                        <td>{renderDelta(r.tx_packets, r.rx_packets)}</td>
                        <td className="mono">
                          {mode === 'STL'
                            ? `${formatNumber(r.latency_us)} / ${formatNumber(r.jitter_us)}`
                            : formatNumber(r.active_flows, 1, 0)}
                        </td>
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
                          <td colSpan={9}>
                            <div className="raw-inspect-box">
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
        <span>— means unavailable · Tx − Rx Δ is raw counter difference, not a pass/fail verdict</span>
        <span>2 s polling · {source === 'demo' ? 'Synthetic demo' : 'Live TRex SDK'}</span>
      </div>
    </section>
  );
}
