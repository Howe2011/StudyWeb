import { useEffect, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  ChevronDown,
  KeyRound,
  Laptop,
  Lock,
  LogIn,
  LogOut,
  Menu,
  Moon,
  Palette,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  Sun,
  Timer,
  Unlock,
  Upload,
  User as UserIcon,
} from 'lucide-react';
import { AppNavigateFn, WORKSPACE_TAB_LABELS } from '../app/navigation';
import { getDeviceInfo } from '../lib/device';
import { BOOTSTRAP_ADMIN_EMAIL } from '../lib/syncService';
import { PWAInstallButton } from './PwaControls';
import { StudyWebLogo } from './StudyWebLogo';
import {
  DecryptedProfile,
  LiveTimerState,
  PlannerSubTab,
  UserAccountDoc,
  UserDeviceDoc,
  WorkspaceTab,
} from '../types';

export type { WorkspaceTab };

interface TopBarProps {
  activeTab: WorkspaceTab;
  plannerSubTab?: PlannerSubTab;
  selectedSubjectName?: string;
  onSelectTab: AppNavigateFn;
  onOpenMobileSidebar: () => void;
  hasPageSidebar?: boolean;
  pageSidebarOpen?: boolean;
  onTogglePageSidebar?: () => void;
  onOpenImport?: () => void;
  onOpenQuickSearch?: () => void;
  firebaseUser: User | null;
  account: UserAccountDoc | null;
  profile: DecryptedProfile | null;
  devices: UserDeviceDoc[];
  chunkCount: number;
  vaultUnlocked: boolean;
  syncState: 'idle' | 'syncing' | 'synced' | 'error' | 'offline';
  liveTimer: LiveTimerState;
  isDark: boolean;
  onToggleLightDark: () => void;
  customizeOpen: boolean;
  onOpenCustomize: () => void;
  onOpenAuth: () => void;
  onForceSync: () => Promise<void>;
  onLockVault: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

const TAB_LABELS = WORKSPACE_TAB_LABELS;

const PLANNER_SUBTAB_LABELS: Record<PlannerSubTab, string> = {
  calendar: 'To-Do List',
  todo: 'To-Do List',
};

function getInitials(name: string | null | undefined, email: string | null | undefined): string {
  const src = (name || email || 'S').trim();
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return src.slice(0, 2).toUpperCase();
}

export function TopBar({
  activeTab,
  plannerSubTab = 'calendar',
  selectedSubjectName,
  onSelectTab,
  onOpenMobileSidebar,
  hasPageSidebar = false,
  pageSidebarOpen = false,
  onTogglePageSidebar,
  onOpenImport,
  onOpenQuickSearch,
  firebaseUser,
  account,
  profile,
  devices,
  chunkCount,
  vaultUnlocked,
  syncState,
  liveTimer,
  isDark,
  onToggleLightDark,
  customizeOpen,
  onOpenCustomize,
  onOpenAuth,
  onForceSync,
  onLockVault,
  onSignOut,
}: TopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setImgFailed(false);
  }, [firebaseUser?.photoURL]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const contextTitle =
    (activeTab === 'notes' || activeTab === 'flashcards' || activeTab === 'practice') &&
    selectedSubjectName
      ? `${TAB_LABELS[activeTab]} · ${selectedSubjectName}`
      : activeTab === 'planner'
      ? `${TAB_LABELS.planner} · ${PLANNER_SUBTAB_LABELS[plannerSubTab]}`
      : TAB_LABELS[activeTab] || 'Home';

  const displayName =
    profile?.fullName?.trim() ||
    account?.displayName ||
    firebaseUser?.displayName ||
    firebaseUser?.email?.split('@')[0] ||
    'Guest Student';

  const photoUrl = firebaseUser?.photoURL && !imgFailed ? firebaseUser.photoURL : null;
  const initials = getInitials(displayName, firebaseUser?.email);
  const currentDevice = getDeviceInfo();

  const syncText = !firebaseUser
    ? 'Local only'
    : !vaultUnlocked
    ? 'Vault locked'
    : syncState === 'syncing'
    ? 'Syncing…'
    : syncState === 'error'
    ? 'Sync error'
    : syncState === 'offline'
    ? 'Offline'
    : 'Encrypted sync active';

