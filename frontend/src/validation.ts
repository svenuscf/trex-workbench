import type { EndpointGroup, Limits, Mode, Port, Stream, ValidationIssue } from './types';
import { minFrameBytes } from './api';

const MAC_RE = /^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$/;

export function isValidMac(value: string | null | undefined): boolean {
  if (!value || !value.trim()) return true;
  return MAC_RE.test(value.trim());
}

interface SubnetV4 {
  label: string;
  base: number;
  mask: number;
}

const LAB_SUBNETS_V4: SubnetV4[] = [
  { label: '10.0.0.0/8', base: ipv4ToInt('10.0.0.0')!, mask: 0xff000000 >>> 0 },
  { label: '172.16.0.0/12', base: ipv4ToInt('172.16.0.0')!, mask: 0xfff00000 >>> 0 },
  { label: '20.0.0.0/24', base: ipv4ToInt('20.0.0.0')!, mask: 0xffffff00 >>> 0 },
  { label: '198.18.0.0/15', base: ipv4ToInt('198.18.0.0')!, mask: 0xfffe0000 >>> 0 },
  { label: '192.0.2.0/24', base: ipv4ToInt('192.0.2.0')!, mask: 0xffffff00 >>> 0 },
  { label: '198.51.100.0/24', base: ipv4ToInt('198.51.100.0')!, mask: 0xffffff00 >>> 0 },
  { label: '203.0.113.0/24', base: ipv4ToInt('203.0.113.0')!, mask: 0xffffff00 >>> 0 },
];

const MGMT_SUBNET_V4: SubnetV4 = {
  label: '192.168.0.0/16',
  base: ipv4ToInt('192.168.0.0')!,
  mask: 0xffff0000 >>> 0,
};

const MCAST_V4: SubnetV4 = {
  label: '239.0.0.0/8',
  base: ipv4ToInt('239.0.0.0')!,
  mask: 0xff000000 >>> 0,
};

interface SubnetV6 {
  label: string;
  prefix: bigint;
  prefixLen: number;
}

const LAB_SUBNETS_V6: SubnetV6[] = [
  { label: 'fd00::/8', prefix: ipv6ToBigInt('fd00::')!, prefixLen: 8 },
  { label: '2001:db8::/32', prefix: ipv6ToBigInt('2001:db8::')!, prefixLen: 32 },
];

const MCAST_V6: SubnetV6 = {
  label: 'ff05::/16',
  prefix: ipv6ToBigInt('ff05::')!,
  prefixLen: 16,
};

export function ipv4ToInt(value: string): number | null {
  const trimmed = value.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    result = ((result << 8) | n) >>> 0;
  }
  return result;
}

export function ipv6ToBigInt(value: string): bigint | null {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed.includes('.')) return null;
  const halves = trimmed.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (halves.length === 2 && missing < 1) return null;
  const groups = halves.length === 2 ? [...left, ...Array<string>(missing).fill('0'), ...right] : left;
  if (groups.length !== 8) return null;
  let result = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    result = (result << 16n) | BigInt(parseInt(g, 16));
  }
  return result;
}

function inSubnetV4(ip: number, subnet: SubnetV4): boolean {
  return ((ip & subnet.mask) >>> 0) === subnet.base;
}

function inSubnetV6(ip: bigint, subnet: SubnetV6): boolean {
  const shift = BigInt(128 - subnet.prefixLen);
  return (ip >> shift) === (subnet.prefix >> shift);
}

export function validateMulticastGroup(group: string): string | null {
  const ip = ipv4ToInt(group);
  if (ip === null) return 'Enter a valid IPv4 multicast address (239.0.0.0/8).';
  if (!inSubnetV4(ip, MCAST_V4)) return 'IGMPv2 group must be within 239.0.0.0/8.';
  return null;
}

export interface PortBudget {
  port: number;
  speedGbps: number;
  pctOfLine: number;
  ratio: number;
  streamCount: number;
}

