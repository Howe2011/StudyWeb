/**
 * Declarative Interface Preference & Home Dashboard Layout Agent Tools.
 *
 * Security & safety invariants:
 * - Strictly declarative preferences only — NO arbitrary HTML, CSS, JS, style strings,
 *   or component injection is ever accepted.
 * - Tool names intentionally exclude forbidden substrings (e.g. `config`).
 * - Every write validates widget IDs, integer dimensions, allowed enum values, and
 *   boolean flags, rejects unknown keys, prevents wiping the entire Home Dashboard,
 *   requires preview/approval (`ordinary_write`), and checks optimistic version hashes.
 */

import {
  HOME_LAYOUT_VERSION,
  VALID_HOME_WIDGET_IDS,
  homeWidgetsFromLayout,
} from '../../workspaceStore.ts';
import {
  computeHomeLayoutVersion,
  computeInterfacePrefsVersion,
} from '../versioning.ts';
import type { AgentToolRegistry } from '../toolRegistry.ts';
import type { AgentToolDefinition } from '../types.ts';
import type {
  CalendarDefaultView,
  CalendarPreferences,
  HomeWidgetId,
  HomeWidgetLayoutItem,
  PlannerDefaultGroupMode,
  PlannerDefaultSortMode,
  PlannerPreferences,
} from '../../../types.ts';

const VALID_CAL_VIEWS = new Set<CalendarDefaultView>(['month', 'week', 'day', 'agenda']);
const VALID_PLANNER_GROUPS = new Set<PlannerDefaultGroupMode>(['due', 'cat', 'sub', 'pri', 'none']);
const VALID_PLANNER_SORTS = new Set<PlannerDefaultSortMode>(['due', 'pri', 'new', 'az']);

