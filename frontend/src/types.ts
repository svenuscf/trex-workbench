export type Mode = 'STL' | 'ASTF';
export type Driver = 'demo' | 'live';
export type Section = 'workspace' | 'control' | 'results' | 'events' | 'system';
export type RateUnit = 'pps' | 'mbps' | 'percent';
export type IpVersion = 4 | 6;
export type L4Protocol = 'UDP' | 'TCP' | 'ICMP' | 'ICMPv6';
export type TxMode = 'continuous' | 'single_burst' | 'multi_burst';
export type VmOp = 'inc' | 'random';
export type FlowStatsMode = 'off' | 'basic' | 'latency';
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
  outer_vlan: number | null;
  dscp: number;
  ecn: number;
  ttl: number;
  src_mac: string | null;
  dst_mac: string | null;
  vxlan_enabled: boolean;
  vxlan_vni: number;
  vxlan_src_ip: string | null;
  vxlan_dst_ip: string | null;
  vxlan_udp_port: number;
  vxlan_src_port: number;
  vxlan_dscp: number;
  vxlan_ecn: number;
  vxlan_ttl: number;
  vxlan_inner_src_mac: string | null;
  vxlan_inner_dst_mac: string | null;
  flows: number;
  dst_flows: number;
  src_port_count: number;
  dst_port_count: number;
  vm_op: VmOp;
  vm_cache_size: number;
  flow_stats: FlowStatsMode;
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

export interface EndpointGroup {
  id: number;
  name: string;
  port: number;
  ip_version: IpVersion;
  base_ip: string;
  count: number;
  gateway: string | null;
  vlan: number | null;
  outer_vlan: number | null;
  mac: string | null;
  vtep_ip: string | null;
  vni: number | null;
  igmp_group: string | null;
}

export interface Stream extends Packet {
  id: number;
  port: number;
  pg_id: number;
  enabled: boolean;
  src_group_id?: number | null;
  dst_group_id?: number | null;
}

export interface Profile extends Packet {
  continuous?: boolean;
  arp_keepalive?: boolean;
  streams?: Stream[];
  endpoint_groups?: EndpointGroup[];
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

export interface StreamSample {
  name: string;
  pg_id?: number | null;
  port?: number | null;
  tx_bps: number;
  rx_bps: number;
  tx_pps: number;
  rx_pps: number;
  drop_pps: number;
  latency_us?: number | null;
  cps?: number | null;
  active_flows?: number | null;
}

export interface HistoryPoint {
  time: number;
  tx: number;
  rx: number;
  streams?: Record<string, StreamSample>;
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

export interface BgpPeer {
  id: number;
  name: string;
  port: number;
  ip_version: IpVersion;
  local_ip: string;
  prefix_len: number;
  local_as: number;
  neighbor_ip: string;
  neighbor_as: number;
  vlan: number | null;
  mac?: string | null;
  router_id?: string | null;
  hold_time: number;
  connect_retry: number;
  next_hop_self: boolean;
  enabled: boolean;
}

export interface BgpPeerStatus extends BgpPeer {
  state: string;
  info: string;
  since: string;
  routes_advertised: number;
}

export interface BgpRoutePool {
  id: number;
  name: string;
  peer_name: string;
  ip_version: IpVersion;
  start_prefix: string;
  count: number;
  next_hop: string;
  as_path: number[];
  local_pref: number | null;
  med: number | null;
  communities: string[];
  enabled: boolean;
}

export interface BgpState {
  available: boolean;
  active: boolean;
  server_port: number;
  peers: BgpPeerStatus[];
  route_pools: BgpRoutePool[];
  total_routes: number;
  config_preview: string;
  error: string | null;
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
  flow_stats?: FlowStatsMode;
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

export interface NetworkPolicyEntry {
  cidr: string;
  rfc: string;
}

export interface NetworkPolicy {
  strict: boolean;
  session_override_allowed: boolean;
  allow_public: boolean;
  default_v4: NetworkPolicyEntry[];
  default_v6: NetworkPolicyEntry[];
  env_allow_v4: string[];
  env_allow_v6: string[];
  session_allow_v4: string[];
  session_allow_v6: string[];
  allow_v4: string[];
  allow_v6: string[];
  mcast_v4: string;
  mcast_v6: string;
  deny_v4: string[];
  deny_v6: string[];
  reserved_v4: NetworkPolicyEntry[];
  reserved_v6: NetworkPolicyEntry[];
  invalid_entries: string[];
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
  bgp?: BgpState;
  limits?: Limits;
  network_policy?: NetworkPolicy;
}

export interface ProfileDraft {
  duration: number;
  continuous: boolean;
  arp_keepalive: boolean;
  streams: Stream[];
  endpoint_groups: EndpointGroup[];
}

export interface ValidationIssue {
  id: string;
  streamId?: number;
  field?: string;
  tab?: 'headers' | 'qos' | 'rate';
  message: string;
  suggestedCidr?: string;
}
