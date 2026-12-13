import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Flame,
  Layers3,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { Limits, Port, Stream, VmOp } from '../types';
import { compact, formatBitrate, normalizeStream } from '../api';

type FramePreset = '1500' | 'jumbo8900' | 'imix' | '512' | '64';
type RateUnitChoice = 'gbps' | 'mbps' | 'mpps';
type DirectionChoice = 'unidir_dsr' | 'bidir';
type GoalId = 'vlab_routed' | 'hw_10g' | 'lb_400g_dsr' | 'mpps_64b';

interface StressWizardModalProps {
  ports: Port[];
  selectedPorts: number[];
  limits: Limits;
  owned: boolean;
  writeable: boolean;
  existingStreams: Stream[];
  onCancel: () => void;
  onGenerate: (streams: Stream[], replace: boolean, compileNow: boolean) => void;
}

interface GoalCard {
  id: GoalId;
  title: string;
  badge: string;
  summary: string;
}

const GOAL_CARDS: GoalCard[] = [
  {
    id: 'vlab_routed',
    title: 'Virtual Lab Routed Stress',
    badge: '0% ARP drop on VM',
    summary: '100 Mbps · 1500 B · routed 10.10/16 -> 10.20/16 + EF latency probe',
  },
  {
    id: 'hw_10g',
    title: '10G Lab Hardware Line-Rate',
    badge: '10 GbE',
    summary: '5 Gbps · 1500 B · single-subnet safe (16k src-port RSS) + latency probe',
  },
  {
    id: 'lb_400g_dsr',
    title: '400G Cilium / XDPilot DSR LB',
    badge: '350G · Stats Off',
    summary: '350 Gbps unidir DSR · 64k clients x 100 VIPs (203.0.113.10) + 1k probe',
  },
  {
    id: 'mpps_64b',
    title: '64 B Small-Frame Mpps Stress',
    badge: 'Pre-cached VM',
    summary: '64 B packet-rate stress · random 5-tuples · VM cache 1024 + probe',
  },
];

const IMIX_WEIGHTS: Array<{ label: string; frameSize: number; pktShare: number }> = [
  { label: '64 B', frameSize: 64, pktShare: 0.58 },
  { label: '576 B', frameSize: 576, pktShare: 0.33 },
  { label: '1500 B', frameSize: 1500, pktShare: 0.09 },
];

