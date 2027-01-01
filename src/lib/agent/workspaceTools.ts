/**
 * Central tool registration barrel for StudyWeb's Agent Gateway.
 *
 * Delegates domain-specific implementations cleanly across:
 * - `versioning.ts` (full canonical resource & destination versioning)
 * - `capabilityMap.ts` (declarative capability map across all StudyWeb domains)
 * - `applicationGateway.ts` (controlled StudyWeb service wrapper)
 * - `actionPlanner.ts` (multi-step sequential organization planner)
 * - `tools/readTools.ts`, `tools/noteWriteTools.ts`, `tools/organizationTools.ts`
 */

import { registerNoteWriteTools } from './tools/noteWriteTools.ts';
import { registerOrganizationTools } from './tools/organizationTools.ts';
import { registerReadTools } from './tools/readTools.ts';
import type { AgentToolRegistry } from './toolRegistry.ts';

export {
  computeDestinationVersion,
  computeFlashcardDeckVersion,
  computeFolderVersion,
  computeMcqDeckVersion,
  computeNoteVersion,
  computeSubjectVersion,
  resolveFlashcardDeckCards,
} from './versioning.ts';

/** Register all StudyWeb read, note write, folder, move, rename, and organization tools. */
export function registerDefaultStudyWebTools(registry: AgentToolRegistry): void {
  registerReadTools(registry);
  registerNoteWriteTools(registry);
  registerOrganizationTools(registry);
}
