import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

type Grant = { principal: string; owner: string };
type Mapping = { issuer: string; site: Grant[]; mcp: Grant[] };
type Verification = { owner: string; sitePrincipal: string; mcpIssuer: string; mcpSubject: string; siteEvidenceRef: string; mcpEvidenceRef: string };
export type OnboardingManifest = {
  version: 1; administratorRef: string; observedAt: string;
  before: Mapping; after: Mapping; verifications: Verification[]; revocations: string[];
};

function require(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const fields = (value: unknown, names: string[]) => require(record(value) && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name)), 'Unexpected or missing fields; credentials and tokens are not manifest inputs.');
const reference = (value: unknown) => require(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value), 'Use an opaque evidence/administrator reference, not evidence contents or credentials.');
const ownerId = (value: unknown) => require(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value), 'Provide an explicit opaque owner ID.');
const siteKey = (value: string) => value.trim().toLowerCase();
const identity = (value: unknown, site: boolean) => require(typeof value === 'string' && value.length <= 256 && (site ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(siteKey(value)) : /^[\x21-\x7e]+$/.test(value) && !value.startsWith('Bearer ') && !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)), 'Provide only the Site login identifier or MCP subject; never a token.');
const issuer = (value: unknown) => {
  require(typeof value === 'string' && value.startsWith('https://') && !/\s/.test(value), 'An explicit HTTPS MCP issuer is required.');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Use an HTTPS issuer without credentials, query or fragment.'); }
  require(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash, 'Use an HTTPS issuer without credentials, query or fragment.');
};

/** Native JSON syntax validation, plus duplicate keys that JSON.parse otherwise silently overwrites. */
export function parseManifestJson(text: string): unknown {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('Invalid manifest JSON.'); }
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}\[\]:,]|[^{}\[\]:,\s]+/g) ?? [];
  const stack: (Set<string> | null)[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token === '{') stack.push(new Set());
    else if (token === '[') stack.push(null);
    else if (token === '}' || token === ']') stack.pop();
    else if (token.startsWith('"') && tokens[index + 1] === ':') {
      const keys = stack.at(-1), key = JSON.parse(token) as string;
      require(keys && !keys.has(key), 'Duplicate JSON property; mappings must not silently overwrite inputs.');
      keys.add(key);
    }
  }
  return value;
}

