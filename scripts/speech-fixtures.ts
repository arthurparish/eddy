import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ffmpeg } from './video-fixture';

export async function speechFixtures(root: string) {
  await mkdir(root, { recursive: true });
  execFileSync('powershell.exe', ['-NoProfile', '-File', path.resolve('scripts/speech-fixtures.ps1'), '-OutputDirectory', root], { windowsHide: true });
  const probe = process.env.EDDY_TEST_FFPROBE ?? path.join(path.dirname(ffmpeg), 'ffprobe.exe');
  const duration = (file: string) => Number(execFileSync(probe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8', windowsHide: true }).trim());
  const phrases = ['Welcome to this short guide.', 'Now open the custom collection.', 'Choose a blue label for your project.', 'Save your changes.'];
  let cursor = .5;
  const expected = phrases.map((text, i) => { const startSeconds = cursor; cursor += duration(path.join(root, `phrase-${i}.wav`)); const endSeconds = cursor; cursor += .8; return { text, startSeconds, endSeconds }; });
  const speech = path.join(root, 'spoken.mp4');
  execFileSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=c=0x183040:s=320x180:r=30:d=${cursor}`,
    ...phrases.flatMap((_, i) => ['-i', path.join(root, `phrase-${i}.wav`)]),
    '-filter_complex', expected.map((s, i) => `[${i + 1}:a]adelay=${Math.round(s.startSeconds * 1000)}|${Math.round(s.startSeconds * 1000)}[a${i}]`).join(';') + ';[a0][a1][a2][a3]amix=inputs=4:normalize=0[a]',
    '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', speech], { windowsHide: true, stdio: 'ignore' });
  const short = path.join(root, 'short.mp4');
  execFileSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=s=320x180:r=30:d=${duration(path.join(root, 'short.wav'))}`, '-i', path.join(root, 'short.wav'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', short], { windowsHide: true, stdio: 'ignore' });
  const files: Record<string, string> = { spoken: speech, short };
  for (const [name, source] of [['silence', 'anullsrc=r=48000:cl=mono'], ['music', 'sine=frequency=440:sample_rate=48000'], ['noise', 'anoisesrc=color=white:seed=30:sample_rate=48000'], ['no-audio', null], ['unsupported', 'sine=frequency=440:sample_rate=48000']] as const) {
    const file = path.join(root, name + '.mp4');
    execFileSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=s=320x180:r=30:d=2', ...(source ? ['-f', 'lavfi', '-i', source] : []), '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', ...(source ? ['-c:a', name === 'unsupported' ? 'alac' : 'aac'] : []), file], { windowsHide: true, stdio: 'ignore' });
    files[name] = file;
  }
  files.corrupt = path.join(root, 'corrupt.mp4'); await writeFile(files.corrupt, 'not MP4');
  await writeFile(path.join(root, 'expected.json'), JSON.stringify({ generator: 'Windows System.Speech Microsoft David Desktop, rate -1; synthetic instructional speech', phrases: expected, durationSeconds: cursor }, null, 2));
  return { files, expected, durationSeconds: cursor };
}
