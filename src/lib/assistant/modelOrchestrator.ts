/**
 * Deterministic Central Model, Execution Mode & Thinking Orchestrator for StudyWeb AI.
 *
 * Strict architecture rules:
 * - Zero extra classification API calls! Every decision runs in microseconds
 *   using deterministic task, complexity, tool-need, context-size, and preset rules.
 * - Routes ordinary chat, conceptual Q&A, and standalone artifacts directly to
 *   streaming `/api/assistant/chat/stream` without triggering the tool/agent loop.
 * - Routes workspace inspection, cross-resource search, edits, folder operations,
 *   domain management (subjects/specs, flashcards, MCQs, planner, calendar), and
 *   multi-step workflows through `/api/assistant/agent/step` with minimal
 *   progressive task-specific tool subsets.
 * - Strict capability safety: NEVER selects an incompatible or unverified model
 *   when tool calling or structured output is required, and NEVER silently falls
 *   back to an incompatible manual model.
 */

import type { AssistantArtifactMode } from '../assistantArtifactSchema.ts';
import type { AgentExecutionLimits } from '../agent/types.ts';
import {
  type AssistantModelDescriptor,
  type EfficiencyPreset,
  type GeminiThinkingLevel,
  type ProjectBillingTier,
  THINKING_LEVEL_ORDER,
  formatThinkingLevelLabel,
  getSupportedThinkingLevelsForModel,
  getVerifiedModelSpec,
  resolveThinkingLevelForModel,
} from './modelCapabilities.ts';
import {
  evaluateModelEligibility,
  type KeyHealthState,
} from './modelHealthStore.ts';

export type OrchestrationExecutionMode = 'direct_chat' | 'agent';

export type OrchestrationTaskType =
  | 'casual_qa'
  | 'explanation'
  | 'structured_artifact'
  | 'stem_reasoning'
  | 'workspace_read'
  | 'workspace_write_note'
  | 'workspace_write_org'
  | 'multi_step_org'
  | 'subject_spec'
  | 'flashcard_manage'
  | 'mcq_manage'
  | 'planner_calendar'
  | 'workspace_analysis';

export type OrchestrationComplexity = 'trivial' | 'standard' | 'complex' | 'deep';

export type ModelSelectionSource = 'auto' | 'manual' | 'manual_fallback' | 'none_compatible';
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
  projectTier?: ProjectBillingTier;
  healthState?: KeyHealthState | null;
  knownSubjectNames?: readonly string[];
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
  /** True when the prompt explicitly requests an artifact AND requires workspace inspection/mutation first. */
  hybridArtifactWorkflow?: boolean;
  /** Human-readable reason when zero live models satisfy the required capabilities. */
  unavailableReason?: string;
  limits: Required<AgentExecutionLimits>;
  efficiencyPreset: EfficiencyPreset;
  decisionReason: string;
  fallbackNotice?: string;
}

// ============================================================================
// Progressive Minimal Domain Tool Subsets
// ============================================================================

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

export const SUBJECT_SPEC_READ_TOOLS: readonly string[] = [
  'get_workspace_overview',
  'list_subjects',
  'inspect_specification',
  'compare_spec_coverage',
  'search_resources',
];

export const SUBJECT_SPEC_WRITE_TOOLS: readonly string[] = [
  ...SUBJECT_SPEC_READ_TOOLS,
  'update_topic_progress',
  'add_spec_topic',
  'update_spec_topic',
  'rename_resource',
];

export const FLASHCARD_READ_TOOLS: readonly string[] = [
  'get_workspace_overview',
  'list_flashcards',
  'analyze_flashcards',
  'get_resource',
  'get_resource_relationships',
];

export const FLASHCARD_WRITE_TOOLS: readonly string[] = [
  ...FLASHCARD_READ_TOOLS,
  'create_flashcards',
  'update_flashcard',
  'move_flashcards',
  'merge_duplicate_flashcards',
  'delete_flashcards',
];

export const MCQ_READ_TOOLS: readonly string[] = [
  'get_workspace_overview',
  'list_mcq_decks',
  'inspect_mcq_deck',
  'search_mcq_questions',
  'get_resource_relationships',
];

export const MCQ_WRITE_TOOLS: readonly string[] = [
  ...MCQ_READ_TOOLS,
  'create_mcq_deck',
  'append_mcq_questions',
  'update_mcq_question',
  'reorder_mcq_questions',
  'merge_mcq_decks',
  'delete_mcq_questions',
  'delete_mcq_deck',
];

export const PLANNER_READ_TOOLS: readonly string[] = [
  'get_workspace_overview',
  'list_tasks',
  'list_calendar_blocks',
  'list_subjects',
];

export const PLANNER_CALENDAR_WRITE_TOOLS: readonly string[] = [
  ...PLANNER_READ_TOOLS,
  'create_task',
  'update_task',
  'delete_task',
  'create_calendar_block',
  'update_calendar_block',
  'delete_calendar_block',
  'propose_revision_schedule',
];

export const ANALYSIS_TOOLS: readonly string[] = [
  'get_workspace_overview',
  'list_subjects',
  'inspect_specification',
  'compare_spec_coverage',
  'analyze_flashcards',
  'list_mcq_decks',
  'list_tasks',
  'list_calendar_blocks',
  'analyze_weak_areas',
  'propose_revision_schedule',
];

export const INTERFACE_PREFS_READ_TOOLS: readonly string[] = [
  'get_workspace_overview',
  'get_interface_preferences',
];

export const INTERFACE_PREFS_WRITE_TOOLS: readonly string[] = [
  ...INTERFACE_PREFS_READ_TOOLS,
  'update_home_layout',
  'update_calendar_planner_preferences',
];

export const FULL_WORKSPACE_AGENT_TOOLS: readonly string[] = [
  ...new Set([...READ_WORKSPACE_TOOLS, ...NOTE_WRITE_TOOLS, ...ORGANIZATION_WRITE_TOOLS]),
];

// ============================================================================
// Deterministic Routing & Complexity Regexes (Zero extra LLM calls)
// ============================================================================

const WORKSPACE_MUTATION_RE =
  /\b(?:create|make|add|write|save|draft|build|append|insert|jot|record|edit|update|revise|rewrite|replace|rename|move|relocate|file|put|transfer|sort|organi[sz]e|reorgani[sz]e|restructure|group|clean\s+up|merge|dedupe|deduplicate|reorder|delete|remove|mark|complete|tick|check\s+off|schedule|plan|book|reschedule|resize|hide|show|switch|set|change)\b[\s\S]{0,140}\b(?:note|notes|topic|topics|spec|specification|checklist|folder|folders|sub-?folder|subject|subjects|flashcard|flashcards|card|cards|deck|decks|mcq|mcqs|quiz|quizzes|question|questions|task|tasks|todo|todos|to-?do|calendar|block|blocks|session|sessions|timetable|revision\s+plan|workspace|library|resources?|home|dashboard|widget|widgets|layout|default\s+view|compact\s+layout|sort\s+order|group\s+mode|completed\s+tasks|preferences?)\b|\b(?:into|to|under|in|inside)\s+(?:my\s+|the\s+)?(?:folder|subject|notes?|library|workspace|planner|calendar)\b/i;

const GENERIC_WRITE_VERB_RE =
  /\b(?:add|create|make|write|save|draft|append|insert|put|jot|record)\b/i;

