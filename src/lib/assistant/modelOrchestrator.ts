/**
 * Deterministic Central Model, Execution Mode & Thinking Orchestrator for StudyWeb AI.
 *
 * Strict architecture rules:
 * - Zero extra classification API calls! Every decision runs in microseconds
 *   using deterministic task, complexity, tool-need, context-size, and preset rules.
 * - Routes ordinary chat, conceptual Q&A, and standalone artifacts directly to
 *   streaming `/api/assistant/chat/stream` without triggering the tool/agent loop.
 * - Routes workspace inspection, cross-resource search, edits, folder operations,
 *   and multi-step organization through `/api/assistant/agent/step` with minimal
 *   task-specific tool subsets.
 * - Respects the user's live available model list, verified model capabilities,
 *   manual overrides, and `EfficiencyPreset` (`usage_optimised` default).
 */

import type { AssistantArtifactMode } from '../assistantArtifactSchema.ts';
import type { AgentExecutionLimits } from '../agent/types.ts';
import {
  type AssistantModelDescriptor,
  type EfficiencyPreset,
  type GeminiThinkingLevel,
  THINKING_LEVEL_ORDER,
  formatThinkingLevelLabel,
  getSupportedThinkingLevelsForModel,
  getVerifiedModelSpec,
  resolveThinkingLevelForModel,
} from './modelCapabilities.ts';

export type OrchestrationExecutionMode = 'direct_chat' | 'agent';

export type OrchestrationTaskType =
  | 'casual_qa'
  | 'explanation'
  | 'structured_artifact'
  | 'stem_reasoning'
  | 'workspace_read'
  | 'workspace_write_note'
  | 'workspace_write_org'
  | 'multi_step_org';

export type OrchestrationComplexity = 'trivial' | 'standard' | 'complex' | 'deep';

export type ModelSelectionSource = 'auto' | 'manual' | 'manual_fallback';
export type ThinkingSelectionSource = 'auto' | 'manual' | 'omitted_unsupported';

export interface OrchestrationPlanInput {
  prompt: string;
  artifactMode: AssistantArtifactMode;
  hasAttachments?: boolean;
  estimatedContextTokens?: number;
  historyTurnCount?: number;
  availableModels: readonly AssistantModelDescriptor[];
  preferredModel?: string; // '' or 'auto' = Auto
  preferredThinking?: GeminiThinkingLevel | 'auto';
  efficiencyPreset?: EfficiencyPreset;
}

export interface OrchestrationPlan {
  executionMode: OrchestrationExecutionMode;
  taskType: OrchestrationTaskType;
  complexity: OrchestrationComplexity;
  includeWrites: boolean;
  selectedToolNames: string[];
  selectedModelId: string;
  selectedModelLabel: string;
  modelSelectionSource: ModelSelectionSource;
  thinkingLevel: GeminiThinkingLevel | null;
  thinkingSource: ThinkingSelectionSource;
  escalatable: boolean;
  requiredCapabilities: {
    toolCalling: boolean;
    structuredOutput: boolean;
    minContextTokens: number;
  };
  limits: Required<AgentExecutionLimits>;
  efficiencyPreset: EfficiencyPreset;
  decisionReason: string;
  fallbackNotice?: string;
}

export const READ_WORKSPACE_TOOLS: readonly string[] = [
  'get_workspace_overview',
  'get_subject_structure',
  'list_folders',
  'search_resources',
  'get_resource',
  'get_resource_relationships',
  'get_app_capabilities',
];

export const NOTE_WRITE_TOOLS: readonly string[] = [
  'get_workspace_overview',
  'get_subject_structure',
  'list_folders',
  'search_resources',
  'get_resource',
  'create_note',
  'append_to_note',
  'update_note',
  'get_app_capabilities',
];

export const ORGANIZATION_WRITE_TOOLS: readonly string[] = [
  'get_workspace_overview',
  'get_subject_structure',
  'list_folders',
  'search_resources',
  'get_resource',
  'get_resource_relationships',
  'create_folder',
  'move_resource',
  'rename_resource',
  'organize_resources',
  'get_app_capabilities',
];

