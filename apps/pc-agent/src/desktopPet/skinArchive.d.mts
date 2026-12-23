export function readPetSkin(
  kind: 'png' | 'zip',
  bytes: Buffer,
): Promise<{ fps: number; tracks: Map<string, Buffer[]> }>
