import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Repository text', () => {
  it('keeps repository text files on LF checkouts', () => {
    const attributesPath = path.resolve(process.cwd(), '.gitattributes');

    expect(fs.existsSync(attributesPath)).toBe(true);
    expect(fs.readFileSync(attributesPath, 'utf8')).toContain('* text=auto eol=lf');
  });
});