  return (
    <header className="sd-topbar sticky top-0 z-30 flex h-14 w-full shrink-0 items-center justify-between gap-2 border-b border-[color-mix(in_srgb,var(--line)_82%,transparent)] bg-[var(--card)] px-3 sm:gap-3 sm:px-5">
      {/* Left: Page Drop-In Sidebar Toggle (only on pages with a sidebar) + Mobile Workspace Nav */}
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
        {hasPageSidebar && onTogglePageSidebar && (
          <button
            type="button"
            onClick={onTogglePageSidebar}
            aria-expanded={pageSidebarOpen}
            aria-label={pageSidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            title={pageSidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            className={`sd-btn h-9 w-9 shrink-0 p-0 ${
              pageSidebarOpen
                ? 'border-[color-mix(in_srgb,var(--e3)_45%,var(--line))] bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] text-[var(--e3)]'
                : ''
            }`}
          >
            <Menu className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          onClick={onOpenMobileSidebar}
          aria-label="Open workspace navigation"
          className="font-display inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-1.5 py-1 text-[15px] font-extrabold tracking-tight text-[var(--ink)] transition-colors duration-150 hover:bg-[var(--bg)] sm:text-base lg:hidden"
        >
          <StudyWebLogo size="xs" />
          <span>StudyWeb</span>
          <ChevronDown className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
        </button>
        <span className="hidden truncate text-sm font-semibold tracking-tight text-[var(--ink)] sm:inline lg:text-[15px]">
          {contextTitle}
        </span>
      </div>

      {/* Right: Timer, Quick Import, Theme Toggle, Customize, and Google Profile Avatar Menu */}
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {liveTimer.active && activeTab !== 'timer' && (
          <button
            type="button"
            onClick={() => onSelectTab('timer')}
            title={`Active ${liveTimer.mode} session: ${liveTimer.subject}`}
            className="sd-btn-soft font-mono-num hidden h-9 px-2.5 text-xs whitespace-nowrap sm:inline-flex"
          >
            <Timer className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{liveTimer.text}</span>
          </button>
        )}

        <PWAInstallButton />

        {onOpenQuickSearch && (
          <button
            type="button"
            onClick={onOpenQuickSearch}
            title="Search everything (Ctrl/⌘K)"
            aria-label="Search everything"
            className="sd-btn inline-flex h-9 w-9 p-0 text-xs whitespace-nowrap md:w-auto md:px-2.5"
          >
            <Search className="h-4 w-4 text-[var(--mute)] md:h-3.5 md:w-3.5" aria-hidden="true" />
            <span className="hidden text-[var(--mute)] md:inline">Search</span>
            <kbd className="font-mono-num ml-1 hidden rounded border border-[var(--line)] bg-[var(--bg)] px-1 py-0.5 text-[10px] font-medium text-[var(--mute)] lg:inline">
              ⌘K
            </kbd>
          </button>
        )}

        {onOpenImport && (
          <button
            type="button"
            onClick={onOpenImport}
            title="Import notes, flashcards, or quizzes"
            aria-label="Import notes, flashcards, or quizzes"
            className="sd-btn-soft inline-flex h-9 w-9 p-0 text-xs whitespace-nowrap md:w-auto md:px-3"
          >
            <Upload className="h-4 w-4 md:h-3.5 md:w-3.5" aria-hidden="true" />
            <span className="hidden md:inline">Import</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleLightDark}
          title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          className="sd-btn h-9 w-9 p-0"
        >
          {isDark ? (
            <Sun className="h-4 w-4 text-[var(--e2)]" aria-hidden="true" />
          ) : (
            <Moon className="h-4 w-4 text-[var(--e3)]" aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          onClick={onOpenCustomize}
          aria-expanded={customizeOpen}
          title="Customize appearance & layout"
          className={`${customizeOpen ? 'sd-btn-pri' : 'sd-btn'} h-9 w-9 p-0 text-xs sm:w-auto sm:px-3 sm:text-[13px]`}
        >
          <Palette
            className={`h-4 w-4 sm:h-3.5 sm:w-3.5 ${customizeOpen ? '' : 'text-[var(--e3)]'}`}
            aria-hidden="true"
          />
          <span className="hidden sm:inline">Customize</span>
        </button>

        {/* Google Account / Profile Avatar Popover */}
        <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-expanded={menuOpen}
            aria-haspopup="dialog"
            aria-label={firebaseUser ? `Account menu for ${displayName}` : 'Account and sign in'}
            className="sd-btn flex h-9 items-center gap-1.5 rounded-[10px] p-1 pr-2 sm:gap-2 sm:pr-2.5"
          >
            {photoUrl ? (
              <img
                src={photoUrl}
                alt={displayName}
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="h-8 w-8 sm:h-7 sm:w-7 rounded-full object-cover"
              />
            ) : firebaseUser ? (
              <span className="flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-full bg-[var(--e3)] text-xs font-bold text-white">
                {initials}
              </span>
            ) : (
              <span className="flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-full bg-[var(--card)] text-[var(--mute)]">
                <UserIcon className="h-4 w-4" aria-hidden="true" />
              </span>
            )}
            <span className="hidden max-w-[120px] truncate text-xs font-semibold text-[var(--ink)] md:inline">
              {firebaseUser ? displayName : 'Sign in'}
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
          </button>

          {menuOpen && (
            <div
              role="dialog"
              aria-label="Account details"
              className="sd-card absolute right-0 top-[calc(100%+8px)] z-50 w-80 max-w-[calc(100vw-1.25rem)] overflow-hidden sm:w-96"
            >
              <div className="flex items-center gap-3 border-b border-[var(--line)] bg-[var(--bg)] p-4">
                {photoUrl ? (
                  <img
                    src={photoUrl}
                    alt={displayName}
                    referrerPolicy="no-referrer"
                    onError={() => setImgFailed(true)}
                    className="h-12 w-12 shrink-0 rounded-full border border-[var(--line)] object-cover"
                  />
                ) : (
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--e3)] text-base font-bold text-white">
                    {firebaseUser ? initials : <UserIcon className="h-5 w-5" aria-hidden="true" />}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate font-display text-base font-bold text-[var(--ink)]">
                    {displayName}
                  </div>
                  <div className="truncate text-xs text-[var(--mute)]">
                    {firebaseUser?.email || 'Guest mode · Browser storage only'}
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] font-semibold">
                    {!firebaseUser ? (
                      <span className="text-[var(--mute)]">Not signed in</span>
                    ) : !vaultUnlocked ? (
                      <span className="inline-flex items-center gap-1 text-[var(--e2)]">
                        <Lock className="h-3 w-3" aria-hidden="true" /> Vault locked
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[var(--ok)]">
                        <ShieldCheck className="h-3 w-3" aria-hidden="true" /> {syncText}
                      </span>
                    )}
                    {account?.role && (
                      <>
                        <span aria-hidden="true" className="text-[var(--mute)]">
                          ·
                        </span>
                        <span className="capitalize text-[var(--e3)]">{account.role}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="space-y-3 p-4 text-xs">
                {firebaseUser ? (
                  <>
                    <div className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                      <div>
                        <div className="text-[var(--mute)]">Encrypted docs</div>
                        <div className="font-mono-num mt-0.5 text-sm font-bold text-[var(--ink)]">
                          {chunkCount}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--mute)]">Key &amp; devices</div>
                        <div className="font-mono-num mt-0.5 text-sm font-bold text-[var(--ink)]">
                          v{account?.keyVersion ?? 1} · {devices.length || 1} dev
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 text-[var(--mute)]">
                      <Laptop className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">
                        This device: <strong className="text-[var(--ink)]">{currentDevice.deviceName}</strong>
                      </span>
                    </div>

                    {vaultUnlocked && (profile?.school || profile?.yearGroup || profile?.examBoard) && (
                      <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-2.5 text-[var(--mute)]">
                        <div className="font-semibold text-[var(--ink)]">
                          {[profile.school, profile.yearGroup].filter(Boolean).join(' · ') || 'Student Profile'}
                        </div>
                        {profile.examBoard && <div className="mt-0.5">{profile.examBoard}</div>}
                        {profile.targetGrades && (
                          <div className="mt-0.5">Target: {profile.targetGrades}</div>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  <p className="leading-relaxed text-[var(--mute)]">
                    Sign in with Google to sync your flashcards, structured notes, and revision planner across devices with AES-256-GCM encryption.
                  </p>
                )}

                <div className="space-y-2 border-t border-[var(--line)] pt-3">
                  {!firebaseUser ? (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenAuth();
                      }}
                      className="sd-btn-pri w-full px-3.5 py-2 text-xs"
                    >
                      <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Sign in with Google</span>
                    </button>
                  ) : !vaultUnlocked ? (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenAuth();
                      }}
                      className="sd-btn-pri w-full px-3.5 py-2 text-xs"
                    >
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Unlock Encrypted Vault</span>
                    </button>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onSelectTab('vault');
                        }}
                        className="sd-btn-pri px-3 py-2 text-xs"
                      >
                        <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Manage account</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void onForceSync();
                        }}
                        className="sd-btn px-3 py-2 text-xs"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${syncState === 'syncing' ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>Sync now</span>
                      </button>
                    </div>
                  )}

                  {firebaseUser && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex items-center gap-2">
                        {(account?.role === 'admin' ||
                          (Boolean(firebaseUser?.emailVerified) &&
                            firebaseUser?.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL)) && (
                          <button
                            type="button"
                            onClick={() => {
                              setMenuOpen(false);
                              onSelectTab('admin');
                            }}
                            className="sd-btn px-2.5 py-1.5 text-xs"
                          >
                            <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Admin</span>
                          </button>
                        )}
                        {vaultUnlocked && (
                          <button
                            type="button"
                            onClick={() => {
                              setMenuOpen(false);
                              void onLockVault();
                            }}
                            className="sd-btn px-2.5 py-1.5 text-xs"
                          >
                            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Lock vault</span>
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          void onSignOut();
                        }}
                        className="sd-btn px-2.5 py-1.5 text-xs text-[var(--bad)]"
                      >
                        <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Sign out</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
