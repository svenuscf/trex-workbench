"""Bounded lab protocol packets, independent of benchmark streams/PG counters."""
import ipaddress
import struct


def checksum(data):
    data += b'\0' * (len(data) % 2)
    total = sum(struct.unpack(f'!{len(data)//2}H', data))
    while total >> 16:
        total = (total & 65535) + (total >> 16)
    return (~total) & 65535


def _eth_header(dst_mac_bytes, src_mac, ethertype, vlan=None):
    src = bytes.fromhex(src_mac.replace(':', ''))
    tag = b'\x81\x00' + struct.pack('!H', vlan & 0x0fff) if vlan is not None else b''
    return dst_mac_bytes + src + tag + struct.pack('!H', ethertype)


def igmp_frame(src_mac, src_ip, group, leave=False, vlan=None):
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
    frame = _eth_header(mac, src_mac, 0x0800, vlan=vlan) + ip + igmp
    return frame.ljust(60, b'\0')


def arp_request_frame(src_mac, src_ip, target_ip, vlan=None):
    """RFC826 ARP Request (spa=src_ip, tpa=target_ip).

    When target_ip is the DUT gateway IP, RFC826 requires the gateway to process
    the request and refresh/re-create its ARP entry for (src_ip -> src_mac),
    even on platforms (such as Junos) that ignore unsolicited GARP for expired
    entries.
    """
    src_bytes = ipaddress.IPv4Address(src_ip).packed
    tgt_bytes = ipaddress.IPv4Address(target_ip).packed
    mac_bytes = bytes.fromhex(src_mac.replace(':', ''))
    arp = struct.pack('!HHBBH6s4s6s4s',
                      1, 0x0800, 6, 4, 1,
                      mac_bytes, src_bytes, b'\x00' * 6, tgt_bytes)
    frame = _eth_header(b'\xff' * 6, src_mac, 0x0806, vlan=vlan) + arp
    return frame.ljust(60, b'\0')


def garp_frame(src_mac, src_ip, vlan=None):
    """RFC5227 Gratuitous ARP Request announcing src_ip -> src_mac on the L2 segment."""
    return arp_request_frame(src_mac, src_ip, src_ip, vlan=vlan)


def send_membership(client, row, leave=False):
    from trex.stl.api import Ether
    # Raw bytes would make push_packets replace the multicast MAC with the GW.
    packet = Ether(igmp_frame(row['mac'], row['source'], row['group'], leave, vlan=row.get('vlan')))
    client.push_packets(pkts=[packet], ports=[row['port']], force=False)


def send_garp(client, port, src_mac, src_ip, vlan=None):
    from trex.stl.api import Ether
    packet = Ether(garp_frame(src_mac, src_ip, vlan=vlan))
    client.push_packets(pkts=[packet], ports=[port], force=False)


def send_arp_request(client, port, src_mac, src_ip, target_ip, vlan=None):
    from trex.stl.api import Ether
    packet = Ether(arp_request_frame(src_mac, src_ip, target_ip, vlan=vlan))
    client.push_packets(pkts=[packet], ports=[port], force=False)