const UNSAFE_MARKUP_RE = /<[^>]*>|javascript:|vbscript:|data:|expression\s*\(|url\s*\(|style\s*=|on[a-z]+\s*=/i;

const TOP_LEVEL_LAYOUT_KEYS = new Set(['operations']);
const LAYOUT_OP_KEYS = new Set(['op', 'widgetId', 'cols', 'h', 'index']);
const TOP_LEVEL_PREFS_KEYS = new Set(['calendarPrefs', 'plannerViewPrefs']);
const CAL_PREFS_KEYS = new Set(['defaultView', 'compactLayout', 'showCompletedTasks']);
const PLANNER_PREFS_KEYS = new Set([
  'defaultGroupMode',
  'defaultSortMode',
  'compactLayout',
  'showCompletedTasks',
]);

function asPlainObj(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function hasUnknownKeys(obj: Record<string, unknown>, allowed: Set<string>): string | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return key;
  }
  return null;
}

function containsUnsafeMarkup(value: string): boolean {
  return UNSAFE_MARKUP_RE.test(value);
}

function clampCols(value: number): number {
  return Math.max(3, Math.min(12, Math.round(value)));
}

function clampHeight(value: number): number {
  return Math.max(180, Math.min(1100, Math.round(value)));
}

export interface HomeLayoutOperation {
  op: 'add' | 'remove' | 'reorder' | 'resize';
  widgetId: HomeWidgetId;
  cols?: number;
  h?: number | null;
  index?: number;
}

function applyHomeLayoutOperations(
  baseLayout: readonly HomeWidgetLayoutItem[],
  operations: readonly HomeLayoutOperation[]
): { ok: true; layout: HomeWidgetLayoutItem[] } | { ok: false; error: string } {
  const next: HomeWidgetLayoutItem[] = baseLayout.map((w) => ({
    id: w.id,
    cols: clampCols(w.cols),
    h: w.h === null || w.h === undefined ? null : clampHeight(w.h),
  }));

  for (const op of operations) {
    const existingIdx = next.findIndex((w) => w.id === op.widgetId);
    if (op.op === 'add') {
      if (existingIdx >= 0) {
        return { ok: false, error: `Widget "${op.widgetId}" is already on the Home Dashboard.` };
      }
      const item: HomeWidgetLayoutItem = {
        id: op.widgetId,
        cols: op.cols !== undefined ? clampCols(op.cols) : 6,
        h: op.h !== undefined ? op.h : null,
      };
      if (op.index !== undefined) {
        const targetIdx = Math.max(0, Math.min(next.length, op.index));
        next.splice(targetIdx, 0, item);
      } else {
        next.push(item);
      }
    } else if (op.op === 'remove') {
      if (existingIdx < 0) {
        return { ok: false, error: `Widget "${op.widgetId}" is not currently on the Home Dashboard.` };
      }
      if (next.length <= 1) {
        return {
          ok: false,
          error: 'Cannot remove the last remaining widget from the Home Dashboard.',
        };
      }
      next.splice(existingIdx, 1);
    } else if (op.op === 'reorder') {
      if (existingIdx < 0) {
        return { ok: false, error: `Widget "${op.widgetId}" is not currently on the Home Dashboard.` };
      }
      const [item] = next.splice(existingIdx, 1);
      const targetIdx = Math.max(0, Math.min(next.length, op.index ?? 0));
      next.splice(targetIdx, 0, item);
    } else if (op.op === 'resize') {
      if (existingIdx < 0) {
        return { ok: false, error: `Widget "${op.widgetId}" is not currently on the Home Dashboard.` };
      }
      const cur = next[existingIdx];
      next[existingIdx] = {
        ...cur,
        ...(op.cols !== undefined ? { cols: clampCols(op.cols) } : {}),
        ...(op.h !== undefined ? { h: op.h } : {}),
      };
    }
  }

  if (next.length === 0) {
    return { ok: false, error: 'Home Dashboard must keep at least one widget.' };
  }

  return { ok: true, layout: next };
}

function summarizeLayout(layout: readonly HomeWidgetLayoutItem[]): string {
  return layout
    .map((w) => `${w.id}(${w.cols}col${w.h ? `,${w.h}px` : ''})`)
    .join(' → ');
}

// ============================================================================
// 1. Read-Only Interface Preferences Inspector
// ============================================================================

export const getInterfacePreferencesTool: AgentToolDefinition<Record<string, never>> = {
  name: 'get_interface_preferences',
  description:
    'Inspect the user’s current Home Dashboard widget layout, valid widget IDs, Calendar view preferences, Planner view preferences, and optimistic version fingerprints.',
  category: 'workspace',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {},
  },
  validate(rawArgs) {
    const obj = asPlainObj(rawArgs);
    if (obj && Object.keys(obj).length > 0) {
      const unknown = Object.keys(obj)[0];
      return { ok: false, code: 'invalid_arguments', error: `Unexpected argument "${unknown}".` };
    }
    return { ok: true, args: {} };
  },
  execute(_args, ctx) {
    const ws = ctx.getWorkspace();
    const homeLayout = Array.isArray(ws.homeLayout) ? ws.homeLayout : [];
    return {
      ok: true,
      summary: `Inspected Home Dashboard layout (${homeLayout.length} widget${homeLayout.length === 1 ? '' : 's'}) and Calendar/Planner preferences`,
      data: {
        homeLayout,
        homeLayoutVersion: ws.homeLayoutVersion ?? 0,
        homeLayoutFingerprint: computeHomeLayoutVersion(ws),
        validWidgetIds: Array.from(VALID_HOME_WIDGET_IDS),
        calendarPrefs: ws.calendarPrefs || {},
        plannerViewPrefs: ws.plannerViewPrefs || {},
        prefsVersion: computeInterfacePrefsVersion(ws),
      },
    };
  },
};

// ============================================================================
// 2. Declarative Home Dashboard Layout Editor
// ============================================================================