export const FULL_WORKSPACE_AGENT_TOOLS: readonly string[] = [
  ...new Set([...READ_WORKSPACE_TOOLS, ...NOTE_WRITE_TOOLS, ...ORGANIZATION_WRITE_TOOLS]),
];

// Deterministic routing regexes — tuned for high precision with zero extra LLM calls.
const WORKSPACE_MUTATION_RE =
  /\b(?:create|make|add|write|save|draft|build|append|insert|edit|update|revise|rewrite|replace|rename|move|relocate|file|put|transfer|sort|organi[sz]e|reorgani[sz]e|restructure|group|clean\s+up)\b[\s\S]{0,65}\b(?:note|notes|topic|topics|folder|folders|sub-?folder|subject|subjects|deck|decks|flashcard\s+deck|mcq\s+deck|workspace|library|resources?)\b|\b(?:into|to|under)\s+(?:the\s+)?(?:folder|subject)\b/i;

const WORKSPACE_ORG_TARGET_RE =
  /\b(?:folder|folders|sub-?folder|rename|move|relocate|organi[sz]e|reorgani[sz]e|restructure|group|sort)\b/i;

const WORKSPACE_NOTE_TARGET_RE =
  /\b(?:note|notes|topic)\b/i;

const WORKSPACE_READ_INSPECT_RE =
  /\b(?:in|across|from|inside|check|inspect|search|find|look\s*(?:up|through|in)|list|show|what|which|how\s+many|count|due)\b[\s\S]{0,80}\b(?:(?:my|our)\s+(?:[a-z0-9_-]+\s+){0,3}?(?:notes?|topics?|subjects?|folders?|sub-?folders?|flashcards?|flashcard\s+decks?|mcqs?|mcq\s+decks?|decks?|workspace|library|resources?|study\s+(?:materials?|plan|streak))|(?:notes?|topics?|flashcards?|mcqs?|decks?|folders?|resources?)\s+(?:do\s+I\s+have|are\s+in\s+my|in\s+my|across\s+my|under\s+my)|all\s+my\s+(?:notes?|subjects?|decks?|resources?)|due\s+(?:cards?|flashcards?)|linked\s+(?:notes?|flashcards?|mcqs?)|workspace\s+overview)\b/i;

const CAPABILITY_QUERY_RE =
  /\b(?:what\s+can\s+you\s+do|your\s+capabilities|available\s+tools|can\s+you\s+(?:delete|edit|move|rename))\b/i;

const STANDALONE_STUDY_ACTION_RE =
  /^\s*(?:explain|define|what\s+is|what\s+are|why\s+does|how\s+does|compare|contrast|summari[sz]e|outline|solve|calculate|derive|prove|debug|fix|review|help\s+me\s+understand|quiz\s+me|test\s+me|give\s+me\s+(?:an?\s+)?example)\b/i;

const DEEP_REASONING_RE =
  /\b(?:prove|proof|derive|derivation|first\s+principles|root[-\s]?cause|synthesize|synthesis|compare\s+and\s+contrast|evaluate\s+critically|multi[-\s]?step|step[-\s]?by[-\s]?step\s+(?:proof|derivation)|architecture|mechanism\s+of\s+action|differential\s+equation|thermodynamic|quantum|organic\s+synthesis|biochemical\s+pathway)\b/i;

const STEM_COMPLEX_RE =
  /\b(?:equation|integral|derivative|matrix|algorithm|complexity|stoichiometry|equilibrium|titration|enthalpy|entropy|gibbs|kinematics|electromagnetic|circuit|genetics|transcription|translation|mitosis|meiosis|metabolism|code|typescript|python|sql|debug|essay|critique)\b/i;

const TRIVIAL_GREETING_RE =
  /^\s*(?:hi|hello|hey|thanks|thank\s+you|ok|okay|cool|got\s+it|yes|no|bye)[!.?\s]*$/i;

