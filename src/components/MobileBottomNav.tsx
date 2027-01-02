import {
  BookMarked,
  BookOpen,
  CalendarDays,
  CheckSquare,
  Home,
  Layers,
  TrendingUp,
} from 'lucide-react';
import { isNavDestinationActive, PRIMARY_NAV_DESTINATIONS } from '../app/navigation';
import { WorkspaceTab } from '../types';

interface MobileBottomNavProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
}

const MOBILE_ICONS: Partial<Record<WorkspaceTab, typeof Home>> = {
  home: Home,
  subjects: BookMarked,
  notes: BookOpen,
  practice: Layers,
  planner: CheckSquare,
  calendar: CalendarDays,
  progress: TrendingUp,
};

export function MobileBottomNav({ activeTab, onSelectTab }: MobileBottomNavProps) {
  return (
    <nav
      aria-label="Primary mobile navigation"
      className="sd-bottom-nav fixed inset-x-0 bottom-0 z-30 border-t border-[var(--line)] bg-[var(--card)] md:hidden"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      <div className="mx-auto flex h-[54px] max-w-lg items-stretch justify-around px-0.5">
        {PRIMARY_NAV_DESTINATIONS.map((item) => {
          const Icon = MOBILE_ICONS[item.id] || Home;
          const isActive = isNavDestinationActive(item, activeTab);

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              aria-current={isActive ? 'page' : undefined}
              title={item.label}
              className={`flex min-h-[44px] min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 transition-colors whitespace-nowrap ${
                isActive
                  ? 'text-[var(--e3)]'
                  : 'text-[var(--mute)] active:bg-[var(--bg)] active:text-[var(--ink)]'
              }`}
            >
              <Icon
                className="h-4 w-4 shrink-0"
                strokeWidth={isActive ? 2.4 : 1.9}
                aria-hidden="true"
              />
              <span
                className={`max-w-full truncate text-[9.5px] sm:text-[10px] leading-none ${
                  isActive ? 'font-bold' : 'font-medium'
                }`}
              >
                {item.mobileLabel || item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
