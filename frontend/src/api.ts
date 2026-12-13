import type { EndpointGroup, Mode, Packet, Snapshot, Stream } from './types';

export const DEFAULT_PACKET: Packet = {
  name: 'IPv4 UDP baseline',
  ports: [0, 1],
  ip_version: 4,
  protocol: 'UDP',
  src_ip: '10.0.0.2',
  dst_ip: '20.0.0.2',
  src_port: 1025,
  dst_port: 80,
  icmp_type: 8,
  icmp_code: 0,
  frame_size: 128,
  vlan: null,
  outer_vlan: null,
  dscp: 0,
  ecn: 0,
  ttl: 64,
  src_mac: null,
  dst_mac: null,
  vxlan_enabled: false,
  vxlan_vni: 10000,
  vxlan_src_ip: null,
  vxlan_dst_ip: null,
  vxlan_udp_port: 4789,
  vxlan_src_port: 49152,
  vxlan_dscp: 0,
  vxlan_ecn: 0,
  vxlan_ttl: 64,
  vxlan_inner_src_mac: null,
  vxlan_inner_dst_mac: null,
  flows: 1,
  dst_flows: 1,
  src_port_count: 1,
  dst_port_count: 1,
  vm_op: 'inc',
  vm_cache_size: 0,
  flow_stats: 'latency',
  rate: 1000,
  unit: 'pps',
  tx_mode: 'continuous',
  total_pkts: 1000,
  burst_pkts: 100,
  burst_count: 10,
  ibg_us: 100_000,
  isg_us: 0,
  duration: 10,
  latency: true,
  cps: 100,
  response_bytes: 1024,
};

export function normalizeEndpointGroup(
  raw: Partial<EndpointGroup>,
  fallbackId = 1,
  fallbackPort = 0,
): EndpointGroup {
  return {
    id: fallbackId,
    name: `Port ${fallbackPort} hosts`,
    port: fallbackPort,
    ip_version: 4,
    base_ip: fallbackPort % 2 === 1 ? '20.0.0.2' : '10.0.0.2',
    count: 1,
    gateway: fallbackPort % 2 === 1 ? '20.0.0.1' : '10.0.0.1',
    vlan: null,
    outer_vlan: null,
    mac: null,
    vtep_ip: null,
    vni: null,
    igmp_group: null,
    ...raw,
  };
}

export function seedEndpointGroups(ports: number[] = [0, 1]): EndpointGroup[] {
  const p0 = ports[0] ?? 0;
  const p1 = ports[1] ?? (p0 === 0 ? 1 : 0);
  return [
    normalizeEndpointGroup(
      {
        id: 1,
        name: `Client subnet (P${p0})`,
        port: p0,
        base_ip: '10.0.0.2',
        gateway: '10.0.0.1',
        count: 1,
      },
      1,
      p0,
    ),
    normalizeEndpointGroup(
      {
        id: 2,
        name: `Server subnet (P${p1})`,
        port: p1,
        base_ip: '20.0.0.2',
        gateway: '20.0.0.1',
        count: 1,
      },
      2,
      p1,
    ),
  ];
}

export const DSCP_NAMES: Record<number, string> = {
  0: 'CS0',
  8: 'CS1',
  10: 'AF11',
  18: 'AF21',
  26: 'AF31',
  32: 'CS4',
  34: 'AF41',
  40: 'CS5',
  46: 'EF',
  48: 'CS6',
  56: 'CS7',
};

export function formatDscpLabel(dscp: number): string {
  return DSCP_NAMES[dscp] ? `${DSCP_NAMES[dscp]}(${dscp})` : `DSCP${dscp}`;
}

export function formatEcnLabel(ecn: number): string {
  return ['Not-ECT', 'ECT(1)', 'ECT(0)', 'CE'][ecn] ?? String(ecn);
}

export function normalizeStream(raw: Partial<Stream>, fallbackId = 1, fallbackPort = 0): Stream {
  const merged = {
    ...DEFAULT_PACKET,
    id: fallbackId,
    port: fallbackPort,
    pg_id: 1000 + fallbackId,
    enabled: true,
    ...raw,
  };
  const fs = raw.flow_stats ?? (merged.latency ? 'latency' : 'basic');
  return {
    ...merged,
    flow_stats: fs,
    latency: fs === 'latency',
  };
}

