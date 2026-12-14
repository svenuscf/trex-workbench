import { useEffect, useState } from 'react';
import { AlertCircle, ChevronUp, Layers3, Shield, SlidersHorizontal, Zap } from 'lucide-react';
import type {
  FlowStatsMode,
  IpVersion,
  L4Protocol,
  Limits,
  Mode,
  NetworkPolicy,
  Port,
  RateUnit,
  Stream,
  TxMode,
  ValidationIssue,
  VmOp,
} from '../types';
import {
  calculatePayloadBytes,
  compact,
  computeFlowSpace,
  estimateAstfL1Mbps,
  estimateAstfL7Mbps,
  estimateBurstDurationSec,
  estimateStreamL1Mbps,
  estimateStreamL2Mbps,
  formatBitrate,
  formatDscpLabel,
  formatEcnLabel,
  formatNumber,
  minFrameBytes,
} from '../api';

interface StreamEditorProps {
  mode: Mode;
  stream: Stream;
  ports: Port[];
  selectedPorts: number[];
  limits: Limits;
  networkPolicy?: NetworkPolicy;
  frozen: boolean;
  writeable?: boolean;
  issues: ValidationIssue[];
  onUpdate: (patch: Partial<Stream>) => void;
  onAllowSessionCidr?: (cidr: string) => void;
  onOpenPolicy?: () => void;
  onClose: () => void;
}

type InspectorTab = 'headers' | 'qos' | 'rate';

const FRAME_PRESETS = [64, 128, 576, 1500, 9000];
const DSCP_PRESETS = [
  { label: 'CS0', value: 0 },
  { label: 'AF21', value: 18 },
  { label: 'AF31', value: 26 },
  { label: 'AF41', value: 34 },
  { label: 'EF', value: 46 },
  { label: 'CS6', value: 48 },
];