export function classifyTaskAndRouting(params: {
  prompt: string;
  artifactMode: AssistantArtifactMode;
  hasAttachments?: boolean;
  estimatedContextTokens?: number;
  historyTurnCount?: number;
}): {
  executionMode: OrchestrationExecutionMode;
  taskType: OrchestrationTaskType;
  complexity: OrchestrationComplexity;
  includeWrites: boolean;
  selectedToolNames: string[];
} {
  const clean = params.prompt.trim();
  const wordCount = clean ? clean.split(/\s+/).length : 0;
  const estTokens = params.estimatedContextTokens ?? 0;

  // Explicit structured artifact modes (`note`, `flashcards`, `mcq`) always go direct streaming
  // with response_format JSON schema — never force them through multi-step tool loop.
  if (
    params.artifactMode === 'note' ||
    params.artifactMode === 'flashcards' ||
    params.artifactMode === 'mcq'
  ) {
    const complexity: OrchestrationComplexity =
      estTokens > 4_000 || DEEP_REASONING_RE.test(clean)
        ? 'complex'
        : wordCount > 24 || STEM_COMPLEX_RE.test(clean)
          ? 'standard'
          : 'standard';
    return {
      executionMode: 'direct_chat',
      taskType: 'structured_artifact',
      complexity,
      includeWrites: false,
      selectedToolNames: [],
    };
  }

  // Workspace mutation vs read-only inspection vs direct chat
  const wantsMutation = WORKSPACE_MUTATION_RE.test(clean);
  const mentionsOrg = WORKSPACE_ORG_TARGET_RE.test(clean);
  const mentionsNote = WORKSPACE_NOTE_TARGET_RE.test(clean);
  const wantsReadInspect =
    WORKSPACE_READ_INSPECT_RE.test(clean) || CAPABILITY_QUERY_RE.test(clean);

  // Guard: If prompt starts with "Explain / Summarize / Quiz me" and ONLY mentions attached context
  // without asking to inspect all workspace / search / edit / create / move, keep it direct_chat!
  const explicitWorkspaceVerb =
    wantsMutation ||
    wantsReadInspect ||
    /\b(?:rename|move|organize|reorganise|create\s+(?:a\s+)?folder|append\s+to|update\s+(?:my\s+)?note)\b/i.test(
      clean
    );

  if (explicitWorkspaceVerb && !(STANDALONE_STUDY_ACTION_RE.test(clean) && !wantsMutation && params.hasAttachments && !wantsReadInspect)) {
    const allowWrites = params.artifactMode === 'auto' && wantsMutation;

    if (!allowWrites) {
      const complexity: OrchestrationComplexity =
        estTokens > 6_000 || DEEP_REASONING_RE.test(clean)
          ? 'complex'
          : 'standard';
      return {
        executionMode: 'agent',
        taskType: 'workspace_read',
        complexity,
        includeWrites: false,
        selectedToolNames: [...READ_WORKSPACE_TOOLS],
      };
    }

    const isMultiStepOrg =
      mentionsOrg &&
      (/\b(?:reorgani[sz]e|organi[sz]e|restructure|all\s+my|multiple|several|folders?\s+and|then\s+(?:move|rename)|into\s+new\s+folders?)\b/i.test(
        clean
      ) ||
        wordCount > 18);

    if (mentionsOrg && mentionsNote) {
      return {
        executionMode: 'agent',
        taskType: isMultiStepOrg ? 'multi_step_org' : 'workspace_write_org',
        complexity: isMultiStepOrg ? 'complex' : 'standard',
        includeWrites: true,
        selectedToolNames: [...FULL_WORKSPACE_AGENT_TOOLS],
      };
    }

    if (mentionsOrg) {
      return {
        executionMode: 'agent',
        taskType: isMultiStepOrg ? 'multi_step_org' : 'workspace_write_org',
        complexity: isMultiStepOrg ? 'complex' : 'standard',
        includeWrites: true,
        selectedToolNames: [...ORGANIZATION_WRITE_TOOLS],
      };
    }

    return {
      executionMode: 'agent',
      taskType: 'workspace_write_note',
      complexity: DEEP_REASONING_RE.test(clean) || estTokens > 5_000 ? 'complex' : 'standard',
      includeWrites: true,
      selectedToolNames: [...NOTE_WRITE_TOOLS],
    };
  }

  // Ordinary chat / explanation / Q&A -> Direct streaming (zero agent gateway overhead!)
  if (TRIVIAL_GREETING_RE.test(clean) || (wordCount <= 8 && !STEM_COMPLEX_RE.test(clean) && !DEEP_REASONING_RE.test(clean) && !params.hasAttachments)) {
    return {
      executionMode: 'direct_chat',
      taskType: 'casual_qa',
      complexity: 'trivial',
      includeWrites: false,
      selectedToolNames: [],
    };
  }

  if (DEEP_REASONING_RE.test(clean) || estTokens > 8_000 || (wordCount > 80 && STEM_COMPLEX_RE.test(clean))) {
    return {
      executionMode: 'direct_chat',
      taskType: 'stem_reasoning',
      complexity: 'deep',
      includeWrites: false,
      selectedToolNames: [],
    };
  }

  if (STEM_COMPLEX_RE.test(clean) || estTokens > 3_500 || (params.hasAttachments && wordCount > 22)) {
    return {
      executionMode: 'direct_chat',
      taskType: 'stem_reasoning',
      complexity: 'complex',
      includeWrites: false,
      selectedToolNames: [],
    };
  }

  return {
    executionMode: 'direct_chat',
    taskType: 'explanation',
    complexity: 'standard',
    includeWrites: false,
    selectedToolNames: [],
  };
}

