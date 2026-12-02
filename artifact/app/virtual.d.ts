declare const __EDDY_BUILD__: string;
declare const __EDDY_RELEASE__: string;
declare const __EDDY_ARTIFACT_URL__: string;
declare module 'virtual:eddy-sql-wasm' { const base64: string; export default base64; }
declare module 'virtual:eddy-migrations' { const list: { tag: string; sql: string }[]; export default list; }
declare module 'virtual:eddy-worker' { const worker: { fetch(request: Request, env: unknown): Promise<Response>; scheduled(event: unknown, env: unknown): Promise<void> }; export default worker; }
declare module 'sql.js/dist/sql-wasm.js' { const init: (options: { wasmBinary: Uint8Array }) => Promise<{ Database: new (bytes?: Uint8Array) => unknown }>; export default init; }