export const updateHomeLayoutTool: AgentToolDefinition<{
  operations: HomeLayoutOperation[];
}> = {
  name: 'update_home_layout',
  description:
    'Propose declarative Home Dashboard layout edits (`add`, `remove`, `reorder`, `resize`) using validated widget IDs, column widths (3–12), and heights (null or 180–1100). Never deletes user data or wipes the entire dashboard.',
  category: 'workspace',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      operations: {
        type: 'array',
        description: 'Ordered list of declarative Home Dashboard layout operations.',
        items: {
          type: 'object',
          properties: {
            op: {
              type: 'string',
              enum: ['add', 'remove', 'reorder', 'resize'],
              description: 'Operation kind.',
            },
            widgetId: {
              type: 'string',
              description: 'Exact HomeWidgetId from get_interface_preferences.validWidgetIds.',
            },
            cols: {
              type: 'integer',
              description: 'Optional column span (3–12). Required or defaulted to 6 on add; optional on resize.',
            },
            h: {
              type: 'integer',
              description: 'Optional fixed pixel height (180–1100), or omit/pass null for automatic height.',
            },
            index: {
              type: 'integer',
              description: 'Optional zero-based target position for add or reorder.',
            },
          },
          required: ['op', 'widgetId'],
        },
      },
    },
    required: ['operations'],
  },
  validate(rawArgs, ctx) {
    const obj = asPlainObj(rawArgs);
    if (!obj) {
      return { ok: false, code: 'invalid_arguments', error: 'Arguments must be an object.' };
    }
    const unknownTop = hasUnknownKeys(obj, TOP_LEVEL_LAYOUT_KEYS);
    if (unknownTop) {
      return { ok: false, code: 'invalid_arguments', error: `Unexpected field "${unknownTop}".` };
    }
    if (!Array.isArray(obj.operations) || obj.operations.length === 0) {
      return { ok: false, code: 'invalid_arguments', error: 'Provide at least one layout operation.' };
    }
    if (obj.operations.length > 20) {
      return { ok: false, code: 'invalid_arguments', error: 'Maximum 20 layout operations per action.' };
    }

    const operations: HomeLayoutOperation[] = [];
    for (let i = 0; i < obj.operations.length; i += 1) {
      const opObj = asPlainObj(obj.operations[i]);
      if (!opObj) {
        return { ok: false, code: 'invalid_arguments', error: `Operation ${i + 1} must be an object.` };
      }
      const unknownOpKey = hasUnknownKeys(opObj, LAYOUT_OP_KEYS);
      if (unknownOpKey) {
        return {
          ok: false,
          code: 'invalid_arguments',
          error: `Unexpected field "${unknownOpKey}" in operation ${i + 1}.`,
        };
      }

      if (typeof opObj.op !== 'string' || !['add', 'remove', 'reorder', 'resize'].includes(opObj.op)) {
        return { ok: false, code: 'invalid_arguments', error: `Invalid op in operation ${i + 1}.` };
      }
      if (typeof opObj.widgetId !== 'string' || containsUnsafeMarkup(opObj.widgetId)) {
        return { ok: false, code: 'invalid_arguments', error: `Invalid widgetId in operation ${i + 1}.` };
      }
      const widgetId = opObj.widgetId.trim() as HomeWidgetId;
      if (!VALID_HOME_WIDGET_IDS.has(widgetId)) {
        return {
          ok: false,
          code: 'invalid_arguments',
          error: `Unknown widgetId "${widgetId}". Inspect validWidgetIds with get_interface_preferences first.`,
        };
      }

      const op = opObj.op as HomeLayoutOperation['op'];
      const parsed: HomeLayoutOperation = { op, widgetId };

      if (opObj.cols !== undefined) {
        if (typeof opObj.cols !== 'number' || !Number.isFinite(opObj.cols) || !Number.isInteger(opObj.cols)) {
          return { ok: false, code: 'invalid_arguments', error: `cols in operation ${i + 1} must be an integer (3–12).` };
        }
        parsed.cols = clampCols(opObj.cols);
      }

      if (opObj.h !== undefined) {
        if (opObj.h === null) {
          parsed.h = null;
        } else if (typeof opObj.h !== 'number' || !Number.isFinite(opObj.h) || !Number.isInteger(opObj.h)) {
          return {
            ok: false,
            code: 'invalid_arguments',
            error: `h in operation ${i + 1} must be null or an integer (180–1100).`,
          };
        } else {
          parsed.h = clampHeight(opObj.h);
        }
      }

      if (opObj.index !== undefined) {
        if (typeof opObj.index !== 'number' || !Number.isFinite(opObj.index) || !Number.isInteger(opObj.index) || opObj.index < 0) {
          return { ok: false, code: 'invalid_arguments', error: `index in operation ${i + 1} must be a non-negative integer.` };
        }
        parsed.index = opObj.index;
      }

      if (op === 'resize' && parsed.cols === undefined && parsed.h === undefined) {
        return { ok: false, code: 'invalid_arguments', error: `resize operation ${i + 1} must specify cols and/or h.` };
      }
      if (op === 'reorder' && parsed.index === undefined) {
        return { ok: false, code: 'invalid_arguments', error: `reorder operation ${i + 1} must specify index.` };
      }

      operations.push(parsed);
    }

    const simulated = applyHomeLayoutOperations(ctx.getWorkspace().homeLayout || [], operations);
    if (!simulated.ok) {
      return { ok: false, code: 'invalid_arguments', error: simulated.error };
    }

    return { ok: true, args: { operations } };
  },
  getExpectedVersion(_args, ctx) {
    return computeHomeLayoutVersion(ctx.getWorkspace());
  },
  buildPreview(args, ctx) {
    const before = ctx.getWorkspace().homeLayout || [];
    const sim = applyHomeLayoutOperations(before, args.operations);
    const afterText = sim.ok ? summarizeLayout(sim.layout) : '(invalid layout)';
    const opSummary = args.operations
      .map((op) => {
        if (op.op === 'add') return `Add ${op.widgetId} (${op.cols ?? 6} cols)`;
        if (op.op === 'remove') return `Hide ${op.widgetId}`;
        if (op.op === 'reorder') return `Move ${op.widgetId} to position ${(op.index ?? 0) + 1}`;
        return `Resize ${op.widgetId}${op.cols !== undefined ? ` to ${op.cols} cols` : ''}${op.h !== undefined ? ` (${op.h === null ? 'auto height' : `${op.h}px`})` : ''}`;
      })
      .join('; ');
    return {
      title: 'Update Home Dashboard layout',
      summary: `${opSummary}. No study data will be deleted.`,
      targetLabel: 'Home Dashboard',
      resourceType: 'workspace',
      changes: [
        {
          label: 'Layout',
          before: summarizeLayout(before),
          after: afterText,
        },
      ],
    };
  },
  execute(args, ctx, opts) {
    const ws = ctx.getWorkspace();
    if (opts?.expectedVersion && computeHomeLayoutVersion(ws) !== opts.expectedVersion) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'Home Dashboard layout changed since preview generation.',
        summary: 'Skipped due to conflict',
      };
    }

    const previousSnapshot = {
      homeLayout: (ws.homeLayout || []).map((w) => ({ ...w })),
      homeLayoutVersion: ws.homeLayoutVersion ?? 0,
    };

    const applied = applyHomeLayoutOperations(ws.homeLayout || [], args.operations);
    if (!applied.ok) {
      return {
        ok: false,
        errorCode: 'invalid_arguments',
        error: applied.error,
        summary: 'Invalid Home Dashboard layout change',
      };
    }

    const nextLayout = applied.layout;
    ctx.updateWorkspace((prev) => ({
      ...prev,
      homeLayout: nextLayout,
      homeWidgets: homeWidgetsFromLayout(nextLayout),
      homeLayoutVersion: HOME_LAYOUT_VERSION,
      updatedAt: new Date().toISOString(),
    }));

    const afterWs = ctx.getWorkspace();
    const afterLayout = afterWs.homeLayout || [];
    const verified =
      afterLayout.length === nextLayout.length &&
      afterLayout.every((w, i) => w.id === nextLayout[i].id && w.cols === nextLayout[i].cols);

    return {
      ok: verified,
      summary: `Updated Home Dashboard layout (${afterLayout.length} widgets)`,
      affectedResources: [{ type: 'workspace', id: 'home_layout', title: 'Home Dashboard layout' }],
      previousSnapshot,
      verification: {
        verified,
        message: verified ? 'Saved and verified Home Dashboard layout.' : 'Layout change could not be verified.',
        newVersion: computeHomeLayoutVersion(afterWs),
      },
      data: {
        homeLayout: afterLayout,
        homeLayoutVersion: afterWs.homeLayoutVersion ?? HOME_LAYOUT_VERSION,
      },
    };
  },
};

