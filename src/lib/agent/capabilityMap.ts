/**
 * Declarative Capability Map for StudyWeb's AI Agent Architecture.
 *
 * Keeps registered tool capabilities separate from future domain contracts across
 * all StudyWeb subsystems while preserving key architectural invariants:
 * - Decrypted user workspace data stays strictly client-side.
 * - MCQs and generated flashcards share persistent learning mastery via explicit
 *   `learningItemId` / `sourceMcqCardId` relationships, while keeping folder organization
 *   across `noteFolders`, `deckGroups`, and `mcqFolders` strictly distinct.
 * - Scoped deletions are restricted to an explicit high-impact allowlist; note/bulk/purge
 *   deletions, credential access, and DOM manipulation remain permanently disallowed.
 */

import type { WorkspaceTab } from '../../types.ts';
import type { AgentToolRegistry } from './toolRegistry.ts';

export type StudyWebCapabilityDomainId =
  | 'workspace_resources'
  | 'learning_practice'
  | 'planner_tasks'
  | 'subjects_curriculum'
  | 'workspace_analysis'
  | 'navigation_ui';

export interface StudyWebPlannedCapabilityContract {
  id: string;
  description: string;
  status: 'implemented' | 'planned';
  permissionTier: 'read' | 'ordinary_write' | 'high_impact';
}

export interface StudyWebCapabilityDomainSpec {
  id: StudyWebCapabilityDomainId;
  label: string;
  summary: string;
  status: 'active' | 'partial' | 'planned';
  domainInvariants: string[];
  registeredTools: string[];
  plannedContracts: StudyWebPlannedCapabilityContract[];
}

export interface NavigationIntentContract {
  type: 'navigate';
  tab: WorkspaceTab;
  subjectId?: string;
  topicId?: string;
  deckId?: string;
  noteFolderId?: string;
}