export function computeFlowSpace(
  stream: Pick<Stream, 'flows' | 'dst_flows' | 'src_port_count' | 'dst_port_count' | 'protocol'>,
): number {
  const src = Math.max(1, stream.flows || 1);
  const dst = Math.max(1, stream.dst_flows || 1);
  const l4 = stream.protocol === 'UDP' || stream.protocol === 'TCP';
  const sp = l4 ? Math.max(1, stream.src_port_count || 1) : 1;
  const dp = l4 ? Math.max(1, stream.dst_port_count || 1) : 1;
  return src * dst * sp * dp;
}

export function seedStreams(mode: Mode): Stream[] {
  if (mode === 'STL') {
    return [
      normalizeStream(
        {
          id: 1,
          port: 0,
          pg_id: 1001,
          name: 'UDP / client to server',
        },
        1,
        0,
      ),
      normalizeStream(
        {
          id: 2,
          port: 1,
          pg_id: 1002,
          name: 'UDP / server to client',
          src_ip: '20.0.0.2',
          dst_ip: '10.0.0.2',
        },
        2,
        1,
      ),
    ];
  }
  return [
    normalizeStream(
      {
        id: 1,
        port: 0,
        pg_id: 1001,
        name: 'TCP application 1',
        protocol: 'TCP',
        latency: false,
        flows: 1,
      },
      1,
      0,
    ),
  ];
}

export const INITIAL_SNAPSHOT: Snapshot = {
  connected: false,
  driver: 'demo',
  mode: 'STL',
  live_enabled: false,
  engine_control: false,
  engine: 'Not connected',
  version: '3.08',
  running: false,
  ports: [],
  owned: [],
  profile: null,
  metrics: null,
  raw: null,
  history: [],
  events: [],
  last_result: 'No test run in this session',
  sample_time: 0,
  port_stats: [],
  stream_stats: [],
  memberships: [],
  arp_schedules: [],
  limits: { pps: 14880952, mbps: 10000, percent: 100, duration: 300 },
};

export async function request<T = Snapshot>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(
    `/api/${path}`,
    body === undefined
      ? undefined
      : {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-TRex-Workbench': '1',
          },
          body: JSON.stringify(body),
        },
  );
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error(`HTTP ${response.status} from /api/${path}`);
  }
  if (!response.ok) {
    const detail = (data as { detail?: unknown })?.detail;
    if (typeof detail === 'string') throw new Error(detail);
    if (Array.isArray(detail) && detail.length > 0) {
      const first = detail[0] as { msg?: string };
      const msg = first?.msg ?? JSON.stringify(detail);
      throw new Error(msg.replace(/^Value error,\s*/i, ''));
    }
    throw new Error(JSON.stringify(detail ?? data));
  }
  return data as T;
}

export function downloadJson(data: unknown, filename: string): void {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function compact(value: number | null | undefined, unit = ''): string {
  if (value == null || Number.isNaN(value)) return '—';
  return `${new Intl.NumberFormat('en', {
    notation: 'compact',
    maximumFractionDigits: 2,
  }).format(value)}${unit}`;
}

export function formatNumber(value: number | null | undefined, scale = 1, maxFrac = 2): string {
  if (value == null || Number.isNaN(value)) return '—';
  return new Intl.NumberFormat('en', { maximumFractionDigits: maxFrac }).format(value / scale);
}

export function formatBitrate(bps: number | null | undefined): string {
  if (bps == null || Number.isNaN(bps)) return '—';
  if (bps <= 0) return '0.00 Mbps';
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(2)} Gbps`;
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(2)} Mbps`;
  if (bps >= 1e3) return `${(bps / 1e3).toFixed(1)} Kbps`;
  return `${bps.toFixed(0)} bps`;
}

export function formatClock(epochSeconds: number): string {
  if (!epochSeconds) return '—';
  return new Date(epochSeconds * 1000).toLocaleTimeString([], { hour12: false });
}

export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return mins > 0 ? `${mins}m ${rem.toString().padStart(2, '0')}s` : `${rem}s`;
}

export function estimateStreamPps(stream: Stream, portSpeedGbps = 10): number {
  const wireBytes = stream.frame_size + 20;
  if (stream.unit === 'pps') return stream.rate;
  const bps = stream.unit === 'mbps' ? stream.rate * 1e6 : (stream.rate / 100) * portSpeedGbps * 1e9;
  return bps / (wireBytes * 8);
}

