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
        api.Stream(id=3, port=1, pg_id=1003, unit='mbps', rate=5)]))
    assert len(bench.stream_map) == 3
    print('STL mixed-rate multi-stream + PG IDs: passed')
    bench.mode = 'ASTF'
    bench.apply(api.Profile(protocol='TCP', latency=False, streams=[
        api.Stream(id=1, port=0, pg_id=1001, protocol='TCP', latency=False, dst_port=80, flows=256),
        api.Stream(id=2, port=0, pg_id=1002, protocol='TCP', latency=False, dst_port=81, flows=256)]))
    assert len(bench.stream_map) == 2
    print('ASTF multiple templates + template groups: passed')
