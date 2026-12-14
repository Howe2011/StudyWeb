import { useCallback, useEffect, useRef, useState } from 'react';

export const STUDY_IDLE_TIMEOUT_MS = 45_000;
export const STUDY_FLUSH_INTERVAL_MS = 60_000;
export const STUDY_MIN_EXIT_REMAINDER_MS = 30_000;
export const STUDY_MAX_TICK_DELTA_MS = 1_500;

export type StudyPauseReason = 'inactive' | 'hidden' | 'unfocused' | 'idle' | null;

export interface StudyTrackerState {
  activeMs: number;
  pendingFlushMs: number;
  committedMinutes: number;
  lastTickAt: number;
  lastInteractionAt: number;
}

export interface StudyTickEnvironment {
  enabled: boolean;
  isVisible: boolean;
  isFocused: boolean;
  idleTimeoutMs?: number;
}

export interface StudyTickResult {
  nextState: StudyTrackerState;
  committedNow: number;
  isCounting: boolean;
  pausedReason: StudyPauseReason;
}

export function createStudyTrackerState(nowMs = Date.now()): StudyTrackerState {
  return {
    activeMs: 0,
    pendingFlushMs: 0,
    committedMinutes: 0,
    lastTickAt: nowMs,
    lastInteractionAt: nowMs,
  };
}

export function markStudyTrackerInteraction(
  state: StudyTrackerState,
  nowMs = Date.now()
): StudyTrackerState {
  return {
    ...state,
    lastInteractionAt: Math.max(state.lastInteractionAt, nowMs),
  };
}

export function tickStudyTracker(
  state: StudyTrackerState,
  nowMs: number,
  env: StudyTickEnvironment
): StudyTickResult {
  const idleLimit = env.idleTimeoutMs ?? STUDY_IDLE_TIMEOUT_MS;
  const rawDelta = Math.max(0, nowMs - state.lastTickAt);
  // Clamp elapsed time per tick so suspended laptop / background sleep cannot dump fake minutes
  const clampedDelta = Math.min(rawDelta, STUDY_MAX_TICK_DELTA_MS);

  let pausedReason: StudyPauseReason = null;
  if (!env.enabled) {
    pausedReason = 'inactive';
  } else if (!env.isVisible) {
    pausedReason = 'hidden';
  } else if (!env.isFocused) {
    pausedReason = 'unfocused';
  } else if (nowMs - state.lastInteractionAt > idleLimit) {
    pausedReason = 'idle';
  }

  if (pausedReason !== null) {
    return {
      nextState: {
        ...state,
        lastTickAt: nowMs,
      },
      committedNow: 0,
      isCounting: false,
      pausedReason,
    };
  }

  const nextActiveMs = state.activeMs + clampedDelta;
  let nextPending = state.pendingFlushMs + clampedDelta;
  let committedNow = 0;
  if (nextPending >= STUDY_FLUSH_INTERVAL_MS) {
    committedNow = Math.floor(nextPending / STUDY_FLUSH_INTERVAL_MS);
    nextPending = nextPending % STUDY_FLUSH_INTERVAL_MS;
  }

  return {
    nextState: {
      ...state,
      activeMs: nextActiveMs,
      pendingFlushMs: nextPending,
      committedMinutes: state.committedMinutes + committedNow,
      lastTickAt: nowMs,
    },
    committedNow,
    isCounting: true,
    pausedReason: null,
  };
}

export function flushStudyTrackerRemainder(
  state: StudyTrackerState,
  minRemainderMs = STUDY_MIN_EXIT_REMAINDER_MS
): { nextState: StudyTrackerState; committedNow: number } {
  if (state.pendingFlushMs < minRemainderMs) {
    return {
      nextState: {
        ...state,
        pendingFlushMs: 0,
      },
      committedNow: 0,
    };
  }
  return {
    nextState: {
      ...state,
      pendingFlushMs: 0,
      committedMinutes: state.committedMinutes + 1,
    },
    committedNow: 1,
  };
}

