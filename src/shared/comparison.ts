export type InputMode = 'inherit' | 'append' | 'replace' | 'none';
export type ComparisonInputs = { brief: string; context: string; references: string[]; model: string; thinking: string };
export type ComparisonGroup = ComparisonInputs & { briefMode: InputMode; contextMode: InputMode; referencesMode: InputMode };
export type ComparisonDefinition = { name: string; split: number[]; shared: ComparisonInputs; groups: ComparisonGroup[] };
export const emptyComparisonInputs = (): ComparisonInputs => ({ brief: '', context: '', references: [], model: '', thinking: '' });
export const emptyComparisonGroup = (): ComparisonGroup => ({ ...emptyComparisonInputs(), briefMode: 'inherit', contextMode: 'inherit', referencesMode: 'inherit' });
export function comparisonSplit(value: string): number[] | null {
  if (!/^\d+(?:\s*\/\s*\d+)*$/.test(value.trim())) return null;
  const split = value.split('/').map(Number);
  return split.every(n => Number.isSafeInteger(n) && n > 0 && n <= 9) && split.reduce((a, b) => a + b, 0) === 9 ? split : null;
}
export function resolveComparisonInputs(shared: ComparisonInputs, group: ComparisonGroup): ComparisonInputs {
  const text = (base: string, mode: InputMode, value: string) => mode === 'none' ? '' : mode === 'replace' ? value : mode === 'append' ? [base, value].filter(Boolean).join('\n\n') : base;
  return { brief: text(shared.brief, group.briefMode, group.brief), context: text(shared.context, group.contextMode, group.context),
    references: group.referencesMode === 'none' ? [] : group.referencesMode === 'replace' ? [...group.references] : [...shared.references], model: group.model || shared.model, thinking: group.thinking || shared.thinking };
}
export function validateComparison(input: unknown): ComparisonDefinition {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Provide a comparison definition.');
  const value = input as ComparisonDefinition;
  const text = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;
  const inputs = (v: ComparisonInputs) => v && text(v.brief, 30000) && text(v.context, 30000) && text(v.model, 200) && text(v.thinking, 40)
    && Array.isArray(v.references) && v.references.length <= 8 && v.references.every(ref => text(ref, 2048) && /^\/api\/projects\/[a-zA-Z0-9-]+\/assets\/[a-zA-Z0-9-]+$/.test(ref));
  if (!text(value.name, 200) || !value.name.trim()) throw new Error('Name this comparison.');
  if (!Array.isArray(value.split) || value.split.some(n => !Number.isInteger(n) || n < 1 || n > 9) || value.split.reduce((a, b) => a + b, 0) !== 9) throw new Error('Group sizes must be positive whole numbers totaling nine.');
  if (!inputs(value.shared) || !Array.isArray(value.groups) || value.groups.length !== value.split.length) throw new Error('Provide shared inputs and one configuration per group.');
  for (const group of value.groups) {
    if (!inputs(group) || !['inherit', 'append', 'replace'].includes(group.briefMode) || !['inherit', 'append', 'replace', 'none'].includes(group.contextMode) || !['inherit', 'replace', 'none'].includes(group.referencesMode)) throw new Error('Invalid group inputs.');
    const resolved = resolveComparisonInputs(value.shared, group);
    if (!resolved.brief.trim() || resolved.brief.length > 30000 || resolved.context.length > 30000) throw new Error('Each group needs a brief of at most 30,000 characters and context of at most 30,000 characters.');
  }
  return structuredClone(value);
}
export function comparisonAssignments(definition: ComparisonDefinition) {
  return definition.split.flatMap((count, group) => Array.from({ length: count }, (_, repeat) => ({ group, repeat: repeat + 1, inputs: resolveComparisonInputs(definition.shared, definition.groups[group]) })));
}
export function shuffleComparison<T>(values: T[]): T[] {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const bound = 0x100000000 - 0x100000000 % (i + 1); let random: number;
    do { random = crypto.getRandomValues(new Uint32Array(1))[0]; } while (random >= bound);
    const j = random % (i + 1); [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