export function validateManifest(input: unknown) {
  fields(input, ['version', 'administratorRef', 'observedAt', 'before', 'after', 'verifications', 'revocations']);
  require(!/Bearer\s|-----BEGIN[^\"]*PRIVATE KEY|\"(?:sk-|gh[pousr]_)/i.test(JSON.stringify(input)), 'Credentials, bearer tokens and private keys must never be placed in a manifest.');
  const manifest = input as OnboardingManifest;
  require(manifest.version === 1, 'Unsupported manifest version.');
  reference(manifest.administratorRef);
  require(typeof manifest.observedAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(manifest.observedAt) && Number.isFinite(Date.parse(manifest.observedAt)) && new Date(manifest.observedAt).toISOString() === manifest.observedAt, 'Use a valid UTC ISO observation time.');
  const mappings = [manifest.before, manifest.after].map(mapping => {
    fields(mapping, ['issuer', 'site', 'mcp']); issuer(mapping.issuer);
    const maps = [mapping.site, mapping.mcp].map((grants, channel) => {
      require(Array.isArray(grants), 'Mappings must be explicit grant arrays.');
      const map = new Map<string, string>();
      for (const grant of grants) {
        fields(grant, ['principal', 'owner']); identity(grant.principal, channel === 0); ownerId(grant.owner);
        const key = channel === 0 ? siteKey(grant.principal) : grant.principal;
        require(!map.has(key), 'Duplicate principal or conflicting owners.');
        map.set(key, grant.owner);
      }
      return map;
    });
    return { issuer: mapping.issuer, site: maps[0], mcp: maps[1] };
  });
  const [before, after] = mappings;
  for (const channel of ['site', 'mcp'] as const) for (const [principal, owner] of after[channel]) {
    if (channel === 'mcp' && before.issuer !== after.issuer) continue;
    require(!before[channel].has(principal) || before[channel].get(principal) === owner, 'An existing principal cannot transfer owners; unlink and verify a separate administrative decision.');
  }
  require(Array.isArray(manifest.verifications), 'Provide explicit Site/MCP verification pairs.');
  const verifiedSite = new Set<string>(), verifiedMcp = new Set<string>();
  for (const verification of manifest.verifications) {
    fields(verification, ['owner', 'sitePrincipal', 'mcpIssuer', 'mcpSubject', 'siteEvidenceRef', 'mcpEvidenceRef']);
    ownerId(verification.owner); identity(verification.sitePrincipal, true); identity(verification.mcpSubject, false);
    issuer(verification.mcpIssuer); reference(verification.siteEvidenceRef); reference(verification.mcpEvidenceRef);
    require(verification.mcpIssuer === after.issuer && after.site.get(siteKey(verification.sitePrincipal)) === verification.owner && after.mcp.get(verification.mcpSubject) === verification.owner, 'Site and issuer+subject must explicitly converge on the intended owner.');
    verifiedSite.add(siteKey(verification.sitePrincipal)); verifiedMcp.add(verification.mcpSubject);
  }
  // Existing grants can survive a narrower unlink; additions/regrants always need paired evidence.
  require([...after.site].every(([key, owner]) => before.site.get(key) === owner || verifiedSite.has(key))
    && [...after.mcp].every(([key, owner]) => before.issuer === after.issuer && before.mcp.get(key) === owner || verifiedMcp.has(key)), 'Every new Site/MCP grant needs an explicit verification pair; issuer changes cannot inherit subject grants.');
  require(Array.isArray(manifest.revocations) && new Set(manifest.revocations).size === manifest.revocations.length, 'List each complete owner revocation once.');
  const afterOwners = new Set([...after.site.values(), ...after.mcp.values()]);
  const removed = [...new Set([...before.site.values(), ...before.mcp.values()])].filter(owner => !afterOwners.has(owner));
  for (const owner of manifest.revocations) {
    ownerId(owner); require(removed.includes(owner), 'Complete revocation must remove all Site and MCP grants for an existing owner.');
  }
  require(removed.every(owner => manifest.revocations.includes(owner)), 'Declare each complete owner revocation explicitly.');
  const configuration = (mapping: typeof before) => ({ MCP_AUTH_ISSUER: mapping.issuer, MCP_USER_MAP_ISSUER: mapping.issuer, SITE_USER_MAP: JSON.stringify(Object.fromEntries(mapping.site)), MCP_USER_MAP: JSON.stringify(Object.fromEntries(mapping.mcp)) });
  return { before, after, configuration: { before: configuration(before), after: configuration(after) } };
}

export function preflightReport(input: unknown, includeIdentities = false) {
  const validated = validateManifest(input), manifest = input as OnboardingManifest;
  const aliases = { issuer: new Map<string, string>(), site: new Map<string, string>(), mcp: new Map<string, string>(), owner: new Map<string, string>() };
  const alias = (kind: keyof typeof aliases, value: string) => {
    const map = aliases[kind];
    if (!map.has(value)) map.set(value, `${kind}-${map.size + 1}`);
    return map.get(value)!;
  };
  const describe = (mapping: typeof validated.before) => ({
    issuer: includeIdentities ? mapping.issuer : alias('issuer', mapping.issuer),
    site: [...mapping.site].map(([principal, owner]) => ({ principal: includeIdentities ? principal : alias('site', principal), owner: includeIdentities ? owner : alias('owner', owner) })),
    mcp: [...mapping.mcp].map(([subject, owner]) => ({ principal: includeIdentities ? subject : alias('mcp', JSON.stringify([mapping.issuer, subject])), owner: includeIdentities ? owner : alias('owner', owner) })),
  });
  const affectedOwners = new Set<string>();
  for (const channel of ['site', 'mcp'] as const) for (const [principal, owner] of validated.before[channel]) {
    if (validated.after[channel].get(principal) !== owner || channel === 'mcp' && validated.before.issuer !== validated.after.issuer) affectedOwners.add(owner);
  }
  return {
    offlineOnly: true, ticket19Complete: false, before: describe(validated.before), after: describe(validated.after),
    ...(includeIdentities ? { proposedConfiguration: validated.configuration } : {}),
    convergenceChecks: [...new Set([...validated.after.site.values(), ...validated.after.mcp.values()])].map(owner => {
      const pairs = manifest.verifications.filter(pair => pair.owner === owner);
      const site = [...validated.after.site].filter(([, value]) => value === owner), mcp = [...validated.after.mcp].filter(([, value]) => value === owner);
      return { owner: includeIdentities ? owner : alias('owner', owner), siteGrants: site.length, mcpGrants: mcp.length,
        allCurrentGrantsExplicitlyPaired: site.length > 0 && mcp.length > 0 && site.every(([key]) => pairs.some(pair => siteKey(pair.sitePrincipal) === key)) && mcp.every(([key]) => pairs.some(pair => pair.mcpSubject === key)) };
    }),
    // ponytail: offline admin-sized grant scans; precompute counts if bulk provisioning grows.
    revocationImpact: [...affectedOwners].map(owner => ({
      owner: includeIdentities ? owner : alias('owner', owner),
      remainingSiteGrants: [...validated.after.site.values()].filter(value => value === owner).length,
      remainingMcpGrants: [...validated.after.mcp.values()].filter(value => value === owner).length,
      completeApplicationMappingRemoval: manifest.revocations.includes(owner),
      providerTokensMayRemainValid: true, projectsDeleted: false,
    })),
    evidenceTemplate: { administrator: '[restricted administrator reference]', observedAt: manifest.observedAt,
      identityVerification: 'Administrator-declared references only; provider verification remains external.',
      intendedOwnersAndPrincipalPairs: manifest.verifications.map(v => ({ owner: alias('owner', v.owner), site: alias('site', siteKey(v.sitePrincipal)), mcp: alias('mcp', JSON.stringify([v.mcpIssuer, v.mcpSubject])) })),
      beforeAuthorization: '[record both channels]', afterAuthorization: '[record both channels]',
      effectiveRevocationPoint: '[record actual mapping/fence cutover]', outstandingWorkOutcome: '[record rejection and retained project evidence]',
      verificationOutcome: 'PENDING external acceptance; preflight changes no configuration or data.' },
  };
}

export function exampleManifest(): OnboardingManifest {
  const issuer = 'https://provider.example.test/';
  return { version: 1, administratorRef: 'synthetic-admin', observedAt: '2030-01-01T00:00:00.000Z',
    before: { issuer, site: [], mcp: [] },
    after: { issuer, site: [{ principal: 'one@example.test', owner: 'owner-001' }, { principal: 'two@example.test', owner: 'owner-002' }], mcp: [{ principal: 'subject-001', owner: 'owner-001' }, { principal: 'subject-002', owner: 'owner-002' }] },
    verifications: ['001', '002'].map((suffix, index) => ({ owner: `owner-${suffix}`, sitePrincipal: `${index ? 'two' : 'one'}@example.test`, mcpIssuer: issuer, mcpSubject: `subject-${suffix}`, siteEvidenceRef: `synthetic-site-${suffix}`, mcpEvidenceRef: `synthetic-mcp-${suffix}` })), revocations: [] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === '--example') console.log(JSON.stringify(exampleManifest(), null, 2));
    else {
      require(args.length >= 1 && args.length <= 2 && (!args[1] || args[1] === '--include-identities'), 'Usage: npx tsx scripts/onboarding-preflight.ts <manifest.json> [--include-identities] | --example');
      const input = parseManifestJson(await readFile(args[0], 'utf8').catch(() => { throw new Error('Manifest file could not be read.'); }));
      console.log(JSON.stringify(preflightReport(input, args[1] === '--include-identities'), null, 2));
    }
  } catch (error) {
    // Validation errors never echo administrator inputs; native IO/parse errors could contain sensitive content.
    console.error(error instanceof Error && error.name === 'Error' ? error.message : 'Manifest could not be read or validated.');
    process.exitCode = 1;
  }
}
