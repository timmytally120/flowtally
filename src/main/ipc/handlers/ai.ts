/**
 * The assistant (`ai:*`). Every error the renderer gets passes the redactor, and no response
 * carries the key.
 */
import * as v from '../../ai/validate';
import { handle } from '../handle';
import type { HandlerDeps } from '../deps';

export function registerAiHandlers(deps: HandlerDeps): void {
  const { isTrustedSender, ai } = deps;
  const safe = async <T>(fn: () => T | Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      throw ai.safeError(e);
    }
  };

  handle('ai:status', isTrustedSender, () => ai.status());
  handle('ai:settings', isTrustedSender, (r) => safe(() => ai.updateSettings(v.checkSettings(r))));
  handle('ai:setKey', isTrustedSender, (r) =>
    safe(() => {
      const { provider, key } = v.checkKeyRequest(r);
      return ai.setKey(provider, key);
    }),
  );
  handle('ai:clearKey', isTrustedSender, (r) =>
    safe(() => ai.clearKey(v.checkProvider((r as { provider?: unknown } | undefined)?.provider))),
  );
  handle('ai:testKey', isTrustedSender, (r) =>
    safe(() => ai.testKey(v.checkProvider((r as { provider?: unknown } | undefined)?.provider))),
  );
  handle('ai:models', isTrustedSender, (r) =>
    safe(() => ai.models(v.checkProvider((r as { provider?: unknown } | undefined)?.provider))),
  );
  handle('ai:suggestMappings', isTrustedSender, (r) => safe(() => ai.suggest(v.checkSuggest(r))));
  handle('ai:ask', isTrustedSender, (r) => safe(() => ai.ask(v.checkAsk(r))));
  handle('ai:cancel', isTrustedSender, (r) =>
    safe(() => ai.cancel(v.checkFeature((r as { feature?: unknown } | undefined)?.feature))),
  );
  handle('ai:decide', isTrustedSender, (r) => safe(() => ai.decide(v.checkDecide(r))));
  handle('ai:activity', isTrustedSender, (r) => safe(() => ai.activity(v.checkPage(r))));
  handle('ai:usage', isTrustedSender, () => safe(() => ai.usage()));
}