export function formatStudyDurationShort(totalSeconds: number): string {
  const clean = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(clean / 3600);
  const mins = Math.floor((clean % 3600) / 60);
  const secs = clean % 60;
  if (hrs > 0) {
    return `${hrs}h ${mins}m`;
  }
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
}

export interface UseActiveStudyTrackerOptions {
  enabled: boolean;
  sessionKey: string;
  subjectId?: string;
  note?: string;
  onCommitMinutes: (
    sessionId: string,
    minutes: number,
    meta: { subjectId?: string; note?: string }
  ) => void;
}

export interface UseActiveStudyTrackerReturn {
  activeSeconds: number;
  committedMinutes: number;
  isCounting: boolean;
  pausedReason: StudyPauseReason;
  pingActivity: () => void;
  flushRemainderNow: () => void;
}

function readWindowVisibleAndFocused(): { isVisible: boolean; isFocused: boolean } {
  if (typeof document === 'undefined') {
    return { isVisible: true, isFocused: true };
  }
  const isVisible = document.visibilityState === 'visible';
  const isFocused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
  return { isVisible, isFocused };
}

export function useActiveStudyTracker({
  enabled,
  sessionKey,
  subjectId,
  note,
  onCommitMinutes,
}: UseActiveStudyTrackerOptions): UseActiveStudyTrackerReturn {
  const sessionIdRef = useRef<string>(
    `study_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
  );
  const stateRef = useRef<StudyTrackerState>(createStudyTrackerState(Date.now()));
  const lastSessionKeyRef = useRef<string>(sessionKey);

  const onCommitRef = useRef(onCommitMinutes);
  onCommitRef.current = onCommitMinutes;
  const metaRef = useRef({ subjectId, note });
  metaRef.current = { subjectId, note };
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const [snapshot, setSnapshot] = useState<{
    activeSeconds: number;
    committedMinutes: number;
    isCounting: boolean;
    pausedReason: StudyPauseReason;
  }>({
    activeSeconds: 0,
    committedMinutes: 0,
    isCounting: false,
    pausedReason: enabled ? null : 'inactive',
  });

  const commitIfAny = useCallback((mins: number) => {
    if (mins <= 0) return;
    onCommitRef.current(sessionIdRef.current, mins, metaRef.current);
  }, []);

  const flushRemainderNow = useCallback(() => {
    const { nextState, committedNow } = flushStudyTrackerRemainder(stateRef.current);
    stateRef.current = nextState;
    if (committedNow > 0) {
      commitIfAny(committedNow);
    }
    setSnapshot((prev) => ({
      ...prev,
      committedMinutes: nextState.committedMinutes,
    }));
  }, [commitIfAny]);

  // Reset tracker when switching to a brand new study session/deck key
  useEffect(() => {
    if (lastSessionKeyRef.current !== sessionKey) {
      flushRemainderNow();
      lastSessionKeyRef.current = sessionKey;
      sessionIdRef.current = `study_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const fresh = createStudyTrackerState(Date.now());
      stateRef.current = fresh;
      setSnapshot({
        activeSeconds: 0,
        committedMinutes: 0,
        isCounting: false,
        pausedReason: enabledRef.current ? null : 'inactive',
      });
    }
  }, [sessionKey, flushRemainderNow]);

  const pingActivity = useCallback(() => {
    if (!enabledRef.current) return;
    const { isVisible, isFocused } = readWindowVisibleAndFocused();
    if (!isVisible || !isFocused) return;
    const now = Date.now();
    stateRef.current = markStudyTrackerInteraction(stateRef.current, now);
    setSnapshot((prev) =>
      prev.pausedReason === 'idle'
        ? { ...prev, isCounting: true, pausedReason: null }
        : prev
    );
  }, []);

  // Flush remainder if study mode disables cleanly (e.g., user completed wave/deck or navigated back)
  const prevEnabledRef = useRef<boolean>(enabled);
  useEffect(() => {
    const wasEnabled = prevEnabledRef.current;
    prevEnabledRef.current = enabled;
    if (!wasEnabled && enabled) {
      // Fresh resumption: sync tick timestamps so pause gap isn't charged
      const now = Date.now();
      stateRef.current = {
        ...stateRef.current,
        lastTickAt: now,
        lastInteractionAt: now,
      };
    } else if (wasEnabled && !enabled) {
      flushRemainderNow();
    }
  }, [enabled, flushRemainderNow]);

  // Global interaction, focus, and visibility listeners + 1-second anti-idle tick
  useEffect(() => {
    if (!enabled) {
      setSnapshot((prev) => ({
        ...prev,
        isCounting: false,
        pausedReason: 'inactive',
      }));
      return;
    }

    const nowInit = Date.now();
    stateRef.current = {
      ...stateRef.current,
      lastTickAt: nowInit,
      lastInteractionAt: nowInit,
    };

    const onUserActivity = () => {
      const { isVisible, isFocused } = readWindowVisibleAndFocused();
      if (!isVisible || !isFocused) return;
      stateRef.current = markStudyTrackerInteraction(stateRef.current, Date.now());
    };

    const syncVisibilityOrFocus = () => {
      const now = Date.now();
      const { isVisible, isFocused } = readWindowVisibleAndFocused();
      const res = tickStudyTracker(stateRef.current, now, {
        enabled: enabledRef.current,
        isVisible,
        isFocused,
      });
      stateRef.current = res.nextState;
      if (res.committedNow > 0) commitIfAny(res.committedNow);
      setSnapshot({
        activeSeconds: Math.floor(res.nextState.activeMs / 1000),
        committedMinutes: res.nextState.committedMinutes,
        isCounting: res.isCounting,
        pausedReason: res.pausedReason,
      });
    };

    const activityEvents: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'touchstart',
      'wheel',
    ];
    for (const ev of activityEvents) {
      window.addEventListener(ev, onUserActivity, { passive: true, capture: true });
    }
    window.addEventListener('input', onUserActivity, { passive: true, capture: true });
    window.addEventListener('focus', syncVisibilityOrFocus);
    window.addEventListener('blur', syncVisibilityOrFocus);
    document.addEventListener('visibilitychange', syncVisibilityOrFocus);

    const timerId = window.setInterval(() => {
      const now = Date.now();
      const { isVisible, isFocused } = readWindowVisibleAndFocused();
      const res = tickStudyTracker(stateRef.current, now, {
        enabled: enabledRef.current,
        isVisible,
        isFocused,
      });
      stateRef.current = res.nextState;
      if (res.committedNow > 0) {
        commitIfAny(res.committedNow);
      }
      setSnapshot({
        activeSeconds: Math.floor(res.nextState.activeMs / 1000),
        committedMinutes: res.nextState.committedMinutes,
        isCounting: res.isCounting,
        pausedReason: res.pausedReason,
      });
    }, 1000);

    return () => {
      window.clearInterval(timerId);
      for (const ev of activityEvents) {
        window.removeEventListener(ev, onUserActivity, true);
      }
      window.removeEventListener('input', onUserActivity, true);
      window.removeEventListener('focus', syncVisibilityOrFocus);
      window.removeEventListener('blur', syncVisibilityOrFocus);
      document.removeEventListener('visibilitychange', syncVisibilityOrFocus);
    };
  }, [enabled, commitIfAny]);

  // Flush any >=30s unlogged study time on unmount
  useEffect(() => {
    return () => {
      const { nextState, committedNow } = flushStudyTrackerRemainder(stateRef.current);
      stateRef.current = nextState;
      if (committedNow > 0) {
        onCommitRef.current(sessionIdRef.current, committedNow, metaRef.current);
      }
    };
  }, []);

  return {
    activeSeconds: snapshot.activeSeconds,
    committedMinutes: snapshot.committedMinutes,
    isCounting: snapshot.isCounting,
    pausedReason: snapshot.pausedReason,
    pingActivity,
    flushRemainderNow,
  };
}
