import {
  BookMarked,
  BookOpen,
  CalendarDays,
  CheckSquare,
  FolderKanban,
  Globe,
  Home,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  Timer,
  TrendingUp,
  UserCheck,
  X,
} from 'lucide-react';
import {
  isNavDestinationActive,
  NavDestinationMeta,
  PRIMARY_NAV_DESTINATIONS,
  SECONDARY_TOOL_DESTINATIONS,
} from '../app/navigation';
import { WorkspaceTab } from '../types';
import { StudyWebLogo } from './StudyWebLogo';

interface SidebarProps {
  activeTab: WorkspaceTab;
  collapsed: boolean;
  mobileOpen: boolean;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  onSelectTab: (tab: WorkspaceTab) => void;
}

const DESTINATION_ICONS: Partial<Record<WorkspaceTab, typeof Home>> = {
  home: Home,
  subjects: BookMarked,
  notes: BookOpen,
  practice: Layers,
  planner: CheckSquare,
  calendar: CalendarDays,
  progress: TrendingUp,
  assistant: Sparkles,
  library: FolderKanban,
  timer: Timer,
  community: Globe,
};

export function Sidebar({
  activeTab,
  collapsed,
  mobileOpen,
  onToggleCollapse,
  onCloseMobile,
  onSelectTab,
}: SidebarProps) {
  const handleSelect = (tab: WorkspaceTab) => {
    onSelectTab(tab);
    onCloseMobile();
  };

  const renderItem = (item: NavDestinationMeta, compact: boolean) => {
    const Icon = DESTINATION_ICONS[item.id] || Home;
    const isActive = isNavDestinationActive(item, activeTab);
    return (
      <button
        key={item.id}
        type="button"
        title={item.label}
        aria-current={isActive ? 'page' : undefined}
        onClick={() => handleSelect(item.id)}
        className={`sd-nav-item ${compact ? 'justify-center px-0' : ''}`}
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        {!compact && <span className="truncate">{item.label}</span>}
      </button>
    );
  };

  const navContent = (isMobileDrawer: boolean) => {
    const compact = collapsed && !isMobileDrawer;
    return (
      <div className="sd-sidebar-inner flex h-full flex-col bg-[var(--card)] text-[var(--ink)]">
        {/* Sidebar Brand Header */}
        <div
          className={`flex shrink-0 items-center border-b border-[color-mix(in_srgb,var(--line)_72%,transparent)] ${
            compact ? 'flex-col gap-1.5 px-2 py-2.5' : 'h-14 justify-between px-4'
          }`}
        >
          {compact ? (
            <button
              type="button"
              onClick={() => handleSelect('home')}
              title="StudyWeb Home"
              aria-label="StudyWeb Home"
              className="group inline-flex cursor-pointer items-center justify-center rounded-lg p-0.5 transition-opacity duration-150 hover:opacity-85"
            >
              <StudyWebLogo size="xs" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handleSelect('home')}
              className="group inline-flex cursor-pointer items-center gap-2 rounded-lg py-0.5 pr-1.5 text-left transition-opacity duration-150 hover:opacity-85"
            >
              <StudyWebLogo size="sm" />
              <span className="font-display text-[17px] font-extrabold tracking-tight text-[var(--ink)] whitespace-nowrap">
                StudyWeb
              </span>
            </button>
          )}
          {isMobileDrawer ? (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation"
              className="sd-btn h-8 w-8 rounded-lg p-0"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onToggleCollapse}
              title={compact ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-label={compact ? 'Expand sidebar' : 'Collapse sidebar'}
              className="sd-btn h-8 w-8 rounded-lg p-0"
            >
              {compact ? (
                <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
        </div>

        {/* Navigation Links */}
        <nav
          aria-label="Workspace navigation"
          className={`flex min-h-0 flex-1 flex-col justify-between overflow-y-auto py-3 ${
            compact ? 'px-2' : 'px-3'
          }`}
        >
          <div className="space-y-4">
            <div className="space-y-1">
              {PRIMARY_NAV_DESTINATIONS.map((item) => renderItem(item, compact))}
            </div>

            <div className="space-y-1 border-t border-[color-mix(in_srgb,var(--line)_64%,transparent)] pt-3">
              {!compact && (
                <div className="px-2.5 pb-1 text-[11px] font-semibold tracking-tight text-[var(--mute)]">
                  Tools
                </div>
              )}
              {SECONDARY_TOOL_DESTINATIONS.map((item) => renderItem(item, compact))}
            </div>
          </div>

          {/* Account & Settings */}
          <div className="border-t border-[color-mix(in_srgb,var(--line)_72%,transparent)] pt-3">
            <button
              type="button"
              title="Account & Settings"
              aria-current={activeTab === 'vault' || activeTab === 'admin' ? 'page' : undefined}
              onClick={() => handleSelect('vault')}
              className={`sd-nav-item ${compact ? 'justify-center px-0' : ''}`}
            >
              <UserCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
              {!compact && <span className="truncate">Account &amp; Settings</span>}
            </button>
          </div>
        </nav>
      </div>
    );
  };

  return (
    <>
      <aside
        aria-label="StudyWeb sidebar"
        data-collapsed={collapsed ? 'true' : undefined}
        className={`sd-sidebar hidden shrink-0 border-r border-[color-mix(in_srgb,var(--line)_72%,transparent)] lg:block ${
          collapsed ? 'w-[64px]' : 'w-[224px]'
        } transition-[width] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]`}
      >
        {navContent(false)}
      </aside>

      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="sd-fade-in fixed inset-0 bg-black/50"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="sd-drawer-slide-in relative z-10 h-full w-[260px] max-w-[85vw] border-r border-[var(--line)] shadow-xl">
            {navContent(true)}
          </aside>
        </div>
      )}
    </>
  );
}
