import { Fragment } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Copy,
  Plus,
  Trash2,
} from 'lucide-react';
import type { Limits, Mode, Port, Stream, ValidationIssue } from '../types';
import { estimateStreamL1Mbps, formatNumber } from '../api';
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
  dirty: boolean;
  writeable: boolean;
  owned: boolean;
  frozen: boolean;
  busy: string;
  issues: ValidationIssue[];
  onSelectRow: (stream: Stream) => void;
  onToggleEnable: (id: number) => void;
  onAdd: () => void;
  onDuplicate: (id?: number) => void;
  onRemove: (id: number) => void;
  onUpdateStream: <K extends keyof Stream>(id: number, key: K, value: Stream[K]) => void;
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
  dirty,
  writeable,
  owned,
  frozen,
  busy,
  issues,
  onSelectRow,
  onToggleEnable,
  onAdd,
  onDuplicate,
  onRemove,
  onUpdateStream,
  onCompile,
  onLoadProfile,
  onExportProfile,
}: TrafficTableProps) {
  const enabledCount = streams.filter((s) => s.enabled).length;
  const portMap = new Map(ports.map((p) => [p.id, p]));
  const budgets = mode === 'STL' ? computePortBudgets(streams, limits) : [];
  const totalAstfCps =
    mode === 'ASTF'
      ? streams.filter((s) => s.enabled).reduce((acc, s) => acc + (Number.isFinite(s.cps) ? s.cps : 0), 0)
      : 0;
  const globalIssues = issues.filter((i) => i.streamId === undefined);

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
          <button
            type="button"
            className="button small primary"
            disabled={frozen || streams.length >= 64}
            onClick={onAdd}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Add {mode === 'STL' ? 'stream' : 'template'}</span>
          </button>
          <button
            type="button"
            className="button small"
            disabled={frozen || streams.length === 0 || streams.length >= 64}
            onClick={() => onDuplicate(activeId)}
          >
            <Copy size={14} aria-hidden="true" />
            <span>Duplicate selected</span>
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
                const rawPct = b.ratio * 100;
                const pctLabel =
                  rawPct > 0 && rawPct < 1 ? `${rawPct.toFixed(1)}%` : `${Math.round(rawPct)}%`;
                const barWidth = b.ratio > 0 ? Math.max(3, Math.min(100, rawPct)) : 0;
                const over = b.ratio > 1.00000001;
                return (
                  <div key={b.port} className={`budget-chip ${over ? 'over' : ''}`}>
                    <span className="mono">
                      <strong>P{b.port}</strong> ({b.streamCount})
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
                  <strong>{totalAstfCps.toLocaleString()}</strong> / 10,000 CPS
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
              <th>{mode === 'STL' ? 'Rate / Est. L1' : 'CPS'}</th>
              <th>{mode === 'STL' ? 'PG ID' : 'Group'}</th>
              <th className="col-actions">Actions</th>
            </tr>
          </thead>
          <tbody>
            {streams.map((entry) => {
              const isExpanded = entry.id === activeId && editorOpen;
              const isSelected = entry.id === activeId;
              const rowIssues = issues.filter((i) => i.streamId === entry.id);
              const portInfo = portMap.get(entry.port);
              const portWarn =
                mode === 'STL' &&
                entry.enabled &&
                ((selectedPorts.length > 0 && !selectedPorts.includes(entry.port)) ||
                  (portInfo !== undefined && !portInfo.link));
              const estL1 = mode === 'STL' ? estimateStreamL1Mbps(entry, portInfo?.speed || 10) : 0;

              return (
                <Fragment key={entry.id}>
                  <tr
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
                        aria-expanded={isExpanded}
                        onClick={() => onSelectRow(entry)}
                      >
                        <span className="expand-chevron" aria-hidden="true">
                          {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </span>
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
                          {entry.vlan != null && <small>.{entry.vlan}</small>}
                        </span>
                      ) : (
                        <span className="mono-dim">Selected pairs</span>
                      )}
                    </td>

                    <td>
                      <span className={`protocol-tag ${entry.protocol.toLowerCase()}`}>
                        {entry.protocol}
                      </span>
                      {mode === 'STL' && entry.latency && (
                        <span className="lat-dot" title="UDP latency tracking enabled">
                          LAT
                        </span>
                      )}
                    </td>

                    <td className="mono">
                      <span>
                        {entry.src_ip} → {entry.dst_ip}:{entry.dst_port}
                      </span>
                      {entry.flows > 1 && (
                        <span className="flows-chip">×{entry.flows} src</span>
                      )}
                    </td>

                    <td className="mono">
                      {mode === 'STL' ? `${entry.frame_size} B` : `${entry.response_bytes.toLocaleString()} B`}
                    </td>

                    <td className="mono">
                      {mode === 'STL' ? (
                        <div>
                          <strong>
                            {entry.rate.toLocaleString()} {entry.unit}
                          </strong>
                          <small className="cell-sub">{formatNumber(estL1, 1, 2)} Mbps</small>
                        </div>
                      ) : (
                        <strong>{entry.cps.toLocaleString()} CPS</strong>
                      )}
                    </td>

                    <td className="mono">
                      {mode === 'STL' ? entry.pg_id : `stream-${entry.id}`}
                    </td>

                    <td className="col-actions">
                      <div className="row-actions">
                        <button
                          type="button"
                          className="button tiny ghost"
                          disabled={frozen}
                          aria-label={`Edit ${entry.name}`}
                          onClick={() => onSelectRow(entry)}
                        >
                          {isExpanded ? 'Done' : 'Edit'}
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
                          title={streams.length < 2 ? 'At least one item is required' : 'Remove item'}
                          onClick={() => onRemove(entry.id)}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>

                  {isExpanded && (
                    <tr className="inline-editor-row">
                      <td colSpan={9}>
                        <StreamEditor
                          mode={mode}
                          stream={entry}
                          ports={ports}
                          selectedPorts={selectedPorts}
                          limits={limits}
                          dirty={dirty}
                          writeable={writeable}
                          owned={owned}
                          frozen={frozen}
                          busy={busy}
                          enabledCount={enabledCount}
                          issues={rowIssues}
                          allIssuesCount={issues.length}
                          onUpdate={(key, value) => onUpdateStream(entry.id, key, value)}
                          onCompile={onCompile}
                          onLoadProfile={onLoadProfile}
                          onExportProfile={onExportProfile}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="section-foot">
        <span>
          Click any traffic item to edit directly beneath its row. Disabled rows are excluded from
          compilation.
        </span>
        <span className={dirty ? 'text-warn' : 'text-good'}>
          {dirty ? 'Draft changes · compile required' : 'Configuration compiled'}
        </span>
      </div>
    </section>
  );
}
