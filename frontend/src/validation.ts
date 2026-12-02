import type { Limits, Mode, Port, Stream, ValidationIssue } from './types';

interface Subnet {
  label: string;
  base: number;
  mask: number;
}

const LAB_SUBNETS: Subnet[] = [
  { label: '10.0.0.0/8', base: ipv4ToInt('10.0.0.0')!, mask: 0xff000000 >>> 0 },
  { label: '172.16.0.0/12', base: ipv4ToInt('172.16.0.0')!, mask: 0xfff00000 >>> 0 },
  { label: '20.0.0.0/24', base: ipv4ToInt('20.0.0.0')!, mask: 0xffffff00 >>> 0 },
];

const MGMT_SUBNET: Subnet = {
  label: '192.168.0.0/16',
  base: ipv4ToInt('192.168.0.0')!,
  mask: 0xffff0000 >>> 0,
};

const IGMP_SCOPED: Subnet = {
  label: '239.0.0.0/8',
  base: ipv4ToInt('239.0.0.0')!,
  mask: 0xff000000 >>> 0,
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

export function intToIpv4(value: number): string {
  return [
    (value >>> 24) & 255,
    (value >>> 16) & 255,
    (value >>> 8) & 255,
    value & 255,
  ].join('.');
}

function inSubnet(ip: number, subnet: Subnet): boolean {
  return ((ip & subnet.mask) >>> 0) === subnet.base;
}

function matchingLabSubnet(ip: number): Subnet | null {
  return LAB_SUBNETS.find((net) => inSubnet(ip, net)) ?? null;
}

export function validateMulticastGroup(group: string): string | null {
  const ip = ipv4ToInt(group);
  if (ip === null) return 'Enter a valid IPv4 multicast address (239.0.0.0/8).';
  if (!inSubnet(ip, IGMP_SCOPED)) return 'IGMPv2 group must be within 239.0.0.0/8.';
  return null;
}

export interface PortBudget {
  port: number;
  ratio: number; // 0..1+ where 1.0 = 100% of safety cap
  streamCount: number;
}

export function computePortBudgets(
  streams: Stream[],
  limits: Limits = { pps: 100000, mbps: 100, percent: 1, duration: 300 },
): PortBudget[] {
  const map = new Map<number, { ratio: number; streamCount: number }>();
  for (const stream of streams) {
    if (!stream.enabled) continue;
    const cap = limits[stream.unit] || 1;
    const prev = map.get(stream.port) ?? { ratio: 0, streamCount: 0 };
    prev.ratio += (Number.isFinite(stream.rate) ? stream.rate : 0) / cap;
    prev.streamCount += 1;
    map.set(stream.port, prev);
  }
  return Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([port, data]) => ({ port, ...data }));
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
    limits = { pps: 100000, mbps: 100, percent: 1, duration: 300 },
  } = params;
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
    const prefix = `${s.name || `#${s.id}`}`;
    const src = ipv4ToInt(s.src_ip);
    const dst = ipv4ToInt(s.dst_ip);

    if (src === null) {
      issues.push({
        id: `src-${s.id}`,
        streamId: s.id,
        field: 'src_ip',
        message: `${prefix}: Source IPv4 is not a valid address.`,
      });
    } else if (inSubnet(src, MGMT_SUBNET)) {
      issues.push({
        id: `src-mgmt-${s.id}`,
        streamId: s.id,
        field: 'src_ip',
        message: `${prefix}: 192.168/16 management networks cannot be used as traffic endpoints.`,
      });
    } else {
      const net = matchingLabSubnet(src);
      if (!net) {
        issues.push({
          id: `src-lab-${s.id}`,
          streamId: s.id,
          field: 'src_ip',
          message: `${prefix}: Source IPv4 must be in 10/8, 172.16/12, or 20.0.0/24.`,
        });
      } else if (s.flows > 1) {
        const end = (src + Math.max(0, Math.floor(s.flows) - 1)) >>> 0;
        if (end < src || !inSubnet(end, net)) {
          issues.push({
            id: `flows-range-${s.id}`,
            streamId: s.id,
            field: 'flows',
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
        message: `${prefix}: Destination IPv4 is not a valid address.`,
      });
    } else if (inSubnet(dst, MGMT_SUBNET)) {
      issues.push({
        id: `dst-mgmt-${s.id}`,
        streamId: s.id,
        field: 'dst_ip',
        message: `${prefix}: 192.168/16 management networks cannot be used as traffic endpoints.`,
      });
    } else if (!matchingLabSubnet(dst)) {
      issues.push({
        id: `dst-lab-${s.id}`,
        streamId: s.id,
        field: 'dst_ip',
        message: `${prefix}: Destination IPv4 must be in 10/8, 172.16/12, or 20.0.0/24.`,
      });
    }

    if (!Number.isInteger(s.pg_id) || s.pg_id < 1 || s.pg_id > 65535) {
      issues.push({
        id: `pg-range-${s.id}`,
        streamId: s.id,
        field: 'pg_id',
        message: `${prefix}: PG ID must be between 1 and 65535.`,
      });
    } else {
      const list = seenPg.get(s.pg_id) ?? [];
      list.push(s.id);
      seenPg.set(s.pg_id, list);
    }

    if (!Number.isInteger(s.dst_port) || s.dst_port < 1 || s.dst_port > 65535) {
      issues.push({
        id: `dport-${s.id}`,
        streamId: s.id,
        field: 'dst_port',
        message: `${prefix}: Destination port must be 1–65535.`,
      });
    }

    if (mode === 'STL') {
      if (s.enabled && selectedPorts.length > 0 && !selectedPorts.includes(s.port)) {
        issues.push({
          id: `port-unselected-${s.id}`,
          streamId: s.id,
          field: 'port',
          message: `${prefix}: Tx Port P${s.port} is not in the selected port list.`,
        });
      }
      const pInfo = portById.get(s.port);
      if (s.enabled && pInfo && !pInfo.link) {
        issues.push({
          id: `port-nolink-${s.id}`,
          streamId: s.id,
          field: 'port',
          message: `${prefix}: Tx Port P${s.port} has no link.`,
        });
      }
      if (!Number.isFinite(s.frame_size) || s.frame_size < 64 || s.frame_size > 9000) {
        issues.push({
          id: `frame-${s.id}`,
          streamId: s.id,
          field: 'frame_size',
          message: `${prefix}: Frame size must be 64–9000 bytes.`,
        });
      }
      if (s.vlan !== null && (!Number.isInteger(s.vlan) || s.vlan < 1 || s.vlan > 4094)) {
        issues.push({
          id: `vlan-${s.id}`,
          streamId: s.id,
          field: 'vlan',
          message: `${prefix}: VLAN ID must be 1–4094 or blank.`,
        });
      }
      const cap = limits[s.unit];
      if (!Number.isFinite(s.rate) || s.rate <= 0 || s.rate > cap) {
        issues.push({
          id: `rate-${s.id}`,
          streamId: s.id,
          field: 'rate',
          message: `${prefix}: Rate must be > 0 and ≤ ${cap.toLocaleString()} ${s.unit}.`,
        });
      }
      if (s.protocol === 'TCP' && s.latency) {
        issues.push({
          id: `tcp-lat-${s.id}`,
          streamId: s.id,
          field: 'latency',
          message: `${prefix}: STL latency counters require UDP.`,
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
          message: `${prefix}: CPS must be 1–10,000.`,
        });
      }
      if (!Number.isFinite(s.response_bytes) || s.response_bytes < 64 || s.response_bytes > 65536) {
        issues.push({
          id: `resp-${s.id}`,
          streamId: s.id,
          field: 'response_bytes',
          message: `${prefix}: Response size must be 64–65,536 bytes.`,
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
            message: `Duplicate destination port ${dport} — ASTF templates require unique server ports.`,
          });
        }
      }
    }
  } else {
    for (const b of computePortBudgets(streams, limits)) {
      if (b.ratio > 1.00000001) {
        issues.push({
          id: `budget-p${b.port}`,
          message: `Combined rate on P${b.port} is ${(b.ratio * 100).toFixed(0)}% of the per-port safety budget (max 100%).`,
        });
      }
    }
  }

  return issues;
}
