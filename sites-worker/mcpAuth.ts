import { StoreError } from './projectStore';
import { ownerMapping, mcpMapping } from './ownerMapping';
export type McpAuthEnv = { MCP_AUTH_ISSUER?: string; MCP_AUTH_JWKS_URL?: string; MCP_AUTH_AUDIENCE?: string; MCP_USER_MAP?: string; MCP_USER_MAP_ISSUER?: string; MCP_USER_MAP_ADDITIONS?: string; MCP_USER_MAP_ADDITIONS_ISSUER?: string; MCP_FILE_HOSTS?: string };
const keys = new Map<string,{until:number;keys:(JsonWebKey & {kid?:string})[]}>();
const decode = (part:string) => Uint8Array.from(atob(part.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
export function protectedResource(env:McpAuthEnv) {
  if(!env.MCP_AUTH_ISSUER)throw new StoreError(503,'MCP_AUTH_ISSUER is missing.');
  if(!env.MCP_AUTH_ISSUER.startsWith('https://'))throw new StoreError(503,'MCP_AUTH_ISSUER must be a valid HTTPS issuer.');
  if(!env.MCP_AUTH_AUDIENCE)throw new StoreError(503,'MCP_AUTH_AUDIENCE is missing.');
  return {resource:env.MCP_AUTH_AUDIENCE,authorization_servers:[env.MCP_AUTH_ISSUER],scopes_supported:['eddy']};
}
/** Only this edge knows OAuth subjects. Stores continue to use the Site's owner IDs. */
export async function mcpOwner(request:Request,env:McpAuthEnv):Promise<string> {
  return (await mcpAuthorization(request, env)).owner;
}
export async function mcpAuthorization(request:Request,env:McpAuthEnv) {
  if(!env.MCP_AUTH_ISSUER||!env.MCP_AUTH_JWKS_URL||!env.MCP_AUTH_AUDIENCE||!env.MCP_USER_MAP)throw new StoreError(503,'MCP OAuth is not configured.');
  if(!env.MCP_AUTH_ISSUER.startsWith('https://')||!env.MCP_AUTH_JWKS_URL.startsWith('https://'))throw new StoreError(503,'OAuth issuer and key discovery require HTTPS.');
  try {
    const token=request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_.-]+)$/)?.[1];if(!token||token.length>16000)throw new Error();
    const parts=token.split('.');if(parts.length!==3)throw new Error();
    const header=JSON.parse(new TextDecoder().decode(decode(parts[0]))),claims=JSON.parse(new TextDecoder().decode(decode(parts[1])));
    if(header.alg!=='RS256'||typeof header.kid!=='string'||header.crit)throw new Error();
    let cached=keys.get(env.MCP_AUTH_JWKS_URL);
    if(!cached||cached.until<Date.now()||!cached.keys.some(k=>k.kid===header.kid)){
      const response=await fetch(env.MCP_AUTH_JWKS_URL,{redirect:'manual',signal:AbortSignal.timeout(10000)});if(!response.ok)throw new Error();
      const value=await response.json() as {keys:JsonWebKey[]};if(!Array.isArray(value.keys))throw new Error();
      cached={keys:value.keys,until:Date.now()+300000};keys.set(env.MCP_AUTH_JWKS_URL,cached);
    }
    const jwk=cached.keys.find(k=>k.kid===header.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256')&&(!k.use||k.use==='sig'));if(!jwk)throw new Error();
    const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,decode(parts[2]),new TextEncoder().encode(parts[0]+'.'+parts[1])))throw new Error();
    const now=Date.now()/1000;
    if(claims.iss!==env.MCP_AUTH_ISSUER||![claims.aud].flat().includes(env.MCP_AUTH_AUDIENCE)||!Number.isFinite(claims.exp)||claims.exp<=now||claims.nbf!==undefined&&(!Number.isFinite(claims.nbf)||claims.nbf>now)||typeof claims.sub!=='string'||typeof claims.scope!=='string'||!claims.scope.split(' ').includes('eddy'))throw new Error();
    const trust = [env.MCP_AUTH_ISSUER, env.MCP_AUTH_JWKS_URL, env.MCP_AUTH_AUDIENCE];
    const currentOwner = () => {
      if (env.MCP_USER_MAP_ISSUER !== claims.iss) throw new StoreError(503, 'MCP identity mappings require verification for this issuer.');
      const owners = ownerMapping(mcpMapping(env));
      if (!Object.hasOwn(owners, claims.sub)) throw new StoreError(403, 'This identity has no Eddy workspace access.');
      return owners[claims.sub];
    };
    const owner = currentOwner();
    const authorize = () => {
      if (claims.exp <= Date.now()/1000 || trust.some((value, index) => value !== [env.MCP_AUTH_ISSUER, env.MCP_AUTH_JWKS_URL, env.MCP_AUTH_AUDIENCE][index])) throw new StoreError(401, 'OAuth authorization changed. Reconnect to Eddy.');
      if (currentOwner() !== owner) throw new StoreError(403, 'Owner authorization changed.');
    };
    return { owner, authorize };
  } catch(error) { if(error instanceof StoreError)throw error;throw new StoreError(401,'A valid Eddy OAuth token is required.'); }
}