export function computePortBudgets(
  streams: Stream[],
  ports: Port[] = [],
  limits: Limits = { pps: 14880952, mbps: 10000, percent: 100, duration: 300 },
): PortBudget[] {
  const speedMap = new Map(ports.map((p) => [p.id, p.speed || 10]));
  const map = new Map<number, { pctOfLine: number; unitRatio: number; streamCount: number }>();
  const effectiveSpeed = (raw: number) =>
    limits.mbps > 10000 ? Math.max(raw, limits.mbps / 1000) : raw;
  for (const stream of streams) {
    if (!stream.enabled) continue;
    const speedGbps = effectiveSpeed(speedMap.get(stream.port) ?? 10);
    const rateVal = Number.isFinite(stream.rate) ? stream.rate : 0;
    const pct =
      stream.unit === 'percent'
        ? rateVal
        : stream.unit === 'mbps'
          ? (rateVal / (speedGbps * 1000)) * 100
          : ((rateVal * (stream.frame_size + 20) * 8) / (speedGbps * 1e9)) * 100;
    const cap = limits[stream.unit] || 1;
    const prev = map.get(stream.port) ?? { pctOfLine: 0, unitRatio: 0, streamCount: 0 };
    prev.pctOfLine += pct;
    prev.unitRatio += rateVal / cap;
    prev.streamCount += 1;
    map.set(stream.port, prev);
  }
  return Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([port, data]) => {
      const speedGbps = effectiveSpeed(speedMap.get(port) ?? 10);
      const pctCap = limits.percent || 100;
      return {
        port,
        speedGbps,
        pctOfLine: data.pctOfLine,
        ratio: Math.max(data.pctOfLine / pctCap, data.unitRatio),
        streamCount: data.streamCount,
      };
    });
}

