import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  GitBranch,
  Play,
  Plus,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  BgpPeer,
  BgpRoutePool,
  BgpState,
  IpVersion,
  Port,
} from '../types';
import { request } from '../api';

interface BgpRoutingProps {
  bgp?: BgpState;
  driver: 'demo' | 'live';
  ports: Port[];
  selectedPorts: number[];
  owned: boolean;
  writeable: boolean;
  frozen: boolean;
  busy: string;
  onApply: (body: { peers: BgpPeer[]; route_pools: BgpRoutePool[] }) => Promise<unknown>;
  onClear: () => Promise<unknown>;
  onSendTrafficToPool: (pool: BgpRoutePool, peer?: BgpPeer) => void;
}

function defaultPeers(ports: number[]): BgpPeer[] {
  const p0 = ports[0] ?? 0;
  return [
    {
      id: 1,
      name: `bgp_p${p0}`,
      port: p0,
      ip_version: 4,
      local_ip: p0 % 2 === 1 ? '20.0.0.3' : '10.0.0.3',
      prefix_len: 24,
      local_as: 65000,
      neighbor_ip: p0 % 2 === 1 ? '20.0.0.1' : '10.0.0.1',
      neighbor_as: 65001,
      vlan: null,
      mac: null,
      router_id: null,
      hold_time: 15,
      connect_retry: 5,
      next_hop_self: false,
      enabled: true,
    },
  ];
}

function defaultPools(ports: number[]): BgpRoutePool[] {
  const p0 = ports[0] ?? 0;
  return [
    {
      id: 1,
      name: 'Lab injected prefixes',
      peer_name: `bgp_p${p0}`,
      ip_version: 4,
      start_prefix: '10.200.0.0/24',
      count: 10,
      next_hop: p0 % 2 === 1 ? '20.0.0.2' : '10.0.0.2',
      as_path: [],
      local_pref: null,
      med: null,
      communities: [],
      enabled: true,
    },
  ];
}

function parseIntList(text: string): number[] {
  return text
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n > 0);
}