function modelEfficiencyScore(
  model: AssistantModelDescriptor,
  complexity: OrchestrationComplexity,
  preset: EfficiencyPreset
): number {
  const verifiedSpec = getVerifiedModelSpec(model.id);
  const rank = verifiedSpec?.efficiencyRank ?? (model.capabilitiesVerified ? 4 : 50);

  // Target performance tier score depending on complexity + efficiencyPreset
  const tier = verifiedSpec?.performanceTier ?? model.performanceTier;
  const tierWeight: Record<string, number> = {
    lightweight: 1,
    balanced: 2,
    strong: 3,
    deep: 4,
    unknown: 2.5,
  };
  const w = tierWeight[tier] ?? 2.5;

  let desiredTierWeight = 1;
  if (preset === 'usage_optimised') {
    desiredTierWeight =
      complexity === 'trivial' ? 1 : complexity === 'standard' ? 1.5 : complexity === 'complex' ? 2 : 3;
  } else if (preset === 'balanced') {
    desiredTierWeight =
      complexity === 'trivial' ? 1 : complexity === 'standard' ? 2 : complexity === 'complex' ? 3 : 4;
  } else {
    // quality_first
    desiredTierWeight =
      complexity === 'trivial' ? 2 : complexity === 'standard' ? 3 : 4;
  }

  // Strongly prefer verified models over unverified unknowns unless only unknowns exist.
  const verificationPenalty = model.capabilitiesVerified ? 0 : 100;
  // Penalize underpowered models for complex/deep tasks, and gently penalize overkill models in usage_optimised
  const underpowerPenalty = w < desiredTierWeight ? (desiredTierWeight - w) * 12 : 0;
  const overkillPenalty =
    preset === 'usage_optimised' && w > desiredTierWeight
      ? (w - desiredTierWeight) * 6
      : preset === 'balanced' && w > desiredTierWeight
        ? (w - desiredTierWeight) * 2
        : 0;

  return verificationPenalty + underpowerPenalty + overkillPenalty + rank * 0.5;
}

