import type { Mode, Packet, Snapshot, Stream } from './types';

export const DEFAULT_PACKET: Packet = {
  name: 'IPv4 UDP baseline',
  ports: [0, 1],
  protocol: 'UDP',
  src_ip: '10.0.0.2',
  dst_ip: '20.0.0.2',
  src_port: 1025,
  dst_port: 80,
  frame_size: 128,
  vlan: null,
  flows: 1,
  rate: 1000,
  unit: 'pps',
  duration: 10,
  latency: true,
  cps: 100,
  response_bytes: 1024,
};

export function seedStreams(mode: Mode): Stream[] {
  if (mode === 'STL') {
    return [
      {
        ...DEFAULT_PACKET,
        id: 1,
        port: 0,
        pg_id: 1001,
        enabled: true,
        name: 'UDP / client to server',
      },
      {
        ...DEFAULT_PACKET,
        id: 2,
        port: 1,
        pg_id: 1002,
        enabled: true,
        name: 'UDP / server to client',
        src_ip: '20.0.0.2',
        dst_ip: '10.0.0.2',
      },
    ];
  }
  return [
    {
      ...DEFAULT_PACKET,
      id: 1,
      port: 0,
      pg_id: 1001,
      enabled: true,
      name: 'TCP application 1',
      protocol: 'TCP',
      latency: false,
      flows: 256,
    },
  ];
}

export const INITIAL_SNAPSHOT: Snapshot = {
  connected: false,
  driver: 'demo',
  mode: 'STL',
  live_enabled: false,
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
  limits: { pps: 100000, mbps: 100, percent: 1, duration: 300 },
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
      const first = detail[0] as { msg?: string; loc?: (string | number)[] };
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

export function estimateStreamL1Mbps(stream: Stream, portSpeedGbps = 10): number {
  const wireBytes = stream.frame_size + 20; // 8B preamble/SFD + 12B IFG
  if (stream.unit === 'mbps') return stream.rate;
  if (stream.unit === 'percent') return (stream.rate / 100) * portSpeedGbps * 1000;
  return (stream.rate * wireBytes * 8) / 1e6;
}

export function estimateStreamL2Mbps(stream: Stream, portSpeedGbps = 10): number {
  const l1 = estimateStreamL1Mbps(stream, portSpeedGbps);
  const wireBytes = stream.frame_size + 20;
  return wireBytes > 0 ? l1 * (stream.frame_size / wireBytes) : 0;
}

export function calculatePayloadBytes(stream: Pick<Stream, 'frame_size' | 'vlan' | 'protocol'>): number {
  const l2 = 14 + (stream.vlan ? 4 : 0);
  const l3 = 20;
  const l4 = stream.protocol === 'UDP' ? 8 : 20;
  const fcs = 4;
  return Math.max(0, stream.frame_size - fcs - l2 - l3 - l4);
}
