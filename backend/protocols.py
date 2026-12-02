"""Bounded lab protocol packets, independent of benchmark streams/PG counters."""
import ipaddress
import struct


def checksum(data):
    data += b'\0' * (len(data) % 2)
    total = sum(struct.unpack(f'!{len(data)//2}H', data))
    while total >> 16:
        total = (total & 65535) + (total >> 16)
    return (~total) & 65535


def igmp_frame(src_mac, src_ip, group, leave=False):
    """RFC2236 report/leave: TTL1, Router Alert and explicit multicast MAC."""
    address = ipaddress.IPv4Address(group)
    if address not in ipaddress.IPv4Network('239.0.0.0/8'):
        raise ValueError('Use an administratively scoped 239.0.0.0/8 lab group')
    dst = ipaddress.IPv4Address('224.0.0.2') if leave else address
    mac = b'\x01\x00\x5e' + (int(dst) & 0x7fffff).to_bytes(3, 'big')
    igmp = struct.pack('!BBH4s', 0x17 if leave else 0x16, 0, 0, address.packed)
    igmp = igmp[:2] + struct.pack('!H', checksum(igmp)) + igmp[4:]
    ip = struct.pack('!BBHHHBBH4s4s4s', 0x46, 0, 32, 0, 0, 1, 2, 0,
                     ipaddress.IPv4Address(src_ip).packed, dst.packed, b'\x94\x04\0\0')
    ip = ip[:10] + struct.pack('!H', checksum(ip)) + ip[12:]
    frame = mac + bytes.fromhex(src_mac.replace(':', '')) + b'\x08\x00' + ip + igmp
    return frame.ljust(60, b'\0')


def send_membership(client, row, leave=False):
    from trex.stl.api import Ether
    # Raw bytes would make push_packets replace the multicast MAC with the GW.
    packet = Ether(igmp_frame(row['mac'], row['source'], row['group'], leave))
    client.push_packets(pkts=[packet], ports=[row['port']], force=False)
