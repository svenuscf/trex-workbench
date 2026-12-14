import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  ChevronDown,
  ChevronRight,
  Copy,
  Network,
  Plus,
  Radio,
  Trash2,
  Wand2,
} from 'lucide-react';
import type {
  EndpointGroup,
  IpVersion,
  L4Protocol,
  NetworkPolicy,
  Port,
  RateUnit,
  Stream,
} from '../types';
import { minFrameBytes, normalizeEndpointGroup, normalizeStream } from '../api';
import { validateEndpointGroup } from '../validation';

type TopologyMode = 'bidirectional' | 'unidirectional' | 'full_mesh';
type QosPreset = 'be' | 'ef' | 'roce' | 'af41';
type GenEncap = 'native' | 'vxlan';

interface EndpointGroupsProps {
  groups: EndpointGroup[];
  ports: Port[];
  selectedPorts: number[];
  networkPolicy?: NetworkPolicy;
  owned: boolean;
  writeable: boolean;
  frozen: boolean;
  existingStreams: Stream[];
  onChangeGroups: (groups: EndpointGroup[]) => void;
  onGenerateStreams: (streams: Stream[], replace: boolean) => void;
  onJoinIgmp?: (body: { ports: number[]; group: string; vlan: number | null; interval: number; duration: number }) => void;
}

const QOS_PRESETS: Record<QosPreset, { label: string; dscp: number; ecn: number }> = {
  be: { label: 'Best Effort (CS0)', dscp: 0, ecn: 0 },
  ef: { label: 'EF (DSCP 46)', dscp: 46, ecn: 0 },
  roce: { label: 'RoCEv2 (AF31 + ECT0)', dscp: 26, ecn: 2 },
  af41: { label: 'AF41 (DSCP 34)', dscp: 34, ecn: 0 },
};

function buildPairStream(
  src: EndpointGroup,
  dst: EndpointGroup,
  opts: {
    id: number;
    pgId: number;
    protocol: L4Protocol;
    frameSize: number;
    rate: number;
    unit: RateUnit;
    dscp: number;
    ecn: number;
    latency: boolean;
    useVxlan: boolean;
  },
): Stream {
  const effectiveProto: L4Protocol =
    src.ip_version === 6
      ? opts.protocol === 'ICMP'
        ? 'ICMPv6'
        : opts.protocol
      : opts.protocol === 'ICMPv6'
        ? 'ICMP'
        : opts.protocol;
  const vxlan = opts.useVxlan && Boolean(src.vtep_ip?.trim() && dst.vtep_ip?.trim());
  const minBytes = minFrameBytes({
    ip_version: src.ip_version,
    vlan: src.vlan,
    outer_vlan: src.outer_vlan,
    protocol: effectiveProto,
    vxlan_enabled: vxlan,
  });
  const frameSize = Math.max(opts.frameSize, minBytes);
  const flows = effectiveProto === 'ICMPv6' ? 1 : src.count;

  return normalizeStream(
    {
      id: opts.id,
      pg_id: opts.pgId,
      name: `${src.name} → ${dst.name}`,
      port: src.port,
      ip_version: src.ip_version,
      protocol: effectiveProto,
      src_ip: src.base_ip,
      dst_ip: dst.base_ip,
      flows,
      vlan: src.vlan,
      outer_vlan: src.outer_vlan,
      dscp: opts.dscp,
      ecn: opts.ecn,
      ttl: 64,
      // When VXLAN is auto-enabled from VTEP IPs, group MACs become inner tenant MACs
      // so outer underlay ARP resolves normally against the fabric gateway.
      src_mac: vxlan ? null : src.mac,
      dst_mac: vxlan ? null : dst.mac,
      vxlan_enabled: vxlan,
      vxlan_vni: src.vni ?? dst.vni ?? 10000,
      vxlan_src_ip: vxlan ? src.vtep_ip : null,
      vxlan_dst_ip: vxlan ? dst.vtep_ip : null,
      vxlan_dscp: vxlan ? opts.dscp : 0,
      vxlan_ecn: vxlan ? opts.ecn : 0,
      vxlan_inner_src_mac: vxlan ? src.mac : null,
      vxlan_inner_dst_mac: vxlan ? dst.mac : null,
      frame_size: frameSize,
      rate: opts.rate,
      unit: opts.unit,
      latency: effectiveProto === 'TCP' ? false : opts.latency,
      icmp_type: src.ip_version === 6 ? 128 : 8,
      icmp_code: 0,
      src_group_id: src.id,
      dst_group_id: dst.id,
      enabled: true,
    },
    opts.id,
    src.port,
  );
}

