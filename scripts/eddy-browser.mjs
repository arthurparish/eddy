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

// Every check opens its browser here. `options` are Remotion's openBrowser options; a `browserExecutable` a check
// asks for (for example a local Chrome path) is used when it exists, otherwise the browser chosen above.
export function openEddyBrowser(options = {}) {
  const { browserExecutable: requested, chromiumOptions, ...rest } = options;
  const executable = requested && existsSync(requested) ? requested : browserExecutable();
  return openBrowser('chrome', {
    logLevel: 'error', ...rest,
    chromiumOptions: { headless: true, ...chromiumOptions },
    ...(executable ? { browserExecutable: executable, chromeMode: 'chrome-for-testing' } : {}),
  });
}
