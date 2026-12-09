import type { Mode, Stream } from './types';
import { normalizeStream } from './api';

export interface TrafficPreset {
  id: string;
  mode: Mode;
  category: 'Core' | 'QoS & Encap' | 'Burst' | 'IPv6' | 'Multicast' | 'Stateful';
  title: string;
  summary: string;
  build: (ports: number[]) => Partial<Stream>[];
}

export const TRAFFIC_PRESETS: TrafficPreset[] = [
  {
    id: 'stl-imix',
    mode: 'STL',
    category: 'Core',
    title: 'IMIX Standard (3 streams)',
    summary: '64 B (58%) + 576 B (33%) + 1500 B (9%) IPv4 UDP mix',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      return [
        { name: 'IMIX · 64 B UDP (58%)', port: p0, frame_size: 64, rate: 580, unit: 'pps', protocol: 'UDP', latency: true },
        { name: 'IMIX · 576 B UDP (33%)', port: p0, frame_size: 576, rate: 330, unit: 'pps', protocol: 'UDP', latency: false },
        { name: 'IMIX · 1500 B UDP (9%)', port: p0, frame_size: 1500, rate: 90, unit: 'pps', protocol: 'UDP', latency: false },
      ];
    },
  },
  {
    id: 'stl-bidir-udp',
    mode: 'STL',
    category: 'Core',
    title: 'Bidirectional UDP Latency (2 streams)',
    summary: 'P0 ↔ P1 128 B UDP with PG latency & jitter',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      const p1 = ports[1] ?? p0;
      return [
        { name: 'UDP probe · P0 → P1', port: p0, src_ip: '10.0.0.2', dst_ip: '20.0.0.2', frame_size: 128, rate: 1000, protocol: 'UDP', latency: true },
        { name: 'UDP probe · P1 → P0', port: p1, src_ip: '20.0.0.2', dst_ip: '10.0.0.2', frame_size: 128, rate: 1000, protocol: 'UDP', latency: true },
      ];
    },
  },
  {
    id: 'stl-icmp-ping',
    mode: 'STL',
    category: 'Core',
    title: 'ICMPv4 Ping / Reachability',
    summary: '64 B Echo Request (Type 8 / Code 0), 100 pps',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      return [
        { name: 'ICMPv4 Echo Request', port: p0, protocol: 'ICMP', icmp_type: 8, icmp_code: 0, frame_size: 64, rate: 100, latency: true },
      ];
    },
  },
  {
    id: 'stl-10g-line-rate',
    mode: 'STL',
    category: 'Core',
    title: '100% Line-Rate Throughput (2 streams)',
    summary: 'Bidirectional 1500 B UDP @ 100% port line rate',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      const p1 = ports[1] ?? p0;
      return [
        { name: '100% Line Rate · P0 → P1', port: p0, src_ip: '10.0.0.2', dst_ip: '20.0.0.2', frame_size: 1500, rate: 100, unit: 'percent', protocol: 'UDP', latency: false },
        { name: '100% Line Rate · P1 → P0', port: p1, src_ip: '20.0.0.2', dst_ip: '10.0.0.2', frame_size: 1500, rate: 100, unit: 'percent', protocol: 'UDP', latency: false },
      ];
    },
  },
  {
    id: 'stl-jumbo',
    mode: 'STL',
    category: 'Core',
    title: 'Jumbo Frame 9000 B (2 streams)',
    summary: 'Bidirectional 9000 B UDP throughput check',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      const p1 = ports[1] ?? p0;
      return [
        { name: 'Jumbo 9000 B · P0 → P1', port: p0, src_ip: '10.0.0.2', dst_ip: '20.0.0.2', frame_size: 9000, rate: 50, unit: 'mbps', protocol: 'UDP', latency: false },
        { name: 'Jumbo 9000 B · P1 → P0', port: p1, src_ip: '20.0.0.2', dst_ip: '10.0.0.2', frame_size: 9000, rate: 50, unit: 'mbps', protocol: 'UDP', latency: false },
      ];
    },
  },
  {
    id: 'stl-tcp-sweep',
    mode: 'STL',
    category: 'Core',
    title: 'TCP SYN Flow Sweep (256 flows)',
    summary: '256 sequential source IPs to TCP port 443',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      return [
        { name: 'TCP SYN 256-flow sweep', port: p0, protocol: 'TCP', dst_port: 443, flows: 256, frame_size: 128, rate: 2000, latency: false },
      ];
    },
  },
  {
    id: 'stl-qos-roce',
    mode: 'STL',
    category: 'QoS & Encap',
    title: 'QoS EF + RoCEv2 ECN (2 streams)',
    summary: 'DSCP 26 (AF31) + ECT(0) & DSCP 46 (EF) marking check',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      const p1 = ports[1] ?? p0;
      return [
        {
          name: 'QoS · AF31/ECT(0) RoCEv2',
          port: p0,
          protocol: 'UDP',
          src_ip: '10.0.0.2',
          dst_ip: '20.0.0.2',
          dst_port: 4791,
          dscp: 26,
          ecn: 2,
          ttl: 64,
          frame_size: 1024,
          rate: 1000,
          latency: true,
        },
        {
          name: 'QoS · EF(46) Low-Latency',
          port: p1,
          protocol: 'UDP',
          src_ip: '20.0.0.2',
          dst_ip: '10.0.0.2',
          dst_port: 5060,
          dscp: 46,
          ecn: 0,
          ttl: 64,
          frame_size: 128,
          rate: 1000,
          latency: true,
        },
      ];
    },
  },
  {
    id: 'stl-qinq',
    mode: 'STL',
    category: 'QoS & Encap',
    title: '802.1ad QinQ Double-Tagged',
    summary: 'Outer S-Tag 100 (0x88a8) + Inner C-Tag 200 (0x8100), TTL 32',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      return [
        {
          name: 'QinQ · S100 / C200',
          port: p0,
          protocol: 'UDP',
          src_ip: '10.0.0.2',
          dst_ip: '20.0.0.2',
          outer_vlan: 100,
          vlan: 200,
          dscp: 34,
          ecn: 0,
          ttl: 32,
          frame_size: 128,
          rate: 1000,
          latency: true,
        },
      ];
    },
  },
  {
    id: 'stl-vxlan',
    mode: 'STL',
    category: 'QoS & Encap',
    title: 'VXLAN Fabric Overlay (VNI 10100)',
    summary: 'Outer VTEP 10.0.0.2→20.0.0.2 UDP 4789 · Inner 10.10.0.2→10.20.0.2',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      return [
        {
          name: 'VXLAN · VNI 10100 Overlay',
          port: p0,
          protocol: 'UDP',
          src_ip: '10.10.0.2',
          dst_ip: '10.20.0.2',
          dscp: 46,
          ecn: 2,
          ttl: 64,
          vxlan_enabled: true,
          vxlan_vni: 10100,
          vxlan_src_ip: '10.0.0.2',
          vxlan_dst_ip: '20.0.0.2',
          vxlan_udp_port: 4789,
          vxlan_src_port: 49152,
          vxlan_dscp: 26,
          vxlan_ecn: 2,
          vxlan_ttl: 64,
          vxlan_inner_src_mac: '02:00:10:00:00:02',
          vxlan_inner_dst_mac: '02:00:20:00:00:02',
          frame_size: 192,
          rate: 1000,
          latency: true,
        },
      ];
    },
  },
  {
    id: 'stl-microburst',
    mode: 'STL',
    category: 'Burst',
    title: 'Microburst Buffer Stress (Multi-Burst)',
    summary: '10 bursts × 500 pkts @ 10k pps, 100 ms IBG',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      return [
        {
          name: 'Microburst · 10×500 pkts',
          port: p0,
          protocol: 'UDP',
          frame_size: 512,
          rate: 10000,
          unit: 'pps',
          tx_mode: 'multi_burst',
          burst_pkts: 500,
          burst_count: 10,
          ibg_us: 100_000,
          isg_us: 0,
          latency: true,
        },
      ];
    },
  },
  {
    id: 'stl-single-burst',
    mode: 'STL',
    category: 'Burst',
    title: 'Single Burst Counter Proof',
    summary: 'Exact 2,000-packet burst @ 5,000 pps for drop check',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      return [
        {
          name: 'Single burst · 2,000 pkts',
          port: p0,
          protocol: 'UDP',
          frame_size: 128,
          rate: 5000,
          unit: 'pps',
          tx_mode: 'single_burst',
          total_pkts: 2000,
          isg_us: 0,
          latency: true,
        },
      ];
    },
  },
  {
    id: 'stl-multicast',
    mode: 'STL',
    category: 'Multicast',
    title: 'Multicast UDP (239.1.1.1)',
    summary: 'Pairs with IGMPv2 Join 239.1.1.1 on UDP port 5001',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      return [
        {
          name: 'Multicast UDP · 239.1.1.1',
          port: p0,
          protocol: 'UDP',
          src_ip: '10.0.0.2',
          dst_ip: '239.1.1.1',
          dst_port: 5001,
          frame_size: 256,
          rate: 500,
          latency: true,
        },
      ];
    },
  },
  {
    id: 'stl-ipv6-udp',
    mode: 'STL',
    category: 'IPv6',
    title: 'IPv6 UDP Baseline (2 streams)',
    summary: 'ULA fd00:10::2 ↔ fd00:20::2, 128 B UDP',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      const p1 = ports[1] ?? p0;
      return [
        { name: 'IPv6 UDP · P0 → P1', port: p0, ip_version: 6, protocol: 'UDP', src_ip: 'fd00:10::2', dst_ip: 'fd00:20::2', frame_size: 128, rate: 1000, latency: true },
        { name: 'IPv6 UDP · P1 → P0', port: p1, ip_version: 6, protocol: 'UDP', src_ip: 'fd00:20::2', dst_ip: 'fd00:10::2', frame_size: 128, rate: 1000, latency: true },
      ];
    },
  },
  {
    id: 'stl-icmpv6',
    mode: 'STL',
    category: 'IPv6',
    title: 'IPv6 ICMPv6 Echo Request',
    summary: '2001:db8:1::2 → 2001:db8:2::2, Type 128 / Code 0',
    build: (ports) => {
      const p0 = ports[0] ?? 0;
      return [
        {
          name: 'ICMPv6 Echo Request',
          port: p0,
          ip_version: 6,
          protocol: 'ICMPv6',
          icmp_type: 128,
          icmp_code: 0,
          src_ip: '2001:db8:1::2',
          dst_ip: '2001:db8:2::2',
          frame_size: 128,
          flows: 1,
          rate: 100,
          latency: true,
        },
      ];
    },
  },
  {
    id: 'astf-http-small',
    mode: 'ASTF',
    category: 'Stateful',
    title: 'HTTP Small (1 KiB)',
    summary: '100 CPS · 1 client IP (single-subnet safe) · 1 KiB response',
    build: () => [
      { name: 'HTTP Small 1 KiB', protocol: 'TCP', latency: false, cps: 100, flows: 1, response_bytes: 1024, dst_port: 80 },
    ],
  },
  {
    id: 'astf-http-medium',
    mode: 'ASTF',
    category: 'Stateful',
    title: 'HTTP Medium (16 KiB)',
    summary: '50 CPS · 1 client IP · 16,384 B TCP response',
    build: () => [
      { name: 'HTTP Medium 16 KiB', protocol: 'TCP', latency: false, cps: 50, flows: 1, response_bytes: 16384, dst_port: 8080 },
    ],
  },
  {
    id: 'astf-http-heavy',
    mode: 'ASTF',
    category: 'Stateful',
    title: 'HTTP Heavy (64 KiB · ~10 Mbps)',
    summary: '20 CPS · 16 client IPs · 64 KiB response (~10.5 Mbps L7)',
    build: () => [
      { name: 'HTTP Heavy 64 KiB', protocol: 'TCP', latency: false, cps: 20, flows: 16, response_bytes: 65536, dst_port: 8443 },
    ],
  },
  {
    id: 'astf-http-100m',
    mode: 'ASTF',
    category: 'Stateful',
    title: 'HTTP Throughput (~100 Mbps L7)',
    summary: '191 CPS · 64 KiB response (~100 Mbps L7 / ~106 Mbps L1)',
    build: () => [
      { name: 'HTTP ~100 Mbps (64 KiB)', protocol: 'TCP', latency: false, cps: 191, flows: 64, response_bytes: 65536, dst_port: 8081 },
    ],
  },
  {
    id: 'astf-http-1g',
    mode: 'ASTF',
    category: 'Stateful',
    title: 'HTTP Throughput (~1 Gbps L7)',
    summary: '477 CPS · 256 KiB response (~1.0 Gbps L7 / ~1.06 Gbps L1)',
    build: () => [
      { name: 'HTTP ~1 Gbps (256 KiB)', protocol: 'TCP', latency: false, cps: 477, flows: 128, response_bytes: 262144, dst_port: 8082 },
    ],
  },
  {
    id: 'astf-multi-app-mix',
    mode: 'ASTF',
    category: 'Stateful',
    title: 'Multi-App Mix (3 templates)',
    summary: 'HTTP Small 1 KiB (:80) + API 16 KiB (:8080) + Bulk 64 KiB (:8443)',
    build: () => [
      { name: 'Web Small 1 KiB', protocol: 'TCP', latency: false, cps: 80, flows: 16, response_bytes: 1024, dst_port: 80 },
      { name: 'API Medium 16 KiB', protocol: 'TCP', latency: false, cps: 40, flows: 16, response_bytes: 16384, dst_port: 8080 },
      { name: 'Bulk Heavy 64 KiB', protocol: 'TCP', latency: false, cps: 25, flows: 16, response_bytes: 65536, dst_port: 8443 },
    ],
  },
];

export function instantiatePreset(
  preset: TrafficPreset,
  existing: Stream[],
  selectedPorts: number[],
  replace: boolean,
): Stream[] {
  const baseList = replace ? [] : existing;
  let nextId = Math.max(0, ...baseList.map((s) => s.id)) + 1;
  let nextPg = Math.max(1000, ...baseList.map((s) => s.pg_id)) + 1;
  const usedAstfPorts = new Set(baseList.map((s) => s.dst_port));

  const created = preset.build(selectedPorts).map((partial) => {
    let dstPort = partial.dst_port ?? 80;
    if (preset.mode === 'ASTF') {
      while (usedAstfPorts.has(dstPort) && dstPort < 65535) dstPort += 1;
      usedAstfPorts.add(dstPort);
    }
    const stream = normalizeStream(
      {
        ...partial,
        id: nextId,
        pg_id: nextPg,
        dst_port: dstPort,
      },
      nextId,
      partial.port ?? selectedPorts[0] ?? 0,
    );
    nextId += 1;
    nextPg += 1;
    return stream;
  });

  return [...baseList, ...created];
}
