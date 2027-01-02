/**
 * Modular Tool Registry for StudyWeb's Agent Gateway.
 *
 * Responsibilities:
 * - Stores available tools, descriptions, JSON schemas, and permission tiers.
 * - Rejects forbidden security/credential/destructive tool registrations.
 * - Allows new tools to be added independently without modifying the coordinator.
 * - Exposes only relevant, authorized tool declarations to Gemini.
 */

import { isForbiddenAgentToolName } from './permissions.ts';
import type {
  AgentToolCategory,
  AgentToolDeclaration,
  AgentToolDefinition,
} from './types.ts';

export class AgentToolRegistry {
  private tools = new Map<string, AgentToolDefinition<Record<string, unknown>>>();

  register<TArgs = Record<string, unknown>>(tool: AgentToolDefinition<TArgs>): void {
    const name = tool.name.trim();
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(name)) {
      throw new Error(`Invalid agent tool name: "${name}". Use lowercase snake_case.`);
    }
    if (isForbiddenAgentToolName(name)) {
      throw new Error(
        `Refusing to register forbidden tool "${name}": security, credential, bulk/purge/wipe, and non-allowlisted deletion tools are blocked.`
      );
    }
    this.tools.set(name, tool as unknown as AgentToolDefinition<Record<string, unknown>>);
  }

  get(name: string): AgentToolDefinition<Record<string, unknown>> | undefined {
    return this.tools.get(name.trim());
  }

  has(name: string): boolean {
    return this.tools.has(name.trim());
  }

  listAll(): AgentToolDefinition<Record<string, unknown>>[] {
    return Array.from(this.tools.values());
  }

  /**
   * Expose only relevant, allowed tool declarations to Gemini for a given request.
   */
  getDeclarations(filter?: {
    categories?: readonly AgentToolCategory[];
    includeWrites?: boolean;
    names?: readonly string[];
  }): AgentToolDeclaration[] {
    const allowedCats = filter?.categories ? new Set(filter.categories) : null;
    const allowedNames = filter?.names ? new Set(filter.names) : null;
    const includeWrites = filter?.includeWrites !== false;

    const result: AgentToolDeclaration[] = [];
    for (const tool of this.tools.values()) {
      if (allowedCats && !allowedCats.has(tool.category)) continue;
      if (allowedNames && !allowedNames.has(tool.name)) continue;
      if (!includeWrites && tool.permissionTier !== 'read') continue;
      result.push({
        type: 'function',
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      });
    }
    return result;
  }

  describeCapabilities(): Array<{
    name: string;
    category: AgentToolCategory;
    permissionTier: AgentToolDefinition['permissionTier'];
    requiresApprovalByDefault: boolean;
    description: string;
  }> {
    return this.listAll().map((t) => ({
      name: t.name,
      category: t.category,
      permissionTier: t.permissionTier,
      requiresApprovalByDefault: t.permissionTier !== 'read',
      description: t.description,
    }));
  }
}
