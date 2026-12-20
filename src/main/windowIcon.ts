import path from 'node:path';

export function resolveMainWindowIconPath(options: {
  inDevelopment: boolean;
  cwd: string;
  resourcesPath: string;
}): string {
  return options.inDevelopment
    ? path.join(options.cwd, 'src', 'assets', 'icon.png')
    : path.join(options.resourcesPath, 'assets', 'icon.png');
}
