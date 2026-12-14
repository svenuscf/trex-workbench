import {
  Activity,
  Gauge,
  GitBranch,
  Layers3,
  Network,
  Radio,
  Settings2,
  ShieldCheck,
  TerminalSquare,
  X,
} from 'lucide-react';
import type { Mode, Section, Snapshot } from '../types';
import { formatClock } from '../api';

interface SidebarProps {
  section: Section;
  mode: Mode;
  state: Snapshot;
  frozen: boolean;
  mobileOpen: boolean;
  onSelectSection: (section: Section) => void;
  onChangeMode: (mode: Mode) => void;
  onCloseMobile: () => void;
}

const NAV_ITEMS: { id: Section; label: string; icon: typeof Layers3 }[] = [
  { id: 'workspace', label: 'Traffic workspace', icon: Layers3 },
  { id: 'control', label: 'Control plane', icon: GitBranch },
  { id: 'results', label: 'Live results', icon: Gauge },
  { id: 'events', label: 'Run log', icon: TerminalSquare },
  { id: 'system', label: 'System & access', icon: Settings2 },
];

export default function Sidebar({
  section,
  mode,
  state,
  frozen,
  mobileOpen,
  onSelectSection,
  onChangeMode,
  onCloseMobile,
}: SidebarProps) {
  return (
    <>
      {mobileOpen && (
        <div
          className="sidebar-backdrop"
          aria-hidden="true"
          onClick={onCloseMobile}
        />
      )}
      <aside className={`sidebar ${mobileOpen ? 'open' : ''}`} aria-label="Workbench navigation">
        <div className="sidebar-top">
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">
              <Activity size={19} strokeWidth={2.3} />
            </div>
            <div className="brand-text">
              <span className="brand-name">TRex</span>
              <span className="brand-sub">WORKBENCH · 0.3</span>
            </div>
          </div>
          <button
            type="button"
            className="icon-button sidebar-close"
            aria-label="Close navigation menu"
            onClick={onCloseMobile}
          >
            <X size={16} />
          </button>
        </div>

        <nav className="side-section" aria-label="Primary sections">
          <div className="side-label">WORKSPACE</div>
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = section === id;
            return (
              <button
                key={id}
                type="button"
                className={`nav-item ${active ? 'active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  onSelectSection(id);
                  onCloseMobile();
                }}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{label}</span>
                {id === 'control' &&
                  (state.bgp?.active ||
                    (state.memberships?.length ?? 0) > 0 ||
                    (state.arp_schedules?.length ?? 0) > 0) && (
                    <span className="nav-count nav-count-on" aria-label="Control plane active">
                      {state.bgp?.active ? 'BGP' : 'ON'}
                    </span>
                  )}
                {id === 'events' && (
                  <span className="nav-count" aria-label={`${state.events.length} events`}>
                    {state.events.length}
                  </span>
                )}
                {id === 'system' &&
                  (state.network_policy?.allow_public ||
                    (state.network_policy?.session_allow_v4.length ?? 0) +
                      (state.network_policy?.session_allow_v6.length ?? 0) >
                      0) && (
                    <span className="nav-count nav-count-warn" aria-label="Custom address policy active">
                      {state.network_policy?.allow_public
                        ? 'PUB'
                        : `+${(state.network_policy?.session_allow_v4.length ?? 0) + (state.network_policy?.session_allow_v6.length ?? 0)}`}
                    </span>
                  )}
              </button>
            );
          })}
        </nav>

        <div className="side-section">
          <div className="side-label">ENGINE MODE</div>
          <div className="mode-list" role="group" aria-label="TRex engine mode">
            <button
              type="button"
              className={`mode-card ${mode === 'STL' ? 'chosen' : ''}`}
              aria-pressed={mode === 'STL'}
              disabled={frozen}
              onClick={() => onChangeMode('STL')}
            >
              <Radio size={16} aria-hidden="true" />
              <div className="mode-copy">
                <strong>Stateless</strong>
                <span>Per-port streams &amp; PG latency</span>
              </div>
              <span className="mode-code">STL</span>
            </button>
            <button
              type="button"
              className={`mode-card ${mode === 'ASTF' ? 'chosen' : ''}`}
              aria-pressed={mode === 'ASTF'}
              disabled={frozen}
              onClick={() => onChangeMode('ASTF')}
            >
              <Network size={16} aria-hidden="true" />
              <div className="mode-copy">
                <strong>Stateful</strong>
                <span>TCP templates &amp; CPS flows</span>
              </div>
              <span className="mode-code">ASTF</span>
            </button>
          </div>
        </div>

        <div className="sidebar-footer">
          <div className="engine-meta">
            <div className="engine-meta-head">
              <span className="side-label">ENGINE</span>
              <span className={`pill pill-sm ${state.driver === 'demo' ? 'pill-demo' : 'pill-live'}`}>
                {state.driver === 'demo' ? 'DEMO' : state.live_enabled ? 'LIVE' : 'LIVE RO'}
              </span>
            </div>
            <strong>{state.connected ? state.engine : 'Not connected'}</strong>
            <span className="mono-dim">
              TRex {state.version}
              {state.sample_time ? ` · ${formatClock(state.sample_time)}` : ''}
            </span>
          </div>
          <div className="ssh-note">
            <ShieldCheck size={13} aria-hidden="true" />
            <span>Loopback only · SSH tunnel</span>
          </div>
        </div>
      </aside>
    </>
  );
}
