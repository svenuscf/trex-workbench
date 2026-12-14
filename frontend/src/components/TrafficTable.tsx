import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  Copy,
  FileJson,
  Flame,
  Layers3,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { Limits, Mode, NetworkPolicy, Port, Stream, ValidationIssue } from '../types';
import {
  estimateAstfL7Mbps,
  estimateStreamL1Mbps,
  formatBitrate,
  formatDscpLabel,
  formatEcnLabel,
  formatNumber,
} from '../api';
import { TRAFFIC_PRESETS, type TrafficPreset } from '../presets';
import { computePortBudgets } from '../validation';
import StreamEditor from './StreamEditor';

interface TrafficTableProps {
  mode: Mode;
  streams: Stream[];
  activeId: number;
  editorOpen: boolean;
  ports: Port[];
  selectedPorts: number[];
  limits: Limits;
  networkPolicy?: NetworkPolicy;
  dirty: boolean;
  writeable: boolean;
  owned: boolean;
  frozen: boolean;
  busy: string;
  issues: ValidationIssue[];
  onSelectRow: (stream: Stream) => void;
  onCloseEditor: () => void;
  onToggleEnable: (id: number) => void;
  onAdd: () => void;
  onOpenStressWizard?: () => void;
  onApplyPreset: (preset: TrafficPreset, replace: boolean) => void;
  onDuplicate: (id?: number) => void;
  onRemove: (id: number) => void;
  onUpdateStream: (id: number, patch: Partial<Stream>) => void;
  onAllowSessionCidr?: (cidr: string) => void;
  onOpenPolicy?: () => void;
  onCompile: () => void;
  onLoadProfile: (file?: File) => void;
  onExportProfile: () => void;
}

