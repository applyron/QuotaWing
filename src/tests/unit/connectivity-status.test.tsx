// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useConnectivityStatus } from '@/hooks/useConnectivityStatus';

afterEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
});

describe('useConnectivityStatus', () => {
  it('treats navigator offline as an advisory network hint', () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    const { result } = renderHook(() => useConnectivityStatus());

    expect(result.current).toBe('network_hint_unavailable');

    act(() => window.dispatchEvent(new Event('online')));
    expect(result.current).toBe('online');
    act(() => window.dispatchEvent(new Event('offline')));
    expect(result.current).toBe('network_hint_unavailable');
  });
});
