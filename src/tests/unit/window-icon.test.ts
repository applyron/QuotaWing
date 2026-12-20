import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { resolveMainWindowIconPath } from '../../main/windowIcon';

describe('resolveMainWindowIconPath', () => {
  it('uses the source asset while developing', () => {
    expect(
      resolveMainWindowIconPath({
        inDevelopment: true,
        cwd: '/workspace/quotawing',
        resourcesPath: '/opt/quotawing/resources',
      }),
    ).toBe(path.join('/workspace/quotawing', 'src', 'assets', 'icon.png'));
  });

  it('uses the packaged extraResource asset in production', () => {
    expect(
      resolveMainWindowIconPath({
        inDevelopment: false,
        cwd: '/workspace/quotawing',
        resourcesPath: '/opt/quotawing/resources',
      }),
    ).toBe(path.join('/opt/quotawing/resources', 'assets', 'icon.png'));
  });
});
