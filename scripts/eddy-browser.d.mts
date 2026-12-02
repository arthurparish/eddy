import type { openBrowser } from '@remotion/renderer';

export function browserExecutable(): string | undefined;
export function openEddyBrowser(options?: Parameters<typeof openBrowser>[1]): ReturnType<typeof openBrowser>;
