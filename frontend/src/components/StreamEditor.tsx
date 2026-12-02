import { useRef } from 'react';
import { AlertCircle, FileJson, Layers3, ShieldCheck, Upload } from 'lucide-react';
import type { Limits, Mode, Port, RateUnit, Stream, ValidationIssue } from '../types';
import {
  calculatePayloadBytes,
  compact,
  estimateStreamL1Mbps,
  estimateStreamL2Mbps,
  formatNumber,
} from '../api';

interface StreamEditorProps {
  mode: Mode;
  stream: Stream;
  ports: Port[];
  selectedPorts: number[];
  limits: Limits;
  dirty: boolean;
  writeable: boolean;
  owned: boolean;
  frozen: boolean;
  busy: string;
  enabledCount: number;
  issues: ValidationIssue[];
  allIssuesCount: number;
  onUpdate: <K extends keyof Stream>(key: K, value: Stream[K]) => void;
  onCompile: () => void;
  onLoadProfile: (file?: File) => void;
  onExportProfile: () => void;
}

export default function StreamEditor({
  mode,
  stream,
  ports,
  selectedPorts,
  limits,
  dirty,
  writeable,
  owned,
  frozen,
  busy,
  enabledCount,
  issues,
  allIssuesCount,
  onUpdate,
  onCompile,
  onLoadProfile,
  onExportProfile,
}: StreamEditorProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const fieldError = (field: string): string | undefined =>
    issues.find((i) => i.field === field)?.message;

  // Build port options dynamically from engine ports + current stream port + selected ports
  const portOptionIds = Array.from(
    new Set([
      ...(ports.length > 0 ? ports.map((p) => p.id) : [0, 1]),
      ...selectedPorts,
      stream.port,
    ]),
  ).sort((a, b) => a - b);

  const portMap = new Map(ports.map((p) => [p.id, p]));
  const txPortSpeed = portMap.get(stream.port)?.speed || 10;
  const payloadBytes = calculatePayloadBytes(stream);
  const estL1 = estimateStreamL1Mbps(stream, txPortSpeed);
  const estL2 = estimateStreamL2Mbps(stream, txPortSpeed);

  const handleUnitChange = (nextUnit: RateUnit) => {
    onUpdate('unit', nextUnit);
    onUpdate('rate', nextUnit === 'percent' ? 1 : nextUnit === 'mbps' ? 10 : 1000);
  };

  return (
    <div className="inline-editor" aria-label={`Editor for ${stream.name}`}>
      <div className="inline-editor-head">
        <div className="inline-editor-title">
          <span className="eyebrow">
            {mode === 'STL' ? `STREAM #${stream.id} EDITOR` : `TEMPLATE #${stream.id} EDITOR`}
          </span>
          <strong>{stream.name || `Item ${stream.id}`}</strong>
          {mode === 'STL' && (
            <span className="mono-dim">
              Est. {formatNumber(estL1, 1, 2)} Mbps L1 · {formatNumber(estL2, 1, 2)} Mbps L2
            </span>
          )}
        </div>

        <div className="button-group">
          <button
            type="button"
            className="button tiny"
            disabled={frozen}
            title="Import structured JSON profile"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={13} aria-hidden="true" />
            <span>Import JSON</span>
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
            className="button tiny"
            title="Export structured JSON profile"
            onClick={onExportProfile}
          >
            <FileJson size={13} aria-hidden="true" />
            <span>Export JSON</span>
          </button>
        </div>
      </div>

      {issues.length > 0 && (
        <div className="editor-validation-banner" role="alert">
          <AlertCircle size={15} aria-hidden="true" />
          <div>
            <strong>Fix {issues.length} field {issues.length === 1 ? 'issue' : 'issues'} in this item:</strong>
            <ul>
              {issues.map((issue) => (
                <li key={issue.id}>{issue.message}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="inline-editor-grid">
        {/* Column 1: Identity & Headers */}
        <div className="editor-col">
          <div className="subheading">
            <span>01</span>
            {mode === 'STL' ? 'Identity & Packet Headers' : 'Client / Server Addressing'}
          </div>

          <div className={mode === 'STL' ? 'fields two' : 'fields one'}>
            <label className="field">
              <span>Traffic item name</span>
              <input
                value={stream.name}
                disabled={frozen}
                onChange={(e) => onUpdate('name', e.target.value)}
              />
            </label>

            {mode === 'STL' && (
              <div className="fields two compact-nested">
                <label className="field">
                  <span>Transmit port</span>
                  <select
                    className={fieldError('port') ? 'invalid' : ''}
                    value={stream.port}
                    disabled={frozen}
                    onChange={(e) => onUpdate('port', Number(e.target.value))}
                  >
                    {portOptionIds.map((pid) => {
                      const info = portMap.get(pid);
                      const isSel = selectedPorts.includes(pid);
                      const tag = info
                        ? `${info.link ? 'UP' : 'NO LINK'}${isSel ? '' : ' · unselected'}`
                        : isSel
                          ? 'selected'
                          : 'unselected';
                      return (
                        <option key={pid} value={pid}>
                          P{pid} ({tag})
                        </option>
                      );
                    })}
                  </select>
                  {fieldError('port') && <small className="field-error">{fieldError('port')}</small>}
                </label>

                <label className="field">
                  <span>PG ID</span>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    className={fieldError('pg_id') ? 'invalid' : ''}
                    value={stream.pg_id}
                    disabled={frozen}
                    onChange={(e) => onUpdate('pg_id', Number(e.target.value))}
                  />
                  {fieldError('pg_id') ? (
                    <small className="field-error">{fieldError('pg_id')}</small>
                  ) : (
                    <small>Unique Tx/Rx counter ID</small>
                  )}
                </label>
              </div>
            )}
          </div>

          <div className="fields two">
            <label className="field">
              <span>Source IPv4</span>
              <input
                className={`mono ${fieldError('src_ip') ? 'invalid' : ''}`}
                value={stream.src_ip}
                disabled={frozen}
                onChange={(e) => onUpdate('src_ip', e.target.value)}
              />
              {fieldError('src_ip') ? (
                <small className="field-error">{fieldError('src_ip')}</small>
              ) : (
                <small>10/8, 172.16/12, or 20.0.0/24</small>
              )}
            </label>

            <label className="field">
              <span>Destination IPv4</span>
              <input
                className={`mono ${fieldError('dst_ip') ? 'invalid' : ''}`}
                value={stream.dst_ip}
                disabled={frozen}
                onChange={(e) => onUpdate('dst_ip', e.target.value)}
              />
              {fieldError('dst_ip') ? (
                <small className="field-error">{fieldError('dst_ip')}</small>
              ) : (
                <small>192.168/16 blocked</small>
              )}
            </label>
          </div>

          <div className="fields three">
            <label className="field">
              <span>{mode === 'STL' ? 'Protocol' : 'Application'}</span>
              <select
                disabled={frozen || mode === 'ASTF'}
                value={stream.protocol}
                onChange={(e) => {
                  const proto = e.target.value as 'UDP' | 'TCP';
                  onUpdate('protocol', proto);
                  if (proto === 'TCP') onUpdate('latency', false);
                }}
              >
                <option value="UDP">UDP</option>
                <option value="TCP">TCP</option>
              </select>
            </label>

            <label className="field">
              <span>Source port</span>
              <input
                type="number"
                min={1}
                max={65535}
                className="mono"
                value={stream.src_port}
                disabled={frozen || mode === 'ASTF'}
                onChange={(e) => onUpdate('src_port', Number(e.target.value))}
              />
            </label>

            <label className="field">
              <span>Destination port</span>
              <input
                type="number"
                min={1}
                max={65535}
                className={`mono ${fieldError('dst_port') ? 'invalid' : ''}`}
                value={stream.dst_port}
                disabled={frozen}
                onChange={(e) => onUpdate('dst_port', Number(e.target.value))}
              />
              {fieldError('dst_port') && (
                <small className="field-error">{fieldError('dst_port')}</small>
              )}
            </label>
          </div>
        </div>

        {/* Column 2: Framing, Flows & Rate */}
        <div className="editor-col">
          <div className="subheading">
            <span>02</span>
            {mode === 'STL' ? 'Framing, Flows & Rate' : 'Connections & Payload'}
          </div>

          {mode === 'STL' ? (
            <>
              <div className="fields three">
                <label className="field">
                  <span>Frame size (B)</span>
                  <input
                    type="number"
                    min={64}
                    max={9000}
                    className={`mono ${fieldError('frame_size') ? 'invalid' : ''}`}
                    value={stream.frame_size}
                    disabled={frozen}
                    onChange={(e) => onUpdate('frame_size', Number(e.target.value))}
                  />
                  {fieldError('frame_size') ? (
                    <small className="field-error">{fieldError('frame_size')}</small>
                  ) : (
                    <small>64–9000 B incl. 4 B FCS</small>
                  )}
                </label>

                <label className="field">
                  <span>802.1Q VLAN</span>
                  <input
                    type="number"
                    min={1}
                    max={4094}
                    placeholder="Untagged"
                    className={`mono ${fieldError('vlan') ? 'invalid' : ''}`}
                    value={stream.vlan ?? ''}
                    disabled={frozen}
                    onChange={(e) => onUpdate('vlan', e.target.value ? Number(e.target.value) : null)}
                  />
                  {fieldError('vlan') ? (
                    <small className="field-error">{fieldError('vlan')}</small>
                  ) : (
                    <small>Blank = untagged</small>
                  )}
                </label>

                <label className="field">
                  <span>Source IP flows</span>
                  <input
                    type="number"
                    min={1}
                    max={4096}
                    className={`mono ${fieldError('flows') ? 'invalid' : ''}`}
                    value={stream.flows}
                    disabled={frozen}
                    onChange={(e) => onUpdate('flows', Number(e.target.value))}
                  />
                  {fieldError('flows') ? (
                    <small className="field-error">{fieldError('flows')}</small>
                  ) : (
                    <small>Sequential VM variation</small>
                  )}
                </label>
              </div>

              <div className="fields two">
                <label className="field">
                  <span>Stream rate</span>
                  <input
                    type="number"
                    min={0.01}
                    step="any"
                    className={`mono ${fieldError('rate') ? 'invalid' : ''}`}
                    value={stream.rate}
                    disabled={frozen}
                    onChange={(e) => onUpdate('rate', Number(e.target.value))}
                  />
                  {fieldError('rate') && <small className="field-error">{fieldError('rate')}</small>}
                </label>

                <label className="field">
                  <span>Rate unit</span>
                  <select
                    value={stream.unit}
                    disabled={frozen}
                    onChange={(e) => handleUnitChange(e.target.value as RateUnit)}
                  >
                    <option value="pps">Packets / sec (max {limits.pps.toLocaleString()})</option>
                    <option value="mbps">Mbps L1 (max {limits.mbps})</option>
                    <option value="percent">% line rate (max {limits.percent}%)</option>
                  </select>
                </label>
              </div>

              <label className="check-line">
                <input
                  type="checkbox"
                  checked={stream.latency}
                  disabled={frozen || stream.protocol === 'TCP'}
                  onChange={(e) => onUpdate('latency', e.target.checked)}
                />
                <span>Enable UDP latency &amp; jitter statistics</span>
                <small>
                  {stream.protocol === 'TCP'
                    ? 'UDP only'
                    : `STLFlowLatencyStats · PG ${stream.pg_id}`}
                </small>
              </label>

              <div className="packet-stack" aria-label="Ethernet frame header breakdown">
                <span className="pkt-seg l2">
                  Eth <small>14B</small>
                </span>
                {stream.vlan != null && (
                  <span className="pkt-seg vlan">
                    802.1Q · {stream.vlan} <small>4B</small>
                  </span>
                )}
                <span className="pkt-seg l3">
                  IPv4 <small>20B</small>
                </span>
                <span className="pkt-seg l4">
                  {stream.protocol} <small>{stream.protocol === 'UDP' ? '8B' : '20B'}</small>
                </span>
                <span className="pkt-seg payload">
                  Payload <small>{payloadBytes}B</small>
                </span>
                <span className="pkt-seg fcs">
                  FCS <small>4B</small>
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="fields three">
                <label className="field">
                  <span>Connections / sec</span>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    className={`mono ${fieldError('cps') ? 'invalid' : ''}`}
                    value={stream.cps}
                    disabled={frozen}
                    onChange={(e) => onUpdate('cps', Number(e.target.value))}
                  />
                  {fieldError('cps') && <small className="field-error">{fieldError('cps')}</small>}
                </label>

                <label className="field">
                  <span>Client IP flows</span>
                  <input
                    type="number"
                    min={1}
                    max={4096}
                    className={`mono ${fieldError('flows') ? 'invalid' : ''}`}
                    value={stream.flows}
                    disabled={frozen}
                    onChange={(e) => onUpdate('flows', Number(e.target.value))}
                  />
                  {fieldError('flows') && (
                    <small className="field-error">{fieldError('flows')}</small>
                  )}
                </label>

                <label className="field">
                  <span>Response size (B)</span>
                  <input
                    type="number"
                    min={64}
                    max={65536}
                    className={`mono ${fieldError('response_bytes') ? 'invalid' : ''}`}
                    value={stream.response_bytes}
                    disabled={frozen}
                    onChange={(e) => onUpdate('response_bytes', Number(e.target.value))}
                  />
                  {fieldError('response_bytes') && (
                    <small className="field-error">{fieldError('response_bytes')}</small>
                  )}
                </label>
              </div>

              <div className="flow-diagram">
                <div className="flow-end">
                  <strong>CLIENT POOL</strong>
                  <span className="mono">
                    {stream.src_ip} (+{stream.flows} IPs)
                  </span>
                </div>
                <div className="flow-arrow">
                  <span>HTTP GET →</span>
                  <span>← {compact(stream.response_bytes, ' B')}</span>
                </div>
                <div className="flow-end">
                  <strong>SERVER</strong>
                  <span className="mono">
                    {stream.dst_ip}:{stream.dst_port}
                  </span>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="inline-editor-foot">
        <div className="editor-safety-note">
          <ShieldCheck size={14} aria-hidden="true" />
          <span>
            {mode === 'STL'
              ? `Per-port cap: ${limits.pps.toLocaleString()} pps / ${limits.mbps} Mbps / ${limits.percent}% combined.`
              : 'Combined ASTF cap: 10,000 CPS · 64 KiB max response · unique destination port per template.'}
          </span>
        </div>

        <div className="button-group">
          <span className={`draft-pill ${dirty ? 'draft' : 'saved'}`}>
            {dirty ? 'Draft · compile needed' : 'Compiled'}
          </span>
          <button
            type="button"
            className="button small primary"
            disabled={!writeable || !owned || frozen || allIssuesCount > 0 || enabledCount === 0}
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
    </div>
  );
}