export function validateProfile(params: {
  mode: Mode;
  streams: Stream[];
  selectedPorts: number[];
  ports: Port[];
  duration: number;
  continuous: boolean;
  limits?: Limits;
}): ValidationIssue[] {
  const {
    mode,
    streams,
    selectedPorts,
    ports,
    duration,
    continuous,
    limits = { pps: 14880952, mbps: 10000, percent: 100, duration: 300 },
  } = params;
  const effectiveLimits = limits;
  const issues: ValidationIssue[] = [];
  const enabled = streams.filter((s) => s.enabled);

  if (enabled.length === 0) {
    issues.push({
      id: 'no-enabled',
      message: `Enable at least one ${mode === 'STL' ? 'stream' : 'template'} before compiling.`,
    });
  }

  if (!continuous && (!Number.isFinite(duration) || duration < 1 || duration > limits.duration)) {
    issues.push({
      id: 'duration',
      field: 'duration',
      message: `Timed duration must be between 1 and ${limits.duration} seconds.`,
    });
  }

  if (mode === 'ASTF') {
    const missingPair = selectedPorts.some((p) => !selectedPorts.includes(p ^ 1));
    if (selectedPorts.length > 0 && missingPair) {
      issues.push({
        id: 'astf-pairs',
        message: 'ASTF requires complete even/odd client/server port pairs (e.g. P0 + P1).',
      });
    }
    const totalCps = enabled.reduce((acc, s) => acc + (Number.isFinite(s.cps) ? s.cps : 0), 0);
    if (totalCps > 10000) {
      issues.push({
        id: 'astf-cps',
        message: `Combined ASTF rate (${totalCps.toLocaleString()} CPS) exceeds the 10,000 CPS limit.`,
      });
    }
  }

  const seenPg = new Map<number, number[]>();
  const seenAstfDstPorts = new Map<number, number[]>();
  const portById = new Map(ports.map((p) => [p.id, p]));

  for (const s of streams) {
    const prefix = s.name || `#${s.id}`;

    if (s.ip_version === 4) {
      if (s.protocol === 'ICMPv6') {
        issues.push({
          id: `proto-v4-${s.id}`,
          streamId: s.id,
          field: 'protocol',
          tab: 'headers',
          message: `${prefix}: ICMPv6 requires IPv6; select ICMP for IPv4.`,
        });
      }
      const src = ipv4ToInt(s.src_ip);
      const dst = ipv4ToInt(s.dst_ip);
      if (src === null) {
        issues.push({
          id: `src-${s.id}`,
          streamId: s.id,
          field: 'src_ip',
          tab: 'headers',
          message: `${prefix}: Source IPv4 is invalid.`,
        });
      } else if (inSubnetV4(src, MGMT_SUBNET_V4)) {
        issues.push({
          id: `src-mgmt-${s.id}`,
          streamId: s.id,
          field: 'src_ip',
          tab: 'headers',
          message: `${prefix}: 192.168/16 management networks cannot be used as traffic endpoints.`,
        });
      } else {
        const net = LAB_SUBNETS_V4.find((n) => inSubnetV4(src, n));
        if (!net) {
          issues.push({
            id: `src-lab-${s.id}`,
            streamId: s.id,
            field: 'src_ip',
            tab: 'headers',
            message: `${prefix}: Source IPv4 must be in 10/8, 172.16/12, or 20.0.0/24.`,
          });
        } else if (s.flows > 1) {
          const end = (src + Math.max(0, Math.floor(s.flows) - 1)) >>> 0;
          if (end < src || !inSubnetV4(end, net)) {
            issues.push({
              id: `flows-range-${s.id}`,
              streamId: s.id,
              field: 'flows',
              tab: 'headers',
              message: `${prefix}: ${s.flows} source flows starting at ${s.src_ip} exceed ${net.label}.`,
            });
          }
        }
      }

      if (dst === null) {
        issues.push({
          id: `dst-${s.id}`,
          streamId: s.id,
          field: 'dst_ip',
          tab: 'headers',
          message: `${prefix}: Destination IPv4 is invalid.`,
        });
      } else if (inSubnetV4(dst, MGMT_SUBNET_V4)) {
        issues.push({
          id: `dst-mgmt-${s.id}`,
          streamId: s.id,
          field: 'dst_ip',
          tab: 'headers',
          message: `${prefix}: 192.168/16 management networks cannot be used as traffic endpoints.`,
        });
      } else {
        const dstOk =
          LAB_SUBNETS_V4.some((n) => inSubnetV4(dst, n)) ||
          (s.protocol === 'UDP' && inSubnetV4(dst, MCAST_V4));
        if (!dstOk) {
          issues.push({
            id: `dst-lab-${s.id}`,
            streamId: s.id,
            field: 'dst_ip',
            tab: 'headers',
            message: `${prefix}: Destination IPv4 must be in 10/8, 172.16/12, 20.0.0/24 (or 239/8 for UDP multicast).`,
          });
        }
      }
    } else {
      if (s.protocol === 'ICMP') {
        issues.push({
          id: `proto-v6-${s.id}`,
          streamId: s.id,
          field: 'protocol',
          tab: 'headers',
          message: `${prefix}: Use ICMPv6 for IPv6 streams.`,
        });
      }
      const src = ipv6ToBigInt(s.src_ip);
      const dst = ipv6ToBigInt(s.dst_ip);
      if (src === null) {
        issues.push({
          id: `src-${s.id}`,
          streamId: s.id,
          field: 'src_ip',
          tab: 'headers',
          message: `${prefix}: Source IPv6 is invalid.`,
        });
      } else {
        const net = LAB_SUBNETS_V6.find((n) => inSubnetV6(src, n));
        if (!net) {
          issues.push({
            id: `src-lab-${s.id}`,
            streamId: s.id,
            field: 'src_ip',
            tab: 'headers',
            message: `${prefix}: Source IPv6 must be in fd00::/8 or 2001:db8::/32.`,
          });
        } else if (s.flows > 1) {
          if (s.protocol === 'ICMPv6') {
            issues.push({
              id: `icmpv6-flows-${s.id}`,
              streamId: s.id,
              field: 'flows',
              tab: 'headers',
              message: `${prefix}: ICMPv6 supports 1 source flow (hardware checksum limit).`,
            });
          } else {
            const low32 = src & 0xffffffffn;
            const end = src + BigInt(Math.max(0, Math.floor(s.flows) - 1));
            if (low32 + BigInt(s.flows - 1) > 0xffffffffn || !inSubnetV6(end, net)) {
              issues.push({
                id: `flows-range-${s.id}`,
                streamId: s.id,
                field: 'flows',
                tab: 'headers',
                message: `${prefix}: IPv6 source flow range exceeds ${net.label} / low 32 bits.`,
              });
            }
          }
        }
      }

      if (dst === null) {
        issues.push({
          id: `dst-${s.id}`,
          streamId: s.id,
          field: 'dst_ip',
          tab: 'headers',
          message: `${prefix}: Destination IPv6 is invalid.`,
        });
      } else {
        const dstOk =
          LAB_SUBNETS_V6.some((n) => inSubnetV6(dst, n)) ||
          (s.protocol === 'UDP' && inSubnetV6(dst, MCAST_V6));
        if (!dstOk) {
          issues.push({
            id: `dst-lab-${s.id}`,
            streamId: s.id,
            field: 'dst_ip',
            tab: 'headers',
            message: `${prefix}: Destination IPv6 must be in fd00::/8, 2001:db8::/32 (or ff05::/16 for UDP).`,
          });
        }
      }
    }

    if (s.flow_stats !== 'off') {
      if (!Number.isInteger(s.pg_id) || s.pg_id < 1 || s.pg_id > 65535) {
        issues.push({
          id: `pg-range-${s.id}`,
          streamId: s.id,
          field: 'pg_id',
          tab: 'headers',
          message: `${prefix}: PG ID must be 1-65535.`,
        });
      } else {
        const list = seenPg.get(s.pg_id) ?? [];
        list.push(s.id);
        seenPg.set(s.pg_id, list);
      }
    }

    if (s.protocol === 'UDP' || s.protocol === 'TCP') {
      if (!Number.isInteger(s.dst_port) || s.dst_port < 1 || s.dst_port > 65535) {
        issues.push({
          id: `dport-${s.id}`,
          streamId: s.id,
          field: 'dst_port',
          tab: 'headers',
          message: `${prefix}: Destination port must be 1-65535.`,
        });
      }
      const spc = s.src_port_count ?? 1;
      const dpc = s.dst_port_count ?? 1;
      if (!Number.isInteger(spc) || spc < 1 || s.src_port + spc - 1 > 65535) {
        issues.push({
          id: `sport-count-${s.id}`,
          streamId: s.id,
          field: 'src_port_count',
          tab: 'headers',
          message: `${prefix}: Source port sweep (${s.src_port} + ${spc - 1}) exceeds 65535.`,
        });
      }
      if (!Number.isInteger(dpc) || dpc < 1 || s.dst_port + dpc - 1 > 65535) {
        issues.push({
          id: `dport-count-${s.id}`,
          streamId: s.id,
          field: 'dst_port_count',
          tab: 'headers',
          message: `${prefix}: Destination port sweep (${s.dst_port} + ${dpc - 1}) exceeds 65535.`,
        });
      }
    }

    const df = s.dst_flows ?? 1;
    if (!Number.isInteger(df) || df < 1 || df > 4096) {
      issues.push({
        id: `dst-flows-${s.id}`,
        streamId: s.id,
        field: 'dst_flows',
        tab: 'headers',
        message: `${prefix}: Destination / VIP flow count must be 1-4096.`,
      });
    } else if (df > 1 && s.ip_version === 4) {
      const dstInt = ipv4ToInt(s.dst_ip);
      if (dstInt !== null) {
        const net = LAB_SUBNETS_V4.find((n) => inSubnetV4(dstInt, n));
        const dend = (dstInt + df - 1) >>> 0;
        if (!net || dend < dstInt || !inSubnetV4(dend, net)) {
          issues.push({
            id: `dst-flows-range-${s.id}`,
            streamId: s.id,
            field: 'dst_flows',
            tab: 'headers',
            message: `${prefix}: ${df} destination VIPs starting at ${s.dst_ip} leave ${net?.label ?? 'allowed lab subnets'}.`,
          });
        }
      }
    } else {
      if (!Number.isInteger(s.icmp_type) || s.icmp_type < 0 || s.icmp_type > 255) {
        issues.push({
          id: `icmptype-${s.id}`,
          streamId: s.id,
          field: 'icmp_type',
          tab: 'headers',
          message: `${prefix}: ICMP type must be 0–255.`,
        });
      }
      if (!Number.isInteger(s.icmp_code) || s.icmp_code < 0 || s.icmp_code > 255) {
        issues.push({
          id: `icmpcode-${s.id}`,
          streamId: s.id,
          field: 'icmp_code',
          tab: 'headers',
          message: `${prefix}: ICMP code must be 0–255.`,
        });
      }
    }

    if (mode === 'STL') {
      if (s.enabled && selectedPorts.length > 0 && !selectedPorts.includes(s.port)) {
        issues.push({
          id: `port-unselected-${s.id}`,
          streamId: s.id,
          field: 'port',
          tab: 'headers',
          message: `${prefix}: Tx Port P${s.port} is not in the selected port list.`,
        });
      }
      const pInfo = portById.get(s.port);
      if (s.enabled && pInfo && !pInfo.link) {
        issues.push({
          id: `port-nolink-${s.id}`,
          streamId: s.id,
          field: 'port',
          tab: 'headers',
          message: `${prefix}: Tx Port P${s.port} has no link.`,
        });
      }
      const minBytes = minFrameBytes(s);
      if (!Number.isFinite(s.frame_size) || s.frame_size < minBytes || s.frame_size > 9000) {
        issues.push({
          id: `frame-${s.id}`,
          streamId: s.id,
          field: 'frame_size',
          tab: 'rate',
          message: `${prefix}: Frame size must be ${minBytes}–9000 bytes.`,
        });
      }
      if (s.vlan !== null && (!Number.isInteger(s.vlan) || s.vlan < 1 || s.vlan > 4094)) {
        issues.push({
          id: `vlan-${s.id}`,
          streamId: s.id,
          field: 'vlan',
          tab: 'headers',
          message: `${prefix}: VLAN ID must be 1–4094 or blank.`,
        });
      }
      if (s.outer_vlan !== null && s.outer_vlan !== undefined) {
        if (!Number.isInteger(s.outer_vlan) || s.outer_vlan < 1 || s.outer_vlan > 4094) {
          issues.push({
            id: `outer-vlan-${s.id}`,
            streamId: s.id,
            field: 'outer_vlan',
            tab: 'qos',
            message: `${prefix}: 802.1ad outer S-Tag must be 1–4094.`,
          });
        } else if (s.vlan === null) {
          issues.push({
            id: `outer-vlan-inner-${s.id}`,
            streamId: s.id,
            field: 'outer_vlan',
            tab: 'qos',
            message: `${prefix}: 802.1ad QinQ outer S-Tag requires an inner 802.1Q VLAN tag.`,
          });
        }
      }
      if (!Number.isInteger(s.dscp) || s.dscp < 0 || s.dscp > 63) {
        issues.push({
          id: `dscp-${s.id}`,
          streamId: s.id,
          field: 'dscp',
          tab: 'qos',
          message: `${prefix}: DSCP must be 0–63.`,
        });
      }
      if (!Number.isInteger(s.ecn) || s.ecn < 0 || s.ecn > 3) {
        issues.push({
          id: `ecn-${s.id}`,
          streamId: s.id,
          field: 'ecn',
          tab: 'qos',
          message: `${prefix}: ECN must be 0–3.`,
        });
      }
      if (!Number.isInteger(s.ttl) || s.ttl < 1 || s.ttl > 255) {
        issues.push({
          id: `ttl-${s.id}`,
          streamId: s.id,
          field: 'ttl',
          tab: 'qos',
          message: `${prefix}: TTL / Hop-Limit must be 1–255.`,
        });
      }
      if (!isValidMac(s.src_mac)) {
        issues.push({
          id: `src-mac-${s.id}`,
          streamId: s.id,
          field: 'src_mac',
          tab: 'qos',
          message: `${prefix}: Source MAC must match aa:bb:cc:dd:ee:ff.`,
        });
      }
      if (!isValidMac(s.dst_mac)) {
        issues.push({
          id: `dst-mac-${s.id}`,
          streamId: s.id,
          field: 'dst_mac',
          tab: 'qos',
          message: `${prefix}: Destination MAC must match aa:bb:cc:dd:ee:ff.`,
        });
      }
      if (s.vxlan_enabled) {
        if (!Number.isInteger(s.vxlan_vni) || s.vxlan_vni < 1 || s.vxlan_vni > 16_777_215) {
          issues.push({
            id: `vxlan-vni-${s.id}`,
            streamId: s.id,
            field: 'vxlan_vni',
            tab: 'qos',
            message: `${prefix}: VXLAN VNI must be 1–16,777,215.`,
          });
        }
        const vsrc = ipv4ToInt(s.vxlan_src_ip ?? '');
        const vdst = ipv4ToInt(s.vxlan_dst_ip ?? '');
        if (vsrc === null) {
          issues.push({
            id: `vxlan-src-${s.id}`,
            streamId: s.id,
            field: 'vxlan_src_ip',
            tab: 'qos',
            message: `${prefix}: VXLAN outer source VTEP must be a valid lab IPv4 address.`,
          });
        } else if (inSubnetV4(vsrc, MGMT_SUBNET_V4) || !LAB_SUBNETS_V4.some((n) => inSubnetV4(vsrc, n))) {
          issues.push({
            id: `vxlan-src-lab-${s.id}`,
            streamId: s.id,
            field: 'vxlan_src_ip',
            tab: 'qos',
            message: `${prefix}: VXLAN source VTEP must be in 10/8, 172.16/12, or 20.0.0/24.`,
          });
        }
        if (vdst === null) {
          issues.push({
            id: `vxlan-dst-${s.id}`,
            streamId: s.id,
            field: 'vxlan_dst_ip',
            tab: 'qos',
            message: `${prefix}: VXLAN outer destination VTEP must be a valid lab IPv4 address.`,
          });
        } else if (
          inSubnetV4(vdst, MGMT_SUBNET_V4) ||
          (!LAB_SUBNETS_V4.some((n) => inSubnetV4(vdst, n)) && !inSubnetV4(vdst, MCAST_V4))
        ) {
          issues.push({
            id: `vxlan-dst-lab-${s.id}`,
            streamId: s.id,
            field: 'vxlan_dst_ip',
            tab: 'qos',
            message: `${prefix}: VXLAN destination VTEP must be in 10/8, 172.16/12, 20.0.0/24, or 239/8.`,
          });
        }
        if (!Number.isInteger(s.vxlan_udp_port) || s.vxlan_udp_port < 1 || s.vxlan_udp_port > 65535) {
          issues.push({
            id: `vxlan-dport-${s.id}`,
            streamId: s.id,
            field: 'vxlan_udp_port',
            tab: 'qos',
            message: `${prefix}: VXLAN UDP destination port must be 1–65535 (default 4789).`,
          });
        }
        if (!isValidMac(s.vxlan_inner_src_mac)) {
          issues.push({
            id: `vxlan-ismac-${s.id}`,
            streamId: s.id,
            field: 'vxlan_inner_src_mac',
            tab: 'qos',
            message: `${prefix}: VXLAN inner source MAC must match aa:bb:cc:dd:ee:ff.`,
          });
        }
        if (!isValidMac(s.vxlan_inner_dst_mac)) {
          issues.push({
            id: `vxlan-idmac-${s.id}`,
            streamId: s.id,
            field: 'vxlan_inner_dst_mac',
            tab: 'qos',
            message: `${prefix}: VXLAN inner destination MAC must match aa:bb:cc:dd:ee:ff.`,
          });
        }
      }
      const cap = limits[s.unit];
      if (!Number.isFinite(s.rate) || s.rate <= 0 || s.rate > cap) {
        issues.push({
          id: `rate-${s.id}`,
          streamId: s.id,
          field: 'rate',
          tab: 'rate',
          message: `${prefix}: Rate must be > 0 and ≤ ${cap.toLocaleString()} ${s.unit}.`,
        });
      }
      if (s.tx_mode === 'single_burst' && (!Number.isInteger(s.total_pkts) || s.total_pkts < 1 || s.total_pkts > 10_000_000)) {
        issues.push({
          id: `total-pkts-${s.id}`,
          streamId: s.id,
          field: 'total_pkts',
          tab: 'rate',
          message: `${prefix}: Burst total packets must be 1–10,000,000.`,
        });
      }
      if (s.tx_mode === 'multi_burst') {
        if (!Number.isInteger(s.burst_pkts) || s.burst_pkts < 1 || s.burst_pkts > 1_000_000) {
          issues.push({
            id: `burst-pkts-${s.id}`,
            streamId: s.id,
            field: 'burst_pkts',
            tab: 'rate',
            message: `${prefix}: Packets per burst must be 1–1,000,000.`,
          });
        }
        if (!Number.isInteger(s.burst_count) || s.burst_count < 1 || s.burst_count > 100_000) {
          issues.push({
            id: `burst-count-${s.id}`,
            streamId: s.id,
            field: 'burst_count',
            tab: 'rate',
            message: `${prefix}: Burst count must be 1–100,000.`,
          });
        }
        if (!Number.isFinite(s.ibg_us) || s.ibg_us < 0 || s.ibg_us > 60_000_000) {
          issues.push({
            id: `ibg-${s.id}`,
            streamId: s.id,
            field: 'ibg_us',
            tab: 'rate',
            message: `${prefix}: Inter-burst gap must be 0–60,000,000 µs.`,
          });
        }
      }
      if (s.protocol === 'TCP' && s.latency) {
        issues.push({
          id: `tcp-lat-${s.id}`,
          streamId: s.id,
          field: 'latency',
          tab: 'rate',
          message: `${prefix}: STL latency counters require UDP or ICMP.`,
        });
      }
    } else {
      if (s.enabled) {
        const list = seenAstfDstPorts.get(s.dst_port) ?? [];
        list.push(s.id);
        seenAstfDstPorts.set(s.dst_port, list);
      }
      if (!Number.isFinite(s.cps) || s.cps < 1 || s.cps > 10000) {
        issues.push({
          id: `cps-${s.id}`,
          streamId: s.id,
          field: 'cps',
          tab: 'rate',
          message: `${prefix}: CPS must be 1–10,000.`,
        });
      }
      if (!Number.isFinite(s.response_bytes) || s.response_bytes < 64 || s.response_bytes > 1_048_576) {
        issues.push({
          id: `resp-${s.id}`,
          streamId: s.id,
          field: 'response_bytes',
          tab: 'rate',
          message: `${prefix}: Response size must be 64–1,048,576 bytes (1 MiB).`,
        });
      }
    }
  }

  for (const [pg, ids] of seenPg.entries()) {
    if (ids.length > 1) {
      for (const streamId of ids) {
        issues.push({
          id: `dup-pg-${pg}-${streamId}`,
          streamId,
          field: 'pg_id',
          tab: 'headers',
          message: `Duplicate PG ID ${pg} — every stream must have a unique PG ID.`,
        });
      }
    }
  }

  if (mode === 'ASTF') {
    for (const [dport, ids] of seenAstfDstPorts.entries()) {
      if (ids.length > 1) {
        for (const streamId of ids) {
          issues.push({
            id: `dup-dport-${dport}-${streamId}`,
            streamId,
            field: 'dst_port',
            tab: 'headers',
            message: `Duplicate destination port ${dport} — ASTF templates require unique server ports.`,
          });
        }
      }
    }
  } else {
    for (const b of computePortBudgets(streams, ports, effectiveLimits)) {
      if (b.pctOfLine > effectiveLimits.percent + 0.0001) {
        issues.push({
          id: `budget-p${b.port}`,
          message: `Combined L1 rate on P${b.port} is ${b.pctOfLine.toFixed(1)}% of ${b.speedGbps}G (max ${effectiveLimits.percent}%).`,
        });
      } else if (b.ratio > 1.000001) {
        issues.push({
          id: `budget-p${b.port}`,
          message: `Combined rate on P${b.port} exceeds the configured per-port budget (${(b.ratio * 100).toFixed(0)}%).`,
        });
      }
    }
  }

  return issues;
}