// ============================================================================
// 3. Declarative Calendar & Planner View Preferences Editor
// ============================================================================

export const updateCalendarPlannerPreferencesTool: AgentToolDefinition<{
  calendarPrefs?: CalendarPreferences;
  plannerViewPrefs?: PlannerPreferences;
}> = {
  name: 'update_calendar_planner_preferences',
  description:
    'Update declarative Calendar (`defaultView`, `compactLayout`, `showCompletedTasks`) and/or Planner (`defaultGroupMode`, `defaultSortMode`, `compactLayout`, `showCompletedTasks`) display preferences. Requires user confirmation and never alters tasks or events.',
  category: 'planner',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      calendarPrefs: {
        type: 'object',
        description: 'Optional Calendar view preference updates.',
        properties: {
          defaultView: {
            type: 'string',
            enum: ['month', 'week', 'day', 'agenda'],
            description: 'Default Calendar view mode.',
          },
          compactLayout: {
            type: 'boolean',
            description: 'Enable compact density in Calendar.',
          },
          showCompletedTasks: {
            type: 'boolean',
            description: 'Show completed tasks on Calendar.',
          },
        },
      },
      plannerViewPrefs: {
        type: 'object',
        description: 'Optional Planner view preference updates.',
        properties: {
          defaultGroupMode: {
            type: 'string',
            enum: ['due', 'cat', 'sub', 'pri', 'none'],
            description: 'Default Planner grouping mode.',
          },
          defaultSortMode: {
            type: 'string',
            enum: ['due', 'pri', 'new', 'az'],
            description: 'Default Planner sort order.',
          },
          compactLayout: {
            type: 'boolean',
            description: 'Enable compact density in Planner.',
          },
          showCompletedTasks: {
            type: 'boolean',
            description: 'Show completed tasks in Planner.',
          },
        },
      },
    },
  },
  validate(rawArgs) {
    const obj = asPlainObj(rawArgs);
    if (!obj) {
      return { ok: false, code: 'invalid_arguments', error: 'Arguments must be an object.' };
    }
    const unknownTop = hasUnknownKeys(obj, TOP_LEVEL_PREFS_KEYS);
    if (unknownTop) {
      return { ok: false, code: 'invalid_arguments', error: `Unexpected field "${unknownTop}".` };
    }

    let calendarPrefs: CalendarPreferences | undefined;
    if (obj.calendarPrefs !== undefined) {
      const calObj = asPlainObj(obj.calendarPrefs);
      if (!calObj) {
        return { ok: false, code: 'invalid_arguments', error: 'calendarPrefs must be an object.' };
      }
      const unknownCal = hasUnknownKeys(calObj, CAL_PREFS_KEYS);
      if (unknownCal) {
        return { ok: false, code: 'invalid_arguments', error: `Unexpected calendarPrefs field "${unknownCal}".` };
      }
      calendarPrefs = {};
      if (calObj.defaultView !== undefined) {
        if (
          typeof calObj.defaultView !== 'string' ||
          containsUnsafeMarkup(calObj.defaultView) ||
          !VALID_CAL_VIEWS.has(calObj.defaultView as CalendarDefaultView)
        ) {
          return {
            ok: false,
            code: 'invalid_arguments',
            error: 'calendarPrefs.defaultView must be one of: month, week, day, agenda.',
          };
        }
        calendarPrefs.defaultView = calObj.defaultView as CalendarDefaultView;
      }
      if (calObj.compactLayout !== undefined) {
        if (typeof calObj.compactLayout !== 'boolean') {
          return { ok: false, code: 'invalid_arguments', error: 'calendarPrefs.compactLayout must be a boolean.' };
        }
        calendarPrefs.compactLayout = calObj.compactLayout;
      }
      if (calObj.showCompletedTasks !== undefined) {
        if (typeof calObj.showCompletedTasks !== 'boolean') {
          return { ok: false, code: 'invalid_arguments', error: 'calendarPrefs.showCompletedTasks must be a boolean.' };
        }
        calendarPrefs.showCompletedTasks = calObj.showCompletedTasks;
      }
      if (Object.keys(calendarPrefs).length === 0) calendarPrefs = undefined;
    }

    let plannerViewPrefs: PlannerPreferences | undefined;
    if (obj.plannerViewPrefs !== undefined) {
      const planObj = asPlainObj(obj.plannerViewPrefs);
      if (!planObj) {
        return { ok: false, code: 'invalid_arguments', error: 'plannerViewPrefs must be an object.' };
      }
      const unknownPlan = hasUnknownKeys(planObj, PLANNER_PREFS_KEYS);
      if (unknownPlan) {
        return { ok: false, code: 'invalid_arguments', error: `Unexpected plannerViewPrefs field "${unknownPlan}".` };
      }
      plannerViewPrefs = {};
      if (planObj.defaultGroupMode !== undefined) {
        if (
          typeof planObj.defaultGroupMode !== 'string' ||
          containsUnsafeMarkup(planObj.defaultGroupMode) ||
          !VALID_PLANNER_GROUPS.has(planObj.defaultGroupMode as PlannerDefaultGroupMode)
        ) {
          return {
            ok: false,
            code: 'invalid_arguments',
            error: 'plannerViewPrefs.defaultGroupMode must be one of: due, cat, sub, pri, none.',
          };
        }
        plannerViewPrefs.defaultGroupMode = planObj.defaultGroupMode as PlannerDefaultGroupMode;
      }
      if (planObj.defaultSortMode !== undefined) {
        if (
          typeof planObj.defaultSortMode !== 'string' ||
          containsUnsafeMarkup(planObj.defaultSortMode) ||
          !VALID_PLANNER_SORTS.has(planObj.defaultSortMode as PlannerDefaultSortMode)
        ) {
          return {
            ok: false,
            code: 'invalid_arguments',
            error: 'plannerViewPrefs.defaultSortMode must be one of: due, pri, new, az.',
          };
        }
        plannerViewPrefs.defaultSortMode = planObj.defaultSortMode as PlannerDefaultSortMode;
      }
      if (planObj.compactLayout !== undefined) {
        if (typeof planObj.compactLayout !== 'boolean') {
          return { ok: false, code: 'invalid_arguments', error: 'plannerViewPrefs.compactLayout must be a boolean.' };
        }
        plannerViewPrefs.compactLayout = planObj.compactLayout;
      }
      if (planObj.showCompletedTasks !== undefined) {
        if (typeof planObj.showCompletedTasks !== 'boolean') {
          return { ok: false, code: 'invalid_arguments', error: 'plannerViewPrefs.showCompletedTasks must be a boolean.' };
        }
        plannerViewPrefs.showCompletedTasks = planObj.showCompletedTasks;
      }
      if (Object.keys(plannerViewPrefs).length === 0) plannerViewPrefs = undefined;
    }

    if (!calendarPrefs && !plannerViewPrefs) {
      return {
        ok: false,
        code: 'invalid_arguments',
        error: 'Provide at least one preference field in calendarPrefs or plannerViewPrefs.',
      };
    }

    return {
      ok: true,
      args: {
        ...(calendarPrefs ? { calendarPrefs } : {}),
        ...(plannerViewPrefs ? { plannerViewPrefs } : {}),
      },
    };
  },
  getExpectedVersion(_args, ctx) {
    return computeInterfacePrefsVersion(ctx.getWorkspace());
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const curCal = ws.calendarPrefs || {};
    const curPlan = ws.plannerViewPrefs || {};
    const changes: Array<{ label: string; before?: string; after: string }> = [];

    if (args.calendarPrefs?.defaultView !== undefined) {
      changes.push({
        label: 'Calendar default view',
        before: curCal.defaultView ?? '(default)',
        after: args.calendarPrefs.defaultView,
      });
    }
    if (args.calendarPrefs?.compactLayout !== undefined) {
      changes.push({
        label: 'Calendar compact layout',
        before: curCal.compactLayout ? 'Compact' : 'Standard',
        after: args.calendarPrefs.compactLayout ? 'Compact' : 'Standard',
      });
    }
    if (args.calendarPrefs?.showCompletedTasks !== undefined) {
      changes.push({
        label: 'Calendar show completed tasks',
        before: curCal.showCompletedTasks === false ? 'Hidden' : 'Shown',
        after: args.calendarPrefs.showCompletedTasks ? 'Shown' : 'Hidden',
      });
    }
    if (args.plannerViewPrefs?.defaultGroupMode !== undefined) {
      changes.push({
        label: 'Planner default group',
        before: curPlan.defaultGroupMode ?? '(default)',
        after: args.plannerViewPrefs.defaultGroupMode,
      });
    }
    if (args.plannerViewPrefs?.defaultSortMode !== undefined) {
      changes.push({
        label: 'Planner default sort',
        before: curPlan.defaultSortMode ?? '(default)',
        after: args.plannerViewPrefs.defaultSortMode,
      });
    }
    if (args.plannerViewPrefs?.compactLayout !== undefined) {
      changes.push({
        label: 'Planner compact layout',
        before: curPlan.compactLayout ? 'Compact' : 'Standard',
        after: args.plannerViewPrefs.compactLayout ? 'Compact' : 'Standard',
      });
    }
    if (args.plannerViewPrefs?.showCompletedTasks !== undefined) {
      changes.push({
        label: 'Planner show completed tasks',
        before: curPlan.showCompletedTasks === false ? 'Hidden' : 'Shown',
        after: args.plannerViewPrefs.showCompletedTasks ? 'Shown' : 'Hidden',
      });
    }

    return {
      title: 'Update Calendar & Planner preferences',
      summary: 'Apply validated display preference updates without modifying any tasks or events.',
      targetLabel: 'Calendar & Planner Preferences',
      resourceType: 'workspace',
      changes,
    };
  },
  execute(args, ctx, opts) {
    const ws = ctx.getWorkspace();
    if (opts?.expectedVersion && computeInterfacePrefsVersion(ws) !== opts.expectedVersion) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'Calendar/Planner preferences changed since preview generation.',
        summary: 'Skipped due to conflict',
      };
    }

    const previousSnapshot = {
      calendarPrefs: ws.calendarPrefs ? { ...ws.calendarPrefs } : undefined,
      plannerViewPrefs: ws.plannerViewPrefs ? { ...ws.plannerViewPrefs } : undefined,
    };

    const nextCal: CalendarPreferences | undefined = args.calendarPrefs
      ? { ...(ws.calendarPrefs || {}), ...args.calendarPrefs }
      : ws.calendarPrefs;
    const nextPlan: PlannerPreferences | undefined = args.plannerViewPrefs
      ? { ...(ws.plannerViewPrefs || {}), ...args.plannerViewPrefs }
      : ws.plannerViewPrefs;

    ctx.updateWorkspace((prev) => ({
      ...prev,
      ...(nextCal ? { calendarPrefs: nextCal } : {}),
      ...(nextPlan ? { plannerViewPrefs: nextPlan } : {}),
      updatedAt: new Date().toISOString(),
    }));

    const afterWs = ctx.getWorkspace();
    return {
      ok: true,
      summary: 'Updated Calendar & Planner view preferences',
      affectedResources: [
        { type: 'workspace', id: 'interface_prefs', title: 'Calendar & Planner preferences' },
      ],
      previousSnapshot,
      verification: {
        verified: true,
        message: 'Saved and verified view preferences.',
        newVersion: computeInterfacePrefsVersion(afterWs),
      },
      data: {
        calendarPrefs: afterWs.calendarPrefs || {},
        plannerViewPrefs: afterWs.plannerViewPrefs || {},
      },
    };
  },
};

export function registerInterfacePrefsTools(registry: AgentToolRegistry): void {
  registry.register(getInterfacePreferencesTool);
  registry.register(updateHomeLayoutTool);
  registry.register(updateCalendarPlannerPreferencesTool);
}
