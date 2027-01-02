/**
 * Central tool registration barrel for StudyWeb's Agent Gateway.
 *
 * Delegates domain-specific implementations cleanly across:
 * - `versioning.ts` (full canonical resource & destination versioning)
 * - `capabilityMap.ts` (declarative capability map across all StudyWeb domains)
 * - `applicationGateway.ts` (controlled StudyWeb service wrapper)
 * - `actionPlanner.ts` (multi-step sequential organization planner)
 * - `tools/readTools.ts`, `tools/noteWriteTools.ts`, `tools/organizationTools.ts`
 * - `tools/subjectSpecTools.ts`, `tools/flashcardTools.ts`, `tools/mcqTools.ts`
 * - `tools/plannerCalendarTools.ts`, `tools/workspaceAnalysisTools.ts`
 */

import { registerFlashcardTools } from './tools/flashcardTools.ts';
import { registerInterfacePrefsTools } from './tools/interfacePrefsTools.ts';
import { registerMcqTools } from './tools/mcqTools.ts';
import { registerNoteWriteTools } from './tools/noteWriteTools.ts';
import { registerOrganizationTools } from './tools/organizationTools.ts';
import { registerPlannerCalendarTools } from './tools/plannerCalendarTools.ts';
import { registerReadTools } from './tools/readTools.ts';
import { registerSubjectSpecTools } from './tools/subjectSpecTools.ts';
import { registerWorkspaceAnalysisTools } from './tools/workspaceAnalysisTools.ts';
import type { AgentToolRegistry } from './toolRegistry.ts';

export {
  computeCalendarBlockVersion,
  computeDestinationVersion,
  computeFlashcardDeckVersion,
  computeFlashcardVersion,
  computeFolderVersion,
  computeHomeLayoutVersion,
  computeInterfacePrefsVersion,
  computeMcqDeckVersion,
  computeNoteVersion,
  computePlannerPrefsVersion,
  computeSpecTopicVersion,
  computeSubjectVersion,
  computeTaskVersion,
  resolveFlashcardDeckCards,
} from './versioning.ts';

/** Register all StudyWeb domain agent tools. */
export function registerDefaultStudyWebTools(registry: AgentToolRegistry): void {
  registerReadTools(registry);
  registerNoteWriteTools(registry);
  registerOrganizationTools(registry);
  registerSubjectSpecTools(registry);
  registerFlashcardTools(registry);
  registerMcqTools(registry);
  registerPlannerCalendarTools(registry);
  registerWorkspaceAnalysisTools(registry);
  registerInterfacePrefsTools(registry);
}
