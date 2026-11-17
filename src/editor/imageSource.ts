export type ImageSourceInput = { value: string; error?: string; note?: string };

export const normaliseImageSourceInput = (input: string): ImageSourceInput => {
  const value = input.trim();
  if (!value) return { value, note: 'Upload an image to this project.' };
  if (/^\/api\/projects\/[^/]+\/assets\/[^/?#]+$/.test(value)) {
    return { value, note: 'Stored project asset. Earlier revisions keep their original images.' };
  }
  if (/^(https?:\/\/|data:image\/|blob:|\/(?!\/))/i.test(value)) return { value };
  return { value, error: 'Upload an image or enter an asset URL. Local filesystem paths are not supported.' };
};

export const resolveImageSource = (input: string) => {
  const source = normaliseImageSourceInput(input);
  return source.error ? '' : source.value;
};