export default function TrafficTable({
  mode,
  streams,
  activeId,
  editorOpen,
  ports,
  selectedPorts,
  limits,
  networkPolicy,
  dirty,
  writeable,
  owned,
  frozen,
  busy,
  issues,
  onSelectRow,
  onCloseEditor,
  onToggleEnable,
  onAdd,
  onOpenStressWizard,
  onApplyPreset,
  onDuplicate,
  onRemove,
  onUpdateStream,
  onAllowSessionCidr,
  onOpenPolicy,
  onCompile,
  onLoadProfile,
  onExportProfile,
}: TrafficTableProps) {
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [replaceOnPreset, setReplaceOnPreset] = useState(false);
  const presetRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!presetMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (presetRef.current && !presetRef.current.contains(e.target as Node)) {
        setPresetMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPresetMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [presetMenuOpen]);

  const enabledCount = streams.filter((s) => s.enabled).length;
  const portMap = new Map(ports.map((p) => [p.id, p]));
  const budgets = mode === 'STL' ? computePortBudgets(streams, ports, limits) : [];
  const totalAstfCps =
    mode === 'ASTF'
      ? streams
          .filter((s) => s.enabled)
          .reduce((acc, s) => acc + (Number.isFinite(s.cps) ? s.cps : 0), 0)
      : 0;
  const totalAstfL7Bps =
    mode === 'ASTF'
      ? streams
          .filter((s) => s.enabled)
          .reduce((acc, s) => acc + estimateAstfL7Mbps(s) * 1e6, 0)
      : 0;
  const globalIssues = issues.filter((i) => i.streamId === undefined);
  const activeStream = streams.find((s) => s.id === activeId) ?? streams[0];
  const modePresets = TRAFFIC_PRESETS.filter((p) => p.mode === mode);

  const renderTxBadge = (entry: Stream) => {
    if (entry.tx_mode === 'single_burst') {
      return (
        <span className="tx-mode-pill burst" title={`Single burst: ${entry.total_pkts.toLocaleString()} packets`}>
          BURST · {entry.total_pkts >= 1000 ? `${(entry.total_pkts / 1000).toFixed(entry.total_pkts % 1000 === 0 ? 0 : 1)}k` : entry.total_pkts}
        </span>
      );
    }
    if (entry.tx_mode === 'multi_burst') {
      return (
        <span
          className="tx-mode-pill multi"
          title={`Multi-burst: ${entry.burst_count} bursts × ${entry.burst_pkts} pkts, IBG ${(entry.ibg_us / 1000).toFixed(0)} ms`}
        >
          MULTI · {entry.burst_count}×{entry.burst_pkts}
        </span>
      );
    }
    return <span className="tx-mode-pill cont">CONT</span>;
  };

  return (
    <section className="panel traffic-panel" aria-label="Traffic items configuration">
      <div className="section-head">
        <div className="section-title">
          <span className="eyebrow">
            02 · TRAFFIC MATRIX ({enabledCount}/{streams.length} ENABLED)
          </span>
          <h3>{mode === 'STL' ? 'Stream configuration' : 'Application templates'}</h3>
        </div>

        <div className="button-group">
          {mode === 'STL' && onOpenStressWizard && (
            <button
              type="button"
              className="button small"
              disabled={frozen}
              title="Generate minimal hardware-optimal STLVM streams for 10G-400G LB jamming"
              onClick={onOpenStressWizard}
            >
              <Flame size={13} aria-hidden="true" />
              <span>LB Stress Wizard</span>
            </button>
          )}
          <div className="preset-dropdown" ref={presetRef}>
            <button
              type="button"
              className="button small"
              disabled={frozen || streams.length >= 64}
              aria-expanded={presetMenuOpen}
              onClick={() => setPresetMenuOpen((v) => !v)}
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>Add preset</span>
              <ChevronDown size={13} aria-hidden="true" />
            </button>

            {presetMenuOpen && (
              <div className="preset-popover" role="menu" aria-label="Traffic stream presets">
                <div className="preset-popover-head">
                  <strong>{mode} stream presets</strong>
                  <label className="preset-replace-toggle">
                    <input
                      type="checkbox"
                      checked={replaceOnPreset}
                      onChange={(e) => setReplaceOnPreset(e.target.checked)}
                    />
                    <span>Replace existing</span>
                  </label>
                </div>
                <div className="preset-list">
                  {modePresets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      role="menuitem"
                      className="preset-item"
                      onClick={() => {
                        onApplyPreset(preset, replaceOnPreset);
                        setPresetMenuOpen(false);
                      }}
                    >
                      <div className="preset-item-top">
                        <strong>{preset.title}</strong>
                        <span className="pill pill-sm pill-muted">{preset.category}</span>
                      </div>
                      <span>{preset.summary}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            className="button small"
            disabled={frozen || streams.length >= 64}
            onClick={onAdd}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Add {mode === 'STL' ? 'stream' : 'template'}</span>
          </button>

          <button
            type="button"
            className="icon-button"
            disabled={frozen}
            aria-label="Import profile JSON"
            title="Import profile JSON"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={14} aria-hidden="true" />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            hidden
            disabled={frozen}
            onChange={(e) => {
              onLoadProfile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />

          <button
            type="button"
            className="icon-button"
            aria-label="Export profile JSON"
            title="Export profile JSON"
            onClick={onExportProfile}
          >
            <FileJson size={14} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="button small primary"
            disabled={!writeable || !owned || frozen || issues.length > 0 || enabledCount === 0}
            onClick={onCompile}
          >
            <Layers3 size={14} aria-hidden="true" />
            <span>
              {busy === 'apply'
                ? 'Compiling…'
                : `Compile ${enabledCount} ${mode === 'STL' ? 'streams' : 'templates'}`}
            </span>
          </button>
        </div>
      </div>

      {/* Rate budget bar */}
      {(budgets.length > 0 || mode === 'ASTF') && (
        <div className="budget-strip" aria-label="Configured rate budget">
          <span className="budget-title">
            {mode === 'STL' ? 'Per-port rate budget' : 'Combined ASTF CPS budget'}
          </span>
          <div className="budget-meters">
            {mode === 'STL' ? (
              budgets.map((b) => {
                const pct = b.pctOfLine;
                const pctLabel =
                  pct > 0 && pct < 0.1
                    ? '<0.1%'
                    : pct > 0 && pct < 1
                      ? `${pct.toFixed(1)}%`
                      : `${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%`;
                const barWidth = b.ratio > 0 ? Math.max(3, Math.min(100, b.ratio * 100)) : 0;
                const over = b.ratio > 1.000001;
                return (
                  <div
                    key={b.port}
                    className={`budget-chip ${over ? 'over' : ''}`}
                    title={`Port ${b.port} (${b.speedGbps} GbE): ${pct.toFixed(2)}% L1 utilization across ${b.streamCount} enabled stream(s)`}
                  >
                    <span className="mono">
                      <strong>P{b.port}</strong> {b.speedGbps}G ({b.streamCount})
                    </span>
                    <div className="budget-bar" aria-hidden="true">
                      <div style={{ width: `${barWidth}%` }} />
                    </div>
                    <span className="mono">{pctLabel}</span>
                  </div>
                );
              })
            ) : (
              <div className={`budget-chip ${totalAstfCps > 10000 ? 'over' : ''}`}>
                <span className="mono">
                  <strong>{totalAstfCps.toLocaleString()}</strong> / 10,000 CPS ·{' '}
                  <strong>{formatBitrate(totalAstfL7Bps)}</strong> L7
                </span>
                <div className="budget-bar" aria-hidden="true">
                  <div
                    style={{
                      width: `${totalAstfCps > 0 ? Math.max(3, Math.min(100, (totalAstfCps / 10000) * 100)) : 0}%`,
                    }}
                  />
                </div>
                <span className="mono">
                  {totalAstfCps > 0 && (totalAstfCps / 10000) * 100 < 1
                    ? `${((totalAstfCps / 10000) * 100).toFixed(1)}%`
                    : `${Math.round((totalAstfCps / 10000) * 100)}%`}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {globalIssues.length > 0 && (
        <div className="table-alert" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <div>
            {globalIssues.map((issue) => (
              <div key={issue.id}>{issue.message}</div>
            ))}
          </div>
        </div>
      )}

      {/* Uninterrupted Traffic Matrix table */}
      <div className="table-scroll">
        <table className="data-table traffic-table">
          <thead>
            <tr>
              <th className="col-check">On</th>
              <th>Traffic item</th>
              <th>{mode === 'STL' ? 'Tx port' : 'Scope'}</th>
              <th>Proto</th>
              <th>Source → Destination</th>
              <th>{mode === 'STL' ? 'Frame' : 'Resp'}</th>
              <th>{mode === 'STL' ? 'TX Mode / Rate' : 'CPS'}</th>
              <th>{mode === 'STL' ? 'PG ID' : 'Group'}</th>
              <th className="col-actions">Actions</th>
            </tr>
          </thead>
          <tbody>
            {streams.map((entry) => {
              const isSelected = entry.id === activeId && editorOpen;
              const rowIssues = issues.filter((i) => i.streamId === entry.id);
              const portInfo = portMap.get(entry.port);
              const portWarn =
                mode === 'STL' &&
                entry.enabled &&
                ((selectedPorts.length > 0 && !selectedPorts.includes(entry.port)) ||
                  (portInfo !== undefined && !portInfo.link));
              const estL1 = mode === 'STL' ? estimateStreamL1Mbps(entry, portInfo?.speed || 10) : 0;
              const isIcmp = entry.protocol === 'ICMP' || entry.protocol === 'ICMPv6';

              return (
                <tr
                  key={entry.id}
                  className={`traffic-row ${isSelected ? 'selected-row' : ''} ${!entry.enabled ? 'disabled-row' : ''} ${rowIssues.length > 0 ? 'has-issue' : ''}`}
                >
                  <td className="col-check">
                    <input
                      aria-label={`Enable ${entry.name}`}
                      type="checkbox"
                      checked={entry.enabled}
                      disabled={frozen}
                      onChange={() => onToggleEnable(entry.id)}
                    />
                  </td>

                  <td>
                    <button
                      type="button"
                      className="stream-name"
                      disabled={frozen}
                      aria-pressed={isSelected}
                      onClick={() => onSelectRow(entry)}
                    >
                      <span className="stream-number">
                        {entry.id.toString().padStart(2, '0')}
                      </span>
                      <span className="stream-title">{entry.name}</span>
                      {rowIssues.length > 0 && (
                        <span
                          className="issue-badge"
                          title={rowIssues.map((i) => i.message).join('\n')}
                        >
                          <AlertTriangle size={12} aria-hidden="true" />
                          {rowIssues.length}
                        </span>
                      )}
                    </button>
                  </td>

                  <td>
                    {mode === 'STL' ? (
                      <span className={`port-pill mono ${portWarn ? 'warn' : ''}`}>
                        P{entry.port}
                        {entry.outer_vlan != null && entry.vlan != null ? (
                          <small>.{entry.outer_vlan}/{entry.vlan}</small>
                        ) : entry.vlan != null ? (
                          <small>.{entry.vlan}</small>
                        ) : null}
                      </span>
                    ) : (
                      <span className="mono-dim">Selected pairs</span>
                    )}
                  </td>

                  <td>
                    {entry.ip_version === 6 && <span className="v6-tag">v6</span>}
                    <span className={`protocol-tag ${entry.protocol.toLowerCase()}`}>
                      {entry.protocol}
                    </span>
                    {mode === 'STL' && entry.protocol !== 'TCP' && (
                      <button
                        type="button"
                        className={`lat-toggle ${entry.latency ? 'on' : 'off'}`}
                        disabled={frozen}
                        aria-pressed={entry.latency}
                        title={
                          entry.flow_stats === 'off'
                            ? 'PG flow stats OFF (port counters only; click to enable PG latency)'
                            : entry.latency
                              ? 'PG latency & sequence-drop tracking ON (click to disable)'
                              : 'PG latency & sequence-drop tracking OFF (click to enable)'
                        }
                        onClick={() =>
                          onUpdateStream(entry.id, {
                            latency: !entry.latency,
                            flow_stats: !entry.latency ? 'latency' : 'basic',
                          })
                        }
                      >
                        {entry.flow_stats === 'off'
                          ? 'STATS OFF'
                          : entry.latency
                            ? 'LAT'
                            : 'LAT OFF'}
                      </button>
                    )}
                  </td>

                  <td className="mono">
                    <span>
                      {entry.src_ip} → {entry.dst_ip}
                      {isIcmp ? ` (T${entry.icmp_type}/C${entry.icmp_code})` : `:${entry.dst_port}`}
                    </span>
                    {entry.flows > 1 && <span className="flows-chip">×{entry.flows} src</span>}
                    {mode === 'STL' && entry.dst_flows > 1 && (
                      <span className="flows-chip">×{entry.dst_flows} VIP</span>
                    )}
                    {mode === 'STL' && !isIcmp && entry.src_port_count > 1 && (
                      <span className="flows-chip">×{entry.src_port_count} sport</span>
                    )}
                    {mode === 'STL' && !isIcmp && entry.dst_port_count > 1 && (
                      <span className="flows-chip">×{entry.dst_port_count} dport</span>
                    )}
                    {mode === 'STL' &&
                      (entry.flows > 1 ||
                        entry.dst_flows > 1 ||
                        entry.src_port_count > 1 ||
                        entry.dst_port_count > 1) &&
                      entry.vm_op === 'random' && <span className="encap-pill">RAND</span>}
                    {mode === 'STL' && entry.vm_cache_size > 0 && (
                      <span className="encap-pill">CACHE {entry.vm_cache_size}</span>
                    )}
                    {mode === 'STL' &&
                      (entry.vxlan_enabled ||
                        entry.dscp > 0 ||
                        entry.ecn > 0 ||
                        entry.ttl !== 64 ||
                        entry.src_mac ||
                        entry.dst_mac) && (
                        <span className="encap-badges">
                          {entry.vxlan_enabled && (
                            <span
                              className="encap-pill vxlan"
                              title={`VXLAN VNI ${entry.vxlan_vni}: ${entry.vxlan_src_ip} → ${entry.vxlan_dst_ip}:${entry.vxlan_udp_port}`}
                            >
                              VXLAN {entry.vxlan_vni}
                            </span>
                          )}
                          {(entry.dscp > 0 || entry.ecn > 0) && (
                            <span
                              className="encap-pill qos"
                              title={`DSCP ${entry.dscp} / ECN ${formatEcnLabel(entry.ecn)}`}
                            >
                              {formatDscpLabel(entry.dscp)}
                              {entry.ecn > 0 ? `/${formatEcnLabel(entry.ecn)}` : ''}
                            </span>
                          )}
                          {entry.ttl !== 64 && <span className="encap-pill">TTL {entry.ttl}</span>}
                          {(entry.src_mac || entry.dst_mac) && (
                            <span className="encap-pill">MAC</span>
                          )}
                        </span>
                      )}
                  </td>

                  <td className="mono">
                    {mode === 'STL'
                      ? `${entry.frame_size} B`
                      : `${entry.response_bytes.toLocaleString()} B`}
                  </td>

                  <td className="mono">
                    {mode === 'STL' ? (
                      <div className="rate-cell">
                        <div className="rate-cell-top">
                          {renderTxBadge(entry)}
                          <strong>
                            {entry.rate.toLocaleString()} {entry.unit}
                          </strong>
                        </div>
                        <small className="cell-sub">{formatNumber(estL1, 1, 2)} Mbps L1</small>
                      </div>
                    ) : (
                      <div className="rate-cell">
                        <strong>{entry.cps.toLocaleString()} CPS</strong>
                        <small className="cell-sub">
                          {formatBitrate(estimateAstfL7Mbps(entry) * 1e6)} L7
                        </small>
                      </div>
                    )}
                  </td>

                  <td className="mono">
                    {mode === 'STL'
                      ? entry.flow_stats === 'off'
                        ? '—'
                        : entry.pg_id
                      : `stream-${entry.id}`}
                  </td>

                  <td className="col-actions">
                    <div className="row-actions">
                      <button
                        type="button"
                        className={`button tiny ${isSelected ? 'primary' : 'ghost'}`}
                        disabled={frozen}
                        aria-label={`Inspect ${entry.name}`}
                        onClick={() => onSelectRow(entry)}
                      >
                        {isSelected ? 'Editing' : 'Edit'}
                      </button>
                      <button
                        type="button"
                        className="icon-button tiny"
                        disabled={frozen || streams.length >= 64}
                        aria-label={`Duplicate ${entry.name}`}
                        title="Duplicate item"
                        onClick={() => onDuplicate(entry.id)}
                      >
                        <Copy size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-button tiny danger"
                        disabled={frozen || streams.length < 2}
                        aria-label={`Remove ${entry.name}`}
                        title={
                          streams.length < 2 ? 'At least one item is required' : 'Remove item'
                        }
                        onClick={() => onRemove(entry.id)}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Docked Stream Inspector cleanly below the entire Traffic Matrix */}
      {editorOpen && activeStream && (
        <StreamEditor
          mode={mode}
          stream={activeStream}
          ports={ports}
          selectedPorts={selectedPorts}
          limits={limits}
          networkPolicy={networkPolicy}
          frozen={frozen}
          writeable={writeable}
          issues={issues.filter((i) => i.streamId === activeStream.id)}
          onUpdate={(patch) => onUpdateStream(activeStream.id, patch)}
          onAllowSessionCidr={onAllowSessionCidr}
          onOpenPolicy={onOpenPolicy}
          onClose={onCloseEditor}
        />
      )}

      <div className="section-foot">
        <span>
          Select any row to inspect &amp; edit below. Disabled items are excluded from compilation.
        </span>
        <span className={dirty ? 'text-warn' : 'text-good'}>
          {dirty ? 'Draft changes · compile required' : 'Configuration compiled'}
        </span>
      </div>
    </section>
  );
}