export function estimateStreamL1Mbps(stream: Stream, portSpeedGbps = 10): number {
  const wireBytes = stream.frame_size + 20;
  if (stream.unit === 'mbps') return stream.rate;
  if (stream.unit === 'percent') return (stream.rate / 100) * portSpeedGbps * 1000;
  return (stream.rate * wireBytes * 8) / 1e6;
}

export function estimateStreamL2Mbps(stream: Stream, portSpeedGbps = 10): number {
  const l1 = estimateStreamL1Mbps(stream, portSpeedGbps);
  const wireBytes = stream.frame_size + 20;
  return wireBytes > 0 ? l1 * (stream.frame_size / wireBytes) : 0;
}

export function estimateAstfL7Mbps(stream: Pick<Stream, 'cps' | 'response_bytes'>): number {
  const cps = Number.isFinite(stream.cps) ? Math.max(0, stream.cps) : 0;
  const resp = Number.isFinite(stream.response_bytes) ? Math.max(0, stream.response_bytes) : 0;
  // 34-byte HTTP GET request + configured HTTP response payload per transaction
  return (cps * (resp + 34) * 8) / 1e6;
}

export function estimateAstfL1Mbps(stream: Pick<Stream, 'cps' | 'response_bytes'>): number {
  const cps = Number.isFinite(stream.cps) ? Math.max(0, stream.cps) : 0;
  const resp = Number.isFinite(stream.response_bytes) ? Math.max(0, stream.response_bytes) : 0;
  // Approximate wire bytes per TCP transaction: 3-way handshake + GET + ceil(resp/1448) data segs + ACKs + FINs
  const dataSegs = Math.max(1, Math.ceil(resp / 1448));
  const dataWireBytes = resp + dataSegs * (54 + 4 + 20); // Eth+IP+TCP(54) + FCS(4) + IFG/Preamble(20)
  const ctrlWireBytes = (6 + Math.ceil(dataSegs / 2)) * (64 + 20) + (34 + 54 + 4 + 20);
  return (cps * (dataWireBytes + ctrlWireBytes) * 8) / 1e6;
}

export function estimateBurstDurationSec(stream: Stream, portSpeedGbps = 10): number | null {
  if (stream.tx_mode === 'continuous') return null;
  const pps = Math.max(1e-6, estimateStreamPps(stream, portSpeedGbps));
  const isgSec = stream.isg_us / 1e6;
  if (stream.tx_mode === 'single_burst') {
    return isgSec + stream.total_pkts / pps;
  }
  const activeSec = (stream.burst_pkts / pps) * stream.burst_count;
  const gapSec = (stream.ibg_us / 1e6) * Math.max(0, stream.burst_count - 1);
  return isgSec + activeSec + gapSec;
}

export function minFrameBytes(
  stream: Pick<Stream, 'ip_version' | 'vlan' | 'protocol'> & {
    outer_vlan?: number | null;
    vxlan_enabled?: boolean;
  },
): number {
  const outerL2 = 14 + (stream.outer_vlan ? 4 : 0) + (stream.vlan ? 4 : 0);
  const encap = stream.vxlan_enabled ? 50 : 0; // 20 outer IPv4 + 8 UDP + 8 VXLAN + 14 inner Ether
  const l3 = stream.ip_version === 6 ? 40 : 20;
  const l4 = stream.protocol === 'TCP' ? 20 : 8;
  const fcs = 4;
  return Math.max(64, outerL2 + encap + l3 + l4 + fcs);
}

export function calculatePayloadBytes(
  stream: Pick<Stream, 'frame_size' | 'ip_version' | 'vlan' | 'protocol'> & {
    outer_vlan?: number | null;
    vxlan_enabled?: boolean;
  },
): number {
  const outerL2 = 14 + (stream.outer_vlan ? 4 : 0) + (stream.vlan ? 4 : 0);
  const encap = stream.vxlan_enabled ? 50 : 0;
  const l3 = stream.ip_version === 6 ? 40 : 20;
  const l4 = stream.protocol === 'TCP' ? 20 : 8;
  const fcs = 4;
  return Math.max(0, stream.frame_size - fcs - outerL2 - encap - l3 - l4);
}
