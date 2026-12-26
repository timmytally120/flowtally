import { useEffect, useState } from 'react';
import type { AiStatus } from '../../shared/dto';
import { useEvent } from './hooks';
import { invoke } from './ipc';

/**
 * The assistant's setup as main reports it (`ai:status`, kept current by the `ai:status` event).
 * `undefined` until the first answer; AI controls stay hidden unless `ready`.
 */
export function useAiStatus(): AiStatus | undefined {
  const [status, setStatus] = useState<AiStatus>();
  useEffect(() => {
    let live = true;
    invoke('ai:status')
      .then((s) => {
        if (live) setStatus(s);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  useEvent('ai:status', setStatus);
  return status;
}

/** True when AI controls should be shown. */
export function useAiReady(): boolean {
  return useAiStatus()?.ready === true;
}
