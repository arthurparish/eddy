import ts from 'typescript';

// Bundled separately and executed only in the opaque-origin, network-disabled worker.
self.onmessage = async (event: MessageEvent<{ files: Record<string, string> }>) => {
  try {
    const files = event.data.files;
    const cache = new Map<string, { exports: any }>();
    const resolve = (from: string, request: string) => {
      if (!request.startsWith('.')) throw new Error(`Only project-relative imports are supported: ${request}`);
      const parts = from.split('/').slice(0, -1);
      for (const part of request.split('/')) {
        if (part === '..') { if (!parts.length) throw new Error('Import escapes the project.'); parts.pop(); }
        else if (part && part !== '.') parts.push(part);
      }
      const base = parts.join('/');
      const candidates = [base, ...(base.endsWith('.js') ? [base.slice(0, -3) + '.ts'] : []), `${base}.ts`, `${base}.json`, `${base}/index.ts`];
      const found = candidates.find(name => Object.prototype.hasOwnProperty.call(files, name));
      if (!found) throw new Error(`Project module not found: ${request}`);
      return found;
    };
    const load = (filename: string): any => {
      if (cache.has(filename)) return cache.get(filename)!.exports;
      const module = { exports: {} as any }; cache.set(filename, module);
      if (filename.endsWith('.json')) module.exports = JSON.parse(files[filename]);
      else {
        const result = ts.transpileModule(files[filename], { fileName: filename, reportDiagnostics: true,
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } });
        const errors = result.diagnostics?.filter(d => d.category === ts.DiagnosticCategory.Error);
        if (errors?.length) throw new Error(errors.map(d => `${filename}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`).join('\n'));
        new Function('require', 'module', 'exports', result.outputText)((name: string) => load(resolve(filename, name)), module, module.exports);
      }
      return module.exports;
    };
    const entry = load('project.ts');
    if (typeof entry.projectDefinition?.createDocument !== 'function') throw new Error('Export projectDefinition.createDocument().');
    const document = await entry.projectDefinition.createDocument();
    self.postMessage({ document: JSON.parse(JSON.stringify(document)) });
  } catch (error) { self.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
};
