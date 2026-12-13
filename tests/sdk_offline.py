"""Run where the official TRex SDK is installed. Compile real SDK profiles without contacting an engine/NIC."""
import json
import backend.app as api


class OfflineClient:
    def get_port(self, port): return self
    def sync_streams(self): return True
    def get_all_streams(self): return {}
    def get_active_pgids(self): return {'flow_stats': [], 'latency': []}
    def get_active_ports(self): return []
    def is_traffic_active(self): return False
    def get_port_info(self):
        return [{'index': i, 'link': {'up': True}} for i in range(4)]
    def get_acquired_ports(self): return [0, 1, 2, 3]
    def remove_all_streams(self, **kw): pass
    def add_streams(self, stream, **kw):
        encoded = stream.to_json()
        assert encoded['packet']['binary']
        json.dumps(encoded)
        return 0  # Actual v3.08 RC.data() scalar shape; zero is a valid stream ID.
    def load_profile(self, profile):
        encoded = profile.to_json()
        assert encoded['templates']
        json.dumps(encoded)


if __name__ == '__main__':
    import sys
    sys.path.insert(0, str(api.SDK))
    api.LIVE_ENABLED = True
    bench = api.Bench()
    bench.connected, bench.driver, bench.client = True, 'live', OfflineClient()
    bench.owned = [0, 1, 2, 3]
    for protocol in ['UDP', 'TCP']:
        for flows in [1, 32]:
            bench.apply(api.Profile(protocol=protocol, flows=flows, latency=protocol == 'UDP', vlan=10))
            print(f'STL {protocol} flows={flows}: SDK serialization passed')
    bench.mode = 'ASTF'
    bench.apply(api.Profile(protocol='TCP', latency=False, flows=32))
    print('ASTF TCP: SDK serialization passed; no engine connection or traffic')
    bench.mode = 'STL'
    bench.apply(api.Profile(streams=[api.Stream(id=1, port=0, pg_id=1001),
        api.Stream(id=2, port=0, pg_id=1002, protocol='TCP', latency=False, rate=250, flows=16),
        api.Stream(id=3, port=1, pg_id=1003, unit='mbps', rate=5),
        api.Stream(id=4, port=0, pg_id=1004, protocol='ICMP', flows=4, tx_mode='single_burst', total_pkts=200),
        api.Stream(id=5, port=1, pg_id=1005, ip_version=6, protocol='UDP', src_ip='fd00:10::2', dst_ip='fd00:20::2',
                   frame_size=128, flows=8, tx_mode='multi_burst', burst_pkts=50, burst_count=4, ibg_us=50000),
        api.Stream(id=6, port=1, pg_id=1006, ip_version=6, protocol='ICMPv6', icmp_type=128,
                   src_ip='2001:db8:1::2', dst_ip='2001:db8:2::2', frame_size=128),
        api.Stream(id=7, port=0, pg_id=1007, protocol='UDP', outer_vlan=100, vlan=200,
                   dscp=46, ecn=2, ttl=32, src_mac='02:aa:bb:cc:dd:01', dst_mac='02:aa:bb:cc:dd:02', frame_size=128),
        api.Stream(id=8, port=1, pg_id=1008, protocol='UDP', src_ip='10.10.0.2', dst_ip='10.20.0.2', flows=8,
                   dscp=26, ecn=2, ttl=64, vxlan_enabled=True, vxlan_vni=10100,
                   vxlan_src_ip='20.0.0.2', vxlan_dst_ip='10.0.0.2', vxlan_dscp=26, vxlan_ecn=2, frame_size=192),
        api.Stream(id=9, port=0, pg_id=1009, protocol='UDP', src_ip='10.0.0.2', dst_ip='203.0.113.10',
                   flows=4096, dst_flows=100, src_port=1024, src_port_count=16384, dst_port=80, dst_port_count=4,
                   vm_op='random', vm_cache_size=1024, flow_stats='off', latency=False, frame_size=1500, rate=1000, unit='mbps')]))
    assert len(bench.stream_map) == 9
    print('STL mixed-rate, ICMP, IPv6, Burst, QinQ, QoS/ECN, MAC, VXLAN, Multi-Field VM + Stats Off: passed')
    bench.mode = 'ASTF'
    bench.apply(api.Profile(protocol='TCP', latency=False, streams=[
        api.Stream(id=1, port=0, pg_id=1001, protocol='TCP', latency=False, dst_port=80, flows=256),
        api.Stream(id=2, port=0, pg_id=1002, protocol='TCP', latency=False, dst_port=81, flows=256)]))
    assert len(bench.stream_map) == 2
    print('ASTF multiple templates + template groups: passed')
