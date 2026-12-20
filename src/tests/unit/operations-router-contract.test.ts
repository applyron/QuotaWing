import { describe, expect, it } from 'vitest';
import { operationsRouter } from '../../ipc/operations';

describe('operations IPC authority boundary', () => {
  it('exposes only activity reads, without renderer-controlled filesystem writes', () => {
    expect(Object.keys(operationsRouter)).toEqual(['listActivityEvents']);
  });
});
