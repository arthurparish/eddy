import { openBrowser } from '@remotion/renderer';
import { existsSync } from 'node:fs';

// EDDY_BROWSER names a full Chrome/Chromium. Cloud sessions preinstall one and export CHROME_PATH, which avoids
// downloading Chrome Headless Shell from remotion.media (not on the cloud network allowlist).
export function browserExecutable() {
  const explicit = process.env.EDDY_BROWSER;
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`EDDY_BROWSER does not exist: ${explicit}`);
    return explicit;
  }
  const preinstalled = process.env.CLAUDE_CODE_REMOTE === 'true' ? process.env.CHROME_PATH || '/usr/bin/google-chrome' : undefined;
  return preinstalled && existsSync(preinstalled) ? preinstalled : undefined;
}

export function openEddyBrowser() {
  const executable = browserExecutable();
  return openBrowser('chrome', { logLevel: 'error', chromiumOptions: { headless: true }, ...(executable ? { browserExecutable: executable, chromeMode: 'chrome-for-testing' } : {}) });
}
