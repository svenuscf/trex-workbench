import { useEffect, useState } from 'react';
import { AlertCircle, ChevronUp, Layers3, SlidersHorizontal, Zap } from 'lucide-react';
import type {
  IpVersion,
  L4Protocol,
  Limits,
  Mode,
  Port,
  RateUnit,
  Stream,
  TxMode,
  ValidationIssue,
} from '../types';
import {
  calculatePayloadBytes,
  compact,
  estimateBurstDurationSec,
  estimateStreamL1Mbps,
  estimateStreamL2Mbps,
  formatNumber,
  minFrameBytes,
} from '../api';

interface StreamEditorProps {
  mode: Mode;
  stream: Stream;
  ports: Port[];
  selectedPorts: number[];
  limits: Limits;
  frozen: boolean;
  issues: ValidationIssue[];
  onUpdate: (patch: Partial<Stream>) => void;
  onClose: () => void;
}

type InspectorTab = 'headers' | 'rate';

const FRAME_PRESETS = [64, 128, 576, 1500, 9000];

export default function StreamEditor({
  mode,
  stream,
  ports,
  selectedPorts,
  limits,
  frozen,
  issues,
  onUpdate,
  onClose,
}: StreamEditorProps) {
  const [tab, setTab] = useState<InspectorTab>('headers');

  // Reset to headers tab if ASTF doesn't have burst settings
  useEffect(() => {
    if (mode === 'ASTF' && tab !== 'headers' && tab !== 'rate') {
      setTab('headers');
    }
  }, [mode, tab]);

  const headerIssues = issues.filter((i) => i.tab !== 'rate');
  const rateIssues = issues.filter((i) => i.tab === 'rate');
  const fieldError = (field: string): string | undefined =>
    issues.find((i) => i.field === field)?.message;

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
  const minBytes = minFrameBytes(stream);
  const estL1 = estimateStreamL1Mbps(stream, txPortSpeed);
  const estL2 = estimateStreamL2Mbps(stream, txPortSpeed);
  const burstSec = estimateBurstDurationSec(stream, txPortSpeed);

  const isIcmp = stream.protocol === 'ICMP' || stream.protocol === 'ICMPv6';

  const handleIpVersionChange = (nextVer: IpVersion) => {
    if (nextVer === stream.ip_version) return;
    const nextProto: L4Protocol =
      nextVer === 6
        ? stream.protocol === 'ICMP'
          ? 'ICMPv6'
          : stream.protocol
        : stream.protocol === 'ICMPv6'
          ? 'ICMP'
          : stream.protocol;
    const isPortOne = stream.port % 2 === 1;
    const nextSrc =
      nextVer === 6
        ? isPortOne
          ? 'fd00:20::2'
          : 'fd00:10::2'
        : isPortOne
          ? '20.0.0.2'
          : '10.0.0.2';
    const nextDst =
      nextVer === 6
        ? isPortOne
          ? 'fd00:10::2'
          : 'fd00:20::2'
        : isPortOne
          ? '10.0.0.2'
          : '20.0.0.2';
    const nextMin = minFrameBytes({ ip_version: nextVer, vlan: stream.vlan, protocol: nextProto });
    onUpdate({
      ip_version: nextVer,
      protocol: nextProto,
      src_ip: nextSrc,
      dst_ip: nextDst,
      icmp_type: nextVer === 6 ? 128 : 8,
      icmp_code: 0,
      flows: nextProto === 'ICMPv6' ? 1 : stream.flows,
      frame_size: Math.max(stream.frame_size, nextMin),
    });
  };

  const handleProtocolChange = (nextProto: L4Protocol) => {
    const patch: Partial<Stream> = { protocol: nextProto };
    if (nextProto === 'TCP') patch.latency = false;
    if (nextProto === 'ICMP') {
      patch.icmp_type = 8;
      patch.icmp_code = 0;
    } else if (nextProto === 'ICMPv6') {
      patch.icmp_type = 128;
      patch.icmp_code = 0;
      patch.flows = 1;
    }
    const nextMin = minFrameBytes({
      ip_version: stream.ip_version,
      vlan: stream.vlan,
      protocol: nextProto,
    });
    if (stream.frame_size < nextMin) patch.frame_size = nextMin;
    onUpdate(patch);
  };

  const handleUnitChange = (nextUnit: RateUnit) => {
    onUpdate({
      unit: nextUnit,
      rate: nextUnit === 'percent' ? Math.min(10, limits.percent) : nextUnit === 'mbps' ? Math.min(100, limits.mbps) : 1000,
    });
  };

  const handleTxModeChange = (nextMode: TxMode) => {
    onUpdate({ tx_mode: nextMode });
  };

  return (
    <div className="docked-inspector" aria-label={`Inspector for ${stream.name}`}>
      <div className="inspector-head">
        <div className="inspector-title">
          <span className="stream-number">{stream.id.toString().padStart(2, '0')}</span>
          <div className="inspector-heading">
            <strong>{stream.name || `Item ${stream.id}`}</strong>
            <span className="mono-dim">
              {mode === 'STL' ? (
                <>
                  P{stream.port} · IPv{stream.ip_version} {stream.protocol} · Est.{' '}
                  {formatNumber(estL1, 1, 2)} Mbps L1 / {formatNumber(estL2, 1, 2)} Mbps L2
                  {burstSec !== null && (
                    <>
                      {' '}
                      ·{' '}
                      {stream.tx_mode === 'single_burst'
                        ? `${stream.total_pkts.toLocaleString()} pkts (~${formatNumber(burstSec, 1, 2)} s)`
                        : `${stream.burst_count}×${stream.burst_pkts.toLocaleString()} pkts (~${formatNumber(burstSec, 1, 2)} s)`}
                    </>
                  )}
                </>
              ) : (
                <>
                  TCP template · {stream.cps.toLocaleString()} CPS ·{' '}
                  {stream.response_bytes.toLocaleString()} B response
                </>
              )}
            </span>
          </div>
        </div>

        <div className="inspector-head-right">
          <div className="segmented" role="tablist" aria-label="Inspector sections">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'headers'}
              className={tab === 'headers' ? 'active' : ''}
              onClick={() => setTab('headers')}
            >
              <Layers3 size={12} aria-hidden="true" />
              <span>Headers &amp; L2–L4</span>
              {headerIssues.length > 0 && (
                <span className="tab-error-dot" aria-label={`${headerIssues.length} header issues`}>
                  {headerIssues.length}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'rate'}
              className={tab === 'rate' ? 'active' : ''}
              onClick={() => setTab('rate')}
            >
              {mode === 'STL' ? (
                <Zap size={12} aria-hidden="true" />
              ) : (
                <SlidersHorizontal size={12} aria-hidden="true" />
              )}
              <span>{mode === 'STL' ? 'Framing, Rate & Burst' : 'Workload & Payload'}</span>
              {rateIssues.length > 0 && (
                <span className="tab-error-dot" aria-label={`${rateIssues.length} rate issues`}>
                  {rateIssues.length}
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            className="button tiny ghost"
            onClick={onClose}
            title="Collapse inspector"
          >
            <ChevronUp size={13} aria-hidden="true" />
            <span>Hide</span>
          </button>
        </div>
      </div>

      {issues.length > 0 && (
        <div className="editor-validation-banner" role="alert">
          <AlertCircle size={15} aria-hidden="true" />
          <div>
            <strong>
              {issues.length} validation {issues.length === 1 ? 'issue' : 'issues'} in this item:
            </strong>
            <ul>
              {issues.map((issue) => (
                <li key={issue.id}>{issue.message}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="inspector-body">
        {tab === 'headers' ? (
          <div className="inspector-form">
            <div className={mode === 'STL' ? 'fields three' : 'fields two'}>
              <label className="field">
                <span>Traffic item name</span>
                <input
                  value={stream.name}
                  disabled={frozen}
                  onChange={(e) => onUpdate({ name: e.target.value })}
                />
              </label>

              {mode === 'STL' ? (
                <>
                  <label className="field">
                    <span>Transmit port</span>
                    <select
                      className={fieldError('port') ? 'invalid' : ''}
                      value={stream.port}
                      disabled={frozen}
                      onChange={(e) => onUpdate({ port: Number(e.target.value) })}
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
                    {fieldError('port') && (
                      <small className="field-error">{fieldError('port')}</small>
                    )}
                  </label>

                  <label className="field">
                    <span>PG ID</span>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      className={`mono ${fieldError('pg_id') ? 'invalid' : ''}`}
                      value={stream.pg_id}
                      disabled={frozen}
                      onChange={(e) => onUpdate({ pg_id: Number(e.target.value) })}
                    />
                    {fieldError('pg_id') ? (
                      <small className="field-error">{fieldError('pg_id')}</small>
                    ) : (
                      <small>Unique counter ID across Tx/Rx</small>
                    )}
                  </label>
                </>
              ) : (
                <label className="field">
                  <span>Destination TCP port</span>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    className={`mono ${fieldError('dst_port') ? 'invalid' : ''}`}
                    value={stream.dst_port}
                    disabled={frozen}
                    onChange={(e) => onUpdate({ dst_port: Number(e.target.value) })}
                  />
                  {fieldError('dst_port') ? (
                    <small className="field-error">{fieldError('dst_port')}</small>
                  ) : (
                    <small>Unique per ASTF template</small>
                  )}
                </label>
              )}
            </div>

            {mode === 'STL' && (
              <div className="fields three">
                <div className="field">
                  <span>IP version</span>
                  <div className="segmented full-seg" role="group" aria-label="IP version">
                    <button
                      type="button"
                      className={stream.ip_version === 4 ? 'active' : ''}
                      aria-pressed={stream.ip_version === 4}
                      disabled={frozen}
                      onClick={() => handleIpVersionChange(4)}
                    >
                      IPv4
                    </button>
                    <button
                      type="button"
                      className={stream.ip_version === 6 ? 'active' : ''}
                      aria-pressed={stream.ip_version === 6}
                      disabled={frozen}
                      onClick={() => handleIpVersionChange(6)}
                    >
                      IPv6
                    </button>
                  </div>
                </div>

                <label className="field">
                  <span>Protocol</span>
                  <select
                    className={fieldError('protocol') ? 'invalid' : ''}
                    disabled={frozen}
                    value={stream.protocol}
                    onChange={(e) => handleProtocolChange(e.target.value as L4Protocol)}
                  >
                    <option value="UDP">UDP</option>
                    <option value="TCP">TCP</option>
                    {stream.ip_version === 4 ? (
                      <option value="ICMP">ICMP (IPv4)</option>
                    ) : (
                      <option value="ICMPv6">ICMPv6</option>
                    )}
                  </select>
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
                    onChange={(e) =>
                      onUpdate({ vlan: e.target.value ? Number(e.target.value) : null })
                    }
                  />
                  {fieldError('vlan') ? (
                    <small className="field-error">{fieldError('vlan')}</small>
                  ) : (
                    <small>Blank = untagged · auto ARP-resolved</small>
                  )}
                </label>
              </div>
            )}

            <div className="fields two">
              <label className="field">
                <span>Source IPv{stream.ip_version}</span>
                <input
                  className={`mono ${fieldError('src_ip') ? 'invalid' : ''}`}
                  value={stream.src_ip}
                  disabled={frozen}
                  onChange={(e) => onUpdate({ src_ip: e.target.value })}
                />
                {fieldError('src_ip') ? (
                  <small className="field-error">{fieldError('src_ip')}</small>
                ) : (
                  <small>
                    {stream.ip_version === 4
                      ? '10/8, 172.16/12, or 20.0.0/24 (192.168/16 blocked)'
                      : 'ULA fd00::/8 or lab 2001:db8::/32'}
                  </small>
                )}
              </label>

              <label className="field">
                <span>Destination IPv{stream.ip_version}</span>
                <input
                  className={`mono ${fieldError('dst_ip') ? 'invalid' : ''}`}
                  value={stream.dst_ip}
                  disabled={frozen}
                  onChange={(e) => onUpdate({ dst_ip: e.target.value })}
                />
                {fieldError('dst_ip') ? (
                  <small className="field-error">{fieldError('dst_ip')}</small>
                ) : (
                  <small>
                    {stream.ip_version === 4
                      ? stream.protocol === 'UDP'
                        ? 'Lab subnet or 239/8 multicast'
                        : '10/8, 172.16/12, or 20.0.0/24'
                      : stream.protocol === 'UDP'
                        ? 'fd00::/8, 2001:db8::/32, or ff05::/16'
                        : 'fd00::/8 or 2001:db8::/32'}
                  </small>
                )}
              </label>
            </div>

            {mode === 'STL' && (
              <div className="fields three">
                {isIcmp ? (
                  <>
                    <label className="field">
                      <span>ICMP type</span>
                      <input
                        type="number"
                        min={0}
                        max={255}
                        className={`mono ${fieldError('icmp_type') ? 'invalid' : ''}`}
                        value={stream.icmp_type}
                        disabled={frozen}
                        onChange={(e) => onUpdate({ icmp_type: Number(e.target.value) })}
                      />
                      <small>{stream.ip_version === 4 ? '8 = Echo Request' : '128 = Echo Request'}</small>
                    </label>
                    <label className="field">
                      <span>ICMP code</span>
                      <input
                        type="number"
                        min={0}
                        max={255}
                        className={`mono ${fieldError('icmp_code') ? 'invalid' : ''}`}
                        value={stream.icmp_code}
                        disabled={frozen}
                        onChange={(e) => onUpdate({ icmp_code: Number(e.target.value) })}
                      />
                      <small>0 = default</small>
                    </label>
                  </>
                ) : (
                  <>
                    <label className="field">
                      <span>Source port</span>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        className="mono"
                        value={stream.src_port}
                        disabled={frozen}
                        onChange={(e) => onUpdate({ src_port: Number(e.target.value) })}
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
                        onChange={(e) => onUpdate({ dst_port: Number(e.target.value) })}
                      />
                      {fieldError('dst_port') && (
                        <small className="field-error">{fieldError('dst_port')}</small>
                      )}
                    </label>
                  </>
                )}

                <label className="field">
                  <span>Source IP flows</span>
                  <input
                    type="number"
                    min={1}
                    max={stream.protocol === 'ICMPv6' ? 1 : 4096}
                    className={`mono ${fieldError('flows') ? 'invalid' : ''}`}
                    value={stream.flows}
                    disabled={frozen || stream.protocol === 'ICMPv6'}
                    onChange={(e) => onUpdate({ flows: Number(e.target.value) })}
                  />
                  {fieldError('flows') ? (
                    <small className="field-error">{fieldError('flows')}</small>
                  ) : (
                    <small>
                      {stream.protocol === 'ICMPv6'
                        ? 'Single flow for ICMPv6'
                        : 'Sequential VM source IP variation'}
                    </small>
                  )}
                </label>
              </div>
            )}
          </div>
        ) : mode === 'STL' ? (
          <div className="inspector-form">
            <div className="fields three">
              <div className="field">
                <span>Transmission mode</span>
                <div className="segmented full-seg" role="group" aria-label="Stream TX mode">
                  <button
                    type="button"
                    className={stream.tx_mode === 'continuous' ? 'active' : ''}
                    aria-pressed={stream.tx_mode === 'continuous'}
                    disabled={frozen}
                    onClick={() => handleTxModeChange('continuous')}
                  >
                    Continuous
                  </button>
                  <button
                    type="button"
                    className={stream.tx_mode === 'single_burst' ? 'active' : ''}
                    aria-pressed={stream.tx_mode === 'single_burst'}
                    disabled={frozen}
                    onClick={() => handleTxModeChange('single_burst')}
                  >
                    Single Burst
                  </button>
                  <button
                    type="button"
                    className={stream.tx_mode === 'multi_burst' ? 'active' : ''}
                    aria-pressed={stream.tx_mode === 'multi_burst'}
                    disabled={frozen}
                    onClick={() => handleTxModeChange('multi_burst')}
                  >
                    Multi-Burst
                  </button>
                </div>
              </div>

              <div className="field">
                <span>Stream rate</span>
                <div className="frame-size-row">
                  <input
                    aria-label="Stream rate"
                    type="number"
                    min={0.01}
                    max={limits[stream.unit]}
                    step="any"
                    className={`mono ${fieldError('rate') ? 'invalid' : ''}`}
                    value={stream.rate}
                    disabled={frozen}
                    onChange={(e) => onUpdate({ rate: Number(e.target.value) })}
                  />
                  {stream.unit === 'percent' && (
                    <div className="preset-group" role="group" aria-label="Line rate presets">
                      {[1, 10, 25, 50, 100]
                        .filter((v) => v <= limits.percent)
                        .map((v) => (
                          <button
                            key={v}
                            type="button"
                            className={`preset-btn mono ${stream.rate === v ? 'active' : ''}`}
                            disabled={frozen}
                            onClick={() => onUpdate({ rate: v })}
                          >
                            {v}%
                          </button>
                        ))}
                    </div>
                  )}
                  {stream.unit === 'mbps' && (
                    <div className="preset-group" role="group" aria-label="Mbps rate presets">
                      {[100, 1000, 5000, 10000]
                        .filter((v) => v <= limits.mbps)
                        .map((v) => (
                          <button
                            key={v}
                            type="button"
                            className={`preset-btn mono ${stream.rate === v ? 'active' : ''}`}
                            disabled={frozen}
                            onClick={() => onUpdate({ rate: v })}
                          >
                            {v >= 1000 ? `${v / 1000}G` : `${v}M`}
                          </button>
                        ))}
                    </div>
                  )}
                </div>
                {fieldError('rate') && <small className="field-error">{fieldError('rate')}</small>}
              </div>

              <label className="field">
                <span>Rate unit</span>
                <select
                  value={stream.unit}
                  disabled={frozen}
                  onChange={(e) => handleUnitChange(e.target.value as RateUnit)}
                >
                  <option value="pps">Packets / sec (max {limits.pps.toLocaleString()})</option>
                  <option value="mbps">Mbps L1 (max {limits.mbps.toLocaleString()})</option>
                  <option value="percent">% line rate (max {limits.percent}%)</option>
                </select>
              </label>
            </div>

            {stream.tx_mode === 'single_burst' && (
              <div className="fields three burst-box">
                <label className="field">
                  <span>Total burst packets</span>
                  <input
                    type="number"
                    min={1}
                    max={10_000_000}
                    className={`mono ${fieldError('total_pkts') ? 'invalid' : ''}`}
                    value={stream.total_pkts}
                    disabled={frozen}
                    onChange={(e) => onUpdate({ total_pkts: Number(e.target.value) })}
                  />
                  {fieldError('total_pkts') ? (
                    <small className="field-error">{fieldError('total_pkts')}</small>
                  ) : (
                    <small>STLTXSingleBurst · exact packet count</small>
                  )}
                </label>

                <label className="field">
                  <span>Start delay ISG (µs)</span>
                  <input
                    type="number"
                    min={0}
                    max={60_000_000}
                    className="mono"
                    value={stream.isg_us}
                    disabled={frozen}
                    onChange={(e) => onUpdate({ isg_us: Number(e.target.value) })}
                  />
                  <small>Initial gap before burst starts</small>
                </label>

                <div className="burst-summary-card">
                  <span>Estimated burst window</span>
                  <strong className="mono">
                    {burstSec !== null ? `${formatNumber(burstSec, 1, 3)} s` : '—'}
                  </strong>
                  <small>{stream.total_pkts.toLocaleString()} pkts total</small>
                </div>
              </div>
            )}

            {stream.tx_mode === 'multi_burst' && (
              <div className="fields four burst-box">
                <label className="field">
                  <span>Packets / burst</span>
                  <input
                    type="number"
                    min={1}
                    max={1_000_000}
                    className={`mono ${fieldError('burst_pkts') ? 'invalid' : ''}`}
                    value={stream.burst_pkts}
                    disabled={frozen}
                    onChange={(e) => onUpdate({ burst_pkts: Number(e.target.value) })}
                  />
                  {fieldError('burst_pkts') && (
                    <small className="field-error">{fieldError('burst_pkts')}</small>
                  )}
                </label>

                <label className="field">
                  <span>Burst count</span>
                  <input
                    type="number"
                    min={1}
                    max={100_000}
                    className={`mono ${fieldError('burst_count') ? 'invalid' : ''}`}
                    value={stream.burst_count}
                    disabled={frozen}
                    onChange={(e) => onUpdate({ burst_count: Number(e.target.value) })}
                  />
                  {fieldError('burst_count') && (
                    <small className="field-error">{fieldError('burst_count')}</small>
                  )}
                </label>

                <label className="field">
                  <span>Inter-burst gap (µs)</span>
                  <input
                    type="number"
                    min={0}
                    max={60_000_000}
                    className={`mono ${fieldError('ibg_us') ? 'invalid' : ''}`}
                    value={stream.ibg_us}
                    disabled={frozen}
                    onChange={(e) => onUpdate({ ibg_us: Number(e.target.value) })}
                  />
                  <small>{formatNumber(stream.ibg_us / 1000, 1, 1)} ms between bursts</small>
                </label>

                <label className="field">
                  <span>Start delay ISG (µs)</span>
                  <input
                    type="number"
                    min={0}
                    max={60_000_000}
                    className="mono"
                    value={stream.isg_us}
                    disabled={frozen}
                    onChange={(e) => onUpdate({ isg_us: Number(e.target.value) })}
                  />
                  <small>
                    Total: {(stream.burst_pkts * stream.burst_count).toLocaleString()} pkts
                    {burstSec !== null ? ` (~${formatNumber(burstSec, 1, 2)} s)` : ''}
                  </small>
                </label>
              </div>
            )}

            <div className="fields two">
              <div className="field">
                <span>Frame size (B, incl. 4 B FCS)</span>
                <div className="frame-size-row">
                  <input
                    type="number"
                    min={minBytes}
                    max={9000}
                    className={`mono ${fieldError('frame_size') ? 'invalid' : ''}`}
                    value={stream.frame_size}
                    disabled={frozen}
                    onChange={(e) => onUpdate({ frame_size: Number(e.target.value) })}
                  />
                  <div className="preset-group" role="group" aria-label="Frame size presets">
                    {FRAME_PRESETS.map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        className={`preset-btn mono ${stream.frame_size === sz ? 'active' : ''}`}
                        disabled={frozen || sz < minBytes}
                        onClick={() => onUpdate({ frame_size: sz })}
                      >
                        {sz}
                      </button>
                    ))}
                  </div>
                </div>
                {fieldError('frame_size') && (
                  <small className="field-error">{fieldError('frame_size')}</small>
                )}
              </div>

              <div className="field">
                <span>Latency &amp; jitter statistics</span>
                <label className="check-line">
                  <input
                    type="checkbox"
                    checked={stream.latency}
                    disabled={frozen || stream.protocol === 'TCP'}
                    onChange={(e) => onUpdate({ latency: e.target.checked })}
                  />
                  <span>Enable PG latency measurement</span>
                  <small>
                    {stream.protocol === 'TCP'
                      ? 'UDP / ICMP only'
                      : `PG ${stream.pg_id}`}
                  </small>
                </label>
              </div>
            </div>
          </div>
        ) : (
          <div className="inspector-form">
            <div className="fields three">
              <label className="field">
                <span>Connections / second (CPS)</span>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  className={`mono ${fieldError('cps') ? 'invalid' : ''}`}
                  value={stream.cps}
                  disabled={frozen}
                  onChange={(e) => onUpdate({ cps: Number(e.target.value) })}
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
                  onChange={(e) => onUpdate({ flows: Number(e.target.value) })}
                />
                {fieldError('flows') && (
                  <small className="field-error">{fieldError('flows')}</small>
                )}
              </label>

              <label className="field">
                <span>Response payload (B)</span>
                <input
                  type="number"
                  min={64}
                  max={65536}
                  className={`mono ${fieldError('response_bytes') ? 'invalid' : ''}`}
                  value={stream.response_bytes}
                  disabled={frozen}
                  onChange={(e) => onUpdate({ response_bytes: Number(e.target.value) })}
                />
                {fieldError('response_bytes') && (
                  <small className="field-error">{fieldError('response_bytes')}</small>
                )}
              </label>
            </div>
          </div>
        )}

        {/* Always-visible compact wire preview */}
        {mode === 'STL' ? (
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
              IPv{stream.ip_version} <small>{stream.ip_version === 6 ? '40B' : '20B'}</small>
            </span>
            <span className="pkt-seg l4">
              {stream.protocol}{' '}
              <small>{stream.protocol === 'TCP' ? '20B' : '8B'}</small>
            </span>
            <span className="pkt-seg payload">
              Payload <small>{payloadBytes}B</small>
            </span>
            <span className="pkt-seg fcs">
              FCS <small>4B</small>
            </span>
          </div>
        ) : (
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
        )}
      </div>
    </div>
  );
}
