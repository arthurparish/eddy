import '../styles.css';
import './sites.css';

const root = document.getElementById('root')!;
async function start() {
  try {
    const response = await fetch('/api/me', { cache: 'no-store' });
    if (response.ok) await import('./authenticatedMain');
    else if (response.status === 403) root.innerHTML = '<main><h1>Eddy</h1><p>This account has no Eddy workspace access.</p><a href="/signout-with-chatgpt">Sign out</a></main>';
    else if (response.status !== 401) root.innerHTML = '<main><h1>Eddy</h1><p>Workspace access is temporarily unavailable.</p></main>';
  } catch {
    root.innerHTML = '<main><h1>Eddy</h1><p>Workspace access is temporarily unavailable.</p></main>';
  }
}
void start();