const DESTINATION_PREP_SUBJECT_RE =
  /\b(?:to|in|into|under|inside|for)\s+(?:my\s+|the\s+)?([a-z][a-z0-9 &/-]{1,36})(?:\s+(?:subject|folder|notes?))?\b/i;

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findMentionedSubjectName(
  cleanPrompt: string,
  knownSubjectNames?: readonly string[]
): string | null {
  if (!cleanPrompt || !knownSubjectNames || knownSubjectNames.length === 0) return null;
  const sorted = [...knownSubjectNames]
    .map((s) => s.trim())
    .filter((s) => s.length >= 2)
    .sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegexLiteral(name)}(?=$|[^a-z0-9])`, 'i');
    if (re.test(cleanPrompt)) return name;
  }
  return null;
}

const WORKSPACE_ORG_TARGET_RE =
  /\b(?:folder|folders|sub-?folder|rename|move|relocate|organi[sz]e|reorgani[sz]e|restructure|group|sort)\b/i;

const WORKSPACE_NOTE_TARGET_RE = /\b(?:note|notes)\b/i;

const SUBJECT_SPEC_TARGET_RE =
  /\b(?:spec|specification|syllabus|checklist|coverage|confidence|mastery|topic\s+progress|mark\s+(?:.+?\s+)?(?:complete|done|weak|mastered|alright)|exam\s+date|exam\s+board|sub-?topic)\b/i;

const FLASHCARD_TARGET_RE =
  /\b(?:flashcards?|leitner|due\s+cards?|srs|spaced\s+repetition|duplicate\s+cards?|flashcard\s+deck)\b/i;

const MCQ_TARGET_RE =
  /\b(?:mcqs?|multiple[\s-]choice|quiz\s+deck|mcq\s+deck|quiz\s+questions?|mcq\s+questions?|distractors?|question\s+order|reorder\s+questions?)\b/i;

const PLANNER_TARGET_RE =
  /\b(?:tasks?|todos?|to-?dos?|planner|deadlines?|overdue\s+tasks?|sub-?steps?)\b/i;

const CALENDAR_TARGET_RE =
  /\b(?:calendar|schedule|timetable|study\s+blocks?|revision\s+blocks?|revision\s+plan|time\s*slots?|busy\s+blocks?|reschedule|plan\s+my\s+(?:week|day|revision|study))\b/i;

const INTERFACE_PREFS_TARGET_RE =
  /\b(?:home\s+dashboard|dashboard\s+layout|home\s+layout|widgets?|default\s+view|compact\s+(?:layout|density|mode)|default\s+(?:group|sort)|show\s+completed\s+tasks|hide\s+completed\s+tasks|view\s+preferences?|calendar\s+preferences?|planner\s+preferences?)\b/i;

const ANALYSIS_TARGET_RE =
  /\b(?:weak\s+(?:areas?|topics?|subjects?)|what\s+should\s+I\s+(?:study|revise|focus\s+on)|revision\s+priorit(?:y|ies)|gaps?\s+in\s+(?:my\s+)?(?:notes?|coverage|spec|revision)|how\s+am\s+I\s+doing|study\s+progress\s+summary)\b/i;

const WORKSPACE_READ_INSPECT_RE =
  /\b(?:in|across|from|inside|check|inspect|search|find|look\s*(?:up|through|in)|list|show|what|which|how\s+many|count|due|compare|analyze|analyse)\b[\s\S]{0,90}\b(?:(?:my|our)\s+(?:[a-z0-9_-]+\s+){0,3}?(?:notes?|topics?|subjects?|specs?|specifications?|folders?|sub-?folders?|flashcards?|flashcard\s+decks?|mcqs?|mcq\s+decks?|quizzes?|questions?|decks?|tasks?|todos?|to-?dos?|calendar|blocks?|schedule|timetable|workspace|library|resources?|study\s+(?:materials?|plan|streak)|dashboard|home\s+layout|widgets?|preferences?)|(?:notes?|topics?|flashcards?|mcqs?|decks?|folders?|tasks?|todos?|resources?)\s+(?:do\s+I\s+have|are\s+in\s+my|in\s+my|across\s+my|under\s+my)|all\s+(?:of\s+)?my\s+(?:notes?|subjects?|specs?|decks?|flashcards?|mcqs?|tasks?|todos?|calendar|resources?)|due\s+(?:cards?|flashcards?)|linked\s+(?:notes?|flashcards?|mcqs?)|workspace\s+overview)\b/i;

const WORKSPACE_READ_SHORT_RE =
  /\b(?:list|show|inspect|check|find|search|compare)\s+(?:all\s+)?(?:my\s+)?(?:subjects?|specs?|specifications?|flashcards?|mcq\s+decks?|quiz\s+decks?|tasks?|todos?|calendar\s+blocks?|weak\s+areas?|due\s+cards?|folders?|notes?|dashboard\s+layout|home\s+layout|widgets?|preferences?)\b/i;

const CAPABILITY_QUERY_RE =
  /\b(?:what\s+can\s+you\s+do|your\s+capabilities|available\s+tools|can\s+you\s+(?:delete|edit|move|rename|schedule|create))\b/i;

const STANDALONE_STUDY_ACTION_RE =
  /^\s*(?:explain|define|what\s+is|what\s+are|why\s+does|how\s+does|compare|contrast|summari[sz]e|outline|solve|calculate|derive|prove|debug|fix|review|help\s+me\s+understand|quiz\s+me|test\s+me|give\s+me\s+(?:an?\s+)?example)\b/i;

const DEEP_REASONING_RE =
  /\b(?:prove|proof|derive|derivation|first\s+principles|root[-\s]?cause|synthesize|synthesis|compare\s+and\s+contrast|evaluate\s+critically|multi[-\s]?step|step[-\s]?by[-\s]?step\s+(?:proof|derivation|calculation|solution)|critique\s+(?:in\s+depth|thoroughly)|differential\s+equation|organic\s+synthesis|optimize\s+(?:this|the)\s+(?:algorithm|query|code))\b/i;

// Focused on analytical tasks / quantitative reasoning / code — NOT bare curriculum nouns like "mitosis".
const COMPLEX_TASK_VERB_RE =
  /\b(?:calculate|compute|solve|balance|debug|refactor|implement|write\s+(?:a\s+)?(?:function|script|query|program)|trace|predict|justify|evaluate|compare|contrast|analyse|analyze|derive|prove|design|diagnose|explain\s+why\s+.+\s+causes)\b/i;

const CODE_OR_MATH_SYNTAX_RE =
  /```|[{};<>]=|=>|\b(?:SELECT|FROM|WHERE|JOIN)\b|[=+\-*/^]\s*\d|\b\d+\s*(?:mol|dm|kJ|Hz|eV|Ω|Pa|m\/s|kg|g\/mol)\b|∫|∑|√|Δ|→|⇌/i;

const TRIVIAL_GREETING_RE =
  /^\s*(?:hi|hello|hey|thanks|thank\s+you|ok|okay|cool|got\s+it|yes|no|bye)[!.?\s]*$/i;

