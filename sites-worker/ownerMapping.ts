import { StoreError } from './storeError';

/** Flat authorization maps reject duplicate principals before JSON can overwrite them. */
export function ownerMapping(text: string | undefined, site = false): Record<string, string> {
  try {
    const value: unknown = JSON.parse(text ?? 'null');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    const tokens = text!.match(/"(?:\\.|[^"\\])*"|[{}\[\]:,]|[^{}\[\]:,\s]+/g) ?? [];
    const principals = new Set<string>();
    const normalize = (key: string) => site ? key.trim().toLowerCase() : key;
    for (let index = 0; index < tokens.length; index++) {
      if (!tokens[index].startsWith('"') || tokens[index + 1] !== ':') continue;
      const key = normalize(JSON.parse(tokens[index]));
      if (!key || principals.has(key)) throw new Error();
      principals.add(key);
    }
    const entries = Object.entries(value);
    if (entries.some(([, owner]) => typeof owner !== 'string' || !owner.trim())) throw new Error();
    return Object.fromEntries(entries.map(([key, owner]) => [normalize(key), owner])) as Record<string, string>;
  } catch { throw new StoreError(503, 'Workspace identity mappings are not configured correctly.'); }
}

export type SiteMappingEnv = { SITE_USER_MAP?: string; SITE_USER_MAP_ADDITIONS?: string };
type McpMappingEnv = { MCP_USER_MAP?: string; MCP_USER_MAP_ADDITIONS?: string; MCP_USER_MAP_ADDITIONS_ISSUER?: string; MCP_AUTH_ISSUER?: string };

// Separate grants let administrators add users without replacing write-only base secrets.
function additionalMapping(base: string | undefined, additions: string | undefined, site = false) {
  if (additions === undefined) return base;
  const existing = ownerMapping(base, site), added = ownerMapping(additions, site);
  if (Object.keys(added).some(principal => Object.hasOwn(existing, principal))) {
    throw new StoreError(503, 'Additional workspace grants overlap existing identity mappings.');
  }
  return JSON.stringify({ ...existing, ...added });
}

export function siteMapping(env: SiteMappingEnv) {
  return additionalMapping(env.SITE_USER_MAP, env.SITE_USER_MAP_ADDITIONS, true);
}

export function mcpMapping(env: McpMappingEnv) {
  if (env.MCP_USER_MAP_ADDITIONS !== undefined && (!env.MCP_AUTH_ISSUER || env.MCP_USER_MAP_ADDITIONS_ISSUER !== env.MCP_AUTH_ISSUER)) {
    throw new StoreError(503, 'Additional MCP grants require verification for this issuer.');
  }
  return additionalMapping(env.MCP_USER_MAP, env.MCP_USER_MAP_ADDITIONS);
}