export function validateEndpointGroup(g: EndpointGroup): string[] {
  const errs: string[] = [];
  if (!g.name.trim()) errs.push('Name is required.');
  if (!Number.isInteger(g.count) || g.count < 1 || g.count > 4096) {
    errs.push('Host count must be 1–4096.');
  }
  if (g.ip_version === 4) {
    const ip = ipv4ToInt(g.base_ip);
    if (ip === null) {
      errs.push('Base IPv4 is invalid.');
    } else if (inSubnetV4(ip, MGMT_SUBNET_V4)) {
      errs.push('192.168/16 management networks are blocked.');
    } else {
      const net = LAB_SUBNETS_V4.find((n) => inSubnetV4(ip, n));
      if (!net) {
        errs.push('Base IPv4 must be in 10/8, 172.16/12, or 20.0.0/24.');
      } else if (g.count > 1) {
        const end = (ip + g.count - 1) >>> 0;
        if (end < ip || !inSubnetV4(end, net)) {
          errs.push(`Host range (${g.count}) leaves ${net.label}.`);
        }
      }
    }
  } else {
    const ip = ipv6ToBigInt(g.base_ip);
    if (ip === null) {
      errs.push('Base IPv6 is invalid.');
    } else {
      const net = LAB_SUBNETS_V6.find((n) => inSubnetV6(ip, n));
      if (!net) {
        errs.push('Base IPv6 must be in fd00::/8 or 2001:db8::/32.');
      } else if (g.count > 1) {
        const low32 = ip & 0xffffffffn;
        const end = ip + BigInt(g.count - 1);
        if (low32 + BigInt(g.count - 1) > 0xffffffffn || !inSubnetV6(end, net)) {
          errs.push(`IPv6 host range (${g.count}) leaves ${net.label}.`);
        }
      }
    }
  }
  if (g.vlan !== null && (!Number.isInteger(g.vlan) || g.vlan < 1 || g.vlan > 4094)) {
    errs.push('VLAN must be 1–4094.');
  }
  if (g.outer_vlan !== null) {
    if (!Number.isInteger(g.outer_vlan) || g.outer_vlan < 1 || g.outer_vlan > 4094) {
      errs.push('Outer S-Tag must be 1–4094.');
    } else if (g.vlan === null) {
      errs.push('QinQ outer S-Tag requires an inner VLAN.');
    }
  }
  if (!isValidMac(g.mac)) errs.push('MAC must match aa:bb:cc:dd:ee:ff.');
  if (g.vtep_ip && g.vtep_ip.trim()) {
    const v = ipv4ToInt(g.vtep_ip);
    if (v === null || inSubnetV4(v, MGMT_SUBNET_V4) || !LAB_SUBNETS_V4.some((n) => inSubnetV4(v, n))) {
      errs.push('VTEP IPv4 must be in 10/8, 172.16/12, or 20.0.0/24.');
    }
  }
  if (g.vni !== null && (!Number.isInteger(g.vni) || g.vni < 1 || g.vni > 16_777_215)) {
    errs.push('VNI must be 1–16,777,215.');
  }
  if (g.igmp_group && g.igmp_group.trim()) {
    const igmpErr = validateMulticastGroup(g.igmp_group);
    if (igmpErr) errs.push(igmpErr);
  }
  return errs;
}
