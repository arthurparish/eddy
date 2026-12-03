import '../styles.css';
import './sites.css';
import '../editor/editorShell.css';
import './takes.css';
import '../editor/uiScale.css';

const root = document.getElementById('root')!;
async function start() {
  try {
    const response = await fetch('/api/me', { cache: 'no-store' });
    if (response.ok) await import('./authenticatedMain');
    else root.innerHTML = '<main><h1>Eddy</h1><p>Workspace access is temporarily unavailable.</p></main>';
  } catch {
    root.innerHTML = '<main><h1>Eddy</h1><p>Workspace access is temporarily unavailable.</p></main>';
  }
}
void start();
