// Everything a project view needs, loaded as one unit after the library. The
// agent's session tools register as soon as the workspace mounts, so these must
// never arrive in separate, staggered chunks.
export { App } from '../App';
export { CompositionWorkspace } from './CompositionWorkspace';
export { ProjectMedia } from './ProjectMedia';
export { ExportButton } from './ExportButton';