function parseStringList(text: string): string[] {
  return text
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function BgpRouting({
  bgp,
  driver,
  ports,
  selectedPorts,
  owned,
  writeable,
  frozen,
  busy,
  onApply,
  onClear,
  onSendTrafficToPool,
}: BgpRoutingProps) {
  const [open, setOpen] = useState(false);
  const [peers, setPeers] = useState<BgpPeer[]>(() => defaultPeers(selectedPorts));
  const [pools, setPools] = useState<BgpRoutePool[]>(() => defaultPools(selectedPorts));
  const [hydratedFromServer, setHydratedFromServer] = useState(false);
  const [editingPeerId, setEditingPeerId] = useState<number | null>(null);
  const [editingPoolId, setEditingPoolId] = useState<number | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewText, setPreviewText] = useState('');
  const [previewMeta, setPreviewMeta] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [copiedCfg, setCopiedCfg] = useState(false);

  // Hydrate live active BGP config on first load / reload if already active on the backend
  useEffect(() => {
    if (!hydratedFromServer && bgp?.active && bgp.peers.length > 0) {
      setHydratedFromServer(true);
      setPeers(
        bgp.peers.map(({ state: _s, info: _i, since: _t, routes_advertised: _r, ...p }) => p),
      );
      setPools(bgp.route_pools);
      if (bgp.config_preview) setPreviewText(bgp.config_preview);
    }
  }, [bgp, hydratedFromServer]);

  const portOptionIds = useMemo(
    () =>
      Array.from(
        new Set([
          ...(ports.length > 0 ? ports.map((p) => p.id) : [0, 1]),
          ...selectedPorts,
          ...peers.map((p) => p.port),
        ]),
      ).sort((a, b) => a - b),
    [ports, selectedPorts, peers],
  );

  const livePeerByName = useMemo(
    () => new Map((bgp?.peers ?? []).map((p) => [p.name, p])),
    [bgp],
  );

  const establishedCount = (bgp?.peers ?? []).filter(
    (p) => p.info.toLowerCase().includes('established') || p.state.toLowerCase() === 'up',
  ).length;
  const activePeerCount = (bgp?.peers ?? []).filter((p) => p.enabled).length;
  const plannedRoutes = pools
    .filter((p) => p.enabled)
    .reduce((acc, p) => acc + (Number.isFinite(p.count) ? p.count : 0), 0);
  const enabledPeers = peers.filter((p) => p.enabled);

  const addPeer = () => {
    const nextId = Math.max(0, ...peers.map((p) => p.id)) + 1;
    const cyclePorts = selectedPorts.length > 0 ? selectedPorts : portOptionIds;
    const nextPort = cyclePorts[peers.length % cyclePorts.length] ?? 0;
    const isOdd = nextPort % 2 === 1;
    const samePortCount = peers.filter((p) => p.port === nextPort).length;
    const lastOctet = Math.min(250, 3 + samePortCount);
    const usedAsns = new Set([...peers.map((p) => p.local_as), ...peers.map((p) => p.neighbor_as), 65001]);
    let localAs = 65000;
    while (usedAsns.has(localAs)) localAs += 1;
    const baseName = samePortCount === 0 ? `bgp_p${nextPort}` : `bgp_p${nextPort}_${samePortCount + 1}`;
    const existingNames = new Set(peers.map((p) => p.name));
    let name = baseName;
    let suffix = 2;
    while (existingNames.has(name)) {
      name = `${baseName}_${suffix}`;
      suffix += 1;
    }
    const created: BgpPeer = {
      id: nextId,
      name,
      port: nextPort,
      ip_version: 4,
      local_ip: isOdd ? `20.0.0.${lastOctet}` : `10.0.0.${lastOctet}`,
      prefix_len: 24,
      local_as: localAs,
      neighbor_ip: isOdd ? '20.0.0.1' : '10.0.0.1',
      neighbor_as: 65001,
      vlan: null,
      mac: null,
      router_id: null,
      hold_time: 15,
      connect_retry: 5,
      next_hop_self: false,
      enabled: true,
    };
    setPeers((prev) => [...prev, created]);
    setEditingPeerId(nextId);
  };

  const loadDualPortPreset = () => {
    const p0 = portOptionIds[0] ?? 0;
    const p1 = portOptionIds[1] ?? (p0 === 0 ? 1 : 0);
    setPeers([
      {
        id: 1,
        name: `bgp_p${p0}`,
        port: p0,
        ip_version: 4,
        local_ip: '10.0.0.3',
        prefix_len: 24,
        local_as: 65000,
        neighbor_ip: '10.0.0.1',
        neighbor_as: 65001,
        vlan: null,
        mac: null,
        router_id: '10.0.0.3',
        hold_time: 15,
        connect_retry: 5,
        next_hop_self: false,
        enabled: true,
      },
      {
        id: 2,
        name: `bgp_p${p1}`,
        port: p1,
        ip_version: 4,
        local_ip: '20.0.0.3',
        prefix_len: 24,
        local_as: 65002,
        neighbor_ip: '20.0.0.1',
        neighbor_as: 65001,
        vlan: null,
        mac: null,
        router_id: '20.0.0.3',
        hold_time: 15,
        connect_retry: 5,
        next_hop_self: false,
        enabled: true,
      },
    ]);
    setPools([
      {
        id: 1,
        name: `P${p0} injected prefixes`,
        peer_name: `bgp_p${p0}`,
        ip_version: 4,
        start_prefix: '10.200.0.0/24',
        count: 10,
        next_hop: '10.0.0.2',
        as_path: [],
        local_pref: null,
        med: null,
        communities: [],
        enabled: true,
      },
      {
        id: 2,
        name: `P${p1} injected prefixes`,
        peer_name: `bgp_p${p1}`,
        ip_version: 4,
        start_prefix: '10.210.0.0/24',
        count: 10,
        next_hop: '20.0.0.2',
        as_path: [],
        local_pref: null,
        med: null,
        communities: [],
        enabled: true,
      },
    ]);
    setEditingPeerId(null);
    setEditingPoolId(null);
  };

  const updatePeer = (id: number, patch: Partial<BgpPeer>) => {
    setPeers((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        const next = { ...p, ...patch };
        if (patch.ip_version && patch.ip_version !== p.ip_version) {
          const isOdd = next.port % 2 === 1;
          next.prefix_len = patch.ip_version === 6 ? 64 : 24;
          next.local_ip =
            patch.ip_version === 6
              ? isOdd
                ? 'fd00:20::3'
                : 'fd00:10::3'
              : isOdd
                ? '20.0.0.3'
                : '10.0.0.3';
          next.neighbor_ip =
            patch.ip_version === 6
              ? isOdd
                ? 'fd00:20::1'
                : 'fd00:10::1'
              : isOdd
                ? '20.0.0.1'
                : '10.0.0.1';
        }
        return next;
      }),
    );
  };

  const removePeer = (id: number) => {
    if (peers.length <= 1) return;
    setPeers((prev) => prev.filter((p) => p.id !== id));
    if (editingPeerId === id) setEditingPeerId(null);
  };

  const addPool = () => {
    const nextId = Math.max(0, ...pools.map((p) => p.id)) + 1;
    const firstPeer = peers[0];
    const isOdd = (firstPeer?.port ?? 0) % 2 === 1;
    const thirdOctet = Math.min(240, 200 + (nextId - 1) * 10);
    const created: BgpRoutePool = {
      id: nextId,
      name: `Prefix pool ${nextId}`,
      peer_name: firstPeer?.name ?? 'all',
      ip_version: firstPeer?.ip_version ?? 4,
      start_prefix:
        firstPeer?.ip_version === 6
          ? `fd00:${(200 + nextId).toString(16)}::/64`
          : `10.${thirdOctet}.0.0/24`,
      count: 10,
      next_hop:
        firstPeer?.ip_version === 6
          ? isOdd
            ? 'fd00:20::2'
            : 'fd00:10::2'
          : isOdd
            ? '20.0.0.2'
            : '10.0.0.2',
      as_path: [],
      local_pref: null,
      med: null,
      communities: [],
      enabled: true,
    };
    setPools((prev) => [...prev, created]);
    setEditingPoolId(nextId);
  };

  const updatePool = (id: number, patch: Partial<BgpRoutePool>) => {
    setPools((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        const next = { ...p, ...patch };
        if (patch.ip_version && patch.ip_version !== p.ip_version) {
          next.start_prefix = patch.ip_version === 6 ? 'fd00:200::/64' : '10.200.0.0/24';
          next.next_hop = patch.ip_version === 6 ? 'fd00:10::2' : '10.0.0.2';
        }
        return next;
      }),
    );
  };

  const removePool = (id: number) => {
    setPools((prev) => prev.filter((p) => p.id !== id));
    if (editingPoolId === id) setEditingPoolId(null);
  };

  const handlePreview = async () => {
    setPreviewError('');
    try {
      const res = await request<{ config_preview: string; total_routes: number; peers: number }>(
        'bgp/preview',
        { peers, route_pools: pools },
      );
      setPreviewText(res.config_preview);
      setPreviewMeta(`${res.peers} peer(s) · ${res.total_routes.toLocaleString()} route(s)`);
      setPreviewOpen(true);
    } catch (e) {
      setPreviewError((e as Error).message);
      setPreviewOpen(true);
    }
  };

  const handleCopyPreview = () => {
    navigator.clipboard
      ?.writeText(previewText)
      .then(() => {
        setCopiedCfg(true);
        setTimeout(() => setCopiedCfg(false), 1500);
      })
      .catch(() => {});
  };

  const pybirdReady = bgp?.available ?? driver === 'demo';
  const canApply = writeable && owned && !frozen && enabledPeers.length > 0 && pybirdReady;

  return (
    <section className="panel bgp-panel" aria-label="BGP Routing and Route Injection">
      <div className="ep-head">
        <button
          type="button"
          className="ep-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? (
            <ChevronDown size={15} aria-hidden="true" />
          ) : (
            <ChevronRight size={15} aria-hidden="true" />
          )}
          <GitBranch size={15} aria-hidden="true" />
          <div className="ep-title-group">
            <span className="eyebrow">01D · BGP ROUTING / ROUTE INJECTION (BIRD)</span>
            <strong>
              {bgp?.active
                ? `${establishedCount}/${activePeerCount} Established · ${(bgp.total_routes ?? 0).toLocaleString()} routes`
                : `${peers.length} ${peers.length === 1 ? 'peer' : 'peers'} · ${plannedRoutes.toLocaleString()} routes staged`}
            </strong>
          </div>
          <div className="ep-summary-chips">
            {bgp?.active ? (
              <span className="pill pill-sm pill-good mono">BGP ACTIVE</span>
            ) : pybirdReady ? (
              <span className="pill pill-sm pill-muted mono">
                {driver === 'demo' ? 'Demo BIRD ready' : `PyBird :${bgp?.server_port ?? 4509} ready`}
              </span>
            ) : (
              <span
                className="pill pill-sm pill-warn mono"
                title="Start TRex STL with --software --bird-server and stack: linux_based to enable live BGP"
              >
                PyBird offline
              </span>
            )}
            {(bgp?.peers ?? []).map((p) => {
              const up =
                p.info.toLowerCase().includes('established') || p.state.toLowerCase() === 'up';
              return (
                <span
                  key={p.name}
                  className={`pill pill-sm mono ${up ? 'pill-good' : 'pill-warn'}`}
                >
                  {p.name}: {p.info || p.state}
                </span>
              );
            })}
          </div>
        </button>

        <div className="button-group">
          {bgp?.active && (
            <button
              type="button"
              className="button small danger"
              disabled={!writeable || frozen}
              onClick={() => void onClear()}
            >
              <Square size={12} aria-hidden="true" />
              <span>Withdraw BGP</span>
            </button>
          )}
          <button
            type="button"
            className="button small primary"
            disabled={!canApply}
            title={
              !pybirdReady
                ? 'TRex PyBird server (:4509) is not reachable'
                : !owned
                  ? 'Acquire BGP peer port(s) first'
                  : 'Push BIRD peers and advertise configured prefixes'
            }
            onClick={() => void onApply({ peers, route_pools: pools })}
          >
            <Play size={12} aria-hidden="true" />
            <span>{busy === 'bgp/apply' ? 'Applying…' : 'Apply BGP'}</span>
          </button>
        </div>
      </div>

      {open && (
        <div className="ep-body">
          {bgp?.error && (
            <div className="ep-card-error" role="alert">
              <AlertCircle size={13} aria-hidden="true" />
              <span>PyBird poll error: {bgp.error}</span>
            </div>
          )}

          {!pybirdReady && driver === 'live' && (
            <div className="bgp-notice">
              <AlertCircle size={14} aria-hidden="true" />
              <span>
                Live PyBird server is not reachable on port <code>{bgp?.server_port ?? 4509}</code>.
                Launch TRex STL with <code>--software --bird-server</code> and{' '}
                <code>stack: linux_based</code> to peer live, or use <strong>Preview bird.conf</strong>{' '}
                / <strong>Demo engine</strong> to author and validate configs.
              </span>
            </div>
          )}

          {/* Section 1: BGP Peers */}
          <div className="bgp-subpanel">
            <div className="bgp-subhead">
              <div>
                <strong>BGP Peers (TRex BIRD 2.0 speakers)</strong>
                <small>
                  Runs inside TRex Linux netns with filtered BGP service mode so STL &amp; ASTF traffic run alongside BGP
                </small>
              </div>
              <div className="button-group">
                <button
                  type="button"
                  className="button tiny"
                  disabled={frozen}
                  title="Load two distinct eBGP peers (P0 AS 65000 + P1 AS 65002) with per-port route pools"
                  onClick={loadDualPortPreset}
                >
                  <span>Dual-port (P0 + P1)</span>
                </button>
                <button
                  type="button"
                  className="button tiny"
                  disabled={frozen || peers.length >= 64}
                  onClick={addPeer}
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>Add peer</span>
                </button>
              </div>
            </div>

            <div className="ep-grid">
              {peers.map((p) => {
                const live = livePeerByName.get(p.name);
                const isUp =
                  live &&
                  (live.info.toLowerCase().includes('established') ||
                    live.state.toLowerCase() === 'up');
                const isEditing = editingPeerId === p.id;
                return (
                  <div
                    key={p.id}
                    className={`ep-card ${isEditing ? 'editing' : ''} ${!p.enabled ? 'muted' : ''}`}
                  >
                    <div className="ep-card-head">
                      <div className="ep-card-title">
                        <input
                          type="checkbox"
                          aria-label={`Enable peer ${p.name}`}
                          checked={p.enabled}
                          disabled={frozen}
                          onChange={(e) => updatePeer(p.id, { enabled: e.target.checked })}
                        />
                        <span className="port-tag">P{p.port}</span>
                        <strong className="mono">{p.name}</strong>
                        {live ? (
                          <span className={`pill pill-sm mono ${isUp ? 'pill-good' : 'pill-warn'}`}>
                            {live.info || live.state}
                            {live.since ? ` · ${live.since}` : ''}
                          </span>
                        ) : (
                          <span className="pill pill-sm pill-muted mono">Staged</span>
                        )}
                      </div>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="button tiny ghost"
                          disabled={frozen}
                          onClick={() => setEditingPeerId(isEditing ? null : p.id)}
                        >
                          {isEditing ? 'Done' : 'Edit'}
                        </button>
                        <button
                          type="button"
                          className="icon-button tiny danger-hover"
                          disabled={frozen || peers.length <= 1}
                          aria-label={`Remove peer ${p.name}`}
                          onClick={() => removePeer(p.id)}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <div className="ep-card-meta mono">
                      <span>
                        Local {p.local_ip}/{p.prefix_len} (AS {p.local_as})
                      </span>
                      <span>
                        → Peer {p.neighbor_ip} (AS {p.neighbor_as})
                      </span>
                      {p.vlan != null && <span>VLAN {p.vlan}</span>}
                      {live && <span>{live.routes_advertised.toLocaleString()} adv</span>}
                    </div>

                    {isEditing && (
                      <div className="ep-card-editor">
                        <div className="fields three">
                          <label className="field">
                            <span>Peer name</span>
                            <input
                              className="mono"
                              value={p.name}
                              disabled={frozen}
                              onChange={(e) => updatePeer(p.id, { name: e.target.value })}
                            />
                          </label>
                          <label className="field">
                            <span>Port</span>
                            <select
                              value={p.port}
                              disabled={frozen}
                              onChange={(e) => updatePeer(p.id, { port: Number(e.target.value) })}
                            >
                              {portOptionIds.map((pid) => (
                                <option key={pid} value={pid}>
                                  P{pid}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="field">
                            <span>Address family</span>
                            <select
                              value={p.ip_version}
                              disabled={frozen}
                              onChange={(e) =>
                                updatePeer(p.id, { ip_version: Number(e.target.value) as IpVersion })
                              }
                            >
                              <option value={4}>IPv4 unicast</option>
                              <option value={6}>IPv6 unicast</option>
                            </select>
                          </label>
                        </div>

                        <div className="fields four">
                          <label className="field">
                            <span>Local speaker IP</span>
                            <input
                              className="mono"
                              value={p.local_ip}
                              disabled={frozen}
                              onChange={(e) => updatePeer(p.id, { local_ip: e.target.value })}
                            />
                          </label>
                          <label className="field">
                            <span>Prefix len</span>
                            <input
                              type="number"
                              min={p.ip_version === 6 ? 32 : 8}
                              max={p.ip_version === 6 ? 126 : 30}
                              className="mono"
                              value={p.prefix_len}
                              disabled={frozen}
                              onChange={(e) => updatePeer(p.id, { prefix_len: Number(e.target.value) })}
                            />
                          </label>
                          <label className="field">
                            <span>Local AS</span>
                            <input
                              type="number"
                              min={1}
                              className="mono"
                              value={p.local_as}
                              disabled={frozen}
                              onChange={(e) => updatePeer(p.id, { local_as: Number(e.target.value) })}
                            />
                          </label>
                          <label className="field">
                            <span>Hold time (s)</span>
                            <input
                              type="number"
                              min={3}
                              max={3600}
                              className="mono"
                              value={p.hold_time}
                              disabled={frozen}
                              onChange={(e) => updatePeer(p.id, { hold_time: Number(e.target.value) })}
                            />
                          </label>
                        </div>

                        <div className="fields four">
                          <label className="field">
                            <span>DUT neighbor IP</span>
                            <input
                              className="mono"
                              value={p.neighbor_ip}
                              disabled={frozen}
                              onChange={(e) => updatePeer(p.id, { neighbor_ip: e.target.value })}
                            />
                          </label>
                          <label className="field">
                            <span>DUT neighbor AS</span>
                            <input
                              type="number"
                              min={1}
                              className="mono"
                              value={p.neighbor_as}
                              disabled={frozen}
                              onChange={(e) => updatePeer(p.id, { neighbor_as: Number(e.target.value) })}
                            />
                          </label>
                          <label className="field">
                            <span>Router ID (IPv4)</span>
                            <input
                              className="mono"
                              placeholder={p.ip_version === 4 ? p.local_ip : `10.255.${p.port}.${p.id}`}
                              value={p.router_id ?? ''}
                              disabled={frozen}
                              onChange={(e) =>
                                updatePeer(p.id, { router_id: e.target.value.trim() || null })
                              }
                            />
                          </label>
                          <label className="field">
                            <span>Optional 802.1Q VLAN</span>
                            <input
                              type="number"
                              min={1}
                              max={4094}
                              placeholder="Untagged"
                              className="mono"
                              value={p.vlan ?? ''}
                              disabled={frozen}
                              onChange={(e) =>
                                updatePeer(p.id, { vlan: e.target.value ? Number(e.target.value) : null })
                              }
                            />
                          </label>
                        </div>

                        <label className="check-inline">
                          <input
                            type="checkbox"
                            checked={p.next_hop_self}
                            disabled={frozen}
                            onChange={(e) => updatePeer(p.id, { next_hop_self: e.target.checked })}
                          />
                          <span>
                            Force next-hop-self (leave off to advertise TRex data-plane IP next-hop e.g.{' '}
                            <code>10.0.0.2</code>)
                          </span>
                        </label>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Section 2: Prefix / Route Pools */}
          <div className="bgp-subpanel">
            <div className="bgp-subhead">
              <div>
                <strong>Prefix Pools to Inject ({plannedRoutes.toLocaleString()} routes)</strong>
                <small>
                  Expand CIDR blocks up to 10,000 prefixes per pool (50,000 total) with optional AS-Path, MED, Local-Pref &amp; communities
                </small>
              </div>
              <button
                type="button"
                className="button tiny"
                disabled={frozen || pools.length >= 64}
                onClick={addPool}
              >
                <Plus size={12} aria-hidden="true" />
                <span>Add route pool</span>
              </button>
            </div>

            {pools.length === 0 ? (
              <div className="empty-inline">
                No route pools configured — peers will establish BGP without advertising prefixes.
              </div>
            ) : (
              <div className="ep-grid">
                {pools.map((rp) => {
                  const isEditing = editingPoolId === rp.id;
                  const boundPeer = peers.find((p) => p.name === rp.peer_name) ?? peers[0];
                  return (
                    <div
                      key={rp.id}
                      className={`ep-card ${isEditing ? 'editing' : ''} ${!rp.enabled ? 'muted' : ''}`}
                    >
                      <div className="ep-card-head">
                        <div className="ep-card-title">
                          <input
                            type="checkbox"
                            aria-label={`Enable pool ${rp.name}`}
                            checked={rp.enabled}
                            disabled={frozen}
                            onChange={(e) => updatePool(rp.id, { enabled: e.target.checked })}
                          />
                          <strong>{rp.name}</strong>
                          <span className="pill pill-sm pill-muted mono">
                            {rp.count.toLocaleString()} {rp.count === 1 ? 'route' : 'routes'}
                          </span>
                        </div>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="button tiny"
                            disabled={frozen}
                            title="Add an STL traffic stream targeting this injected BGP prefix"
                            onClick={() => onSendTrafficToPool(rp, boundPeer)}
                          >
                            <ArrowUpRight size={12} aria-hidden="true" />
                            <span>Send traffic</span>
                          </button>
                          <button
                            type="button"
                            className="button tiny ghost"
                            disabled={frozen}
                            onClick={() => setEditingPoolId(isEditing ? null : rp.id)}
                          >
                            {isEditing ? 'Done' : 'Edit'}
                          </button>
                          <button
                            type="button"
                            className="icon-button tiny danger-hover"
                            disabled={frozen}
                            aria-label={`Remove route pool ${rp.name}`}
                            onClick={() => removePool(rp.id)}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      <div className="ep-card-meta mono">
                        <span>{rp.start_prefix}</span>
                        <span>via {rp.next_hop}</span>
                        <span>peer: {rp.peer_name}</span>
                        {rp.as_path.length > 0 && <span>AS-path +{rp.as_path.join(' ')}</span>}
                        {rp.med != null && <span>MED {rp.med}</span>}
                        {rp.communities.length > 0 && <span>comm {rp.communities.join(',')}</span>}
                      </div>

                      {isEditing && (
                        <div className="ep-card-editor">
                          <div className="fields three">
                            <label className="field">
                              <span>Pool name</span>
                              <input
                                value={rp.name}
                                disabled={frozen}
                                onChange={(e) => updatePool(rp.id, { name: e.target.value })}
                              />
                            </label>
                            <label className="field">
                              <span>Export via peer</span>
                              <select
                                value={rp.peer_name}
                                disabled={frozen}
                                onChange={(e) => updatePool(rp.id, { peer_name: e.target.value })}
                              >
                                <option value="all">All matching peers</option>
                                {peers.map((p) => (
                                  <option key={p.name} value={p.name}>
                                    {p.name} (P{p.port})
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="field">
                              <span>IP family</span>
                              <select
                                value={rp.ip_version}
                                disabled={frozen}
                                onChange={(e) =>
                                  updatePool(rp.id, {
                                    ip_version: Number(e.target.value) as IpVersion,
                                  })
                                }
                              >
                                <option value={4}>IPv4</option>
                                <option value={6}>IPv6</option>
                              </select>
                            </label>
                          </div>

                          <div className="fields three">
                            <label className="field">
                              <span>Start CIDR prefix</span>
                              <input
                                className="mono"
                                value={rp.start_prefix}
                                disabled={frozen}
                                onChange={(e) => updatePool(rp.id, { start_prefix: e.target.value })}
                              />
                            </label>
                            <label className="field">
                              <span>Prefix count (1–10,000)</span>
                              <input
                                type="number"
                                min={1}
                                max={10000}
                                className="mono"
                                value={rp.count}
                                disabled={frozen}
                                onChange={(e) => updatePool(rp.id, { count: Number(e.target.value) })}
                              />
                            </label>
                            <label className="field">
                              <span>Next-hop IP</span>
                              <input
                                className="mono"
                                value={rp.next_hop}
                                disabled={frozen}
                                onChange={(e) => updatePool(rp.id, { next_hop: e.target.value })}
                              />
                            </label>
                          </div>

                          <div className="fields four">
                            <label className="field">
                              <span>AS-Path prepend</span>
                              <input
                                className="mono"
                                placeholder="e.g. 65100 65200"
                                defaultValue={rp.as_path.join(' ')}
                                disabled={frozen}
                                onBlur={(e) =>
                                  updatePool(rp.id, { as_path: parseIntList(e.target.value) })
                                }
                              />
                            </label>
                            <label className="field">
                              <span>Local-Pref</span>
                              <input
                                type="number"
                                min={0}
                                placeholder="Optional"
                                className="mono"
                                value={rp.local_pref ?? ''}
                                disabled={frozen}
                                onChange={(e) =>
                                  updatePool(rp.id, {
                                    local_pref: e.target.value ? Number(e.target.value) : null,
                                  })
                                }
                              />
                            </label>
                            <label className="field">
                              <span>MED</span>
                              <input
                                type="number"
                                min={0}
                                placeholder="Optional"
                                className="mono"
                                value={rp.med ?? ''}
                                disabled={frozen}
                                onChange={(e) =>
                                  updatePool(rp.id, {
                                    med: e.target.value ? Number(e.target.value) : null,
                                  })
                                }
                              />
                            </label>
                            <label className="field">
                              <span>Communities</span>
                              <input
                                className="mono"
                                placeholder="65000:100, 65000:200"
                                defaultValue={rp.communities.join(', ')}
                                disabled={frozen}
                                onBlur={(e) =>
                                  updatePool(rp.id, { communities: parseStringList(e.target.value) })
                                }
                              />
                            </label>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Action bar & bird.conf preview */}
          <div className="bgp-action-bar">
            <div className="button-group">
              <button
                type="button"
                className="button small"
                disabled={frozen || enabledPeers.length === 0}
                onClick={() => void handlePreview()}
              >
                <Code2 size={13} aria-hidden="true" />
                <span>Preview bird.conf</span>
              </button>
              {previewOpen && (
                <button
                  type="button"
                  className="button tiny ghost"
                  onClick={() => setPreviewOpen(false)}
                >
                  Hide preview
                </button>
              )}
            </div>

            <div className="button-group">
              {bgp?.active && (
                <button
                  type="button"
                  className="button small danger"
                  disabled={!writeable || frozen}
                  onClick={() => void onClear()}
                >
                  <Square size={12} aria-hidden="true" />
                  <span>Withdraw &amp; stop BGP</span>
                </button>
              )}
              <button
                type="button"
                className="button small primary"
                disabled={!canApply}
                onClick={() => void onApply({ peers, route_pools: pools })}
              >
                <Play size={12} aria-hidden="true" />
                <span>
                  {busy === 'bgp/apply'
                    ? 'Applying BGP…'
                    : `Apply BGP & inject ${plannedRoutes.toLocaleString()} routes`}
                </span>
              </button>
            </div>
          </div>

          {previewOpen && (
            <div className="raw-inspect-box bgp-preview-box">
              {previewError ? (
                <div className="ep-card-error" role="alert">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>{previewError}</span>
                </div>
              ) : (
                <>
                  <div className="raw-inspect-head">
                    <strong>Generated BIRD 2.0 configuration · {previewMeta}</strong>
                    <button
                      type="button"
                      className="button tiny ghost"
                      onClick={handleCopyPreview}
                    >
                      {copiedCfg ? (
                        <>
                          <Check size={12} aria-hidden="true" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy size={12} aria-hidden="true" />
                          <span>Copy bird.conf</span>
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="mono">{previewText}</pre>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
