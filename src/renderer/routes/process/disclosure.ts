import { useCallback, useState } from 'react';

/** Open/closed (or on/off) flags by id, with a default for ids never touched. */
export function useFlags() {
  const [state, setState] = useState<Readonly<Record<string, boolean>>>({});
  const get = useCallback((id: string, fallback: boolean) => state[id] ?? fallback, [state]);
  const toggle = useCallback(
    (id: string, current: boolean) => setState((s) => ({ ...s, [id]: !current })),
    [],
  );
  const set = useCallback(
    (id: string, value: boolean) => setState((s) => (s[id] === value ? s : { ...s, [id]: value })),
    [],
  );
  return { get, toggle, set };
}
export type Flags = ReturnType<typeof useFlags>;
