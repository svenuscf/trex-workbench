export type Mode = 'STL' | 'ASTF';
export type Driver = 'demo' | 'live';
export type Section = 'workspace' | 'results' | 'events' | 'system';
export type RateUnit = 'pps' | 'mbps' | 'percent';
export type IpVersion = 4 | 6;
export type L4Protocol = 'UDP' | 'TCP' | 'ICMP' | 'ICMPv6';
export type TxMode = 'continuous' | 'single_burst' | 'multi_burst';
export type Theme = 'dark' | 'light';

export interface Port {
  id: number;
  name: string;
  pci: string;
  mac: string;
  link: boolean;
  speed: number;
  owned: boolean;
  state: string;
  source_ip?: string | null;
  gateway?: string | null;
  gateway_mac?: string | null;
}

export interface Packet {
  name: string;
  ports: number[];
  ip_version: IpVersion;
  protocol: L4Protocol;
  src_ip: string;
  dst_ip: string;
  src_port: number;
  dst_port: number;
  icmp_type: number;
  icmp_code: number;
  frame_size: number;
  vlan: number | null;
  flows: number;
  rate: number;
  unit: RateUnit;
  tx_mode: TxMode;
  total_pkts: number;
  burst_pkts: number;
  burst_count: number;
  ibg_us: number;
  isg_us: number;
  duration: number;
  latency: boolean;
  cps: number;
  response_bytes: number;
}

export interface Stream extends Packet {
  id: number;
  port: number;
  pg_id: number;
  enabled: boolean;
}

export interface Profile extends Packet {
  continuous?: boolean;
  arp_keepalive?: boolean;
  streams?: Stream[];
}

export interface Metrics {
  tx_pps: number;
  rx_pps: number;
  tx_bps: number;
  rx_bps: number;
  tx_packets: number;
  rx_packets: number;
  cpu: number;
  latency_us: number | null;
  cps?: number | null;
  active_flows: number;
  established_flows?: number | null;
  sessions_opened?: number | null;
  sessions_closed?: number | null;
  session_drops?: number | null;
}

export interface HistoryPoint {
  time: number;
  tx: number;
  rx: number;
}

export interface EventItem {
  id: string;
  time: number;
  text: string;
  level: string;
}

export interface Membership {
  port: number;
  group: string;
  source: string;
  vlan?: number | null;
  interval?: number;
  reports: number;
  last_sent: number;
  next_send?: number;
  expires: number;
}

export interface ArpScheduleItem {
  port: number;
  source: string;
  gateway?: string;
  interval: number;
  announce_streams: boolean;
  auto_run?: boolean;
  cycles: number;
  garps_sent: number;
  last_sent: number;
  next_send?: number;
  expires: number | null;
}

export interface LatencyBucket {
  start_us: number;
  end_us: number;
  count: number;
  pct: number;
  cum_pct: number;
}

export interface Counter {
  port?: number | null;
  id?: number;
  name?: string;
  pg_id?: number | null;
  stream_id?: number | null;
  tg_name?: string | null;
  state?: string;
  link?: boolean;
  latency?: boolean;
  available?: boolean;
  tx_pps?: number | null;
  rx_pps?: number | null;
  tx_bps?: number | null;
  rx_bps?: number | null;
  tx_packets?: number | null;
  rx_packets?: number | null;
  drop_packets?: number | null;
  loss_pct?: number | null;
  drop_rate_pps?: number | null;
  seq_dropped?: number | null;
  latency_us?: number | null;
  jitter_us?: number | null;
  latency_min_us?: number | null;
  latency_max_us?: number | null;
  latency_last_max_us?: number | null;
  latency_p50_us?: number | null;
  latency_p95_us?: number | null;
  latency_p99_us?: number | null;
  latency_p999_us?: number | null;
  latency_samples?: number | null;
  latency_histogram?: LatencyBucket[];
  cps?: number | null;
  active_flows?: number | null;
  established_flows?: number | null;
  sessions_opened?: number | null;
  sessions_closed?: number | null;
  session_drops?: number | null;
  retransmits?: number | null;
  tx_errors?: number | null;
  rx_errors?: number | null;
  rx_by_port?: Record<string, number>;
  latency_errors?: Record<string, number>;
  raw?: unknown;
}

export interface Limits {
  pps: number;
  mbps: number;
  percent: number;
  duration: number;
}

export interface Snapshot {
  connected: boolean;
  driver: Driver;
  mode: Mode;
  live_enabled: boolean;
  engine_control?: boolean;
  engine: string;
  version: string;
  running: boolean;
  ports: Port[];
  owned: number[];
  profile: Profile | null;
  metrics: Metrics | null;
  history: HistoryPoint[];
  events: EventItem[];
  last_result: string;
  elapsed?: number;
  raw: unknown;
  sample_time: number;
  port_stats: Counter[];
  stream_stats: Counter[];
  memberships?: Membership[];
  arp_schedules?: ArpScheduleItem[];
  limits?: Limits;
}

export interface ProfileDraft {
  duration: number;
  continuous: boolean;
  arp_keepalive: boolean;
  streams: Stream[];
}

export interface ValidationIssue {
  id: string;
  streamId?: number;
  field?: string;
  tab?: 'headers' | 'rate';
  message: string;
}