export default function EndpointGroups({
  groups,
  ports,
  selectedPorts,
  networkPolicy,
  owned,
  writeable,
  frozen,
  existingStreams,
  onChangeGroups,
  onGenerateStreams,
  onJoinIgmp,
}: EndpointGroupsProps) {
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [topology, setTopology] = useState<TopologyMode>('bidirectional');
  const [srcGroupId, setSrcGroupId] = useState<number>(groups[0]?.id ?? 1);
  const [dstGroupId, setDstGroupId] = useState<number>(groups[1]?.id ?? groups[0]?.id ?? 1);
  const [protocol, setProtocol] = useState<L4Protocol>('UDP');
  const [frameSize, setFrameSize] = useState<number>(128);
  const [rate, setRate] = useState<number>(1000);
  const [unit, setUnit] = useState<RateUnit>('pps');
  const [qosPreset, setQosPreset] = useState<QosPreset>('be');
  const [encap, setEncap] = useState<GenEncap>('native');
  const [latency, setLatency] = useState<boolean>(true);
  const [replaceMatrix, setReplaceMatrix] = useState<boolean>(true);

  const portOptionIds = useMemo(
    () =>
      Array.from(
        new Set([
          ...(ports.length > 0 ? ports.map((p) => p.id) : [0, 1]),
          ...selectedPorts,
          ...groups.map((g) => g.port),
        ]),
      ).sort((a, b) => a - b),
    [ports, selectedPorts, groups],
  );

  const groupErrors = useMemo(
    () => new Map(groups.map((g) => [g.id, validateEndpointGroup(g, networkPolicy)])),
    [groups, networkPolicy],
  );

  const effectiveSrc = groups.find((g) => g.id === srcGroupId) ?? groups[0];
  const effectiveDst =
    groups.find((g) => g.id === dstGroupId && g.id !== effectiveSrc?.id) ??
    groups.find((g) => g.id !== effectiveSrc?.id) ??
    groups[0];

  const plannedPairs = useMemo(() => {
    const pairs: Array<[EndpointGroup, EndpointGroup]> = [];
    if (topology === 'full_mesh') {
      for (const a of groups) {
        for (const b of groups) {
          if (a.id !== b.id && a.ip_version === b.ip_version) {
            pairs.push([a, b]);
          }
        }
      }
    } else if (effectiveSrc && effectiveDst && effectiveSrc.id !== effectiveDst.id) {
      if (effectiveSrc.ip_version === effectiveDst.ip_version) {
        pairs.push([effectiveSrc, effectiveDst]);
        if (topology === 'bidirectional') {
          pairs.push([effectiveDst, effectiveSrc]);
        }
      }
    }
    return pairs;
  }, [topology, groups, effectiveSrc, effectiveDst]);

  const anyPlannedError = plannedPairs.some(
    ([a, b]) => (groupErrors.get(a.id)?.length ?? 0) > 0 || (groupErrors.get(b.id)?.length ?? 0) > 0,
  );
  const missingVtepForVxlan =
    encap === 'vxlan' &&
    plannedPairs.some(([a, b]) => !a.vtep_ip?.trim() || !b.vtep_ip?.trim());

  const addGroup = () => {
    const nextId = Math.max(0, ...groups.map((g) => g.id)) + 1;
    const nextPort = portOptionIds[groups.length % portOptionIds.length] ?? 0;
    const octet = Math.min(250, 10 + groups.length * 10);
    const created = normalizeEndpointGroup(
      {
        id: nextId,
        name: `Group ${nextId} (P${nextPort})`,
        port: nextPort,
        base_ip: `10.${octet}.0.2`,
        gateway: `10.${octet}.0.1`,
        count: 1,
      },
      nextId,
      nextPort,
    );
    onChangeGroups([...groups, created]);
    setEditingId(nextId);
  };

  const duplicateGroup = (g: EndpointGroup) => {
    const nextId = Math.max(0, ...groups.map((x) => x.id)) + 1;
    const copy = normalizeEndpointGroup({ ...g, id: nextId, name: `${g.name} copy` }, nextId, g.port);
    onChangeGroups([...groups, copy]);
    setEditingId(nextId);
  };

  const updateGroup = (id: number, patch: Partial<EndpointGroup>) => {
    onChangeGroups(
      groups.map((g) => {
        if (g.id !== id) return g;
        const next = { ...g, ...patch };
        if (patch.ip_version && patch.ip_version !== g.ip_version) {
          next.base_ip =
            patch.ip_version === 6
              ? g.port % 2 === 1
                ? 'fd00:20::2'
                : 'fd00:10::2'
              : g.port % 2 === 1
                ? '20.0.0.2'
                : '10.0.0.2';
          next.gateway =
            patch.ip_version === 6
              ? g.port % 2 === 1
                ? 'fd00:20::1'
                : 'fd00:10::1'
              : g.port % 2 === 1
                ? '20.0.0.1'
                : '10.0.0.1';
        }
        return next;
      }),
    );
  };

  const removeGroup = (id: number) => {
    if (groups.length <= 1) return;
    onChangeGroups(groups.filter((g) => g.id !== id));
    if (editingId === id) setEditingId(null);
  };

  const handleGenerate = () => {
    if (plannedPairs.length === 0 || anyPlannedError || missingVtepForVxlan) return;
    const baseList = replaceMatrix ? [] : existingStreams;
    let nextId = Math.max(0, ...baseList.map((s) => s.id)) + 1;
    let nextPg = Math.max(1000, ...baseList.map((s) => s.pg_id)) + 1;
    const qos = QOS_PRESETS[qosPreset];

    const created = plannedPairs.slice(0, 64 - baseList.length).map(([a, b]) => {
      const s = buildPairStream(a, b, {
        id: nextId,
        pgId: nextPg,
        protocol,
        frameSize,
        rate,
        unit,
        dscp: qos.dscp,
        ecn: qos.ecn,
        latency,
        useVxlan: encap === 'vxlan',
      });
      nextId += 1;
      nextPg += 1;
      return s;
    });
    onGenerateStreams(created, replaceMatrix);
  };

  return (
    <section className="panel ep-panel" aria-label="Endpoint Groups">
      <div className="ep-head">
        <button
          type="button"
          className="ep-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
          <Network size={15} aria-hidden="true" />
          <div className="ep-title-group">
            <span className="eyebrow">01C · ENDPOINT GROUPS (DEVICE GROUPS)</span>
            <strong>
              {groups.length} {groups.length === 1 ? 'group' : 'groups'}
            </strong>
          </div>
          <div className="ep-summary-chips">
            {groups.slice(0, 4).map((g) => (
              <span key={g.id} className="pill pill-sm pill-muted mono">
                P{g.port} · {g.base_ip}
                {g.count > 1 ? ` ×${g.count}` : ''}
                {g.outer_vlan && g.vlan
                  ? ` · Q${g.outer_vlan}/${g.vlan}`
                  : g.vlan
                    ? ` · V${g.vlan}`
                    : ''}
                {g.vtep_ip ? ` · VTEP` : ''}
              </span>
            ))}
            {groups.length > 4 && <span className="pill pill-sm pill-muted">+{groups.length - 4}</span>}
          </div>
        </button>

        <div className="button-group">
          <button
            type="button"
            className="button small"
            disabled={frozen || groups.length >= 32}
            onClick={() => {
              setOpen(true);
              addGroup();
            }}
          >
            <Plus size={13} aria-hidden="true" />
            <span>Add group</span>
          </button>
        </div>
      </div>

      {open && (
        <div className="ep-body">
          <div className="ep-grid">
            {groups.map((g) => {
              const errs = groupErrors.get(g.id) ?? [];
              const isEditing = editingId === g.id;
              return (
                <div
                  key={g.id}
                  className={`ep-card ${isEditing ? 'editing' : ''} ${errs.length > 0 ? 'has-issue' : ''}`}
                >
                  <div className="ep-card-head">
                    <div className="ep-card-title">
                      <span className="port-tag">P{g.port}</span>
                      <strong>{g.name}</strong>
                      <span className="pill pill-sm pill-muted mono">
                        IPv{g.ip_version} · {g.count} {g.count === 1 ? 'host' : 'hosts'}
                      </span>
                    </div>
                    <div className="row-actions">
                      {g.igmp_group && onJoinIgmp && (
                        <button
                          type="button"
                          className="button tiny"
                          disabled={frozen || !writeable || !owned || errs.length > 0}
                          title={`Send IGMPv2 Join ${g.igmp_group} on P${g.port}`}
                          onClick={() =>
                            onJoinIgmp({
                              ports: [g.port],
                              group: g.igmp_group!,
                              vlan: g.vlan,
                              interval: 15,
                              duration: 60,
                            })
                          }
                        >
                          <Radio size={11} aria-hidden="true" />
                          <span>Join IGMP</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="button tiny ghost"
                        disabled={frozen}
                        onClick={() => setEditingId(isEditing ? null : g.id)}
                      >
                        {isEditing ? 'Done' : 'Edit'}
                      </button>
                      <button
                        type="button"
                        className="icon-button tiny"
                        disabled={frozen || groups.length >= 32}
                        aria-label={`Duplicate ${g.name}`}
                        onClick={() => duplicateGroup(g)}
                      >
                        <Copy size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-button tiny danger-hover"
                        disabled={frozen || groups.length <= 1}
                        aria-label={`Remove ${g.name}`}
                        onClick={() => removeGroup(g.id)}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <div className="ep-card-meta mono">
                    <span>IP {g.base_ip}</span>
                    {g.gateway && <span>GW {g.gateway}</span>}
                    {g.outer_vlan && g.vlan ? (
                      <span>QinQ {g.outer_vlan}/{g.vlan}</span>
                    ) : g.vlan ? (
                      <span>VLAN {g.vlan}</span>
                    ) : null}
                    {g.mac && <span>MAC {g.mac}</span>}
                    {g.vtep_ip && (
                      <span>
                        VTEP {g.vtep_ip}
                        {g.vni ? ` (VNI ${g.vni})` : ''}
                      </span>
                    )}
                    {g.igmp_group && <span>IGMP {g.igmp_group}</span>}
                  </div>

                  {errs.length > 0 && (
                    <div className="ep-card-error" role="alert">
                      <AlertCircle size={12} aria-hidden="true" />
                      <span>{errs[0]}</span>
                    </div>
                  )}

                  {isEditing && (
                    <div className="ep-card-editor">
                      <div className="fields three">
                        <label className="field">
                          <span>Group name</span>
                          <input
                            value={g.name}
                            disabled={frozen}
                            onChange={(e) => updateGroup(g.id, { name: e.target.value })}
                          />
                        </label>
                        <label className="field">
                          <span>Port</span>
                          <select
                            value={g.port}
                            disabled={frozen}
                            onChange={(e) => updateGroup(g.id, { port: Number(e.target.value) })}
                          >
                            {portOptionIds.map((pid) => (
                              <option key={pid} value={pid}>
                                P{pid}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="field">
                          <span>IP version</span>
                          <select
                            value={g.ip_version}
                            disabled={frozen}
                            onChange={(e) =>
                              updateGroup(g.id, { ip_version: Number(e.target.value) as IpVersion })
                            }
                          >
                            <option value={4}>IPv4</option>
                            <option value={6}>IPv6</option>
                          </select>
                        </label>
                      </div>

                      <div className="fields three">
                        <label className="field">
                          <span>Base IP</span>
                          <input
                            className="mono"
                            value={g.base_ip}
                            disabled={frozen}
                            onChange={(e) => updateGroup(g.id, { base_ip: e.target.value })}
                          />
                        </label>
                        <label className="field">
                          <span>Host count (flows)</span>
                          <input
                            type="number"
                            min={1}
                            max={4096}
                            className="mono"
                            value={g.count}
                            disabled={frozen}
                            onChange={(e) => updateGroup(g.id, { count: Number(e.target.value) })}
                          />
                        </label>
                        <label className="field">
                          <span>Gateway (reference)</span>
                          <input
                            className="mono"
                            placeholder="Optional"
                            value={g.gateway ?? ''}
                            disabled={frozen}
                            onChange={(e) =>
                              updateGroup(g.id, { gateway: e.target.value.trim() || null })
                            }
                          />
                        </label>
                      </div>

                      <div className="fields three">
                        <label className="field">
                          <span>802.1Q VLAN (C-Tag)</span>
                          <input
                            type="number"
                            min={1}
                            max={4094}
                            placeholder="Untagged"
                            className="mono"
                            value={g.vlan ?? ''}
                            disabled={frozen}
                            onChange={(e) =>
                              updateGroup(g.id, { vlan: e.target.value ? Number(e.target.value) : null })
                            }
                          />
                        </label>
                        <label className="field">
                          <span>802.1ad Outer S-Tag (QinQ)</span>
                          <input
                            type="number"
                            min={1}
                            max={4094}
                            placeholder="None"
                            className="mono"
                            value={g.outer_vlan ?? ''}
                            disabled={frozen}
                            onChange={(e) =>
                              updateGroup(g.id, {
                                outer_vlan: e.target.value ? Number(e.target.value) : null,
                              })
                            }
                          />
                        </label>
                        <label className="field">
                          <span>MAC override</span>
                          <input
                            className="mono"
                            placeholder="Port MAC (auto)"
                            value={g.mac ?? ''}
                            disabled={frozen}
                            onChange={(e) =>
                              updateGroup(g.id, { mac: e.target.value.trim() || null })
                            }
                          />
                        </label>
                      </div>

                      <div className="fields three">
                        <label className="field">
                          <span>Optional VTEP IPv4 (VXLAN only)</span>
                          <input
                            className="mono"
                            placeholder="None (native L2/L3)"
                            value={g.vtep_ip ?? ''}
                            disabled={frozen}
                            onChange={(e) =>
                              updateGroup(g.id, { vtep_ip: e.target.value.trim() || null })
                            }
                          />
                        </label>
                        <label className="field">
                          <span>Optional VXLAN VNI</span>
                          <input
                            type="number"
                            min={1}
                            max={16777215}
                            placeholder="None"
                            className="mono"
                            value={g.vni ?? ''}
                            disabled={frozen}
                            onChange={(e) =>
                              updateGroup(g.id, { vni: e.target.value ? Number(e.target.value) : null })
                            }
                          />
                        </label>
                        <label className="field">
                          <span>Optional IGMPv2 group (239/8)</span>
                          <input
                            className="mono"
                            placeholder="None"
                            value={g.igmp_group ?? ''}
                            disabled={frozen}
                            onChange={(e) =>
                              updateGroup(g.id, { igmp_group: e.target.value.trim() || null })
                            }
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Traffic Item Binding Wizard */}
          <div className="ep-generator">
            <div className="ep-gen-head">
              <div className="ep-gen-title">
                <ArrowRightLeft size={14} aria-hidden="true" />
                <strong>Generate Traffic Items from Endpoint Groups</strong>
              </div>
              <div className="segmented" role="group" aria-label="Traffic binding topology">
                <button
                  type="button"
                  className={topology === 'bidirectional' ? 'active' : ''}
                  aria-pressed={topology === 'bidirectional'}
                  disabled={frozen}
                  onClick={() => setTopology('bidirectional')}
                >
                  Bidirectional
                </button>
                <button
                  type="button"
                  className={topology === 'unidirectional' ? 'active' : ''}
                  aria-pressed={topology === 'unidirectional'}
                  disabled={frozen}
                  onClick={() => setTopology('unidirectional')}
                >
                  Unidirectional
                </button>
                <button
                  type="button"
                  className={topology === 'full_mesh' ? 'active' : ''}
                  aria-pressed={topology === 'full_mesh'}
                  disabled={frozen}
                  onClick={() => setTopology('full_mesh')}
                >
                  Full mesh
                </button>
              </div>
            </div>

            <div className="ep-gen-controls">
              {topology !== 'full_mesh' && (
                <>
                  <label className="field">
                    <span>Source group</span>
                    <select
                      aria-label="Source endpoint group"
                      value={effectiveSrc?.id ?? ''}
                      disabled={frozen}
                      onChange={(e) => setSrcGroupId(Number(e.target.value))}
                    >
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name} (P{g.port} · {g.base_ip})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>Destination group</span>
                    <select
                      aria-label="Destination endpoint group"
                      value={effectiveDst?.id ?? ''}
                      disabled={frozen}
                      onChange={(e) => setDstGroupId(Number(e.target.value))}
                    >
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name} (P{g.port} · {g.base_ip})
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}

              <label className="field">
                <span>Protocol</span>
                <select
                  aria-label="Generator protocol"
                  value={protocol}
                  disabled={frozen}
                  onChange={(e) => {
                    const p = e.target.value as L4Protocol;
                    setProtocol(p);
                    if (p === 'TCP') setLatency(false);
                  }}
                >
                  <option value="UDP">UDP</option>
                  <option value="TCP">TCP</option>
                  <option value="ICMP">ICMP / ICMPv6</option>
                </select>
              </label>

              <label className="field">
                <span>Frame (B)</span>
                <input
                  type="number"
                  min={64}
                  max={9000}
                  className="mono"
                  aria-label="Generator frame size"
                  value={frameSize}
                  disabled={frozen}
                  onChange={(e) => setFrameSize(Number(e.target.value))}
                />
              </label>

              <label className="field">
                <span>Rate</span>
                <div className="ep-rate-inline">
                  <input
                    type="number"
                    min={0.01}
                    step="any"
                    className="mono"
                    aria-label="Generator rate"
                    value={rate}
                    disabled={frozen}
                    onChange={(e) => setRate(Number(e.target.value))}
                  />
                  <select
                    aria-label="Generator rate unit"
                    value={unit}
                    disabled={frozen}
                    onChange={(e) => setUnit(e.target.value as RateUnit)}
                  >
                    <option value="pps">pps</option>
                    <option value="mbps">Mbps</option>
                    <option value="percent">% L1</option>
                  </select>
                </div>
              </label>

              <label className="field">
                <span>QoS marking</span>
                <select
                  aria-label="Generator QoS marking"
                  value={qosPreset}
                  disabled={frozen}
                  onChange={(e) => setQosPreset(e.target.value as QosPreset)}
                >
                  {(Object.keys(QOS_PRESETS) as QosPreset[]).map((k) => (
                    <option key={k} value={k}>
                      {QOS_PRESETS[k].label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>Encapsulation</span>
                <select
                  aria-label="Generator encapsulation"
                  value={encap}
                  disabled={frozen}
                  onChange={(e) => setEncap(e.target.value as GenEncap)}
                >
                  <option value="native">Native L2/L3 (no tunnel)</option>
                  <option value="vxlan">VXLAN overlay (use VTEPs)</option>
                </select>
              </label>
            </div>

            <div className="ep-gen-foot">
              <div className="ep-gen-checks">
                <label className="check-inline">
                  <input
                    type="checkbox"
                    checked={protocol !== 'TCP' && latency}
                    disabled={frozen || protocol === 'TCP'}
                    onChange={(e) => setLatency(e.target.checked)}
                  />
                  <span>Enable PG latency</span>
                </label>
                <label className="check-inline">
                  <input
                    type="checkbox"
                    checked={replaceMatrix}
                    disabled={frozen}
                    onChange={(e) => setReplaceMatrix(e.target.checked)}
                  />
                  <span>Replace existing traffic matrix</span>
                </label>
                <span className={`ep-gen-preview mono ${missingVtepForVxlan ? 'text-danger' : ''}`}>
                  {plannedPairs.length === 0
                    ? 'Select two distinct groups with matching IP version'
                    : missingVtepForVxlan
                      ? 'Set VTEP IPv4 on each selected group, or switch Encapsulation to Native L2/L3'
                      : `Will generate ${plannedPairs.length} ${
                          encap === 'vxlan' ? 'VXLAN overlay' : 'native L2/L3'
                        } STL ${plannedPairs.length === 1 ? 'stream' : 'streams'}`}
                </span>
              </div>

              <button
                type="button"
                className="button small primary"
                disabled={frozen || plannedPairs.length === 0 || anyPlannedError || missingVtepForVxlan}
                onClick={handleGenerate}
              >
                <Wand2 size={13} aria-hidden="true" />
                <span>
                  Generate {plannedPairs.length} {plannedPairs.length === 1 ? 'stream' : 'streams'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
