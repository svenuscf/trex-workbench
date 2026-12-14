import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, RefreshCw, WifiOff, X } from 'lucide-react';
import type {
  BgpPeer,
  BgpRoutePool,
  Driver,
  EndpointGroup,
  Mode,
  Profile,
  ProfileDraft,
  Section,
  Snapshot,
  Stream,
  Theme,
} from './types';
import {
  DEFAULT_PACKET,
  INITIAL_SNAPSHOT,
  downloadJson,
  normalizeEndpointGroup,
  normalizeStream,
  request,
  seedEndpointGroups,
  seedStreams,
} from './api';
import { instantiatePreset, type TrafficPreset } from './presets';
import { validateProfile } from './validation';
import Sidebar from './components/Sidebar';
import TopBar from './components/TopBar';
import StatusStrip from './components/StatusStrip';
import PortGrid from './components/PortGrid';
import Protocols from './components/Protocols';
import EndpointGroups from './components/EndpointGroups';
import BgpRouting from './components/BgpRouting';
import TrafficTable from './components/TrafficTable';
import ThroughputChart from './components/ThroughputChart';
import RunControl from './components/RunControl';
import Statistics from './components/Statistics';
import StreamTelemetryChart from './components/StreamTelemetryChart';
import LatencyHistogram from './components/LatencyHistogram';
import EventLog from './components/EventLog';
import { SessionCounters, SystemInfo } from './components/SystemInfo';
import StartConfirmModal from './components/StartConfirmModal';
import SwitchEngineModal from './components/SwitchEngineModal';
import StressWizardModal from './components/StressWizardModal';

function makeInitialDraft(mode: Mode): ProfileDraft {
  return {
    duration: DEFAULT_PACKET.duration,
    continuous: false,
    arp_keepalive: true,
    streams: seedStreams(mode),
    endpoint_groups: seedEndpointGroups([0, 1]),
  };
}

function profileToPayload(mode: Mode, draft: ProfileDraft, ports: number[]): Profile {
  const first = draft.streams[0] ?? seedStreams(mode)[0];
  return {
    ...DEFAULT_PACKET,
    ...first,
    name: `${mode} traffic configuration`,
    ports,
    duration: draft.duration,
    continuous: draft.continuous,
    arp_keepalive: draft.arp_keepalive,
    streams: draft.streams,
    endpoint_groups: draft.endpoint_groups,
  };
}