function chooseAutoModel(params: {
  availableModels: readonly AssistantModelDescriptor[];
  complexity: OrchestrationComplexity;
  needsToolCalling: boolean;
  needsStructuredOutput: boolean;
  minContextTokens: number;
  efficiencyPreset: EfficiencyPreset;
}): AssistantModelDescriptor | null {
  const live = params.availableModels.filter((m) => m.available);
  if (live.length === 0) return null;

  const eligible = live.filter((m) => {
    if (params.needsToolCalling && m.supportsToolCalling === false) return false;
    if (params.needsStructuredOutput && m.supportsStructuredOutput === false) return false;
    if (
      typeof m.contextWindowTokens === 'number' &&
      m.contextWindowTokens > 0 &&
      params.minContextTokens > m.contextWindowTokens
    ) {
      return false;
    }
    return true;
  });

  const pool = eligible.length > 0 ? eligible : live;
  const sorted = [...pool].sort(
    (a, b) =>
      modelEfficiencyScore(a, params.complexity, params.efficiencyPreset) -
      modelEfficiencyScore(b, params.complexity, params.efficiencyPreset)
  );
  return sorted[0] ?? null;
}

function chooseAutoThinkingLevel(params: {
  model: AssistantModelDescriptor | null;
  complexity: OrchestrationComplexity;
  taskType: OrchestrationTaskType;
  efficiencyPreset: EfficiencyPreset;
}): { level: GeminiThinkingLevel | null; source: ThinkingSelectionSource } {
  if (!params.model) return { level: null, source: 'omitted_unsupported' };
  const supported = getSupportedThinkingLevelsForModel(params.model);
  if (supported.length === 0) {
    return { level: null, source: 'omitted_unsupported' };
  }

  let desired: GeminiThinkingLevel;
  if (params.efficiencyPreset === 'usage_optimised') {
    if (params.complexity === 'trivial') desired = 'minimal';
    else if (params.complexity === 'standard') {
      desired = params.taskType === 'multi_step_org' ? 'medium' : 'low';
    } else if (params.complexity === 'complex') {
      desired = params.taskType === 'multi_step_org' ? 'high' : 'medium';
    } else {
      desired = 'high';
    }
  } else if (params.efficiencyPreset === 'balanced') {
    if (params.complexity === 'trivial') desired = 'minimal';
    else if (params.complexity === 'standard') desired = 'low';
    else if (params.complexity === 'complex') desired = 'medium';
    else desired = 'high';
  } else {
    // quality_first
    if (params.complexity === 'trivial') desired = 'low';
    else if (params.complexity === 'standard') desired = 'medium';
    else if (params.complexity === 'complex') desired = 'high';
    else desired = 'xhigh';
  }

  const resolved = resolveThinkingLevelForModel(params.model, desired);
  if (!resolved.level) return { level: null, source: 'omitted_unsupported' };
  return { level: resolved.level, source: 'auto' };
}

function buildLimitsForPlan(
  complexity: OrchestrationComplexity,
  preset: EfficiencyPreset
): Required<AgentExecutionLimits> {
  if (preset === 'usage_optimised') {
    return {
      maxSteps: complexity === 'complex' || complexity === 'deep' ? 6 : 5,
      maxToolCalls: complexity === 'complex' || complexity === 'deep' ? 12 : 8,
      maxAffectedResources: 10,
      maxExecutionTimeMs: 45_000,
      maxTotalTokens: complexity === 'complex' || complexity === 'deep' ? 42_000 : 28_000,
    };
  }
  if (preset === 'balanced') {
    return {
      maxSteps: complexity === 'complex' || complexity === 'deep' ? 8 : 6,
      maxToolCalls: 14,
      maxAffectedResources: 10,
      maxExecutionTimeMs: 48_000,
      maxTotalTokens: complexity === 'complex' || complexity === 'deep' ? 64_000 : 45_000,
    };
  }
  return {
    maxSteps: 8,
    maxToolCalls: 16,
    maxAffectedResources: 10,
    maxExecutionTimeMs: 48_000,
    maxTotalTokens: 85_000,
  };
}