export default function StressWizardModal({
  ports,
  selectedPorts,
  limits,
  owned,
  writeable,
  existingStreams,
  onCancel,
  onGenerate,
}: StressWizardModalProps) {
  const is400gHost = limits.mbps >= 100000;
  const [goal, setGoal] = useState<GoalId>(is400gHost ? 'lb_400g_dsr' : 'vlab_routed');
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [rateValue, setRateValue] = useState<number>(is400gHost ? 350 : 100);
  const [rateUnit, setRateUnit] = useState<RateUnitChoice>(is400gHost ? 'gbps' : 'mbps');
  const [direction, setDirection] = useState<DirectionChoice>('unidir_dsr');
  const [txPort, setTxPort] = useState<number>(selectedPorts[0] ?? ports[0]?.id ?? 0);
  const [frameProfile, setFrameProfile] = useState<FramePreset>('1500');
  const [protocol, setProtocol] = useState<'UDP' | 'TCP'>('UDP');
  const [clientStartIp, setClientStartIp] = useState<string>(is400gHost ? '10.0.0.2' : '10.10.0.2');
  const [clientCount, setClientCount] = useState<number>(is400gHost ? 65536 : 256);
  const [vipStartIp, setVipStartIp] = useState<string>(is400gHost ? '203.0.113.10' : '10.20.0.2');
  const [vipCount, setVipCount] = useState<number>(is400gHost ? 100 : 16);
  const [srcPortCount, setSrcPortCount] = useState<number>(is400gHost ? 16384 : 1024);
  const [dstPort, setDstPort] = useState<number>(80);
  const [dstPortCount, setDstPortCount] = useState<number>(1);
  const [vmOp, setVmOp] = useState<VmOp>('random');
  const [vmCache, setVmCache] = useState<number>(0);
  const [disableBulkStats, setDisableBulkStats] = useState<boolean>(is400gHost);
  const [addLatencyProbe, setAddLatencyProbe] = useState<boolean>(true);
  const [addMicroburst, setAddMicroburst] = useState<boolean>(false);
  const [replaceExisting, setReplaceExisting] = useState<boolean>(true);

  const applyGoal = (next: GoalId) => {
    setGoal(next);
    if (next === 'vlab_routed') {
      setRateUnit('mbps');
      setRateValue(100);
      setFrameProfile('1500');
      setDirection('unidir_dsr');
      setProtocol('UDP');
      setClientStartIp('10.10.0.2');
      setClientCount(256);
      setVipStartIp('10.20.0.2');
      setVipCount(16);
      setSrcPortCount(1024);
      setDstPortCount(1);
      setVmOp('random');
      setVmCache(0);
      setDisableBulkStats(false);
      setAddLatencyProbe(true);
      setAddMicroburst(false);
    } else if (next === 'hw_10g') {
      setRateUnit('gbps');
      setRateValue(5);
      setFrameProfile('1500');
      setDirection('bidir');
      setProtocol('UDP');
      setClientStartIp('10.0.0.2');
      setClientCount(1);
      setVipStartIp('20.0.0.2');
      setVipCount(1);
      setSrcPortCount(16384);
      setDstPortCount(1);
      setVmOp('random');
      setVmCache(0);
      setDisableBulkStats(false);
      setAddLatencyProbe(true);
      setAddMicroburst(false);
    } else if (next === 'lb_400g_dsr') {
      setRateUnit('gbps');
      setRateValue(350);
      setFrameProfile('1500');
      setDirection('unidir_dsr');
      setProtocol('UDP');
      setClientStartIp('10.0.0.2');
      setClientCount(65536);
      setVipStartIp('203.0.113.10');
      setVipCount(100);
      setSrcPortCount(16384);
      setDstPortCount(1);
      setVmOp('random');
      setVmCache(0);
      setDisableBulkStats(true);
      setAddLatencyProbe(true);
      setAddMicroburst(false);
    } else {
      setRateUnit('gbps');
      setRateValue(is400gHost ? 150 : 5);
      setFrameProfile('64');
      setDirection('unidir_dsr');
      setProtocol('UDP');
      setClientStartIp('10.10.0.2');
      setClientCount(4096);
      setVipStartIp('10.20.0.2');
      setVipCount(16);
      setSrcPortCount(16384);
      setDstPortCount(1);
      setVmOp('random');
      setVmCache(1024);
      setDisableBulkStats(true);
      setAddLatencyProbe(true);
      setAddMicroburst(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const portOptions = useMemo(
    () =>
      Array.from(
        new Set([...(ports.length > 0 ? ports.map((p) => p.id) : [0, 1]), ...selectedPorts]),
      ).sort((a, b) => a - b),
    [ports, selectedPorts],
  );

  const avgWireBytes = useMemo(() => {
    if (frameProfile === 'imix') {
      return IMIX_WEIGHTS.reduce((acc, w) => acc + (w.frameSize + 20) * w.pktShare, 0);
    }
    const sz =
      frameProfile === 'jumbo8900'
        ? 8900
        : frameProfile === '512'
          ? 512
          : frameProfile === '64'
            ? 64
            : 1500;
    return sz + 20;
  }, [frameProfile]);

  const targetMbpsPerPort = useMemo(() => {
    const v = Number.isFinite(rateValue) ? Math.max(0.1, rateValue) : 10;
    if (rateUnit === 'gbps') return v * 1000;
    if (rateUnit === 'mbps') return v;
    return (v * 1e6 * avgWireBytes * 8) / 1e6;
  }, [rateValue, rateUnit, avgWireBytes]);

  const estimatedMppsPerPort = (targetMbpsPerPort * 1e6) / (avgWireBytes * 8) / 1e6;
  const flowSpace =
    Math.max(1, clientCount) *
    Math.max(1, vipCount) *
    Math.max(1, srcPortCount) *
    Math.max(1, dstPortCount);

  const exceedsBackendCap = targetMbpsPerPort > limits.mbps + 0.1;

  const builtPreview = useMemo(() => {
    const baseList = replaceExisting ? [] : existingStreams;
    let nextId = Math.max(0, ...baseList.map((s) => s.id)) + 1;
    let nextPg = Math.max(1000, ...baseList.map((s) => s.pg_id)) + 1;
    const revPort = selectedPorts.find((p) => p !== txPort) ?? (txPort === 0 ? 1 : 0);
    const dirs: Array<{ port: number; tag: string; src: string; dst: string }> = [
      { port: txPort, tag: `P${txPort}`, src: clientStartIp, dst: vipStartIp },
    ];
    if (direction === 'bidir') {
      dirs.push({ port: revPort, tag: `P${revPort}`, src: vipStartIp, dst: clientStartIp });
    }

    const probeMbps = addLatencyProbe ? (1000 * (128 + 20) * 8) / 1e6 : 0;
    const bulkTargetMbps = Math.max(1, targetMbpsPerPort - probeMbps);
    const bulkFs = disableBulkStats ? 'off' : 'basic';
    const created: Stream[] = [];

    for (const d of dirs) {
      if (frameProfile === 'imix') {
        const totalWireWeight = IMIX_WEIGHTS.reduce(
          (acc, w) => acc + (w.frameSize + 20) * w.pktShare,
          0,
        );
        for (const w of IMIX_WEIGHTS) {
          const shareMbps =
            (bulkTargetMbps * ((w.frameSize + 20) * w.pktShare)) / totalWireWeight;
          created.push(
            normalizeStream(
              {
                id: nextId++,
                pg_id: nextPg++,
                port: d.port,
                name: `Stress ${d.tag} IMIX ${w.label}`,
                protocol,
                src_ip: d.src,
                dst_ip: d.dst,
                src_port: 1024,
                dst_port: dstPort,
                flows: clientCount,
                dst_flows: vipCount,
                src_port_count: srcPortCount,
                dst_port_count: dstPortCount,
                vm_op: vmOp,
                vm_cache_size: vmCache,
                frame_size: w.frameSize,
                rate: Number(shareMbps.toFixed(2)),
                unit: 'mbps',
                flow_stats: bulkFs,
                latency: false,
                dscp: 0,
                ecn: 0,
              },
              nextId - 1,
              d.port,
            ),
          );
        }
      } else {
        const frameSize =
          frameProfile === 'jumbo8900'
            ? 8900
            : frameProfile === '512'
              ? 512
              : frameProfile === '64'
                ? 64
                : 1500;
        const rateLabel =
          bulkTargetMbps >= 1000
            ? `${(bulkTargetMbps / 1000).toFixed(bulkTargetMbps >= 10000 ? 0 : 1)}G`
            : `${Math.round(bulkTargetMbps)}M`;
        created.push(
          normalizeStream(
            {
              id: nextId++,
              pg_id: nextPg++,
              port: d.port,
              name: `Stress ${d.tag} ${frameSize}B (${rateLabel})`,
              protocol,
              src_ip: d.src,
              dst_ip: d.dst,
              src_port: 1024,
              dst_port: dstPort,
              flows: clientCount,
              dst_flows: vipCount,
              src_port_count: srcPortCount,
              dst_port_count: dstPortCount,
              vm_op: vmOp,
              vm_cache_size: vmCache,
              frame_size: frameSize,
              rate: Number(bulkTargetMbps.toFixed(2)),
              unit: 'mbps',
              flow_stats: bulkFs,
              latency: false,
              dscp: 0,
              ecn: 0,
            },
            nextId - 1,
            d.port,
          ),
        );
      }

      if (addLatencyProbe) {
        created.push(
          normalizeStream(
            {
              id: nextId++,
              pg_id: nextPg++,
              port: d.port,
              name: `Latency Probe ${d.tag} (EF 1k pps)`,
              protocol: 'UDP',
              src_ip: d.src,
              dst_ip: d.dst,
              src_port: 1025,
              dst_port: dstPort,
              flows: 1,
              dst_flows: 1,
              src_port_count: 1,
              dst_port_count: 1,
              frame_size: 128,
              rate: 1000,
              unit: 'pps',
              dscp: 46,
              ecn: 0,
              flow_stats: 'latency',
              latency: true,
            },
            nextId - 1,
            d.port,
          ),
        );
      }

      if (addMicroburst) {
        created.push(
          normalizeStream(
            {
              id: nextId++,
              pg_id: nextPg++,
              port: d.port,
              name: `Microburst ${d.tag} (100x2k pkts)`,
              protocol: 'UDP',
              src_ip: d.src,
              dst_ip: d.dst,
              src_port: 1024,
              dst_port: dstPort,
              flows: Math.min(256, clientCount),
              dst_flows: Math.min(16, vipCount),
              src_port_count: Math.min(1024, srcPortCount),
              vm_op: vmOp,
              frame_size: 512,
              rate: Math.min(1000, Math.max(100, Math.round(bulkTargetMbps * 0.1))),
              unit: 'mbps',
              tx_mode: 'multi_burst',
              burst_pkts: 2000,
              burst_count: 100,
              ibg_us: 10000,
              flow_stats: 'basic',
              latency: false,
            },
            nextId - 1,
            d.port,
          ),
        );
      }
    }

    return created;
  }, [
    replaceExisting,
    existingStreams,
    selectedPorts,
    txPort,
    clientStartIp,
    vipStartIp,
    direction,
    addLatencyProbe,
    targetMbpsPerPort,
    disableBulkStats,
    frameProfile,
    protocol,
    dstPort,
    clientCount,
    vipCount,
    srcPortCount,
    dstPortCount,
    vmOp,
    vmCache,
    addMicroburst,
  ]);

  const canCompileNow = owned && writeable && !exceedsBackendCap;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="stress-wizard-title"
      >
        <div className="modal-head wizard-head">
          <div className="wizard-head-left">
            <div className="modal-icon live">
              <Flame size={19} aria-hidden="true" />
            </div>
            <div>
              <h2 id="stress-wizard-title">LB Stress Wizard</h2>
              <p className="modal-note">
                Pick a test goal, set your rate, and click Generate &amp; Compile — then press Start.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="icon-button tiny"
            aria-label="Close wizard"
            onClick={onCancel}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="wizard-body">
          {/* Step 1: Goal Cards */}
          <div>
            <div className="wizard-step-label">1. Pick a test goal</div>
            <div className="wizard-goals" role="radiogroup" aria-label="Stress test goal">
              {GOAL_CARDS.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  role="radio"
                  aria-checked={goal === card.id}
                  className={`wizard-goal-card ${goal === card.id ? 'active' : ''}`}
                  onClick={() => applyGoal(card.id)}
                >
                  <div className="wizard-goal-top">
                    <strong>{card.title}</strong>
                    <span className="pill pill-sm pill-muted mono">{card.badge}</span>
                  </div>
                  <span>{card.summary}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Step 2: 3 Essential Controls */}
          <div>
            <div className="wizard-step-label">2. Set rate, frame mix &amp; direction</div>
            <div className="fields three">
              <div className="field">
                <span>Target rate per Tx port</span>
                <div className="frame-size-row">
                  <div className="ep-rate-inline">
                    <input
                      aria-label="Wizard target rate"
                      type="number"
                      min={0.1}
                      step="any"
                      className="mono"
                      value={rateValue}
                      onChange={(e) => setRateValue(Number(e.target.value))}
                    />
                    <select
                      aria-label="Wizard rate unit"
                      value={rateUnit}
                      onChange={(e) => setRateUnit(e.target.value as RateUnitChoice)}
                    >
                      <option value="mbps">Mbps</option>
                      <option value="gbps">Gbps</option>
                      <option value="mpps">Mpps</option>
                    </select>
                  </div>
                  <div className="preset-group" role="group" aria-label="Quick rate presets">
                    {[
                      { label: '100M', unit: 'mbps' as const, val: 100 },
                      { label: '1G', unit: 'gbps' as const, val: 1 },
                      { label: '10G', unit: 'gbps' as const, val: 10 },
                      { label: '100G', unit: 'gbps' as const, val: 100 },
                      { label: '350G', unit: 'gbps' as const, val: 350 },
                    ].map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        className={`preset-btn mono ${rateUnit === p.unit && rateValue === p.val ? 'active' : ''}`}
                        onClick={() => {
                          setRateUnit(p.unit);
                          setRateValue(p.val);
                          if (p.unit === 'gbps' && p.val >= 50) setDisableBulkStats(true);
                        }}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <label className="field">
                <span>Frame profile</span>
                <select
                  aria-label="Wizard frame profile"
                  value={frameProfile}
                  onChange={(e) => setFrameProfile(e.target.value as FramePreset)}
                >
                  <option value="1500">1500 B Bulk (max Gbps)</option>
                  <option value="imix">IMIX Enterprise (64 / 576 / 1500 B)</option>
                  <option value="jumbo8900">Jumbo 8900 B (MTU 9000 + DSR safe)</option>
                  <option value="512">512 B Mid-Frame</option>
                  <option value="64">64 B Small-Frame Mpps</option>
                </select>
              </label>

              <label className="field">
                <span>Direction &amp; Tx port</span>
                <div className="ep-rate-inline">
                  <select
                    aria-label="Wizard direction"
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as DirectionChoice)}
                  >
                    <option value="unidir_dsr">Unidirectional (DSR)</option>
                    <option value="bidir">Bidirectional</option>
                  </select>
                  <select
                    aria-label="Wizard transmit port"
                    value={txPort}
                    onChange={(e) => setTxPort(Number(e.target.value))}
                  >
                    {portOptions.map((pid) => (
                      <option key={pid} value={pid}>
                        P{pid}
                      </option>
                    ))}
                  </select>
                </div>
              </label>
            </div>
          </div>

          {/* Step 3: Collapsible Advanced Settings */}
          <div className="wizard-adv-box">
            <button
              type="button"
              className="wizard-adv-toggle"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((v) => !v)}
            >
              {advancedOpen ? (
                <ChevronDown size={14} aria-hidden="true" />
              ) : (
                <ChevronRight size={14} aria-hidden="true" />
              )}
              <SlidersHorizontal size={13} aria-hidden="true" />
              <strong>Advanced flow, VIP &amp; VM settings</strong>
              <span className="mono-dim">
                {clientStartIp} (x{clientCount}) -&gt; {vipStartIp} (x{vipCount}) · sport x
                {srcPortCount} · {disableBulkStats ? 'STATS OFF' : 'Basic PG'}
              </span>
            </button>

            {advancedOpen && (
              <div className="wizard-adv-body">
                <div className="fields four">
                  <label className="field">
                    <span>Client start IPv4</span>
                    <input
                      aria-label="Wizard client start IP"
                      className="mono"
                      value={clientStartIp}
                      onChange={(e) => setClientStartIp(e.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>Client IP count (src VM)</span>
                    <input
                      aria-label="Wizard client count"
                      type="number"
                      min={1}
                      max={65536}
                      className="mono"
                      value={clientCount}
                      onChange={(e) => setClientCount(Number(e.target.value))}
                    />
                  </label>
                  <label className="field">
                    <span>Destination / VIP start IPv4</span>
                    <input
                      aria-label="Wizard VIP start IP"
                      className="mono"
                      value={vipStartIp}
                      onChange={(e) => setVipStartIp(e.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>VIP count (dst VM)</span>
                    <input
                      aria-label="Wizard VIP count"
                      type="number"
                      min={1}
                      max={4096}
                      className="mono"
                      value={vipCount}
                      onChange={(e) => setVipCount(Number(e.target.value))}
                    />
                  </label>
                </div>

                <div className="fields four">
                  <label className="field">
                    <span>L4 protocol</span>
                    <select
                      aria-label="Wizard L4 protocol"
                      value={protocol}
                      onChange={(e) => setProtocol(e.target.value as 'UDP' | 'TCP')}
                    >
                      <option value="UDP">UDP</option>
                      <option value="TCP">TCP</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>Src port sweep (1-64,512)</span>
                    <input
                      aria-label="Wizard src port count"
                      type="number"
                      min={1}
                      max={64512}
                      className="mono"
                      value={srcPortCount}
                      onChange={(e) => setSrcPortCount(Number(e.target.value))}
                    />
                  </label>
                  <label className="field">
                    <span>Dst port &amp; sweep count</span>
                    <div className="ep-rate-inline">
                      <input
                        aria-label="Wizard dst port"
                        type="number"
                        min={1}
                        max={65535}
                        className="mono"
                        value={dstPort}
                        onChange={(e) => setDstPort(Number(e.target.value))}
                      />
                      <input
                        aria-label="Wizard dst port count"
                        type="number"
                        min={1}
                        max={1024}
                        className="mono"
                        value={dstPortCount}
                        onChange={(e) => setDstPortCount(Number(e.target.value))}
                      />
                    </div>
                  </label>
                  <label className="field">
                    <span>VM sweep &amp; pre-cache</span>
                    <div className="ep-rate-inline">
                      <select
                        aria-label="Wizard VM op"
                        value={vmOp}
                        onChange={(e) => setVmOp(e.target.value as VmOp)}
                      >
                        <option value="random">Random</option>
                        <option value="inc">Sequential</option>
                      </select>
                      <select
                        aria-label="Wizard VM cache"
                        value={vmCache}
                        onChange={(e) => setVmCache(Number(e.target.value))}
                      >
                        <option value={0}>No cache</option>
                        <option value={255}>Cache 255</option>
                        <option value={1024}>Cache 1024</option>
                        <option value={4096}>Cache 4096</option>
                      </select>
                    </div>
                  </label>
                </div>

                <div className="wizard-checks">
                  <label className="check-inline">
                    <input
                      type="checkbox"
                      checked={disableBulkStats}
                      onChange={(e) => setDisableBulkStats(e.target.checked)}
                    />
                    <span>Disable PG flow-stats on bulk streams (max 100G-400G)</span>
                  </label>
                  <label className="check-inline">
                    <input
                      type="checkbox"
                      checked={addLatencyProbe}
                      onChange={(e) => setAddLatencyProbe(e.target.checked)}
                    />
                    <span>Add parallel 1,000 pps EF latency probe (128 B · low RX CPU)</span>
                  </label>
                  <label className="check-inline">
                    <input
                      type="checkbox"
                      checked={addMicroburst}
                      onChange={(e) => setAddMicroburst(e.target.checked)}
                    />
                    <span>Add periodic microburst stream (B5 RX ring stress)</span>
                  </label>
                  <label className="check-inline">
                    <input
                      type="checkbox"
                      checked={replaceExisting}
                      onChange={(e) => setReplaceExisting(e.target.checked)}
                    />
                    <span>Replace existing traffic matrix</span>
                  </label>
                </div>
              </div>
            )}
          </div>

          <div className="confirm-spec">
            <div>
              <span>Will create</span>
              <strong className="mono">
                {builtPreview.length} STL {builtPreview.length === 1 ? 'stream' : 'streams'} ·{' '}
                {formatBitrate(targetMbpsPerPort * 1e6)} (~{estimatedMppsPerPort.toFixed(2)} Mpps)
              </strong>
            </div>
            <div>
              <span>Flow entropy</span>
              <strong className="mono">
                {compact(flowSpace)} 5-tuples ({clientStartIp} x{clientCount} -&gt; {vipStartIp} x
                {vipCount})
              </strong>
            </div>
          </div>

          {exceedsBackendCap && (
            <div className="bgp-notice">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>
                Target ({formatBitrate(targetMbpsPerPort * 1e6)}) exceeds this host&apos;s{' '}
                <code>TREX_GUI_MAX_MBPS</code> ({limits.mbps.toLocaleString()} Mbps). On a 400G
                host launch with <code>TREX_GUI_MAX_MBPS=400000</code>, or{' '}
                <button
                  type="button"
                  className="link-inline"
                  onClick={() => {
                    setRateUnit('mbps');
                    setRateValue(limits.mbps);
                  }}
                >
                  fit to {limits.mbps.toLocaleString()} Mbps
                </button>
                .
              </span>
            </div>
          )}
        </div>

        <div className="modal-actions">
          <button type="button" className="button" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="button"
            onClick={() => onGenerate(builtPreview, replaceExisting, false)}
          >
            Add to matrix
          </button>
          <button
            type="button"
            className="button primary"
            disabled={!canCompileNow}
            title={
              !owned
                ? 'Acquire ports first to compile immediately'
                : exceedsBackendCap
                  ? 'Fit rate within backend cap to compile on this host'
                  : 'Generate streams and compile immediately'
            }
            onClick={() => onGenerate(builtPreview, replaceExisting, true)}
          >
            <Layers3 size={14} aria-hidden="true" />
            <span>Generate &amp; Compile</span>
          </button>
        </div>
      </div>
    </div>
  );
}