export default function App() {
  const [state, setState] = useState<Snapshot>(INITIAL_SNAPSHOT);
  const [mode, setMode] = useState<Mode>('STL');
  const [driver, setDriver] = useState<Driver>('demo');
  const [draft, setDraft] = useState<ProfileDraft>(() => makeInitialDraft('STL'));
  const [selected, setSelected] = useState<number[]>([0, 1]);
  const [section, setSection] = useState<Section>('workspace');
  const [activeId, setActiveId] = useState<number>(1);
  const [editorOpen, setEditorOpen] = useState<boolean>(true);
  const [dirty, setDirty] = useState<boolean>(true);
  const [confirmOpen, setConfirmOpen] = useState<boolean>(false);
  const [stressWizardOpen, setStressWizardOpen] = useState<boolean>(false);
  const [switchModalTarget, setSwitchModalTarget] = useState<Mode | null>(null);
  const [busy, setBusy] = useState<string>('');
  const [actionError, setActionError] = useState<string>('');
  const [mismatchTarget, setMismatchTarget] = useState<Mode | null>(null);
  const [connError, setConnError] = useState<string>('');
  const [initializing, setInitializing] = useState<boolean>(true);
  const [mobileNavOpen, setMobileNavOpen] = useState<boolean>(false);
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('trex-theme');
    return saved === 'light' ? 'light' : 'dark';
  });

  const hydrated = useRef(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('trex-theme', theme);
  }, [theme]);

  const hydrateFromSnapshot = useCallback((s: Snapshot) => {
    setState(s);
    setConnError('');
    if (!hydrated.current) {
      hydrated.current = true;
      setMode(s.mode);
      setDriver(s.driver);
      if (s.profile) {
        const streams = s.profile.streams?.length
          ? s.profile.streams.map((st, idx) => normalizeStream(st, st.id ?? idx + 1, st.port ?? 0))
          : seedStreams(s.mode);
        const groups = s.profile.endpoint_groups?.length
          ? s.profile.endpoint_groups.map((g, idx) =>
              normalizeEndpointGroup(g, g.id ?? idx + 1, g.port ?? 0),
            )
          : seedEndpointGroups(s.profile.ports ?? [0, 1]);
        setDraft({
          duration: s.profile.duration ?? DEFAULT_PACKET.duration,
          continuous: Boolean(s.profile.continuous),
          arp_keepalive: s.profile.arp_keepalive ?? true,
          streams,
          endpoint_groups: groups,
        });
        setActiveId(streams[0]?.id ?? 1);
        setSelected(s.profile.ports ?? [0, 1]);
        setDirty(!s.profile.streams?.length);
      } else {
        const streams = seedStreams(s.mode);
        const linked = s.ports.filter((p) => p.link).map((p) => p.id);
        setDraft({
          duration: DEFAULT_PACKET.duration,
          continuous: false,
          arp_keepalive: true,
          streams,
          endpoint_groups: seedEndpointGroups(linked.length > 0 ? linked : [0, 1]),
        });
        setActiveId(streams[0]?.id ?? 1);
        if (linked.length > 0) setSelected(linked);
      }
      setInitializing(false);
    }
  }, []);

  const pollState = useCallback(async () => {
    try {
      const s = await request<Snapshot>('state');
      hydrateFromSnapshot(s);
    } catch (e) {
      setConnError((e as Error).message || 'Cannot reach Workbench API');
      setInitializing(false);
    }
  }, [hydrateFromSnapshot]);

  useEffect(() => {
    let active = true;
    const run = () => {
      request<Snapshot>('state')
        .then((s) => {
          if (active) hydrateFromSnapshot(s);
        })
        .catch((e) => {
          if (active) {
            setConnError((e as Error).message || 'Cannot reach Workbench API');
            setInitializing(false);
          }
        });
    };
    run();
    const timer = window.setInterval(run, 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [hydrateFromSnapshot]);

  const limits = state.limits ?? { pps: 14880952, mbps: 10000, percent: 100, duration: 300 };
  const writeable = state.connected && (state.driver === 'demo' || state.live_enabled);
  const owned = selected.length > 0 && selected.every((p) => state.owned.includes(p));
  const frozen = initializing || state.running || Boolean(busy);
  const enabledCount = useMemo(
    () => draft.streams.filter((s) => s.enabled).length,
    [draft.streams],
  );

  const validationIssues = useMemo(
    () =>
      validateProfile({
        mode,
        streams: draft.streams,
        selectedPorts: selected,
        ports: state.ports,
        duration: draft.duration,
        continuous: draft.continuous,
        limits,
        policy: state.network_policy,
      }),
    [
      mode,
      draft.streams,
      selected,
      state.ports,
      draft.duration,
      draft.continuous,
      limits,
      state.network_policy,
    ],
  );

  async function handleUpdateNetworkPolicy(body: {
    session_allow_cidrs: string[];
    allow_public: boolean;
    confirmation?: string | null;
  }) {
    return act('network-policy', body, 'network-policy');
  }

  async function handleAllowSessionCidr(cidr: string) {
    const cur = state.network_policy;
    const existing = [...(cur?.session_allow_v4 ?? []), ...(cur?.session_allow_v6 ?? [])];
    const next = Array.from(new Set([...existing, cidr]));
    await handleUpdateNetworkPolicy({
      session_allow_cidrs: next,
      allow_public: Boolean(cur?.allow_public),
      confirmation: cur?.allow_public ? 'ALLOW_PUBLIC' : null,
    });
  }

  const ready =
    writeable && owned && !dirty && Boolean(state.profile) && validationIssues.length === 0;

  function markDraft() {
    setDirty(true);
  }

  async function act(path: string, body: unknown = {}, label = path): Promise<Snapshot | undefined> {
    setBusy(label);
    setActionError('');
    setMismatchTarget(null);
    try {
      const result = await request<Snapshot>(path, body);
      setState(result);
      setConnError('');
      return result;
    } catch (e) {
      const msg = (e as Error).message;
      setActionError(msg);
      return undefined;
    } finally {
      setBusy('');
    }
  }

  async function handleConnect(nextMode: Mode = mode, nextDriver: Driver = driver) {
    const result = await act('connect', { driver: nextDriver, mode: nextMode }, 'connect');
    if (result) {
      setDriver(nextDriver);
      setMode(nextMode);
      setDirty(true);
      const linked = result.ports.filter((p) => p.link).map((p) => p.id);
      if (linked.length > 0) setSelected(linked);
      return result;
    }
    return undefined;
  }

  async function handleChangeMode(next: Mode) {
    if (frozen || next === mode) return;
    if (state.connected) {
      const result = await handleConnect(next, driver);
      if (!result) {
        setMismatchTarget(next);
        if (driver === 'live' && state.engine_control) {
          setSwitchModalTarget(next);
        }
        return;
      }
    } else {
      setMode(next);
    }
    const nextDraft = makeInitialDraft(next);
    setDraft(nextDraft);
    setActiveId(nextDraft.streams[0]?.id ?? 1);
    setEditorOpen(true);
    setDirty(true);
  }

  async function handleConfirmEngineSwitch() {
    if (!switchModalTarget) return;
    const target = switchModalTarget;
    const result = await act('engine/mode', { mode: target, confirmation: 'SWITCH' }, 'engine/mode');
    setSwitchModalTarget(null);
    if (result) {
      setDriver('live');
      setMode(target);
      const nextDraft = makeInitialDraft(target);
      setDraft(nextDraft);
      setActiveId(nextDraft.streams[0]?.id ?? 1);
      setEditorOpen(true);
      setDirty(true);
      const linked = result.ports.filter((p) => p.link).map((p) => p.id);
      if (linked.length > 0) setSelected(linked);
    }
  }

  async function handlePreviewModeInDemo(targetMode: Mode) {
    const result = await handleConnect(targetMode, 'demo');
    if (result) {
      const nextDraft = makeInitialDraft(targetMode);
      setDraft(nextDraft);
      setActiveId(nextDraft.streams[0]?.id ?? 1);
      setEditorOpen(true);
      setDirty(true);
    }
  }

  async function handleConnectLiveMode(targetMode: Mode) {
    const result = await handleConnect(targetMode, 'live');
    if (result) {
      const nextDraft = makeInitialDraft(targetMode);
      setDraft(nextDraft);
      setActiveId(nextDraft.streams[0]?.id ?? 1);
      setEditorOpen(true);
      setDirty(true);
    }
  }

  function handleTogglePort(portId: number) {
    setSelected((prev) =>
      prev.includes(portId)
        ? prev.filter((id) => id !== portId)
        : [...prev, portId].sort((a, b) => a - b),
    );
    markDraft();
  }

  function handleSelectLinked() {
    const linked = state.ports.filter((p) => p.link).map((p) => p.id);
    if (linked.length > 0) {
      setSelected(linked);
      markDraft();
    }
  }

  function handleSelectRow(entry: Stream) {
    if (entry.id === activeId && editorOpen) {
      setEditorOpen(false);
    } else {
      setActiveId(entry.id);
      setEditorOpen(true);
    }
  }

  function handleToggleEnable(id: number) {
    setDraft((prev) => ({
      ...prev,
      streams: prev.streams.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)),
    }));
    markDraft();
  }

  function handleAddStream() {
    const existing = draft.streams;
    const id = Math.max(0, ...existing.map((s) => s.id)) + 1;
    const base = seedStreams(mode)[0];
    const defaultPort = selected[0] ?? state.ports.find((p) => p.link)?.id ?? 0;
    const entry = normalizeStream(
      {
        ...base,
        id,
        port: defaultPort,
        pg_id: Math.max(1000, ...existing.map((s) => s.pg_id)) + 1,
        name: `${mode === 'STL' ? 'Stream' : 'Application'} ${id}`,
        dst_port:
          mode === 'ASTF' ? Math.max(79, ...existing.map((s) => s.dst_port)) + 1 : base.dst_port,
      },
      id,
      defaultPort,
    );
    setDraft((prev) => ({ ...prev, streams: [...prev.streams, entry] }));
    setActiveId(id);
    setEditorOpen(true);
    markDraft();
  }

  function handleApplyPreset(preset: TrafficPreset, replace: boolean) {
    const portsForPreset =
      selected.length > 0 ? selected : state.ports.filter((p) => p.link).map((p) => p.id);
    const nextStreams = instantiatePreset(preset, draft.streams, portsForPreset, replace).slice(
      0,
      64,
    );
    const focusStream = replace ? nextStreams[0] : nextStreams[nextStreams.length - 1];
    setDraft((prev) => ({ ...prev, streams: nextStreams }));
    if (focusStream) {
      setActiveId(focusStream.id);
      setEditorOpen(true);
    }
    markDraft();
  }

  function handleDuplicateStream(sourceId?: number) {
    const existing = draft.streams;
    const id = Math.max(0, ...existing.map((s) => s.id)) + 1;
    const source =
      existing.find((s) => s.id === (sourceId ?? activeId)) ?? existing[0] ?? seedStreams(mode)[0];
    const entry = normalizeStream(
      {
        ...source,
        id,
        pg_id: Math.max(1000, ...existing.map((s) => s.pg_id)) + 1,
        name: `${source.name} (copy)`,
        dst_port:
          mode === 'ASTF' ? Math.max(79, ...existing.map((s) => s.dst_port)) + 1 : source.dst_port,
      },
      id,
      source.port,
    );
    setDraft((prev) => ({ ...prev, streams: [...prev.streams, entry] }));
    setActiveId(id);
    setEditorOpen(true);
    markDraft();
  }

  function handleRemoveStream(id: number) {
    if (draft.streams.length < 2) return;
    const next = draft.streams.filter((s) => s.id !== id);
    setDraft((prev) => ({ ...prev, streams: next }));
    if (activeId === id) {
      setActiveId(next[0]?.id ?? 0);
    }
    markDraft();
  }

  function handleUpdateStream(id: number, patch: Partial<Stream>) {
    setDraft((prev) => ({
      ...prev,
      streams: prev.streams.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    }));
    markDraft();
  }

  function handleChangeEndpointGroups(endpoint_groups: EndpointGroup[]) {
    setDraft((prev) => ({ ...prev, endpoint_groups }));
  }

  async function handleGenerateFromGroups(created: Stream[], replace: boolean, compileNow = false) {
    if (created.length === 0) return;
    const nextStreams = replace ? created : [...draft.streams, ...created].slice(0, 64);
    const nextDraft: ProfileDraft = { ...draft, streams: nextStreams };
    setDraft(nextDraft);
    setActiveId(created[0].id);
    setEditorOpen(true);
    setSection('workspace');
    if (compileNow && writeable && owned) {
      const payload = profileToPayload(mode, nextDraft, selected);
      const result = await act('profile', payload, 'apply');
      setDirty(!result);
    } else {
      markDraft();
    }
  }

  function handleSendTrafficToBgpPool(pool: BgpRoutePool, peer?: BgpPeer) {
    const existing = draft.streams;
    const id = Math.max(0, ...existing.map((s) => s.id)) + 1;
    const pgId = Math.max(1000, ...existing.map((s) => s.pg_id)) + 1;
    const advPort = peer?.port ?? 0;
    const txPort = selected.find((p) => p !== advPort) ?? (advPort === 0 ? 1 : 0);
    const baseNet = pool.start_prefix.split('/')[0].trim();
    let dstIp = baseNet;
    if (pool.ip_version === 4) {
      const octets = baseNet.split('.').map(Number);
      if (octets.length === 4 && octets.every((n) => Number.isInteger(n))) {
        octets[3] = Math.min(254, octets[3] + 10);
        dstIp = octets.join('.');
      }
    } else {
      dstIp = baseNet.endsWith('::') ? `${baseNet}10` : baseNet;
    }
    const isOdd = txPort % 2 === 1;
    const srcIp =
      pool.ip_version === 6
        ? isOdd
          ? 'fd00:20::2'
          : 'fd00:10::2'
        : isOdd
          ? '20.0.0.2'
          : '10.0.0.2';

    const usedAstfPorts = new Set(existing.map((s) => s.dst_port));
    let astfPort = 80;
    while (usedAstfPorts.has(astfPort) && astfPort < 65535) astfPort += 1;

    const created =
      mode === 'ASTF'
        ? normalizeStream(
            {
              id,
              pg_id: pgId,
              port: 0,
              name: `BGP HTTP → ${pool.name}`,
              ip_version: 4,
              protocol: 'TCP',
              src_ip: advPort % 2 === 0 ? dstIp : '10.0.0.2',
              dst_ip: advPort % 2 === 0 ? '20.0.0.2' : dstIp,
              dst_port: astfPort,
              cps: 50,
              flows: Math.min(16, Math.max(1, pool.count)),
              response_bytes: 1024,
              latency: false,
              enabled: true,
            },
            id,
            0,
          )
        : normalizeStream(
            {
              id,
              pg_id: pgId,
              port: txPort,
              name: `BGP → ${pool.name}`,
              ip_version: pool.ip_version,
              protocol: 'UDP',
              src_ip: srcIp,
              dst_ip: dstIp,
              frame_size: 128,
              rate: 500,
              unit: 'pps',
              latency: true,
              enabled: true,
            },
            id,
            txPort,
          );
    setDraft((prev) => ({ ...prev, streams: [...prev.streams, created].slice(0, 64) }));
    setActiveId(id);
    setEditorOpen(true);
    setSection('workspace');
    markDraft();
  }

  async function handleCompile() {
    const payload = profileToPayload(mode, draft, selected);
    const result = await act('profile', payload, 'apply');
    if (result) {
      setDirty(false);
    }
  }

  async function handleStart() {
    setConfirmOpen(false);
    await act(
      'start',
      {
        confirmation: 'START',
        continuous: draft.continuous,
        duration: draft.duration,
        arp_keepalive: draft.arp_keepalive,
      },
      'start',
    );
  }

  async function handleExportReport() {
    setBusy('export');
    setActionError('');
    try {
      const data = await request<{ url: string }>('report', {});
      const anchor = document.createElement('a');
      anchor.href = data.url;
      anchor.download = '';
      anchor.click();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  function handleLoadProfile(file?: File) {
    if (!file) return;
    if (file.size > 65536) {
      setActionError('Profile file must be below 64 KB');
      return;
    }
    file.text().then((text) => {
      try {
        const doc = JSON.parse(text);
        const candidate = doc.profile ?? doc;
        if (
          !Array.isArray(candidate.ports) ||
          candidate.ports.some((v: unknown) => !Number.isInteger(v))
        ) {
          throw new Error('Invalid ports');
        }
        const rawStreams: Partial<Stream>[] = candidate.streams?.length
          ? candidate.streams
          : [{ ...candidate, id: 1, pg_id: 1001, port: candidate.ports[0] ?? 0, enabled: true }];
        if (rawStreams.length > 64) {
          throw new Error('Maximum 64 streams per profile');
        }
        const streams = rawStreams.map((s, idx) =>
          normalizeStream(s, s.id ?? idx + 1, s.port ?? candidate.ports[0] ?? 0),
        );
        if (
          streams.some(
            (s) =>
              !Number.isInteger(s.id) ||
              !Number.isInteger(s.pg_id) ||
              !Number.isInteger(s.port),
          )
        ) {
          throw new Error('Invalid stream IDs');
        }
        const groups: EndpointGroup[] = Array.isArray(candidate.endpoint_groups) && candidate.endpoint_groups.length > 0
          ? candidate.endpoint_groups.slice(0, 32).map((g: Partial<EndpointGroup>, idx: number) =>
              normalizeEndpointGroup(g, g.id ?? idx + 1, g.port ?? candidate.ports[0] ?? 0),
            )
          : seedEndpointGroups(candidate.ports);
        setDraft({
          duration: candidate.duration ?? DEFAULT_PACKET.duration,
          continuous: Boolean(candidate.continuous),
          arp_keepalive: candidate.arp_keepalive ?? true,
          streams,
          endpoint_groups: groups,
        });
        setActiveId(streams[0].id);
        setEditorOpen(true);
        setSelected(candidate.ports);
        setDirty(true);
        setActionError('');
      } catch (e) {
        setActionError(`Cannot load profile: ${(e as Error).message}`);
      }
    });
  }

  function handleExportProfile() {
    downloadJson(
      { mode, profile: profileToPayload(mode, draft, selected) },
      `trex-${mode.toLowerCase()}-profile.json`,
    );
  }

  return (
    <div className="shell">
      <Sidebar
        section={section}
        mode={mode}
        state={state}
        frozen={frozen}
        mobileOpen={mobileNavOpen}
        onSelectSection={setSection}
        onChangeMode={handleChangeMode}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      <div className="main-col">
        <TopBar
          section={section}
          mode={mode}
          driver={driver}
          state={state}
          theme={theme}
          frozen={frozen}
          busy={busy}
          onDriverChange={setDriver}
          onConnect={() => void handleConnect()}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onOpenMobileMenu={() => setMobileNavOpen(true)}
        />

        {(section === 'workspace' || section === 'results') && (
          <StatusStrip
            mode={mode}
            state={state}
            dirty={dirty}
            ready={ready}
            owned={owned}
            writeable={writeable}
            frozen={frozen}
            busy={busy}
            enabledCount={enabledCount}
            validationCount={validationIssues.length}
            continuous={draft.continuous}
            duration={draft.duration}
            onCompile={() => void handleCompile()}
            onRequestStart={() => setConfirmOpen(true)}
            onStop={() => void act('stop')}
          />
        )}

        <main className="workspace-body">
          {connError && (
            <div className="alert-banner alert-conn" role="alert">
              <WifiOff size={15} aria-hidden="true" />
              <div className="alert-copy">
                <strong>Backend unreachable</strong>
                <span>{connError}</span>
              </div>
              <button type="button" className="button tiny" onClick={() => void pollState()}>
                <RefreshCw size={12} aria-hidden="true" />
                <span>Retry</span>
              </button>
            </div>
          )}

          {actionError && (() => {
            const isMismatch =
              /mode mismatch|RPC configuration mismatch/i.test(actionError);
            const serverMode: Mode | null = /running in STL|configuration:\s*'STL'/i.test(
              actionError,
            )
              ? 'STL'
              : /running in ASTF|configuration:\s*'ASTF'/i.test(actionError)
                ? 'ASTF'
                : null;
            const requestedMode: Mode =
              mismatchTarget ?? (serverMode === 'STL' ? 'ASTF' : serverMode === 'ASTF' ? 'STL' : mode);
            return (
              <div className="alert-banner alert-error" role="alert">
                <AlertCircle size={15} aria-hidden="true" />
                <div className="alert-copy">
                  <strong>{isMismatch ? 'Engine mode mismatch' : 'Action unavailable'}</strong>
                  <span>{actionError}</span>
                </div>
                {isMismatch && (
                  <div className="button-group">
                    {state.engine_control && (
                      <button
                        type="button"
                        className="button tiny primary"
                        disabled={Boolean(busy)}
                        onClick={() => setSwitchModalTarget(requestedMode)}
                      >
                        Switch engine to {requestedMode}
                      </button>
                    )}
                    {serverMode && (!state.connected || state.mode !== serverMode) && (
                      <button
                        type="button"
                        className={`button tiny ${state.engine_control ? '' : 'primary'}`}
                        disabled={Boolean(busy)}
                        onClick={() => void handleConnectLiveMode(serverMode)}
                      >
                        Connect live {serverMode}
                      </button>
                    )}
                    <button
                      type="button"
                      className="button tiny"
                      disabled={Boolean(busy)}
                      onClick={() => void handlePreviewModeInDemo(requestedMode)}
                    >
                      Preview {requestedMode} in Demo
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="icon-button tiny"
                  aria-label="Dismiss error"
                  onClick={() => {
                    setActionError('');
                    setMismatchTarget(null);
                  }}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            );
          })()}

          {(section === 'workspace' || section === 'control' || section === 'system') && (
            <PortGrid
              mode={mode}
              connected={state.connected}
              ports={state.ports}
              selected={selected}
              owned={state.owned}
              allSelectedOwned={owned}
              writeable={writeable}
              frozen={frozen}
              busy={busy}
              onTogglePort={handleTogglePort}
              onSelectLinked={handleSelectLinked}
              onAcquire={() => void act('acquire', { ports: selected }, 'acquire')}
              onRelease={() => {
                setDirty(true);
                void act('release', {}, 'release');
              }}
            />
          )}

          {section === 'control' && (
            <>
              {mode === 'STL' && (
                <Protocols
                  disabled={!writeable || Boolean(busy) || initializing || !owned}
                  live={state.driver === 'live'}
                  running={state.running}
                  selectedPorts={selected}
                  memberships={state.memberships ?? []}
                  arpSchedules={state.arp_schedules ?? []}
                  busy={busy}
                  onResolveArp={(announceStreams) =>
                    act('arp', { ports: selected, announce_streams: announceStreams }, 'arp')
                  }
                  onStartPeriodicArp={(body) =>
                    act('arp/schedule', { ...body, ports: selected }, 'arp/schedule')
                  }
                  onStopPeriodicArp={(ports) => act('arp/stop', ports ? { ports } : {}, 'arp/stop')}
                  onJoinIgmp={(body) => act('igmp/join', { ...body, ports: selected }, 'igmp/join')}
                  onLeaveIgmp={({ group, ports }) =>
                    act('igmp/leave', { group, ports: ports ?? selected }, 'igmp/leave')
                  }
                />
              )}

              {mode === 'STL' && (
                <EndpointGroups
                  groups={draft.endpoint_groups}
                  ports={state.ports}
                  selectedPorts={selected}
                  networkPolicy={state.network_policy}
                  owned={owned}
                  writeable={writeable}
                  frozen={frozen}
                  existingStreams={draft.streams}
                  onChangeGroups={handleChangeEndpointGroups}
                  onGenerateStreams={(created, replace) =>
                    void handleGenerateFromGroups(created, replace, false)
                  }
                  onJoinIgmp={(body) => void act('igmp/join', body, 'igmp/join')}
                />
              )}

              <BgpRouting
                bgp={state.bgp}
                driver={state.driver}
                ports={state.ports}
                selectedPorts={selected}
                owned={owned}
                writeable={writeable}
                frozen={frozen}
                busy={busy}
                onApply={(body) => act('bgp/apply', body, 'bgp/apply')}
                onClear={() => act('bgp/clear', {}, 'bgp/clear')}
                onSendTrafficToPool={handleSendTrafficToBgpPool}
              />
            </>
          )}

          {section === 'workspace' && (
            <>
              <TrafficTable
                mode={mode}
                streams={draft.streams}
                activeId={activeId}
                editorOpen={editorOpen}
                ports={state.ports}
                selectedPorts={selected}
                limits={limits}
                networkPolicy={state.network_policy}
                dirty={dirty}
                writeable={writeable}
                owned={owned}
                frozen={frozen}
                busy={busy}
                issues={validationIssues}
                onSelectRow={handleSelectRow}
                onCloseEditor={() => setEditorOpen(false)}
                onToggleEnable={handleToggleEnable}
                onAdd={handleAddStream}
                onOpenStressWizard={() => setStressWizardOpen(true)}
                onApplyPreset={handleApplyPreset}
                onDuplicate={handleDuplicateStream}
                onRemove={handleRemoveStream}
                onUpdateStream={handleUpdateStream}
                onAllowSessionCidr={(cidr) => void handleAllowSessionCidr(cidr)}
                onOpenPolicy={() => setSection('system')}
                onCompile={() => void handleCompile()}
                onLoadProfile={handleLoadProfile}
                onExportProfile={handleExportProfile}
              />

              <div className="two-col-grid">
                <ThroughputChart state={state} />
                <RunControl
                  mode={mode}
                  state={state}
                  selectedPorts={selected}
                  duration={draft.duration}
                  continuous={draft.continuous}
                  arpKeepalive={draft.arp_keepalive}
                  limits={limits}
                  dirty={dirty}
                  owned={owned}
                  ready={ready}
                  frozen={frozen}
                  busy={busy}
                  validationCount={validationIssues.length}
                  onChangeContinuous={(continuous) => {
                    setDraft((p) => ({ ...p, continuous }));
                  }}
                  onChangeArpKeepalive={(arp_keepalive) => {
                    setDraft((p) => ({ ...p, arp_keepalive }));
                  }}
                  onChangeDuration={(duration) => {
                    setDraft((p) => ({ ...p, duration }));
                  }}
                  onRequestStart={() => setConfirmOpen(true)}
                  onStop={() => void act('stop')}
                />
              </div>
            </>
          )}

          {(section === 'workspace' || section === 'results') && (
            <Statistics
              ports={state.port_stats ?? []}
              streams={state.stream_stats ?? []}
              mode={state.mode}
              source={state.driver}
            />
          )}

          {(section === 'results' ||
            (section === 'workspace' && (state.stream_stats?.length ?? 0) > 0)) && (
            <StreamTelemetryChart state={state} />
          )}

          {(section === 'results' ||
            (section === 'workspace' &&
              state.mode === 'STL' &&
              (state.stream_stats?.length ?? 0) > 0)) && (
            <LatencyHistogram
              streams={state.stream_stats ?? []}
              mode={state.mode}
              source={state.driver}
            />
          )}

          {section === 'results' && (
            <>
              <ThroughputChart state={state} />
              <SessionCounters
                state={state}
                busy={busy}
                onExportReport={() => void handleExportReport()}
              />
            </>
          )}

          {(section === 'workspace' || section === 'control' || section === 'events') && (
            <EventLog
              events={state.events}
              connected={state.connected}
              busy={busy}
              compact={section !== 'events'}
              onExportReport={() => void handleExportReport()}
            />
          )}

          {section === 'system' && (
            <SystemInfo
              state={state}
              writeable={writeable}
              busy={busy}
              onUpdateNetworkPolicy={handleUpdateNetworkPolicy}
            />
          )}

          <footer className="app-footer">
            <span>
              <span className={`status-dot ${state.connected ? 'on' : ''}`} aria-hidden="true" />
              {state.connected
                ? `${state.mode} · ${state.driver === 'demo' ? 'Synthetic demo source' : 'Live TRex SDK'}`
                : 'No engine connected'}
            </span>
            <span>TRex Workbench 0.3 · Single-operator instrument workspace</span>
          </footer>
        </main>
      </div>

      {confirmOpen && (
        <StartConfirmModal
          mode={mode}
          driver={state.driver}
          selectedPorts={selected}
          enabledCount={enabledCount}
          continuous={draft.continuous}
          duration={draft.duration}
          networkPolicy={state.network_policy}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={() => void handleStart()}
        />
      )}

      {switchModalTarget && (
        <SwitchEngineModal
          currentMode={mode}
          targetMode={switchModalTarget}
          switching={busy === 'engine/mode'}
          onCancel={() => setSwitchModalTarget(null)}
          onConfirm={() => void handleConfirmEngineSwitch()}
        />
      )}

      {stressWizardOpen && (
        <StressWizardModal
          ports={state.ports}
          selectedPorts={selected}
          limits={limits}
          owned={owned}
          writeable={writeable}
          existingStreams={draft.streams}
          onCancel={() => setStressWizardOpen(false)}
          onGenerate={(created, replace, compileNow) => {
            setStressWizardOpen(false);
            void handleGenerateFromGroups(created, replace, compileNow);
          }}
        />
      )}
    </div>
  );
}