function buildDecisionReason(params: {
  executionMode: OrchestrationExecutionMode;
  taskType: OrchestrationTaskType;
  complexity: OrchestrationComplexity;
  modelSelectionSource: ModelSelectionSource;
  thinkingLevel: GeminiThinkingLevel | null;
  thinkingSource: ThinkingSelectionSource;
  efficiencyPreset: EfficiencyPreset;
}): string {
  const modeNote =
    params.modelSelectionSource === 'manual'
      ? 'Manual model'
      : params.modelSelectionSource === 'manual_fallback'
        ? 'Auto fallback model'
        : 'Auto';

  if (params.executionMode === 'direct_chat') {
    if (params.taskType === 'structured_artifact') {
      return `${modeNote} · Direct structured draft generation`;
    }
    if (params.complexity === 'trivial') {
      return `${modeNote} · Lightweight fast reply`;
    }
    if (params.complexity === 'complex' || params.complexity === 'deep') {
      return `${modeNote} · Analytical study reasoning`;
    }
    return `${modeNote} · Direct study reply`;
  }

  if (params.taskType === 'workspace_read') {
    return `${modeNote} · Read-only workspace inspection`;
  }
  if (params.taskType === 'multi_step_org') {
    return `${modeNote} · Multi-step workspace organization`;
  }
  if (params.taskType === 'workspace_write_org') {
    return `${modeNote} · Folder and resource update`;
  }
  return `${modeNote} · Note creation or update`;
}

export function buildOrchestrationPlan(input: OrchestrationPlanInput): OrchestrationPlan {
  const preset: EfficiencyPreset = input.efficiencyPreset ?? 'usage_optimised';
  const routing = classifyTaskAndRouting({
    prompt: input.prompt,
    artifactMode: input.artifactMode,
    hasAttachments: input.hasAttachments,
    estimatedContextTokens: input.estimatedContextTokens,
    historyTurnCount: input.historyTurnCount,
  });

  const minContextTokens = Math.max(0, Math.round(input.estimatedContextTokens ?? 0));
  const needsToolCalling = routing.executionMode === 'agent';
  const needsStructuredOutput =
    input.artifactMode === 'note' ||
    input.artifactMode === 'flashcards' ||
    input.artifactMode === 'mcq';

  const liveModels = input.availableModels.filter((m) => m.available);
  const rawPreferredModel = (input.preferredModel || '').trim();
  const isManualModel = Boolean(rawPreferredModel && rawPreferredModel !== 'auto');

  let chosenModel: AssistantModelDescriptor | null = null;
  let modelSelectionSource: ModelSelectionSource = 'auto';
  let fallbackNotice: string | undefined;

  if (isManualModel) {
    const manualFound = liveModels.find((m) => m.id === rawPreferredModel) ?? null;
    if (manualFound) {
      chosenModel = manualFound;
      modelSelectionSource = 'manual';
    } else {
      chosenModel = chooseAutoModel({
        availableModels: liveModels,
        complexity: routing.complexity,
        needsToolCalling,
        needsStructuredOutput,
        minContextTokens,
        efficiencyPreset: preset,
      });
      modelSelectionSource = 'manual_fallback';
      if (chosenModel) {
        fallbackNotice = `Selected model "${rawPreferredModel}" is not available on your key. Using ${chosenModel.label}.`;
      }
    }
  } else {
    chosenModel = chooseAutoModel({
      availableModels: liveModels,
      complexity: routing.complexity,
      needsToolCalling,
      needsStructuredOutput,
      minContextTokens,
      efficiencyPreset: preset,
    });
    modelSelectionSource = 'auto';
  }

  let thinkingLevel: GeminiThinkingLevel | null = null;
  let thinkingSource: ThinkingSelectionSource = 'omitted_unsupported';

  const rawThinking = input.preferredThinking ?? 'auto';
  if (rawThinking !== 'auto') {
    const resolved = resolveThinkingLevelForModel(chosenModel, rawThinking);
    if (resolved.level) {
      thinkingLevel = resolved.level;
      thinkingSource = 'manual';
      if (resolved.wasClamped && !fallbackNotice) {
        fallbackNotice = `${chosenModel?.label || 'Active model'} does not support ${formatThinkingLevelLabel(rawThinking)} thinking; using ${formatThinkingLevelLabel(resolved.level)}.`;
      }
    } else {
      thinkingLevel = null;
      thinkingSource = 'omitted_unsupported';
    }
  } else {
    const autoThinking = chooseAutoThinkingLevel({
      model: chosenModel,
      complexity: routing.complexity,
      taskType: routing.taskType,
      efficiencyPreset: preset,
    });
    thinkingLevel = autoThinking.level;
    thinkingSource = autoThinking.source;
  }

  const limits = buildLimitsForPlan(routing.complexity, preset);
  const escalatable =
    routing.executionMode === 'agent' &&
    rawThinking === 'auto' &&
    thinkingLevel !== null &&
    getSupportedThinkingLevelsForModel(chosenModel).some(
      (lvl) => THINKING_LEVEL_ORDER.indexOf(lvl) > THINKING_LEVEL_ORDER.indexOf(thinkingLevel!)
    );

  const selectedModelId = chosenModel?.id || '';
  const selectedModelLabel = chosenModel?.label || selectedModelId || 'Gemini';

  return {
    executionMode: routing.executionMode,
    taskType: routing.taskType,
    complexity: routing.complexity,
    includeWrites: routing.includeWrites,
    selectedToolNames: routing.selectedToolNames,
    selectedModelId,
    selectedModelLabel,
    modelSelectionSource,
    thinkingLevel,
    thinkingSource,
    escalatable,
    requiredCapabilities: {
      toolCalling: needsToolCalling,
      structuredOutput: needsStructuredOutput,
      minContextTokens,
    },
    limits,
    efficiencyPreset: preset,
    decisionReason: buildDecisionReason({
      executionMode: routing.executionMode,
      taskType: routing.taskType,
      complexity: routing.complexity,
      modelSelectionSource,
      thinkingLevel,
      thinkingSource,
      efficiencyPreset: preset,
    }),
    ...(fallbackNotice ? { fallbackNotice } : {}),
  };
}