export const STUDYWEB_DOMAIN_SPECS: readonly StudyWebCapabilityDomainSpec[] = [
  {
    id: 'workspace_resources',
    label: 'Workspace & Resources',
    summary:
      'Inspect workspace structure, search indexed resources, read notes/decks/folders, create/edit notes, create folders per store, move resources, rename items, and execute multi-step organization plans.',
    status: 'active',
    domainInvariants: [
      'Notes live in `workspace.topics` + `workspace.noteFolders` (nested hierarchy).',
      'Flashcards live in `workspace.flashcards` + `workspace.deckGroups` (single-level folders per subject).',
      'MCQ decks live in MCQ cloud/local summaries + `workspace.mcqFolders` (slash-delimited hierarchical paths).',
      'All writes preserve stable IDs, SRS history, tags, and note↔practice links.',
    ],
    registeredTools: [
      'get_workspace_overview',
      'get_subject_structure',
      'list_folders',
      'search_resources',
      'get_resource',
      'get_resource_relationships',
      'create_note',
      'append_to_note',
      'update_note',
      'create_folder',
      'move_resource',
      'rename_resource',
      'organize_resources',
    ],
    plannedContracts: [
      {
        id: 'nest_folder',
        description: 'Re-parent an existing noteFolder or MCQ folder path cleanly without losing contents.',
        status: 'planned',
        permissionTier: 'ordinary_write',
      },
    ],
  },
  {
    id: 'learning_practice',
    label: 'Learning & Practice (Unified Flashcards & MCQs)',
    summary:
      'Full read/write/organize control over flashcard decks and MCQ decks/questions (hydrated via canonical storage APIs), including duplicate detection, merging, reordering, SRS-preserving edits, MCQ↔flashcard sync/detach, and scoped high-impact deletions.',
    status: 'active',
    domainInvariants: [
      'MCQs and their generated flashcards test the same underlying learning item (`learningItemId` / `sourceMcqCardId`).',
      'Editing an MCQ-linked flashcard preserves SRS history and marks `userEdited: true` so future syncs never overwrite user changes.',
      'Editing, reordering, merging, or deleting MCQ questions requires a fully hydrated deck and refuses partial snapshots.',
      'Moving or organizing an MCQ deck across subjects or folders never alters flashcard decks unless explicitly requested.',
    ],
    registeredTools: [
      'list_flashcards',
      'analyze_flashcards',
      'create_flashcards',
      'update_flashcard',
      'move_flashcards',
      'merge_duplicate_flashcards',
      'delete_flashcards',
      'list_mcq_decks',
      'inspect_mcq_deck',
      'search_mcq_questions',
      'create_mcq_deck',
      'append_mcq_questions',
      'update_mcq_question',
      'reorder_mcq_questions',
      'merge_mcq_decks',
      'delete_mcq_questions',
      'delete_mcq_deck',
    ],
    plannedContracts: [
      {
        id: 'record_practice_session_intent',
        description: 'Launch a focused review session targeting due cards or weak topics.',
        status: 'planned',
        permissionTier: 'read',
      },
    ],
  },
  {
    id: 'planner_tasks',
    label: 'Planner, Todos & Study Calendar',
    summary:
      'List, create, update, and delete planner tasks (preserving subject-only references) and study calendar blocks with overlap validation, plus propose conflict-free revision schedules.',
    status: 'active',
    domainInvariants: [
      'Calendar blocks never overlap existing scheduled sessions.',
      'Tasks preserve `subjectOnly` scope when no specific topic ID is attached.',
      'Revision schedule proposals avoid duplicate `todoId` scheduling and respect existing blocks.',
      'All deletions (`delete_task`, `delete_calendar_block`) are high-impact and require explicit confirmation.',
    ],
    registeredTools: [
      'list_tasks',
      'create_task',
      'update_task',
      'delete_task',
      'list_calendar_blocks',
      'create_calendar_block',
      'update_calendar_block',
      'delete_calendar_block',
      'propose_revision_schedule',
    ],
    plannedContracts: [
      {
        id: 'sync_external_calendar',
        description: 'Two-way sync of scheduled study blocks with external calendar providers.',
        status: 'planned',
        permissionTier: 'high_impact',
      },
    ],
  },
  {
    id: 'subjects_curriculum',
    label: 'Subjects & Specification',
    summary:
      'List subjects, inspect exam specifications, compare coverage across notes/flashcards/MCQs, update topic progress/mastery status, add or update specification topics, and safely rename subjects.',
    status: 'active',
    domainInvariants: [
      'Renaming a subject preserves its canonical ID so all topics, notes, and flashcards remain attached.',
      'Updating topic progress or metadata preserves existing note content, linked flashcards, and stable IDs.',
    ],
    registeredTools: [
      'list_subjects',
      'inspect_specification',
      'compare_spec_coverage',
      'update_topic_progress',
      'add_spec_topic',
      'update_spec_topic',
      'rename_resource',
    ],
    plannedContracts: [
      {
        id: 'create_subject',
        description: 'Propose creating a new subject with exam board and exam date.',
        status: 'planned',
        permissionTier: 'ordinary_write',
      },
    ],
  },
  {
    id: 'workspace_analysis',
    label: 'Cross-Workspace Analysis',
    summary:
      'Synthesize weak areas across specification progress, flashcard SRS history/due counts, overdue planner tasks, and note coverage without mutating workspace data.',
    status: 'active',
    domainInvariants: [
      'Analysis tools are strictly read-only and report data coverage limitations honestly.',
    ],
    registeredTools: ['analyze_weak_areas', 'get_app_capabilities'],
    plannedContracts: [],
  },
  {
    id: 'navigation_ui',
    label: 'Interface Preferences, Home Layout & Navigation',
    summary:
      'Declarative preferences for Home Dashboard widgets and Calendar/Planner display modes plus planned navigation routing; arbitrary HTML/CSS/code/DOM manipulation remains permanently prohibited.',
    status: 'partial',
    domainInvariants: [
      'Home Dashboard, Calendar, and Planner changes use strictly validated declarative preference schemas — never raw HTML, CSS, code, or DOM selectors.',
      'Dashboard updates never wipe the final widget or delete underlying user study data.',
      'Agent navigation MUST use declarative navigation intents rather than DOM selectors or synthetic clicks.',
    ],
    registeredTools: [
      'get_interface_preferences',
      'update_home_layout',
      'update_calendar_planner_preferences',
    ],
    plannedContracts: [
      {
        id: 'open_resource_in_workspace',
        description: 'Emit a declarative NavigationIntentContract to open a verified note, subject, or practice deck.',
        status: 'planned',
        permissionTier: 'read',
      },
    ],
  },
];

export function buildCapabilitiesSnapshot(registry: AgentToolRegistry) {
  const registeredByName = new Map(registry.describeCapabilities().map((t) => [t.name, t]));
  return {
    studyWebWorkspaces: STUDYWEB_DOMAIN_SPECS.map((d) => ({
      id: d.id,
      label: d.label,
      status: d.status,
      summary: d.summary,
      domainInvariants: d.domainInvariants,
      activeTools: d.registeredTools
        .map((name) => registeredByName.get(name))
        .filter((t): t is NonNullable<typeof t> => Boolean(t))
        .map((t) => ({
          name: t.name,
          permissionTier: t.permissionTier,
          requiresApprovalByDefault: t.requiresApprovalByDefault,
        })),
      plannedContracts: d.plannedContracts,
    })),
    registeredTools: registry.describeCapabilities(),
    permissionModel: {
      read: 'Runs immediately with zero user approval.',
      ordinary_write: 'Requires explicit user confirmation via action card preview.',
      high_impact: 'Always requires explicit user confirmation with itemized preview and conflict checks.',
    },
    prohibitedBoundaries: [
      'Only explicitly allowlisted scoped deletions (`delete_flashcards`, `delete_mcq_questions`, `delete_mcq_deck`, `delete_task`, `delete_calendar_block`) are permitted as high-impact actions; note deletion, purge, wipe, and unrestricted bulk-editing operations remain permanently blocked.',
      'API keys, user credentials, encryption keys, and security/permission settings are permanently off-limits.',
      'Direct DOM manipulation or synthetic UI click automation is prohibited; navigation uses declarative intents only.',
    ],
  };
}