export default function StreamEditor({
  mode,
  stream,
  ports,
  selectedPorts,
  limits,
  networkPolicy,
  frozen,
  writeable = true,
  issues,
  onUpdate,
  onAllowSessionCidr,
  onOpenPolicy,
  onClose,
}: StreamEditorProps) {
  const [tab, setTab] = useState<InspectorTab>('headers');

  // Reset to headers tab if switching to ASTF while on STL-only QoS tab
  useEffect(() => {
    if (mode === 'ASTF' && tab === 'qos') {
      setTab('headers');
    }
  }, [mode, tab]);

  const headerIssues = issues.filter((i) => i.tab === 'headers' || !i.tab);
  const qosIssues = issues.filter((i) => i.tab === 'qos');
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
  const astfL7Mbps = estimateAstfL7Mbps(stream);
  const astfL1Mbps = estimateAstfL1Mbps(stream);
  const burstSec = estimateBurstDurationSec(stream, txPortSpeed);

  const [astfTargetUnit, setAstfTargetUnit] = useState<'mbps' | 'gbps'>('mbps');

  const applyAstfTargetMbps = (targetMbps: number) => {
    if (!Number.isFinite(targetMbps) || targetMbps <= 0) return;
    const targetBps = targetMbps * 1e6;
    // Pick a sensible response payload if the current one would exceed 10,000 CPS
    let resp = Math.max(64, Math.min(1_048_576, stream.response_bytes || 1024));
    let cps = Math.round(targetBps / ((resp + 34) * 8));
    if (cps > 10_000) {
      for (const candidate of [16384, 65536, 262144, 1_048_576]) {
        if (candidate >= resp) {
          const c = Math.round(targetBps / ((candidate + 34) * 8));
          if (c <= 10_000) {
            resp = candidate;
            cps = c;
            break;
          }
        }
      }
    }
    cps = Math.max(1, Math.min(10_000, cps));
    onUpdate({ cps, response_bytes: resp });
  };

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
    const nextMin = minFrameBytes({
      ip_version: nextVer,
      vlan: stream.vlan,
      outer_vlan: stream.outer_vlan,
      protocol: nextProto,
      vxlan_enabled: stream.vxlan_enabled,
    });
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
      outer_vlan: stream.outer_vlan,
      protocol: nextProto,
      vxlan_enabled: stream.vxlan_enabled,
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
                  {stream.response_bytes.toLocaleString()} B · Est.{' '}
                  {formatBitrate(astfL7Mbps * 1e6)} L7 / {formatBitrate(astfL1Mbps * 1e6)} L1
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
            {mode === 'STL' && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'qos'}
                className={tab === 'qos' ? 'active' : ''}
                onClick={() => setTab('qos')}
              >
                <Shield size={12} aria-hidden="true" />
                <span>QoS &amp; Encap</span>
                {qosIssues.length > 0 && (
                  <span className="tab-error-dot" aria-label={`${qosIssues.length} QoS or encap issues`}>
                    {qosIssues.length}
                  </span>
                )}
              </button>
            )}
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
                <li key={issue.id} className="issue-row-inline">
                  <span>{issue.message}</span>
                  {issue.suggestedCidr && writeable && !frozen && onAllowSessionCidr && (
                    <button
                      type="button"
                      className="button tiny"
                      onClick={() => onAllowSessionCidr(issue.suggestedCidr!)}
                    >
                      Allow {issue.suggestedCidr}
                    </button>
                  )}
                  {issue.suggestedCidr && onOpenPolicy && (
                    <button type="button" className="link-inline" onClick={onOpenPolicy}>
                      Network policy
                    </button>
                  )}
                </li>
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
                    {networkPolicy?.allow_public
                      ? 'Public IP session override active (RFC reserved still blocked)'
                      : stream.ip_version === 4
                        ? 'RFC 1918, 100.64/10 (RFC 6598), 198.18/15, RFC 5737 · custom CIDRs in System & access'
                        : 'RFC 4193 fc00::/7, 2001:db8::/32, 2001:2::/48, 3fff::/20'}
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
                    {networkPolicy?.allow_public
                      ? stream.protocol === 'UDP'
                        ? 'Any routable public IP or scoped multicast'
                        : 'Any routable public IP (RFC reserved still blocked)'
                      : stream.ip_version === 4
                        ? stream.protocol === 'UDP'
                          ? 'RFC lab/CGNAT subnet, custom CIDR, or 239/8 multicast'
                          : 'RFC 1918, 100.64/10, 198.18/15, RFC 5737, or custom CIDR'
                        : stream.protocol === 'UDP'
                          ? 'fc00::/7, 2001:db8::/32, 2001:2::/48, 3fff::/20, or ff05::/16'
                          : 'fc00::/7, 2001:db8::/32, 2001:2::/48, or 3fff::/20'}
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
                    max={stream.protocol === 'ICMPv6' ? 1 : 65536}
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
                        : '1-65,536 client IPs (STLVM)'}
                    </small>
                  )}
                </label>
              </div>
            )}

            {mode === 'STL' && (
              <div className="vxlan-box">
                <div className="vxlan-box-head">
                  <strong>Field Engine (STLVM) Multi-Flow Multiplier</strong>
                  <span className="mono-dim">
                    5-tuple space:{' '}
                    <strong>{compact(computeFlowSpace(stream))}</strong>{' '}
                    {computeFlowSpace(stream) === 1 ? 'flow' : 'flows'}
                    {stream.vm_cache_size > 0 ? ` · cache ${stream.vm_cache_size}` : ''}
                  </span>
                </div>
                <div className="fields four">
                  <label className="field">
                    <span>Dst / VIP flows (1-4,096)</span>
                    <input
                      aria-label="Destination / VIP flows"
                      type="number"
                      min={1}
                      max={stream.protocol === 'ICMPv6' ? 1 : 4096}
                      className={`mono ${fieldError('dst_flows') ? 'invalid' : ''}`}
                      value={stream.dst_flows}
                      disabled={frozen || stream.protocol === 'ICMPv6'}
                      onChange={(e) => onUpdate({ dst_flows: Number(e.target.value) })}
                    />
                    {fieldError('dst_flows') && (
                      <small className="field-error">{fieldError('dst_flows')}</small>
                    )}
                  </label>

                  <label className="field">
                    <span>Src port sweep (1-64,512)</span>
                    <input
                      aria-label="Source port sweep"
                      type="number"
                      min={1}
                      max={64512}
                      className={`mono ${fieldError('src_port_count') ? 'invalid' : ''}`}
                      value={stream.src_port_count}
                      disabled={frozen || isIcmp}
                      onChange={(e) => onUpdate({ src_port_count: Number(e.target.value) })}
                    />
                    {fieldError('src_port_count') && (
                      <small className="field-error">{fieldError('src_port_count')}</small>
                    )}
                  </label>

                  <label className="field">
                    <span>Dst port sweep (1-64,512)</span>
                    <input
                      aria-label="Destination port sweep"
                      type="number"
                      min={1}
                      max={64512}
                      className={`mono ${fieldError('dst_port_count') ? 'invalid' : ''}`}
                      value={stream.dst_port_count}
                      disabled={frozen || isIcmp}
                      onChange={(e) => onUpdate({ dst_port_count: Number(e.target.value) })}
                    />
                    {fieldError('dst_port_count') && (
                      <small className="field-error">{fieldError('dst_port_count')}</small>
                    )}
                  </label>

                  <label className="field">
                    <span>VM mode &amp; pre-cache</span>
                    <div className="ep-rate-inline">
                      <select
                        aria-label="VM sweep mode"
                        value={stream.vm_op}
                        disabled={frozen}
                        onChange={(e) => onUpdate({ vm_op: e.target.value as VmOp })}
                      >
                        <option value="inc">Sequential</option>
                        <option value="random">Random</option>
                      </select>
                      <input
                        aria-label="VM cache size"
                        type="number"
                        min={0}
                        max={65535}
                        placeholder="0"
                        title="STLScVmRaw cache_size (0 = off; 255-4096 for high-Mpps pre-caching)"
                        className="mono"
                        value={stream.vm_cache_size}
                        disabled={frozen}
                        onChange={(e) => onUpdate({ vm_cache_size: Number(e.target.value) })}
                      />
                    </div>
                  </label>
                </div>
              </div>
            )}
          </div>
        ) : tab === 'qos' && mode === 'STL' ? (
          <div className="inspector-form">
            <div className="fields three">
              <div className="field">
                <span>
                  DSCP (0–63) ·{' '}
                  <strong className="mono">
                    TOS/TC 0x{(((stream.dscp & 0x3f) << 2) | (stream.ecn & 0x03)).toString(16).padStart(2, '0')}
                  </strong>
                </span>
                <div className="frame-size-row">
                  <input
                    aria-label="DSCP"
                    type="number"
                    min={0}
                    max={63}
                    className={`mono ${fieldError('dscp') ? 'invalid' : ''}`}
                    value={stream.dscp}
                    disabled={frozen}
                    onChange={(e) => onUpdate({ dscp: Number(e.target.value) })}
                  />
                  <div className="preset-group" role="group" aria-label="DSCP presets">
                    {DSCP_PRESETS.map((p) => (
                      <button
                        key={p.value}
                        type="button"
                        className={`preset-btn mono ${stream.dscp === p.value ? 'active' : ''}`}
                        disabled={frozen}
                        onClick={() => onUpdate({ dscp: p.value })}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
                {fieldError('dscp') ? (
                  <small className="field-error">{fieldError('dscp')}</small>
                ) : (
                  <small>{formatDscpLabel(stream.dscp)} · IPv4 TOS / IPv6 Traffic Class</small>
                )}
              </div>

              <label className="field">
                <span>ECN (2-bit)</span>
                <select
                  aria-label="ECN"
                  className={fieldError('ecn') ? 'invalid' : ''}
                  value={stream.ecn}
                  disabled={frozen}
                  onChange={(e) => onUpdate({ ecn: Number(e.target.value) })}
                >
                  <option value={0}>0 · Not-ECT</option>
                  <option value={2}>2 · ECT(0) (RoCEv2 / DCTCP)</option>
                  <option value={1}>1 · ECT(1) (L4S)</option>
                  <option value={3}>3 · CE (Congestion Experienced)</option>
                </select>
                <small>{formatEcnLabel(stream.ecn)}</small>
              </label>

              <label className="field">
                <span>{stream.ip_version === 6 ? 'Hop-Limit (1–255)' : 'IPv4 TTL (1–255)'}</span>
                <input
                  aria-label="TTL / Hop-Limit"
                  type="number"
                  min={1}
                  max={255}
                  className={`mono ${fieldError('ttl') ? 'invalid' : ''}`}
                  value={stream.ttl}
                  disabled={frozen}
                  onChange={(e) => onUpdate({ ttl: Number(e.target.value) })}
                />
                {fieldError('ttl') ? (
                  <small className="field-error">{fieldError('ttl')}</small>
                ) : (
                  <small>Default 64 · set 1 for single-hop test</small>
                )}
              </label>
            </div>

            <div className="fields four">
              <label className="field">
                <span>802.1ad Outer S-Tag (QinQ)</span>
                <input
                  aria-label="802.1ad Outer S-Tag"
                  type="number"
                  min={1}
                  max={4094}
                  placeholder="None"
                  className={`mono ${fieldError('outer_vlan') ? 'invalid' : ''}`}
                  value={stream.outer_vlan ?? ''}
                  disabled={frozen}
                  onChange={(e) => {
                    const outer = e.target.value ? Number(e.target.value) : null;
                    const inner = outer !== null && stream.vlan === null ? 200 : stream.vlan;
                    const nextMin = minFrameBytes({
                      ip_version: stream.ip_version,
                      vlan: inner,
                      outer_vlan: outer,
                      protocol: stream.protocol,
                      vxlan_enabled: stream.vxlan_enabled,
                    });
                    onUpdate({
                      outer_vlan: outer,
                      vlan: inner,
                      frame_size: Math.max(stream.frame_size, nextMin),
                    });
                  }}
                />
                {fieldError('outer_vlan') ? (
                  <small className="field-error">{fieldError('outer_vlan')}</small>
                ) : (
                  <small>EtherType 0x88a8 · requires inner C-Tag</small>
                )}
              </label>

              <label className="field">
                <span>802.1Q Inner C-Tag</span>
                <input
                  aria-label="802.1Q Inner C-Tag"
                  type="number"
                  min={1}
                  max={4094}
                  placeholder="Untagged"
                  className={`mono ${fieldError('vlan') ? 'invalid' : ''}`}
                  value={stream.vlan ?? ''}
                  disabled={frozen}
                  onChange={(e) => {
                    const inner = e.target.value ? Number(e.target.value) : null;
                    onUpdate({ vlan: inner, ...(inner === null ? { outer_vlan: null } : {}) });
                  }}
                />
                <small>EtherType 0x8100</small>
              </label>

              <label className="field">
                <span>Source MAC override</span>
                <input
                  aria-label="Source MAC override"
                  placeholder="Port hardware MAC"
                  className={`mono ${fieldError('src_mac') ? 'invalid' : ''}`}
                  value={stream.src_mac ?? ''}
                  disabled={frozen}
                  onChange={(e) => onUpdate({ src_mac: e.target.value.trim() || null })}
                />
                {fieldError('src_mac') ? (
                  <small className="field-error">{fieldError('src_mac')}</small>
                ) : (
                  <small>Blank = TRex port MAC</small>
                )}
              </label>

              <label className="field">
                <span>Destination MAC override</span>
                <input
                  aria-label="Destination MAC override"
                  placeholder="Resolved gateway MAC"
                  className={`mono ${fieldError('dst_mac') ? 'invalid' : ''}`}
                  value={stream.dst_mac ?? ''}
                  disabled={frozen}
                  onChange={(e) => onUpdate({ dst_mac: e.target.value.trim() || null })}
                />
                {fieldError('dst_mac') ? (
                  <small className="field-error">{fieldError('dst_mac')}</small>
                ) : (
                  <small>Blank = ARP/gateway MAC</small>
                )}
              </label>
            </div>

            <div className="vxlan-box">
              <div className="vxlan-box-head">
                <label className="check-inline">
                  <input
                    type="checkbox"
                    aria-label="Enable VXLAN encapsulation"
                    checked={stream.vxlan_enabled}
                    disabled={frozen}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      const isPortOne = stream.port % 2 === 1;
                      const nextMin = minFrameBytes({
                        ip_version: stream.ip_version,
                        vlan: stream.vlan,
                        outer_vlan: stream.outer_vlan,
                        protocol: stream.protocol,
                        vxlan_enabled: enabled,
                      });
                      onUpdate({
                        vxlan_enabled: enabled,
                        vxlan_src_ip: enabled
                          ? stream.vxlan_src_ip || (isPortOne ? '20.0.0.2' : '10.0.0.2')
                          : stream.vxlan_src_ip,
                        vxlan_dst_ip: enabled
                          ? stream.vxlan_dst_ip || (isPortOne ? '10.0.0.2' : '20.0.0.2')
                          : stream.vxlan_dst_ip,
                        frame_size: Math.max(stream.frame_size, nextMin),
                      });
                    }}
                  />
                  <strong>VXLAN Outer Encapsulation (RFC 7348 · +50 B)</strong>
                </label>
                <span className="mono-dim">
                  {stream.vxlan_enabled
                    ? `VNI ${stream.vxlan_vni} · UDP ${stream.vxlan_udp_port} · min frame ${minBytes} B`
                    : 'Disabled · native L2/L3 stream'}
                </span>
              </div>

              {stream.vxlan_enabled && (
                <>
                  <div className="fields four">
                    <label className="field">
                      <span>VXLAN VNI (24-bit)</span>
                      <input
                        aria-label="VXLAN VNI"
                        type="number"
                        min={1}
                        max={16777215}
                        className={`mono ${fieldError('vxlan_vni') ? 'invalid' : ''}`}
                        value={stream.vxlan_vni}
                        disabled={frozen}
                        onChange={(e) => onUpdate({ vxlan_vni: Number(e.target.value) })}
                      />
                      {fieldError('vxlan_vni') && (
                        <small className="field-error">{fieldError('vxlan_vni')}</small>
                      )}
                    </label>

                    <label className="field">
                      <span>Outer Source VTEP IPv4</span>
                      <input
                        aria-label="Outer Source VTEP IPv4"
                        className={`mono ${fieldError('vxlan_src_ip') ? 'invalid' : ''}`}
                        value={stream.vxlan_src_ip ?? ''}
                        disabled={frozen}
                        onChange={(e) => onUpdate({ vxlan_src_ip: e.target.value })}
                      />
                      {fieldError('vxlan_src_ip') && (
                        <small className="field-error">{fieldError('vxlan_src_ip')}</small>
                      )}
                    </label>

                    <label className="field">
                      <span>Outer Dest VTEP IPv4</span>
                      <input
                        aria-label="Outer Dest VTEP IPv4"
                        className={`mono ${fieldError('vxlan_dst_ip') ? 'invalid' : ''}`}
                        value={stream.vxlan_dst_ip ?? ''}
                        disabled={frozen}
                        onChange={(e) => onUpdate({ vxlan_dst_ip: e.target.value })}
                      />
                      {fieldError('vxlan_dst_ip') && (
                        <small className="field-error">{fieldError('vxlan_dst_ip')}</small>
                      )}
                    </label>

                    <label className="field">
                      <span>Outer UDP dst / src port</span>
                      <div className="ep-rate-inline">
                        <input
                          aria-label="VXLAN UDP destination port"
                          type="number"
                          min={1}
                          max={65535}
                          className={`mono ${fieldError('vxlan_udp_port') ? 'invalid' : ''}`}
                          value={stream.vxlan_udp_port}
                          disabled={frozen}
                          onChange={(e) => onUpdate({ vxlan_udp_port: Number(e.target.value) })}
                        />
                        <input
                          aria-label="VXLAN UDP source port"
                          type="number"
                          min={1}
                          max={65535}
                          className="mono"
                          value={stream.vxlan_src_port}
                          disabled={frozen}
                          onChange={(e) => onUpdate({ vxlan_src_port: Number(e.target.value) })}
                        />
                      </div>
                    </label>
                  </div>

                  <div className="fields four">
                    <label className="field">
                      <span>Outer DSCP (0–63)</span>
                      <input
                        aria-label="Outer VXLAN DSCP"
                        type="number"
                        min={0}
                        max={63}
                        className="mono"
                        value={stream.vxlan_dscp}
                        disabled={frozen}
                        onChange={(e) => onUpdate({ vxlan_dscp: Number(e.target.value) })}
                      />
                    </label>

                    <label className="field">
                      <span>Outer ECN</span>
                      <select
                        aria-label="Outer VXLAN ECN"
                        value={stream.vxlan_ecn}
                        disabled={frozen}
                        onChange={(e) => onUpdate({ vxlan_ecn: Number(e.target.value) })}
                      >
                        <option value={0}>0 · Not-ECT</option>
                        <option value={2}>2 · ECT(0)</option>
                        <option value={1}>1 · ECT(1)</option>
                        <option value={3}>3 · CE</option>
                      </select>
                    </label>

                    <label className="field">
                      <span>Inner Src MAC</span>
                      <input
                        aria-label="VXLAN inner source MAC"
                        placeholder="02:00:00:00:01:01"
                        className={`mono ${fieldError('vxlan_inner_src_mac') ? 'invalid' : ''}`}
                        value={stream.vxlan_inner_src_mac ?? ''}
                        disabled={frozen}
                        onChange={(e) => onUpdate({ vxlan_inner_src_mac: e.target.value.trim() || null })}
                      />
                    </label>

                    <label className="field">
                      <span>Inner Dst MAC</span>
                      <input
                        aria-label="VXLAN inner destination MAC"
                        placeholder="02:00:00:00:02:02"
                        className={`mono ${fieldError('vxlan_inner_dst_mac') ? 'invalid' : ''}`}
                        value={stream.vxlan_inner_dst_mac ?? ''}
                        disabled={frozen}
                        onChange={(e) => onUpdate({ vxlan_inner_dst_mac: e.target.value.trim() || null })}
                      />
                    </label>
                  </div>
                </>
              )}
            </div>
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
                <span>PG flow stats &amp; latency</span>
                <div className="segmented full-seg" role="group" aria-label="PG flow stats mode">
                  {(
                    [
                      { key: 'off', label: 'Off (max 400G)' },
                      { key: 'basic', label: 'Basic PG' },
                      { key: 'latency', label: 'Latency + Hist' },
                    ] as Array<{ key: FlowStatsMode; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      className={stream.flow_stats === opt.key ? 'active' : ''}
                      aria-pressed={stream.flow_stats === opt.key}
                      disabled={frozen || (opt.key === 'latency' && stream.protocol === 'TCP')}
                      onClick={() =>
                        onUpdate({
                          flow_stats: opt.key,
                          latency: opt.key === 'latency',
                        })
                      }
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <small>
                  {stream.flow_stats === 'off'
                    ? 'Zero NIC FDIR overhead — measured via port L1 counters'
                    : stream.flow_stats === 'latency'
                      ? `PG ${stream.pg_id} · µs histogram + seq drops (keep ≤1,000 pps, ≥128 B)`
                      : `PG ${stream.pg_id} · per-stream Tx/Rx counters`}
                </small>
              </div>
            </div>
          </div>
        ) : (
          <div className="inspector-form">
            <div className="fields two">
              <div className="field">
                <span>Target L7 throughput (auto-calculates CPS &amp; payload)</span>
                <div className="frame-size-row">
                  <div className="ep-rate-inline">
                    <input
                      aria-label="ASTF target throughput"
                      type="number"
                      min={0.1}
                      step="any"
                      className="mono"
                      value={
                        astfTargetUnit === 'gbps'
                          ? Number((astfL7Mbps / 1000).toFixed(3))
                          : Number(astfL7Mbps.toFixed(2))
                      }
                      disabled={frozen}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v) && v > 0) {
                          applyAstfTargetMbps(astfTargetUnit === 'gbps' ? v * 1000 : v);
                        }
                      }}
                    />
                    <select
                      aria-label="ASTF throughput unit"
                      value={astfTargetUnit}
                      disabled={frozen}
                      onChange={(e) => setAstfTargetUnit(e.target.value as 'mbps' | 'gbps')}
                    >
                      <option value="mbps">Mbps</option>
                      <option value="gbps">Gbps</option>
                    </select>
                  </div>
                  <div className="preset-group" role="group" aria-label="ASTF throughput presets">
                    {[
                      { label: '10M', mbps: 10 },
                      { label: '100M', mbps: 100 },
                      { label: '1G', mbps: 1000 },
                      { label: '5G', mbps: 5000 },
                      { label: '10G', mbps: 10000 },
                    ].map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        className="preset-btn mono"
                        disabled={frozen}
                        onClick={() => applyAstfTargetMbps(p.mbps)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
                <small>
                  Est. {formatBitrate(astfL7Mbps * 1e6)} L7 · {formatBitrate(astfL1Mbps * 1e6)} L1
                  wire (CPS × response payload)
                </small>
              </div>

              <div className="field">
                <span>Response payload (B, up to 1 MiB)</span>
                <div className="frame-size-row">
                  <input
                    aria-label="Response payload (B)"
                    type="number"
                    min={64}
                    max={1048576}
                    className={`mono ${fieldError('response_bytes') ? 'invalid' : ''}`}
                    value={stream.response_bytes}
                    disabled={frozen}
                    onChange={(e) => onUpdate({ response_bytes: Number(e.target.value) })}
                  />
                  <div className="preset-group" role="group" aria-label="ASTF payload presets">
                    {[
                      { label: '1K', bytes: 1024 },
                      { label: '16K', bytes: 16384 },
                      { label: '64K', bytes: 65536 },
                      { label: '256K', bytes: 262144 },
                      { label: '1M', bytes: 1048576 },
                    ].map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        className={`preset-btn mono ${stream.response_bytes === p.bytes ? 'active' : ''}`}
                        disabled={frozen}
                        onClick={() => onUpdate({ response_bytes: p.bytes })}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
                {fieldError('response_bytes') && (
                  <small className="field-error">{fieldError('response_bytes')}</small>
                )}
              </div>
            </div>

            <div className="fields two">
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
            </div>
          </div>
        )}

        {/* Always-visible compact wire preview */}
        {mode === 'STL' ? (
          <div className="packet-stack" aria-label="Ethernet frame header breakdown">
            <span className="pkt-seg l2">
              Eth{stream.src_mac || stream.dst_mac ? ' · MAC' : ''} <small>14B</small>
            </span>
            {stream.outer_vlan != null && stream.vlan != null && (
              <span className="pkt-seg vlan">
                802.1ad · S{stream.outer_vlan} <small>4B</small>
              </span>
            )}
            {stream.vlan != null && (
              <span className="pkt-seg vlan">
                {stream.outer_vlan != null ? `802.1Q · C${stream.vlan}` : `802.1Q · ${stream.vlan}`}{' '}
                <small>4B</small>
              </span>
            )}
            {stream.vxlan_enabled && (
              <>
                <span className="pkt-seg encap">
                  Outer IPv4 <small>20B</small>
                </span>
                <span className="pkt-seg encap">
                  UDP:{stream.vxlan_udp_port} <small>8B</small>
                </span>
                <span className="pkt-seg encap">
                  VXLAN · {stream.vxlan_vni} <small>8B</small>
                </span>
                <span className="pkt-seg l2">
                  Inner Eth <small>14B</small>
                </span>
              </>
            )}
            <span className="pkt-seg l3">
              IPv{stream.ip_version}
              {stream.dscp > 0 || stream.ecn > 0
                ? ` · ${formatDscpLabel(stream.dscp)}${stream.ecn > 0 ? `/${formatEcnLabel(stream.ecn)}` : ''}`
                : ''}
              {stream.ttl !== 64 ? ` · TTL ${stream.ttl}` : ''}{' '}
              <small>{stream.ip_version === 6 ? '40B' : '20B'}</small>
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
