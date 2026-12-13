import { BookOpen, Calendar, CheckSquare, Home, Layers } from 'lucide-react';
import { WorkspaceTab } from '../types';

interface MobileBottomNavProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
}

const MOBILE_TABS: Array<{
  id: WorkspaceTab;
  label: string;
  matchTabs?: WorkspaceTab[];
  icon: typeof Home;
}> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'notes', label: 'Notes', icon: BookOpen },
  {
    id: 'practice',
    label: 'Practice',
    matchTabs: ['practice', 'flashcards', 'mcq', 'quiz'],
    icon: Layers,
  },
  { id: 'planner', label: 'Planner', icon: CheckSquare },
  { id: 'calendar', label: 'Calendar', icon: Calendar },
];

export function MobileBottomNav({ activeTab, onSelectTab }: MobileBottomNavProps) {
  return (
    <nav
      aria-label="Primary mobile navigation"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--line)] bg-[var(--card)]/95 backdrop-blur-md md:hidden"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      <div className="mx-auto flex h-[52px] max-w-lg items-stretch justify-around px-1">
        {MOBILE_TABS.map((item) => {
          const Icon = item.icon;
          const isActive = item.matchTabs
            ? item.matchTabs.includes(activeTab)
            : activeTab === item.id;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`flex min-h-[44px] min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg px-1 transition-colors whitespace-nowrap ${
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
              <span className={`text-[11px] leading-none ${isActive ? 'font-bold' : 'font-medium'}`}>
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