const SIMPLE_DEFINITION_RE =
  /^\s*(?:explain|define|what\s+is|what\s+are|name|state|give\s+me\s+(?:a\s+)?definition\s+of|briefly\s+explain)\s+[a-z0-9\s\-,'()]{2,48}[?.!]*$/i;

function scoreDeterministicComplexity(params: {
  clean: string;
  wordCount: number;
  estTokens: number;
  hasAttachments: boolean;
  isWorkspaceOp: boolean;
}): OrchestrationComplexity {
  const { clean, wordCount, estTokens, hasAttachments, isWorkspaceOp } = params;

  if (TRIVIAL_GREETING_RE.test(clean)) {
    return 'trivial';
  }

  let score = 0;

  if (DEEP_REASONING_RE.test(clean)) score += 4;
  if (COMPLEX_TASK_VERB_RE.test(clean)) score += 2;
  if (CODE_OR_MATH_SYNTAX_RE.test(clean)) score += 2;

  if (estTokens > 8_000) score += 4;
  else if (estTokens > 3_500) score += 2;
  else if (estTokens > 1_200) score += 1;

  if (wordCount > 80) score += 2;
  else if (wordCount > 30) score += 1;

  if (hasAttachments && wordCount > 20) score += 1;
  if (isWorkspaceOp) score += 1;

  // Multi-clause / multi-step prompt indicators
  const clauseMarkers = (clean.match(/\b(?:and\s+then|after\s+that|also|plus|finally|first|second|third)\b/gi) || []).length;
  if (clauseMarkers >= 2) score += 2;
  else if (clauseMarkers === 1) score += 1;

  if (score >= 5) return 'deep';
  if (score >= 3) return 'complex';
  if (SIMPLE_DEFINITION_RE.test(clean) && !hasAttachments && estTokens < 800 && !isWorkspaceOp) {
    return 'standard';
  }
  if (wordCount <= 6 && score === 0 && !hasAttachments && !isWorkspaceOp) {
    return 'trivial';
  }
  return 'standard';
}

function selectDomainToolSubset(params: {
  clean: string;
  allowWrites: boolean;
  mentionsOrg: boolean;
  mentionsNote: boolean;
  mentionsSubjectSpec: boolean;
  mentionsFlashcards: boolean;
  mentionsMcq: boolean;
  mentionsPlanner: boolean;
  mentionsCalendar: boolean;
  mentionsAnalysis: boolean;
  mentionsInterfacePrefs?: boolean;
  wordCount: number;
}): {
  taskType: OrchestrationTaskType;
  selectedToolNames: string[];
  isMultiDomain: boolean;
} {
  const {
    clean,
    allowWrites,
    mentionsOrg,
    mentionsNote,
    mentionsSubjectSpec,
    mentionsFlashcards,
    mentionsMcq,
    mentionsPlanner,
    mentionsCalendar,
    mentionsAnalysis,
    mentionsInterfacePrefs = false,
    wordCount,
  } = params;

  const matchedDomains: string[] = [];
  if (mentionsOrg) matchedDomains.push('org');
  if (mentionsNote) matchedDomains.push('note');
  if (mentionsSubjectSpec) matchedDomains.push('spec');
  if (mentionsFlashcards) matchedDomains.push('flashcard');
  if (mentionsMcq) matchedDomains.push('mcq');
  if (mentionsPlanner || mentionsCalendar) matchedDomains.push('planner');
  if (mentionsAnalysis) matchedDomains.push('analysis');
  if (mentionsInterfacePrefs) matchedDomains.push('interface_prefs');

  const toolSet = new Set<string>(['get_workspace_overview']);

  if (!allowWrites) {
    if (mentionsAnalysis) {
      for (const t of ANALYSIS_TOOLS) toolSet.add(t);
      return {
        taskType: 'workspace_analysis',
        selectedToolNames: Array.from(toolSet),
        isMultiDomain: matchedDomains.length > 1,
      };
    }
    if (mentionsSubjectSpec) for (const t of SUBJECT_SPEC_READ_TOOLS) toolSet.add(t);
    if (mentionsFlashcards) for (const t of FLASHCARD_READ_TOOLS) toolSet.add(t);
    if (mentionsMcq) for (const t of MCQ_READ_TOOLS) toolSet.add(t);
    if (mentionsPlanner || mentionsCalendar) for (const t of PLANNER_READ_TOOLS) toolSet.add(t);
    if (mentionsInterfacePrefs) for (const t of INTERFACE_PREFS_READ_TOOLS) toolSet.add(t);
    if (
      matchedDomains.length === 0 ||
      mentionsNote ||
      mentionsOrg ||
      /\b(?:workspace|library|resources?|search|find|folders?|linked)\b/i.test(clean)
    ) {
      for (const t of READ_WORKSPACE_TOOLS) toolSet.add(t);
    }

    const taskType: OrchestrationTaskType =
      mentionsMcq && matchedDomains.length === 1
        ? 'mcq_manage'
        : mentionsFlashcards && matchedDomains.length === 1
          ? 'flashcard_manage'
          : mentionsSubjectSpec && matchedDomains.length === 1
            ? 'subject_spec'
            : (mentionsPlanner || mentionsCalendar) && matchedDomains.length === 1
              ? 'planner_calendar'
              : 'workspace_read';

    // Cap progressive declaration list cleanly (server max 48).
    return {
      taskType,
      selectedToolNames: Array.from(toolSet).slice(0, MAX_ORCHESTRATED_AGENT_TOOLS),
      isMultiDomain: matchedDomains.length > 1,
    };
  }

  // Write-enabled routing — combine ONLY the requested domain tool subsets.
  if (mentionsAnalysis) {
    for (const t of ANALYSIS_TOOLS) toolSet.add(t);
  }
  if (mentionsSubjectSpec) {
    for (const t of SUBJECT_SPEC_WRITE_TOOLS) toolSet.add(t);
  }
  if (mentionsFlashcards) {
    for (const t of FLASHCARD_WRITE_TOOLS) toolSet.add(t);
  }
  if (mentionsMcq) {
    for (const t of MCQ_WRITE_TOOLS) toolSet.add(t);
  }
  if (mentionsPlanner || mentionsCalendar) {
    for (const t of PLANNER_CALENDAR_WRITE_TOOLS) toolSet.add(t);
  }
  if (mentionsInterfacePrefs) {
    for (const t of INTERFACE_PREFS_WRITE_TOOLS) toolSet.add(t);
  }
  if (mentionsOrg) {
    for (const t of ORGANIZATION_WRITE_TOOLS) toolSet.add(t);
  }
  if (mentionsNote) {
    for (const t of NOTE_WRITE_TOOLS) toolSet.add(t);
  }

  if (toolSet.size <= 1) {
    for (const t of NOTE_WRITE_TOOLS) toolSet.add(t);
  }

  const isMultiStepOrg =
    mentionsOrg &&
    (/\b(?:reorgani[sz]e|organi[sz]e|restructure|all\s+my|multiple|several|folders?\s+and|then\s+(?:move|rename)|into\s+new\s+folders?)\b/i.test(
      clean
    ) ||
      wordCount > 18);

  let taskType: OrchestrationTaskType = 'workspace_write_note';
  if (isMultiStepOrg || matchedDomains.length >= 3) {
    taskType = 'multi_step_org';
  } else if (mentionsOrg) {
    taskType = 'workspace_write_org';
  } else if (mentionsMcq) {
    taskType = 'mcq_manage';
  } else if (mentionsFlashcards) {
    taskType = 'flashcard_manage';
  } else if (mentionsPlanner || mentionsCalendar) {
    taskType = 'planner_calendar';
  } else if (mentionsSubjectSpec) {
    taskType = 'subject_spec';
  } else if (mentionsAnalysis) {
    taskType = 'workspace_analysis';
  }

  return {
    taskType,
    selectedToolNames: Array.from(toolSet).slice(0, MAX_ORCHESTRATED_AGENT_TOOLS),
    isMultiDomain: matchedDomains.length > 1,
  };
}

export const MAX_ORCHESTRATED_AGENT_TOOLS = 48;

export function classifyTaskAndRouting(params: {
  prompt: string;
  artifactMode: AssistantArtifactMode;
  hasAttachments?: boolean;
  estimatedContextTokens?: number;
  historyTurnCount?: number;
  knownSubjectNames?: readonly string[];
}): {
  executionMode: OrchestrationExecutionMode;
  taskType: OrchestrationTaskType;
  complexity: OrchestrationComplexity;
  includeWrites: boolean;
  selectedToolNames: string[];
  hybridArtifactWorkflow: boolean;
} {
  const clean = params.prompt.trim();
  const wordCount = clean ? clean.split(/\s+/).length : 0;
  const estTokens = params.estimatedContextTokens ?? 0;
  const hasAttachments = Boolean(params.hasAttachments);

  const mentionedSubject = findMentionedSubjectName(clean, params.knownSubjectNames);
  const hasExplicitDestination = Boolean(mentionedSubject) || DESTINATION_PREP_SUBJECT_RE.test(clean);
  const mentionsOrg = WORKSPACE_ORG_TARGET_RE.test(clean);
  const mentionsSubjectSpec = SUBJECT_SPEC_TARGET_RE.test(clean);
  const mentionsFlashcards = FLASHCARD_TARGET_RE.test(clean);
  const mentionsMcq = MCQ_TARGET_RE.test(clean);
  const mentionsPlanner = PLANNER_TARGET_RE.test(clean);
  const mentionsCalendar = CALENDAR_TARGET_RE.test(clean);
  const mentionsAnalysis = ANALYSIS_TARGET_RE.test(clean);
  const mentionsInterfacePrefs = INTERFACE_PREFS_TARGET_RE.test(clean);
  const inferredDestinationNoteWrite =
    GENERIC_WRITE_VERB_RE.test(clean) &&
    Boolean(mentionedSubject) &&
    !mentionsFlashcards &&
    !mentionsMcq &&
    !mentionsPlanner &&
    !mentionsCalendar &&
    !mentionsSubjectSpec &&
    !mentionsOrg;

  const wantsMutation = WORKSPACE_MUTATION_RE.test(clean) || inferredDestinationNoteWrite;
  const mentionsNote = WORKSPACE_NOTE_TARGET_RE.test(clean) || inferredDestinationNoteWrite;
  const wantsReadInspect =
    WORKSPACE_READ_INSPECT_RE.test(clean) ||
    WORKSPACE_READ_SHORT_RE.test(clean) ||
    CAPABILITY_QUERY_RE.test(clean) ||
    mentionsAnalysis ||
    mentionsInterfacePrefs;

  const explicitWorkspaceVerb =
    wantsMutation ||
    wantsReadInspect ||
    /\b(?:rename|move|organize|reorganise|create\s+(?:a\s+)?folder|append\s+to|update\s+(?:my\s+)?note|schedule\s+(?:my|a)|mark\s+.+\s+(?:done|complete))\b/i.test(
      clean
    );

  const isExplicitArtifactMode =
    params.artifactMode === 'note' ||
    params.artifactMode === 'flashcards' ||
    params.artifactMode === 'mcq';

  // Hybrid artifact + workspace workflow:
  // If user chose an explicit artifact mode (`note` / `flashcards` / `mcq`) AND also asked
  // to inspect/search/organize/mutate the workspace (or save to a named subject/folder),
  // route through the agent instead of forcing standalone direct_chat.
  if (isExplicitArtifactMode) {
    const needsWorkspaceOps =
      explicitWorkspaceVerb &&
      (wantsReadInspect ||
        mentionsOrg ||
        (wantsMutation &&
          (Boolean(mentionedSubject) ||
            /\b(?:folder|move|rename|organi[sz]e|reorgani[sz]e|all\s+my|across\s+my|inspect|search|find|compare|spec|task|calendar|schedule|save|append|insert|store|into\s+(?:my|the)|to\s+(?:my|the)|under\s+(?:my|the))\b/i.test(
              clean
            ) ||
            (hasExplicitDestination && /\b(?:to|in|into|under)\s+[a-z]/i.test(clean)))));

    if (!needsWorkspaceOps) {
      const complexity = scoreDeterministicComplexity({
        clean,
        wordCount,
        estTokens,
        hasAttachments,
        isWorkspaceOp: false,
      });
      return {
        executionMode: 'direct_chat',
        taskType: 'structured_artifact',
        complexity: complexity === 'trivial' ? 'standard' : complexity,
        includeWrites: false,
        selectedToolNames: [],
        hybridArtifactWorkflow: false,
      };
    }

    const subset = selectDomainToolSubset({
      clean,
      allowWrites: wantsMutation || mentionsOrg,
      mentionsOrg,
      mentionsNote: mentionsNote || params.artifactMode === 'note',
      mentionsSubjectSpec,
      mentionsFlashcards: mentionsFlashcards || params.artifactMode === 'flashcards',
      mentionsMcq: mentionsMcq || params.artifactMode === 'mcq',
      mentionsPlanner,
      mentionsCalendar,
      mentionsAnalysis,
      mentionsInterfacePrefs,
      wordCount,
    });
    const baseComplexity = scoreDeterministicComplexity({
      clean,
      wordCount,
      estTokens,
      hasAttachments,
      isWorkspaceOp: true,
    });
    return {
      executionMode: 'agent',
      taskType: subset.taskType,
      complexity: baseComplexity === 'trivial' ? 'standard' : subset.isMultiDomain && baseComplexity === 'standard' ? 'complex' : baseComplexity,
      includeWrites: wantsMutation || mentionsOrg,
      selectedToolNames: subset.selectedToolNames,
      hybridArtifactWorkflow: true,
    };
  }

  // Ordinary workspace inspection or mutation (in BOTH 'auto' and 'none' chat modes)
  if (
    explicitWorkspaceVerb &&
    !(
      STANDALONE_STUDY_ACTION_RE.test(clean) &&
      !wantsMutation &&
      hasAttachments &&
      !wantsReadInspect
    )
  ) {
    const allowWrites = wantsMutation;
    const subset = selectDomainToolSubset({
      clean,
      allowWrites,
      mentionsOrg,
      mentionsNote,
      mentionsSubjectSpec,
      mentionsFlashcards,
      mentionsMcq,
      mentionsPlanner,
      mentionsCalendar,
      mentionsAnalysis,
      mentionsInterfacePrefs,
      wordCount,
    });

    const baseComplexity = scoreDeterministicComplexity({
      clean,
      wordCount,
      estTokens,
      hasAttachments,
      isWorkspaceOp: true,
    });
    const complexity: OrchestrationComplexity =
      subset.taskType === 'multi_step_org' && (baseComplexity === 'trivial' || baseComplexity === 'standard')
        ? 'complex'
        : baseComplexity === 'trivial'
          ? 'standard'
          : baseComplexity;

    return {
      executionMode: 'agent',
      taskType: subset.taskType,
      complexity,
      includeWrites: allowWrites,
      selectedToolNames: subset.selectedToolNames,
      hybridArtifactWorkflow: false,
    };
  }

  // Ordinary chat / explanation / Q&A -> Direct streaming (zero agent gateway overhead!)
  const complexity = scoreDeterministicComplexity({
    clean,
    wordCount,
    estTokens,
    hasAttachments,
    isWorkspaceOp: false,
  });

  if (complexity === 'trivial') {
    return {
      executionMode: 'direct_chat',
      taskType: 'casual_qa',
      complexity: 'trivial',
      includeWrites: false,
      selectedToolNames: [],
      hybridArtifactWorkflow: false,
    };
  }

  if (complexity === 'complex' || complexity === 'deep') {
    return {
      executionMode: 'direct_chat',
      taskType: 'stem_reasoning',
      complexity,
      includeWrites: false,
      selectedToolNames: [],
      hybridArtifactWorkflow: false,
    };
  }

  return {
    executionMode: 'direct_chat',
    taskType: 'explanation',
    complexity: 'standard',
    includeWrites: false,
    selectedToolNames: [],
    hybridArtifactWorkflow: false,
  };
}

export function isModelCompatibleWithRequirements(
  model: AssistantModelDescriptor,
  reqs: {
    needsToolCalling: boolean;
    needsStructuredOutput: boolean;
    minContextTokens: number;
    projectTier?: ProjectBillingTier;
    healthState?: KeyHealthState | null;
  }
): { compatible: boolean; reason?: string } {
  const eligibility = evaluateModelEligibility({
    model,
    projectTier: reqs.projectTier ?? 'free',
    healthState: reqs.healthState ?? null,
    requireToolCalling: reqs.needsToolCalling,
    requireStructuredOutput: reqs.needsStructuredOutput,
    estimatedInputTokens: reqs.minContextTokens,
  });
  if (!eligibility.eligible) {
    return { compatible: false, reason: eligibility.reason };
  }
  if (reqs.needsToolCalling && model.supportsToolCalling !== true) {
    return {
      compatible: false,
      reason:
        model.supportsToolCalling === false
          ? `${model.label} does not support tool calling required for workspace actions.`
          : `${model.label} has unverified tool-calling support and cannot be used safely for workspace actions.`,
    };
  }
  if (reqs.needsStructuredOutput && model.supportsStructuredOutput !== true) {
    return {
      compatible: false,
      reason:
        model.supportsStructuredOutput === false
          ? `${model.label} does not support structured output required for this artifact.`
          : `${model.label} has unverified structured-output support and cannot be used safely for this artifact.`,
    };
  }
  if (
    reqs.minContextTokens > 0 &&
    typeof model.contextWindowTokens === 'number' &&
    model.contextWindowTokens > 0 &&
    reqs.minContextTokens > model.contextWindowTokens
  ) {
    return {
      compatible: false,
      reason: `${model.label} context window (${model.contextWindowTokens.toLocaleString()} tokens) is smaller than this request (~${reqs.minContextTokens.toLocaleString()} tokens).`,
    };
  }
  return { compatible: true };
}

function modelEfficiencyScore(
  model: AssistantModelDescriptor,
  complexity: OrchestrationComplexity,
  preset: EfficiencyPreset
): number {
  const verifiedSpec = getVerifiedModelSpec(model.id);
  const rank = verifiedSpec?.efficiencyRank ?? (model.capabilitiesVerified ? 4 : 50);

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
    desiredTierWeight = complexity === 'trivial' ? 2 : complexity === 'standard' ? 3 : 4;
  }

  const verificationPenalty = model.capabilitiesVerified ? 0 : 100;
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
  projectTier?: ProjectBillingTier;
  healthState?: KeyHealthState | null;
}): AssistantModelDescriptor | null {
  const live = params.availableModels.filter((m) => m.available);
  if (live.length === 0) return null;

  // Strictly enforce billing tier, active quota health, and verified capabilities!
  const eligible = live.filter(
    (m) =>
      isModelCompatibleWithRequirements(m, {
        needsToolCalling: params.needsToolCalling,
        needsStructuredOutput: params.needsStructuredOutput,
        minContextTokens: params.minContextTokens,
        projectTier: params.projectTier,
        healthState: params.healthState,
      }).compatible
  );

  if (eligible.length === 0) return null;

  const sorted = [...eligible].sort(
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
  // Decouple per-step API timeout (48s server / 50s client) from total turn budget
  // (~90s simple tasks, 120-150s complex multi-step workflows, user-cancellable).
  const maxExecutionTimeMs =
    complexity === 'deep'
      ? 150_000
      : complexity === 'complex'
        ? 120_000
        : 90_000;

  if (preset === 'usage_optimised') {
    return {
      maxSteps: complexity === 'complex' || complexity === 'deep' ? 7 : 6,
      maxToolCalls: complexity === 'complex' || complexity === 'deep' ? 14 : 10,
      maxAffectedResources: 10,
      maxExecutionTimeMs,
      maxTotalTokens: complexity === 'complex' || complexity === 'deep' ? 42_000 : 28_000,
    };
  }
  if (preset === 'balanced') {
    return {
      maxSteps: complexity === 'complex' || complexity === 'deep' ? 8 : 6,
      maxToolCalls: 14,
      maxAffectedResources: 10,
      maxExecutionTimeMs,
      maxTotalTokens: complexity === 'complex' || complexity === 'deep' ? 64_000 : 45_000,
    };
  }
  return {
    maxSteps: 8,
    maxToolCalls: 16,
    maxAffectedResources: 10,
    maxExecutionTimeMs,
    maxTotalTokens: 85_000,
  };
}

function buildDecisionReason(params: {
  executionMode: OrchestrationExecutionMode;
  taskType: OrchestrationTaskType;
  complexity: OrchestrationComplexity;
  modelSelectionSource: ModelSelectionSource;
  hybridArtifactWorkflow: boolean;
}): string {
  if (params.modelSelectionSource === 'none_compatible') {
    return 'No compatible live model available';
  }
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

  if (params.hybridArtifactWorkflow) {
    return `${modeNote} · Workspace inspection + artifact workflow`;
  }
  if (params.taskType === 'workspace_read') {
    return `${modeNote} · Read-only workspace inspection`;
  }
  if (params.taskType === 'workspace_analysis') {
    return `${modeNote} · Cross-workspace study analysis`;
  }
  if (params.taskType === 'subject_spec') {
    return `${modeNote} · Subject & specification workflow`;
  }
  if (params.taskType === 'flashcard_manage') {
    return `${modeNote} · Flashcard management`;
  }
  if (params.taskType === 'mcq_manage') {
    return `${modeNote} · MCQ deck management`;
  }
  if (params.taskType === 'planner_calendar') {
    return `${modeNote} · Planner & calendar workflow`;
  }
  if (params.taskType === 'multi_step_org') {
    return `${modeNote} · Multi-step workspace organization`;
  }
  if (params.taskType === 'workspace_write_org') {
    return `${modeNote} · Folder and resource update`;
  }
  return `${modeNote} · Note creation or update`;
}

function describeMissingCapabilities(reqs: {
  needsToolCalling: boolean;
  needsStructuredOutput: boolean;
  minContextTokens: number;
  projectTier?: ProjectBillingTier;
}): string {
  const missing: string[] = [];
  if (reqs.needsToolCalling) missing.push('verified tool calling');
  if (reqs.needsStructuredOutput) missing.push('verified structured output');
  if (reqs.minContextTokens > 0) {
    missing.push(`a context window of at least ${reqs.minContextTokens.toLocaleString()} tokens`);
  }
  const tierHint =
    (reqs.projectTier ?? 'free') === 'free'
      ? ' Free-tier filtering or active quota cooldowns may also exclude some models.'
      : ' Active quota cooldowns may currently exclude some models.';
  if (missing.length === 0) {
    return `No eligible Gemini model is currently available for your project tier and quota health.${tierHint}`;
  }
  return `No eligible live Gemini model on your API key supports ${missing.join(' and ')}.${tierHint} Refresh models in AI Settings or wait for quota cooldowns to reset.`;
}

export function buildOrchestrationPlan(input: OrchestrationPlanInput): OrchestrationPlan {
  const preset: EfficiencyPreset = input.efficiencyPreset ?? 'usage_optimised';
  const projectTier: ProjectBillingTier = input.projectTier ?? 'free';
  const healthState: KeyHealthState | null = input.healthState ?? null;
  const routing = classifyTaskAndRouting({
    prompt: input.prompt,
    artifactMode: input.artifactMode,
    hasAttachments: input.hasAttachments,
    estimatedContextTokens: input.estimatedContextTokens,
    historyTurnCount: input.historyTurnCount,
    knownSubjectNames: input.knownSubjectNames,
  });

  const minContextTokens = Math.max(0, Math.round(input.estimatedContextTokens ?? 0));
  const needsToolCalling = routing.executionMode === 'agent';
  const needsStructuredOutput =
    routing.executionMode === 'direct_chat' &&
    (input.artifactMode === 'note' ||
      input.artifactMode === 'flashcards' ||
      input.artifactMode === 'mcq');

  const reqs = { needsToolCalling, needsStructuredOutput, minContextTokens, projectTier, healthState };
  const liveModels = input.availableModels.filter((m) => m.available);
  const rawPreferredModel = (input.preferredModel || '').trim();
  const isManualModel = Boolean(rawPreferredModel && rawPreferredModel !== 'auto');

  let chosenModel: AssistantModelDescriptor | null = null;
  let modelSelectionSource: ModelSelectionSource = 'auto';
  let fallbackNotice: string | undefined;
  let unavailableReason: string | undefined;

  if (isManualModel) {
    const manualFound = liveModels.find((m) => m.id === rawPreferredModel) ?? null;
    if (manualFound) {
      const compat = isModelCompatibleWithRequirements(manualFound, reqs);
      if (compat.compatible) {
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
          projectTier,
          healthState,
        });
        if (chosenModel) {
          modelSelectionSource = 'manual_fallback';
          fallbackNotice = `${manualFound.label} cannot be used for this request (${compat.reason || 'not eligible'}). Using ${chosenModel.label} (Auto) instead.`;
        } else {
          modelSelectionSource = 'none_compatible';
          unavailableReason = `${manualFound.label} cannot be used for this request (${compat.reason || 'not eligible'}). ${describeMissingCapabilities(reqs)}`;
          fallbackNotice = unavailableReason;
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
        projectTier,
        healthState,
      });
      if (chosenModel) {
        modelSelectionSource = 'manual_fallback';
        fallbackNotice = `Selected model "${rawPreferredModel}" is not available on your key. Using ${chosenModel.label}.`;
      } else {
        modelSelectionSource = 'none_compatible';
        unavailableReason = `Selected model "${rawPreferredModel}" is unavailable, and ${describeMissingCapabilities(reqs)}`;
        fallbackNotice = unavailableReason;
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
      projectTier,
      healthState,
    });
    if (chosenModel) {
      modelSelectionSource = 'auto';
    } else {
      modelSelectionSource = 'none_compatible';
      unavailableReason = describeMissingCapabilities(reqs);
      fallbackNotice = unavailableReason;
    }
  }

  let thinkingLevel: GeminiThinkingLevel | null = null;
  let thinkingSource: ThinkingSelectionSource = 'omitted_unsupported';

  const rawThinking = input.preferredThinking ?? 'auto';
  if (chosenModel) {
    if (rawThinking !== 'auto') {
      const resolved = resolveThinkingLevelForModel(chosenModel, rawThinking);
      if (resolved.level) {
        thinkingLevel = resolved.level;
        thinkingSource = 'manual';
        if (resolved.wasClamped && !fallbackNotice) {
          fallbackNotice = `${chosenModel.label} does not support ${formatThinkingLevelLabel(rawThinking)} thinking; using ${formatThinkingLevelLabel(resolved.level)}.`;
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
  }

  const limits = buildLimitsForPlan(routing.complexity, preset);
  const escalatable =
    Boolean(chosenModel) &&
    routing.executionMode === 'agent' &&
    rawThinking === 'auto' &&
    thinkingLevel !== null &&
    getSupportedThinkingLevelsForModel(chosenModel).some(
      (lvl) => THINKING_LEVEL_ORDER.indexOf(lvl) > THINKING_LEVEL_ORDER.indexOf(thinkingLevel!)
    );

  const selectedModelId = chosenModel?.id || '';
  const selectedModelLabel = chosenModel?.label || (selectedModelId || 'Unavailable');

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
    ...(routing.hybridArtifactWorkflow ? { hybridArtifactWorkflow: true } : {}),
    ...(unavailableReason ? { unavailableReason } : {}),
    limits,
    efficiencyPreset: preset,
    decisionReason: buildDecisionReason({
      executionMode: routing.executionMode,
      taskType: routing.taskType,
      complexity: routing.complexity,
      modelSelectionSource,
      hybridArtifactWorkflow: routing.hybridArtifactWorkflow,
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
    reason:
      params.toolErrorCount >= 1
        ? 'Escalated thinking to recover from tool ambiguity'
        : 'Escalated thinking for multi-resource reasoning',
  };
}

// ============================================================================
// Phase-Based Multi-Model Orchestration (Stage 2.1)
// ============================================================================

export type ModelExecutionStrategy = 'single_model' | 'adaptive' | 'quality_first';

export type OrchestrationPhaseType =
  | 'retrieval'
  | 'analysis'
  | 'generation'
  | 'qa_verification'
  | 'execution';

/** Extensible source provenance reference (ready for future Knowledge Library / Files). */
export interface OrchestrationSourceRef {
  kind: 'note' | 'flashcard_deck' | 'mcq_deck' | 'spec_topic' | 'subject' | 'file';
  id: string;
  label: string;
  mimeType?: string;
  locator?: string;
}

/**
 * Model-independent checkpoint passed between phases when switching Gemini models.
 * Deliberately excludes any provider-specific opaque payloads (thought signatures,
 * continuation tokens, raw hidden chain-of-thought).
 */
export interface SafePhaseCheckpoint {
  originalRequest: string;
  fromPhaseId: string;
  fromPhaseType: OrchestrationPhaseType;
  structuredSummary: string;
  sourceRefs: OrchestrationSourceRef[];
  artifactsSummary?: string[];
  toolResultsSummary?: string[];
  pendingApprovalCount?: number;
  createdAt: number;
}

export interface OrchestrationPhase {
  id: string;
  type: OrchestrationPhaseType;
  objective: string;
  inputSummary: string;
  modelId: string;
  modelLabel: string;
  modelSelectionSource: ModelSelectionSource;
  requiredCapabilities: {
    toolCalling: boolean;
    structuredOutput: boolean;
    minContextTokens: number;
  };
  thinkingLevel: GeminiThinkingLevel | null;
  thinkingSource: ThinkingSelectionSource;
  tokenBudget: number;
  timeBudgetMs: number;
  expectedOutputFormat: 'markdown' | 'structured_json' | 'tool_calls' | 'verification_verdict';
  selectionReason: string;
  fallbackNotice?: string;
  conditional?: boolean;
  status: 'pending' | 'running' | 'completed' | 'skipped' | 'failed' | 'aborted';
}

export interface PhasedExecutionPlan {
  strategy: ModelExecutionStrategy;
  basePlan: OrchestrationPlan;
  phases: OrchestrationPhase[];
  multiModelEnabled: boolean;
  estimatedApiCalls: number;
  plannedModelSwitches: number;
  unavailableReason?: string;
  fallbackNotice?: string;
}

export function buildSafePhaseCheckpoint(params: {
  originalRequest: string;
  fromPhaseId: string;
  fromPhaseType: OrchestrationPhaseType;
  structuredSummary: string;
  sourceRefs?: OrchestrationSourceRef[];
  artifactsSummary?: string[];
  toolResultsSummary?: string[];
  pendingApprovalCount?: number;
}): SafePhaseCheckpoint {
  const sanitizeLine = (s: string, maxLen = 600): string =>
    String(s || '')
      .replace(/signature['"]?\s*[:=]\s*['"]?[A-Za-z0-9+/=_-]+['"]?/gi, '[redacted]')
      .trim()
      .slice(0, maxLen);

  return {
    originalRequest: sanitizeLine(params.originalRequest, 2000),
    fromPhaseId: params.fromPhaseId,
    fromPhaseType: params.fromPhaseType,
    structuredSummary: sanitizeLine(params.structuredSummary, 4000),
    sourceRefs: (params.sourceRefs || []).slice(0, 40).map((r) => ({
      kind: r.kind,
      id: String(r.id),
      label: sanitizeLine(r.label, 140),
      ...(r.mimeType ? { mimeType: sanitizeLine(r.mimeType, 80) } : {}),
      ...(r.locator ? { locator: sanitizeLine(r.locator, 120) } : {}),
    })),
    ...(params.artifactsSummary?.length
      ? { artifactsSummary: params.artifactsSummary.slice(0, 20).map((x) => sanitizeLine(x, 300)) }
      : {}),
    ...(params.toolResultsSummary?.length
      ? { toolResultsSummary: params.toolResultsSummary.slice(0, 20).map((x) => sanitizeLine(x, 300)) }
      : {}),
    ...(typeof params.pendingApprovalCount === 'number'
      ? { pendingApprovalCount: params.pendingApprovalCount }
      : {}),
    createdAt: Date.now(),
  };
}

function pickModelForPhase(params: {
  phaseType: OrchestrationPhaseType;
  basePlan: OrchestrationPlan;
  liveModels: AssistantModelDescriptor[];
  strategy: ModelExecutionStrategy;
  preferredModel?: string;
  needsToolCalling: boolean;
  needsStructuredOutput: boolean;
  minContextTokens: number;
  complexity: OrchestrationComplexity;
  projectTier?: ProjectBillingTier;
  healthState?: KeyHealthState | null;
}): {
  model: AssistantModelDescriptor | null;
  source: ModelSelectionSource;
  reason: string;
  fallbackNotice?: string;
} {
  const reqs = {
    needsToolCalling: params.needsToolCalling,
    needsStructuredOutput: params.needsStructuredOutput,
    minContextTokens: params.minContextTokens,
    projectTier: params.projectTier ?? 'free',
    healthState: params.healthState ?? null,
  };
  const rawPreferred = (params.preferredModel || '').trim();
  const isManual = Boolean(rawPreferred && rawPreferred !== 'auto');

  if (params.strategy === 'single_model' || isManual) {
    const pinned = params.liveModels.find((m) => m.id === params.basePlan.selectedModelId) ?? null;
    if (pinned && isModelCompatibleWithRequirements(pinned, reqs).compatible) {
      return {
        model: pinned,
        source: params.basePlan.modelSelectionSource,
        reason: isManual
          ? `Pinned manual model (${pinned.label})`
          : `Single-model strategy keeps ${pinned.label} across all phases`,
      };
    }
    const fallback = chooseAutoModel({
      availableModels: params.liveModels,
      complexity: params.complexity,
      needsToolCalling: params.needsToolCalling,
      needsStructuredOutput: params.needsStructuredOutput,
      minContextTokens: params.minContextTokens,
      efficiencyPreset: params.basePlan.efficiencyPreset,
      projectTier: params.projectTier,
      healthState: params.healthState,
    });
    if (fallback) {
      return {
        model: fallback,
        source: 'manual_fallback',
        reason: `Fallback to ${fallback.label} for phase capability requirements`,
        fallbackNotice: `${pinned?.label || params.basePlan.selectedModelId || 'Selected model'} does not satisfy tier, quota, or capability requirements for ${params.phaseType}; using ${fallback.label}.`,
      };
    }
    return {
      model: null,
      source: 'none_compatible',
      reason: describeMissingCapabilities(reqs),
      fallbackNotice: describeMissingCapabilities(reqs),
    };
  }

  let phasePreset: EfficiencyPreset = params.basePlan.efficiencyPreset;
  let phaseComplexity: OrchestrationComplexity = params.complexity;
  let reason = '';

  if (params.phaseType === 'retrieval') {
    phasePreset = 'usage_optimised';
    phaseComplexity = 'trivial';
    reason = 'Fast economical model chosen for retrieval & context gathering';
  } else if (params.phaseType === 'analysis') {
    phasePreset =
      params.strategy === 'quality_first' ? 'quality_first' : params.basePlan.efficiencyPreset;
    phaseComplexity = params.strategy === 'quality_first' ? 'deep' : 'standard';
    reason =
      params.strategy === 'quality_first'
        ? 'Strong reasoning model chosen for quality-first analysis'
        : 'Balanced model chosen for analysis & planning';
  } else if (params.phaseType === 'generation') {
    if (params.strategy === 'quality_first') {
      phasePreset = 'quality_first';
      phaseComplexity = 'deep';
      reason = 'Strongest capable model chosen for high-quality generation';
    } else if (params.complexity === 'complex' || params.complexity === 'deep') {
      phasePreset = 'quality_first';
      phaseComplexity = params.complexity;
      reason = 'Upgraded to stronger model for complex structured generation';
    } else {
      phasePreset = params.basePlan.efficiencyPreset;
      phaseComplexity = params.complexity;
      reason = 'Standard model sufficient for generation phase';
    }
  } else if (params.phaseType === 'qa_verification') {
    phasePreset = params.strategy === 'quality_first' ? 'quality_first' : 'balanced';
    phaseComplexity = params.strategy === 'quality_first' ? 'deep' : 'standard';
    reason =
      params.strategy === 'quality_first'
        ? 'Strong verifier model chosen to audit accuracy & completeness'
        : 'Balanced verifier model chosen for quality assurance';
  } else {
    phasePreset = 'balanced';
    phaseComplexity = params.complexity === 'trivial' ? 'trivial' : 'standard';
    reason = 'Reliable tool-calling model chosen for workspace execution';
  }

  const picked = chooseAutoModel({
    availableModels: params.liveModels,
    complexity: phaseComplexity,
    needsToolCalling: params.needsToolCalling,
    needsStructuredOutput: params.needsStructuredOutput,
    minContextTokens: params.minContextTokens,
    efficiencyPreset: phasePreset,
    projectTier: params.projectTier,
    healthState: params.healthState,
  });

  if (!picked) {
    return {
      model: null,
      source: 'none_compatible',
      reason: describeMissingCapabilities(reqs),
      fallbackNotice: describeMissingCapabilities(reqs),
    };
  }

  return { model: picked, source: 'auto', reason };
}

/**
 * Build a phase-based multi-model execution plan extending `buildOrchestrationPlan()`.
 * Simple requests stay a single phase / single call with zero unnecessary overhead.
 */
export function buildPhasedExecutionPlan(
  input: OrchestrationPlanInput & {
    executionStrategy?: ModelExecutionStrategy;
    hasFilesContext?: boolean;
  }
): PhasedExecutionPlan {
  const basePlan = buildOrchestrationPlan(input);
  const projectTier: ProjectBillingTier = input.projectTier ?? 'free';
  const healthState: KeyHealthState | null = input.healthState ?? null;
  const strategy: ModelExecutionStrategy = input.executionStrategy ?? 'adaptive';
  const liveModels = input.availableModels.filter((m) => m.available);
  const prompt = (input.prompt || '').trim();
  const isSimple = basePlan.complexity === 'trivial';
  const isComplex = basePlan.complexity === 'complex' || basePlan.complexity === 'deep';
  const isMultiArtifactOrHybrid = Boolean(
    basePlan.hybridArtifactWorkflow ||
      /\b(?:and also|plus|then (?:make|create|generate|save|verify|review)|full revision pack|notes? and (?:flashcards?|mcqs?|quiz))\b/i.test(
        prompt
      )
  );
  const wantsQa =
    isComplex ||
    isMultiArtifactOrHybrid ||
    (strategy === 'quality_first' && !isSimple) ||
    /\b(?:double[- ]?check|verify|audit|review accuracy|exam[- ]?ready|mark[- ]?scheme)\b/i.test(
      prompt
    );

  const makePhase = (spec: {
    id: string;
    type: OrchestrationPhaseType;
    objective: string;
    inputSummary: string;
    needsToolCalling: boolean;
    needsStructuredOutput: boolean;
    expectedOutputFormat: OrchestrationPhase['expectedOutputFormat'];
    tokenBudget: number;
    timeBudgetMs: number;
    conditional?: boolean;
  }): OrchestrationPhase => {
    const picked = pickModelForPhase({
      phaseType: spec.type,
      basePlan,
      liveModels,
      strategy,
      preferredModel: input.preferredModel,
      needsToolCalling: spec.needsToolCalling,
      needsStructuredOutput: spec.needsStructuredOutput,
      minContextTokens: basePlan.requiredCapabilities.minContextTokens,
      complexity: basePlan.complexity,
      projectTier,
      healthState,
    });
    const resolvedThinking = picked.model
      ? input.preferredThinking && input.preferredThinking !== 'auto'
        ? {
            level: resolveThinkingLevelForModel(picked.model, input.preferredThinking).level,
            source: 'manual' as ThinkingSelectionSource,
          }
        : chooseAutoThinkingLevel({
            model: picked.model,
            complexity:
              spec.type === 'retrieval'
                ? 'trivial'
                : spec.type === 'generation' && isComplex
                  ? basePlan.complexity
                  : isSimple
                    ? 'trivial'
                    : 'standard',
            taskType: basePlan.taskType,
            efficiencyPreset:
              spec.type === 'retrieval'
                ? 'usage_optimised'
                : strategy === 'quality_first'
                  ? 'quality_first'
                  : basePlan.efficiencyPreset,
          })
      : { level: null, source: 'omitted_unsupported' as ThinkingSelectionSource };

    return {
      id: spec.id,
      type: spec.type,
      objective: spec.objective,
      inputSummary: spec.inputSummary,
      modelId: picked.model?.id || basePlan.selectedModelId || '',
      modelLabel: picked.model?.label || basePlan.selectedModelLabel || 'Unavailable',
      modelSelectionSource: picked.source,
      requiredCapabilities: {
        toolCalling: spec.needsToolCalling,
        structuredOutput: spec.needsStructuredOutput,
        minContextTokens: basePlan.requiredCapabilities.minContextTokens,
      },
      thinkingLevel: resolvedThinking.level,
      thinkingSource: resolvedThinking.source,
      tokenBudget: spec.tokenBudget,
      timeBudgetMs: spec.timeBudgetMs,
      expectedOutputFormat: spec.expectedOutputFormat,
      selectionReason: picked.reason,
      ...(picked.fallbackNotice ? { fallbackNotice: picked.fallbackNotice } : {}),
      ...(spec.conditional ? { conditional: true } : {}),
      status: 'pending',
    };
  };

  // Keep simple single-step requests to 1 direct phase (zero unnecessary multi-model calls!)
  if (isSimple && !basePlan.hybridArtifactWorkflow && !isMultiArtifactOrHybrid) {
    const singlePhase = makePhase({
      id: 'phase_direct',
      type: basePlan.executionMode === 'agent' ? 'execution' : 'generation',
      objective:
        basePlan.executionMode === 'agent'
          ? 'Inspect or propose requested workspace action'
          : 'Respond directly to the user request',
      inputSummary: input.hasFilesContext
        ? 'User request + attached workspace & file context'
        : 'User request + selected workspace context',
      needsToolCalling: basePlan.requiredCapabilities.toolCalling,
      needsStructuredOutput: basePlan.requiredCapabilities.structuredOutput,
      expectedOutputFormat:
        basePlan.executionMode === 'agent'
          ? 'tool_calls'
          : basePlan.requiredCapabilities.structuredOutput
            ? 'structured_json'
            : 'markdown',
      tokenBudget: basePlan.limits.maxTotalTokens,
      timeBudgetMs: basePlan.limits.maxExecutionTimeMs,
    });
    return {
      strategy,
      basePlan,
      phases: [singlePhase],
      multiModelEnabled: false,
      estimatedApiCalls: 1,
      plannedModelSwitches: 0,
      ...(basePlan.unavailableReason ? { unavailableReason: basePlan.unavailableReason } : {}),
      ...(singlePhase.fallbackNotice || basePlan.fallbackNotice
        ? { fallbackNotice: singlePhase.fallbackNotice || basePlan.fallbackNotice }
        : {}),
    };
  }

  const phases: OrchestrationPhase[] = [];

  if (basePlan.executionMode === 'agent' || input.hasFilesContext || isComplex) {
    phases.push(
      makePhase({
        id: 'phase_retrieval',
        type: 'retrieval',
        objective: 'Gather relevant workspace resources and context',
        inputSummary: 'User request + workspace index metadata (extensible for Files)',
        needsToolCalling: basePlan.executionMode === 'agent',
        needsStructuredOutput: false,
        expectedOutputFormat: basePlan.executionMode === 'agent' ? 'tool_calls' : 'markdown',
        tokenBudget: Math.round(basePlan.limits.maxTotalTokens * 0.2),
        timeBudgetMs: Math.round(basePlan.limits.maxExecutionTimeMs * 0.25),
      })
    );
  }

  if (isComplex || isMultiArtifactOrHybrid) {
    phases.push(
      makePhase({
        id: 'phase_analysis',
        type: 'analysis',
        objective: 'Structure learning objectives, plan, and relationships',
        inputSummary: 'Structured checkpoint from retrieval phase',
        needsToolCalling: false,
        needsStructuredOutput: false,
        expectedOutputFormat: 'markdown',
        tokenBudget: Math.round(basePlan.limits.maxTotalTokens * 0.2),
        timeBudgetMs: Math.round(basePlan.limits.maxExecutionTimeMs * 0.2),
      })
    );
  }

  phases.push(
    makePhase({
      id: 'phase_generation',
      type: 'generation',
      objective: basePlan.requiredCapabilities.structuredOutput
        ? 'Generate validated native StudyWeb resources'
        : 'Synthesize detailed academic response',
      inputSummary: 'Safe model-independent checkpoint from prior phase',
      needsToolCalling: false,
      needsStructuredOutput: basePlan.requiredCapabilities.structuredOutput,
      expectedOutputFormat: basePlan.requiredCapabilities.structuredOutput
        ? 'structured_json'
        : 'markdown',
      tokenBudget: Math.round(basePlan.limits.maxTotalTokens * 0.35),
      timeBudgetMs: Math.round(basePlan.limits.maxExecutionTimeMs * 0.35),
    })
  );

  if (wantsQa && strategy !== 'single_model') {
    phases.push(
      makePhase({
        id: 'phase_qa',
        type: 'qa_verification',
        objective: 'Verify factual consistency, completeness, and formatting quality',
        inputSummary: 'Generated output checkpoint + source provenance refs',
        needsToolCalling: false,
        needsStructuredOutput: false,
        expectedOutputFormat: 'verification_verdict',
        tokenBudget: Math.round(basePlan.limits.maxTotalTokens * 0.15),
        timeBudgetMs: Math.round(basePlan.limits.maxExecutionTimeMs * 0.15),
        conditional: true,
      })
    );
  }

  if (basePlan.includeWrites) {
    phases.push(
      makePhase({
        id: 'phase_execution',
        type: 'execution',
        objective: 'Propose approval-gated workspace changes safely',
        inputSummary: 'Verified resource checkpoint + tool registry',
        needsToolCalling: true,
        needsStructuredOutput: false,
        expectedOutputFormat: 'tool_calls',
        tokenBudget: Math.round(basePlan.limits.maxTotalTokens * 0.25),
        timeBudgetMs: Math.round(basePlan.limits.maxExecutionTimeMs * 0.3),
      })
    );
  }

  let plannedSwitches = 0;
  for (let i = 1; i < phases.length; i += 1) {
    if (phases[i].modelId && phases[i - 1].modelId && phases[i].modelId !== phases[i - 1].modelId) {
      plannedSwitches += 1;
    }
  }

  const firstFallback =
    phases.find((p) => p.fallbackNotice)?.fallbackNotice || basePlan.fallbackNotice;
  const firstUnavailable =
    phases.find((p) => p.modelSelectionSource === 'none_compatible')?.selectionReason ||
    basePlan.unavailableReason;

  return {
    strategy,
    basePlan,
    phases,
    multiModelEnabled: strategy !== 'single_model' && phases.length > 1,
    estimatedApiCalls: phases.length,
    plannedModelSwitches: plannedSwitches,
    ...(firstUnavailable ? { unavailableReason: firstUnavailable } : {}),
    ...(firstFallback ? { fallbackNotice: firstFallback } : {}),
  };
}

