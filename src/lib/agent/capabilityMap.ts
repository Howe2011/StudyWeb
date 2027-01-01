/**
 * Declarative Capability Map for StudyWeb's AI Agent Architecture.
 *
 * Keeps registered tool capabilities separate from future domain contracts across
 * all StudyWeb subsystems while preserving key architectural invariants:
 * - Decrypted user workspace data stays strictly client-side.
 * - MCQs and generated flashcards share persistent learning mastery via explicit
 *   `learningItemId` / `sourceMcqCardId` relationships, while keeping folder organization
 *   across `noteFolders`, `deckGroups`, and `mcqFolders` strictly distinct.
 * - Deletion, credential access, and DOM manipulation are intentionally disallowed.
 */

import type { WorkspaceTab } from '../../types.ts';
import type { AgentToolRegistry } from './toolRegistry.ts';

export type StudyWebCapabilityDomainId =
  | 'workspace_resources'
  | 'learning_practice'
  | 'planner_tasks'
  | 'subjects_curriculum'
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
      'Inspect flashcard decks, MCQ decks, question contents (hydrated on demand), due counts, and cross-format learning links.',
    status: 'partial',
    domainInvariants: [
      'MCQs and their generated flashcards test the same underlying learning item (`learningItemId` / `sourceMcqCardId`).',
      'Moving or organizing an MCQ deck across subjects or folders never alters flashcard decks unless explicitly requested.',
      'Re-organizing flashcard decks strictly preserves SRS box, ease, interval, dueAt, and MCQ lineage.',
    ],
    registeredTools: ['get_resource', 'search_resources', 'get_resource_relationships'],
    plannedContracts: [
      {
        id: 'add_flashcards_to_deck',
        description: 'Propose adding validated flashcards linked to a note or subject.',
        status: 'planned',
        permissionTier: 'ordinary_write',
      },
      {
        id: 'add_mcq_questions',
        description: 'Propose creating or extending an MCQ deck with unified flashcard sync option.',
        status: 'planned',
        permissionTier: 'ordinary_write',
      },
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
      'Inspect pending study task counts in workspace overview; structured todo/milestone/session tools are defined as planned capability contracts.',
    status: 'planned',
    domainInvariants: [
      'Planner events and todos mutate only through `StudyWeb` workspace updates with explicit approval.',
    ],
    registeredTools: ['get_workspace_overview'],
    plannedContracts: [
      {
        id: 'list_planner_items',
        description: 'Inspect upcoming exams, scheduled study blocks, and pending todos.',
        status: 'planned',
        permissionTier: 'read',
      },
      {
        id: 'schedule_study_task',
        description: 'Propose adding a study todo or revision block linked to a subject/topic.',
        status: 'planned',
        permissionTier: 'ordinary_write',
      },
    ],
  },
  {
    id: 'subjects_curriculum',
    label: 'Subjects & Specification',
    summary:
      'Inspect subjects, exam boards, exam dates, and hierarchical contents; safely rename subjects with version verification.',
    status: 'partial',
    domainInvariants: [
      'Renaming a subject preserves its canonical ID so all topics, notes, and flashcards remain attached.',
    ],
    registeredTools: ['get_workspace_overview', 'get_subject_structure', 'get_resource', 'rename_resource'],
    plannedContracts: [
      {
        id: 'create_subject',
        description: 'Propose creating a new subject with exam board and exam date.',
        status: 'planned',
        permissionTier: 'ordinary_write',
      },
      {
        id: 'update_spec_coverage',
        description: 'Mark specification checklist items complete or link notes.',
        status: 'planned',
        permissionTier: 'ordinary_write',
      },
    ],
  },
  {
    id: 'navigation_ui',
    label: 'Navigation & View Routing',
    summary:
      'Declarative routing architecture (`resolveNavigationTarget` / `NavigationIntentContract`); arbitrary DOM manipulation and UI scraping remain permanently prohibited.',
    status: 'planned',
    domainInvariants: [
      'Agent navigation MUST use declarative navigation intents rather than DOM selectors or synthetic clicks.',
      'No component state outside explicit gateway APIs can be mutated directly.',
    ],
    registeredTools: [],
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
      'Deletion, purge, wipe, and unrestricted bulk-editing operations are not exposed.',
      'API keys, user credentials, encryption keys, and security/permission settings are permanently off-limits.',
      'Direct DOM manipulation or synthetic UI click automation is prohibited; navigation uses declarative intents only.',
    ],
  };
}