/**
 * Mid-turn adaptive thinking escalation (zero extra API calls):
 * When an agent turn hits tool recovery errors, multi-resource ambiguity, or
 * prepares a multi-step organization plan at a conservative thinking level,
 * safely bump `thinkingLevel` up by one verified step supported by the active model.
 */
export function evaluateAdaptiveThinkingEscalation(params: {
  model: AssistantModelDescriptor | string | null | undefined;
  currentLevel: GeminiThinkingLevel | null;
  thinkingSource: ThinkingSelectionSource;
  stepCount: number;
  toolErrorCount: number;
  hasMultiStepPlan: boolean;
  readCount: number;
}): {
  shouldEscalate: boolean;
  nextLevel: GeminiThinkingLevel | null;
  reason?: string;
} {
  if (params.thinkingSource !== 'auto' || !params.currentLevel) {
    return { shouldEscalate: false, nextLevel: params.currentLevel };
  }

  const supported = getSupportedThinkingLevelsForModel(params.model);
  if (supported.length === 0) {
    return { shouldEscalate: false, nextLevel: null };
  }

  const needsStepUp =
    params.toolErrorCount >= 1 ||
    params.hasMultiStepPlan ||
    params.readCount >= 3 ||
    params.stepCount >= 3;

  if (!needsStepUp) {
    return { shouldEscalate: false, nextLevel: params.currentLevel };
  }

  // Cap auto mid-turn escalation at 'high' so it stays quota-friendly.
  const currentIdx = THINKING_LEVEL_ORDER.indexOf(params.currentLevel);
  const maxAutoIdx = THINKING_LEVEL_ORDER.indexOf('high');
  if (currentIdx >= maxAutoIdx) {
    return { shouldEscalate: false, nextLevel: params.currentLevel };
  }

  const higherCandidate = supported.find((lvl) => {
    const idx = THINKING_LEVEL_ORDER.indexOf(lvl);
    return idx > currentIdx && idx <= maxAutoIdx;
  });

  if (!higherCandidate) {
    return { shouldEscalate: false, nextLevel: params.currentLevel };
  }

  return {
    shouldEscalate: true,
    nextLevel: higherCandidate,
    reason: params.toolErrorCount >= 1
      ? 'Escalated thinking to recover from tool ambiguity'
      : 'Escalated thinking for multi-resource reasoning',
  };
}
