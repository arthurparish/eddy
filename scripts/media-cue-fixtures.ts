import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { exec, ffmpeg } from './video-fixture';

export async function mediaCueFixtures(root: string) {
  await mkdir(root, { recursive: true });
  const files: Record<string, string> = {};
  for (const name of ['transients', 'quiet', 'silence', 'tone', 'no-audio', 'cuts', 'gradual', 'static', 'short', 'mixed', 'unsupported']) {
    const duration = name === 'short' ? .1 : 6, total = Math.round(duration * 30), frames = Buffer.alloc(64 * 36 * 3 * total);
    for (let frame = 0; frame < total; frame++) {
      const time = frame / 30, section = time < 1.2 ? 0 : time < 2.8 ? 1 : time < 4.2 ? 2 : 0;
      for (let pixel = 0; pixel < 64 * 36; pixel++) for (let c = 0; c < 3; c++) frames[(frame * 64 * 36 + pixel) * 3 + c] = ['cuts', 'mixed'].includes(name) ? (c === section ? 255 : 0) : name === 'gradual' ? Math.round(frame / total * 255) : (c === 0 ? 180 : 25);
    }
    const raw = path.join(root, name + '.rgb'), pcm = path.join(root, name + '.f32'), output = path.join(root, name + '.mp4');
    await writeFile(raw, frames);
    const audio = new Float32Array(Math.round(duration * 48000));
    if (['transients', 'quiet', 'mixed'].includes(name)) for (let i = 0; i < audio.length; i++) {
      const t = i / 48000, phase = (t - .5 + 1) % 1;
      const weak = name === 'mixed' && t >= 1.05 && t < 1.08;
      if (t >= .5 && phase < .06 || weak) audio[i] = (weak ? .025 : name === 'quiet' ? .04 : .8) * Math.sin(2 * Math.PI * 880 * t);
    }
    if (name === 'tone') for (let i = 0; i < audio.length; i++) audio[i] = .4 * Math.sin(2 * Math.PI * 880 * i / 48000);
    await writeFile(pcm, new Uint8Array(audio.buffer));
    const hasAudio = ['transients', 'quiet', 'silence', 'tone', 'mixed'].includes(name);
    await exec(ffmpeg, ['-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '64x36', '-r', '30', '-i', raw,
      ...(hasAudio ? ['-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', pcm] : []), '-c:v', name === 'unsupported' ? 'mpeg4' : 'libx264', '-pix_fmt', 'yuv420p', '-g', '30',
      ...(hasAudio ? ['-c:a', 'aac', '-b:a', '128k'] : []), '-movflags', '+faststart', output], { windowsHide: true });
    files[name] = output;
    await Promise.all([rm(raw), rm(pcm)]);
  }
  const performance = path.join(root, 'performance-1080p.mp4');
  await exec(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=12', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', performance], { windowsHide: true });
  files['performance-1080p'] = performance;
  const corrupt = path.join(root, 'corrupt.mp4'); await writeFile(corrupt, Buffer.from('not valid media')); files.corrupt = corrupt;
  return files;
}
