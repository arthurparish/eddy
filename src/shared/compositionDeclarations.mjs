import ts from 'typescript';

// Run on Node or at Worker build time; the compiler never enters the capability runtime bundle.
export function extractDocumentDeclarations(source) {
  const file = ts.createSourceFile('document.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  if (file.parseDiagnostics.length) throw new Error(ts.flattenDiagnosticMessageText(file.parseDiagnostics[0].messageText, '\n'));
  const declarations = Object.create(null);
  for (const statement of file.statements) {
    if (!statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) declarations[declaration.name.text] = statement.getText(file);
      }
    } else if (statement.name && ts.isIdentifier(statement.name)) {
      declarations[statement.name.text] = statement.getText(file);
    }
  }
  return declarations;
}
