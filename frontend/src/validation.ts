import type { EndpointGroup, Limits, Mode, NetworkPolicy, Port, Stream, ValidationIssue } from './types';
import { minFrameBytes } from './api';

const MAC_RE = /^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$/;

export function isValidMac(value: string | null | undefined): boolean {
  if (!value || !value.trim()) return true;
  return MAC_RE.test(value.trim());
}

interface SubnetV4 {
  label: string;
  base: number;
  end: number;
  mask: number;
  reason?: string;
}

interface SubnetV6 {
  label: string;
  prefix: bigint;
  end: bigint;
  prefixLen: number;
  reason?: string;
}

export const DEFAULT_NETWORK_POLICY: NetworkPolicy = {
  strict: false,
  session_override_allowed: true,
  allow_public: false,
  default_v4: [
    { cidr: '10.0.0.0/8', rfc: 'RFC 1918 Private' },
    { cidr: '172.16.0.0/12', rfc: 'RFC 1918 Private' },
    { cidr: '192.168.0.0/16', rfc: 'RFC 1918 Private' },
    { cidr: '100.64.0.0/10', rfc: 'RFC 6598 Shared / CGNAT' },
    { cidr: '198.18.0.0/15', rfc: 'RFC 2544 Benchmarking' },
    { cidr: '192.0.2.0/24', rfc: 'RFC 5737 TEST-NET-1' },
    { cidr: '198.51.100.0/24', rfc: 'RFC 5737 TEST-NET-2' },
    { cidr: '203.0.113.0/24', rfc: 'RFC 5737 TEST-NET-3' },
    { cidr: '20.0.0.0/24', rfc: 'Legacy TRex default' },
  ],
  default_v6: [
    { cidr: 'fc00::/7', rfc: 'RFC 4193 ULA' },
    { cidr: '2001:db8::/32', rfc: 'RFC 3849 Documentation' },
    { cidr: '2001:2::/48', rfc: 'RFC 5180 Benchmarking' },
    { cidr: '3fff::/20', rfc: 'RFC 9637 Documentation' },
  ],
  env_allow_v4: [],
  env_allow_v6: [],
  session_allow_v4: [],
  session_allow_v6: [],
  allow_v4: [
    '10.0.0.0/8',
    '172.16.0.0/12',
    '192.168.0.0/16',
    '100.64.0.0/10',
    '198.18.0.0/15',
    '192.0.2.0/24',
    '198.51.100.0/24',
    '203.0.113.0/24',
    '20.0.0.0/24',
  ],
  allow_v6: ['fc00::/7', '2001:db8::/32', '2001:2::/48', '3fff::/20'],
  mcast_v4: '239.0.0.0/8',
  mcast_v6: 'ff05::/16',
  deny_v4: [],
  deny_v6: [],
  reserved_v4: [
    { cidr: '0.0.0.0/8', rfc: "RFC 1122 'this network'" },
    { cidr: '127.0.0.0/8', rfc: 'RFC 1122 loopback' },
    { cidr: '169.254.0.0/16', rfc: 'RFC 3927 link-local' },
    { cidr: '224.0.0.0/4', rfc: 'RFC 5771 multicast' },
    { cidr: '240.0.0.0/4', rfc: 'RFC 1112 reserved / broadcast' },
  ],
  reserved_v6: [
    { cidr: '::/128', rfc: 'RFC 4291 unspecified' },
    { cidr: '::1/128', rfc: 'RFC 4291 loopback' },
    { cidr: 'fe80::/10', rfc: 'RFC 4291 link-local' },
    { cidr: 'ff00::/8', rfc: 'RFC 4291 multicast' },
  ],
  invalid_entries: [],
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

function parseSubnetV4(cidr: string, reason?: string): SubnetV4 | null {
  const [ipStr, plenStr] = cidr.trim().split('/');
  const ip = ipv4ToInt(ipStr ?? '');
  if (ip === null) return null;
  const plen = plenStr === undefined ? 32 : Number(plenStr);
  if (!Number.isInteger(plen) || plen < 0 || plen > 32) return null;
  const mask = plen === 0 ? 0 : (0xffffffff << (32 - plen)) >>> 0;
  const base = (ip & mask) >>> 0;
  const hostSpan = plen === 0 ? 0xffffffff : ((~mask) >>> 0);
  const end = (base + hostSpan) >>> 0;
  return { label: `${ipStr}/${plen}`, base, end, mask, reason };
}

function parseSubnetV6(cidr: string, reason?: string): SubnetV6 | null {
  const [ipStr, plenStr] = cidr.trim().split('/');
  const ip = ipv6ToBigInt(ipStr ?? '');
  if (ip === null) return null;
  const plen = plenStr === undefined ? 128 : Number(plenStr);
  if (!Number.isInteger(plen) || plen < 0 || plen > 128) return null;
  const shift = BigInt(128 - plen);
  const prefix = plen === 0 ? 0n : (ip >> shift) << shift;
  const end = prefix + ((1n << shift) - 1n);
  return { label: `${ipStr}/${plen}`, prefix, end, prefixLen: plen, reason };
}

const MCAST_V4 = parseSubnetV4('239.0.0.0/8', 'RFC 2365 Admin-Scoped Multicast')!;
const MCAST_V6 = parseSubnetV6('ff05::/16', 'RFC 4291 Site-Local Multicast')!;

function inSubnetV4(ip: number, subnet: SubnetV4): boolean {
  return ((ip & subnet.mask) >>> 0) === subnet.base;
}

function inSubnetV6(ip: bigint, subnet: SubnetV6): boolean {
  const shift = BigInt(128 - subnet.prefixLen);
  return (ip >> shift) === (subnet.prefix >> shift);
}

interface CompiledPolicy {
  raw: NetworkPolicy;
  allowV4: SubnetV4[];
  allowV6: SubnetV6[];
  denyV4: SubnetV4[];
  denyV6: SubnetV6[];
  reservedV4: SubnetV4[];
  reservedV6: SubnetV6[];
  mcastV4: SubnetV4;
  mcastV6: SubnetV6;
}

function compilePolicy(policy?: NetworkPolicy | null): CompiledPolicy {
  const p = policy ?? DEFAULT_NETWORK_POLICY;
  return {
    raw: p,
    allowV4: p.allow_v4.map((c) => parseSubnetV4(c)).filter((x): x is SubnetV4 => x !== null),
    allowV6: p.allow_v6.map((c) => parseSubnetV6(c)).filter((x): x is SubnetV6 => x !== null),
    denyV4: p.deny_v4.map((c) => parseSubnetV4(c)).filter((x): x is SubnetV4 => x !== null),
    denyV6: p.deny_v6.map((c) => parseSubnetV6(c)).filter((x): x is SubnetV6 => x !== null),
    reservedV4: p.reserved_v4
      .map((e) => parseSubnetV4(e.cidr, e.rfc))
      .filter((x): x is SubnetV4 => x !== null),
    reservedV6: p.reserved_v6
      .map((e) => parseSubnetV6(e.cidr, e.rfc))
      .filter((x): x is SubnetV6 => x !== null),
    mcastV4: parseSubnetV4(p.mcast_v4) ?? MCAST_V4,
    mcastV6: parseSubnetV6(p.mcast_v6) ?? MCAST_V6,
  };
}

interface IpCheckResult {
  error?: string;
  matchedV4?: SubnetV4;
  matchedV6?: SubnetV6;
  suggestedCidr?: string;
}

function checkIpV4(
  rawIp: string,
  ip: number,
  label: string,
  allowMcast: boolean,
  pol: CompiledPolicy,
): IpCheckResult {
  for (const d of pol.denyV4) {
    if (inSubnetV4(ip, d)) {
      return { error: `${label} (${rawIp}) is blocked by host policy TREX_GUI_DENY_CIDRS (${d.label}).` };
    }
  }
  if (allowMcast && inSubnetV4(ip, pol.mcastV4)) {
    return { matchedV4: pol.mcastV4 };
  }
  for (const r of pol.reservedV4) {
    if (inSubnetV4(ip, r)) {
      if (r.label === '224.0.0.0/4' && allowMcast) {
        return { error: `${label} (${rawIp}) must use RFC 2365 multicast (${pol.mcastV4.label}).` };
      }
      return { error: `${label} (${rawIp}) is in RFC reserved range ${r.label} (${r.reason ?? 'reserved'}).` };
    }
  }
  if (pol.raw.allow_public) {
    return {};
  }
  const matched = pol.allowV4.find((n) => inSubnetV4(ip, n));
  if (matched) return { matchedV4: matched };
  const suffix = pol.raw.strict
    ? 'Host runs in strict CIDR mode — update TREX_GUI_ALLOW_CIDRS on the host.'
    : 'Add a custom CIDR or enable public IP override in System & access.';
  return {
    error: `${label} (${rawIp}) is outside allowed RFC lab networks. ${suffix}`,
    suggestedCidr: pol.raw.strict ? undefined : `${rawIp.trim()}/32`,
  };
}

function checkIpV6(
  rawIp: string,
  ip: bigint,
  label: string,
  allowMcast: boolean,
  pol: CompiledPolicy,
): IpCheckResult {
  for (const d of pol.denyV6) {
    if (inSubnetV6(ip, d)) {
      return { error: `${label} (${rawIp}) is blocked by host policy TREX_GUI_DENY_CIDRS (${d.label}).` };
    }
  }
  if (allowMcast && inSubnetV6(ip, pol.mcastV6)) {
    return { matchedV6: pol.mcastV6 };
  }
  for (const r of pol.reservedV6) {
    if (inSubnetV6(ip, r)) {
      if (r.label === 'ff00::/8' && allowMcast) {
        return { error: `${label} (${rawIp}) must use RFC 4291 site-local multicast (${pol.mcastV6.label}).` };
      }
      return { error: `${label} (${rawIp}) is in RFC reserved range ${r.label} (${r.reason ?? 'reserved'}).` };
    }
  }
  if (pol.raw.allow_public) {
    return {};
  }
  const matched = pol.allowV6.find((n) => inSubnetV6(ip, n));
  if (matched) return { matchedV6: matched };
  const suffix = pol.raw.strict
    ? 'Host runs in strict CIDR mode — update TREX_GUI_ALLOW_CIDRS on the host.'
    : 'Add a custom CIDR or enable public IP override in System & access.';
  return {
    error: `${label} (${rawIp}) is outside allowed RFC IPv6 lab networks. ${suffix}`,
    suggestedCidr: pol.raw.strict ? undefined : `${rawIp.trim()}/128`,
  };
}

function checkRangeV4(start: number, count: number, matched: SubnetV4 | undefined, pol: CompiledPolicy): string | null {
  if (count <= 1) return null;
  const end = (start + Math.max(0, Math.floor(count) - 1)) >>> 0;
  if (end < start) return `IPv4 range (${count}) overflows 255.255.255.255.`;
  for (const d of pol.denyV4) {
    if (start <= d.end && end >= d.base) return `Range (${count}) crosses host-blocked ${d.label}.`;
  }
  for (const r of pol.reservedV4) {
    if (start <= r.end && end >= r.base) return `Range (${count}) crosses RFC reserved ${r.label}.`;
  }
  if (pol.raw.allow_public) return null;
  if (!matched || !inSubnetV4(end, matched)) {
    return `Range (${count}) leaves allowed prefix ${matched?.label ?? 'network'}.`;
  }
  return null;
}

function checkRangeV6(start: bigint, count: number, matched: SubnetV6 | undefined, pol: CompiledPolicy): string | null {
  if (count <= 1) return null;
  const low32 = start & 0xffffffffn;
  const end = start + BigInt(Math.max(0, Math.floor(count) - 1));
  if (low32 + BigInt(count - 1) > 0xffffffffn) return 'IPv6 range overflows the lower 32 bits.';
  for (const d of pol.denyV6) {
    if (start <= d.end && end >= d.prefix) return `IPv6 range (${count}) crosses host-blocked ${d.label}.`;
  }
  for (const r of pol.reservedV6) {
    if (start <= r.end && end >= r.prefix) return `IPv6 range (${count}) crosses RFC reserved ${r.label}.`;
  }
  if (pol.raw.allow_public) return null;
  if (!matched || !inSubnetV6(end, matched)) {
    return `IPv6 range (${count}) leaves allowed prefix ${matched?.label ?? 'network'}.`;
  }
  return null;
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
  policy?: NetworkPolicy;
}): ValidationIssue[] {
  const {
    mode,
    streams,
    selectedPorts,
    ports,
    duration,
    continuous,
    limits = { pps: 14880952, mbps: 10000, percent: 100, duration: 300 },
    policy,
  } = params;
  const pol = compilePolicy(policy);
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
      } else {
        const res = checkIpV4(s.src_ip, src, 'Source IPv4', false, pol);
        if (res.error) {
          issues.push({
            id: `src-lab-${s.id}`,
            streamId: s.id,
            field: 'src_ip',
            tab: 'headers',
            message: `${prefix}: ${res.error}`,
            suggestedCidr: res.suggestedCidr,
          });
        } else if (s.flows > 1) {
          const rerr = checkRangeV4(src, s.flows, res.matchedV4, pol);
          if (rerr) {
            issues.push({
              id: `flows-range-${s.id}`,
              streamId: s.id,
              field: 'flows',
              tab: 'headers',
              message: `${prefix}: Source flows — ${rerr}`,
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
      } else {
        const res = checkIpV4(s.dst_ip, dst, 'Destination IPv4', s.protocol === 'UDP', pol);
        if (res.error) {
          issues.push({
            id: `dst-lab-${s.id}`,
            streamId: s.id,
            field: 'dst_ip',
            tab: 'headers',
            message: `${prefix}: ${res.error}`,
            suggestedCidr: res.suggestedCidr,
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
        const res = checkIpV6(s.src_ip, src, 'Source IPv6', false, pol);
        if (res.error) {
          issues.push({
            id: `src-lab-${s.id}`,
            streamId: s.id,
            field: 'src_ip',
            tab: 'headers',
            message: `${prefix}: ${res.error}`,
            suggestedCidr: res.suggestedCidr,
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
            const rerr = checkRangeV6(src, s.flows, res.matchedV6, pol);
            if (rerr) {
              issues.push({
                id: `flows-range-${s.id}`,
                streamId: s.id,
                field: 'flows',
                tab: 'headers',
                message: `${prefix}: ${rerr}`,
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
        const res = checkIpV6(s.dst_ip, dst, 'Destination IPv6', s.protocol === 'UDP', pol);
        if (res.error) {
          issues.push({
            id: `dst-lab-${s.id}`,
            streamId: s.id,
            field: 'dst_ip',
            tab: 'headers',
            message: `${prefix}: ${res.error}`,
            suggestedCidr: res.suggestedCidr,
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
        const dres = checkIpV4(s.dst_ip, dstInt, 'Destination IPv4', false, pol);
        if (!dres.error) {
          const rerr = checkRangeV4(dstInt, df, dres.matchedV4, pol);
          if (rerr) {
            issues.push({
              id: `dst-flows-range-${s.id}`,
              streamId: s.id,
              field: 'dst_flows',
              tab: 'headers',
              message: `${prefix}: Destination VIPs — ${rerr}`,
            });
          }
        }
      }
    } else if (df > 1 && s.ip_version === 6) {
      const dstInt = ipv6ToBigInt(s.dst_ip);
      if (dstInt !== null) {
        const dres = checkIpV6(s.dst_ip, dstInt, 'Destination IPv6', false, pol);
        if (!dres.error) {
          const rerr = checkRangeV6(dstInt, df, dres.matchedV6, pol);
          if (rerr) {
            issues.push({
              id: `dst-flows-range-${s.id}`,
              streamId: s.id,
              field: 'dst_flows',
              tab: 'headers',
              message: `${prefix}: Destination VIPs — ${rerr}`,
            });
          }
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
            message: `${prefix}: VXLAN outer source VTEP must be a valid IPv4 address.`,
          });
        } else {
          const res = checkIpV4(s.vxlan_src_ip ?? '', vsrc, 'VXLAN source VTEP', false, pol);
          if (res.error) {
            issues.push({
              id: `vxlan-src-lab-${s.id}`,
              streamId: s.id,
              field: 'vxlan_src_ip',
              tab: 'qos',
              message: `${prefix}: ${res.error}`,
              suggestedCidr: res.suggestedCidr,
            });
          }
        }
        if (vdst === null) {
          issues.push({
            id: `vxlan-dst-${s.id}`,
            streamId: s.id,
            field: 'vxlan_dst_ip',
            tab: 'qos',
            message: `${prefix}: VXLAN outer destination VTEP must be a valid IPv4 address.`,
          });
        } else {
          const res = checkIpV4(s.vxlan_dst_ip ?? '', vdst, 'VXLAN destination VTEP', true, pol);
          if (res.error) {
            issues.push({
              id: `vxlan-dst-lab-${s.id}`,
              streamId: s.id,
              field: 'vxlan_dst_ip',
              tab: 'qos',
              message: `${prefix}: ${res.error}`,
              suggestedCidr: res.suggestedCidr,
            });
          }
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

export function validateEndpointGroup(g: EndpointGroup, policy?: NetworkPolicy): string[] {
  const pol = compilePolicy(policy);
  const errs: string[] = [];
  if (!g.name.trim()) errs.push('Name is required.');
  if (!Number.isInteger(g.count) || g.count < 1 || g.count > 4096) {
    errs.push('Host count must be 1–4096.');
  }
  if (g.ip_version === 4) {
    const ip = ipv4ToInt(g.base_ip);
    if (ip === null) {
      errs.push('Base IPv4 is invalid.');
    } else {
      const res = checkIpV4(g.base_ip, ip, 'Base IPv4', false, pol);
      if (res.error) {
        errs.push(res.error);
      } else if (g.count > 1) {
        const rerr = checkRangeV4(ip, g.count, res.matchedV4, pol);
        if (rerr) errs.push(`Host ${rerr}`);
      }
    }
  } else {
    const ip = ipv6ToBigInt(g.base_ip);
    if (ip === null) {
      errs.push('Base IPv6 is invalid.');
    } else {
      const res = checkIpV6(g.base_ip, ip, 'Base IPv6', false, pol);
      if (res.error) {
        errs.push(res.error);
      } else if (g.count > 1) {
        const rerr = checkRangeV6(ip, g.count, res.matchedV6, pol);
        if (rerr) errs.push(`Host ${rerr}`);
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
    if (v === null) {
      errs.push('VTEP IPv4 is invalid.');
    } else {
      const res = checkIpV4(g.vtep_ip, v, 'VTEP IPv4', false, pol);
      if (res.error) errs.push(res.error);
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
