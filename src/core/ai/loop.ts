import { systemPrompt, taskMessage } from './prompts';
import { toolsFor } from './tools';
import {
  parseGetProcess,
  parseProposeMapping,
  parseSearchProcesses,
  parseSearchSubstances,
} from './validate';
import {
  addUsage,
  AiProviderError,
  ZERO_USAGE,
  type AiCheckedProposal,
  type AiDataPort,
  type AiEffort,
  type AiMessage,
  type AiProvider,
  type AiRunOptions,
  type AiRunOutcome,
  type AiTask,
  type AiToolCall,
  type AiToolResult,
  type AiUsage,
} from './types';

const DEFAULT_MAX_ITERATIONS = 12;
const DEFAULT_TOKEN_CAP = 400_000;
const MAX_OUTPUT_TOKENS = 16_000;
const RESULT_CHAR_CAP = 20_000;
const SEARCH_LIMIT = 20;

const EFFORT: Record<AiTask['feature'], AiEffort> = {
  suggest: 'medium',
  search: 'low',
  equivalents: 'medium',
  'map-gaps': 'medium',
};

function totalTokens(u: AiUsage): number {
  return u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens;
}

function capResult(json: string): string {
  if (json.length <= RESULT_CHAR_CAP) return json;
  return `${json.slice(0, RESULT_CHAR_CAP)}\n[truncated: the result was longer than ${RESULT_CHAR_CAP} characters]`;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Run a feature's tool loop: ask the model, run the tools it calls against the read-only port,
 * and repeat until it answers or a limit is reached. Never throws; failures become the status.
 */
export async function runAgent(
  provider: AiProvider,
  port: AiDataPort,
  task: AiTask,
  opts: AiRunOptions,
): Promise<AiRunOutcome> {
  const maxIterations = opts.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const tokenCap = opts.tokenCap ?? DEFAULT_TOKEN_CAP;
  const { signal } = opts;
  const system = systemPrompt(task.feature);
  const tools = toolsFor(task.feature);
  const messages: AiMessage[] = [{ role: 'user', text: taskMessage(task) }];
  const proposals = new Map<string, AiCheckedProposal>();
  const processIds: number[] = [];
  let usage: AiUsage = ZERO_USAGE;
  let iterations = 0;
  let model = opts.model;

  const step = (label: string): void => opts.onStep?.({ iteration: iterations, label, usage });
  const noteProcess = (id: number): void => {
    if (!processIds.includes(id)) processIds.push(id);
  };
  const outcome = (
    status: AiRunOutcome['status'],
    text: string,
    message?: string,
  ): AiRunOutcome => ({
    status,
    text,
    proposals: [...proposals.values()],
    processIds,
    usage,
    iterations,
    model,
    ...(message !== undefined ? { message } : {}),
  });

  const runTool = async (call: AiToolCall): Promise<AiToolResult> => {
    const ok = (value: unknown): AiToolResult => ({
      toolCallId: call.id,
      content: capResult(JSON.stringify(value)),
    });
    const bad = (message: string): AiToolResult => ({
      toolCallId: call.id,
      content: message,
      isError: true,
    });
    const allowed = tools.some((t) => t.name === call.name);
    if (!allowed) return bad(`Unknown tool "${call.name}".`);
    try {
      switch (call.name) {
        case 'search_processes': {
          const p = parseSearchProcesses(call.input);
          if (!p.ok) return bad(p.error);
          step(`Searching processes: "${p.value.query}"`);
          const hits = await port.searchProcesses(p.value.query, SEARCH_LIMIT);
          for (const h of hits) noteProcess(h.id);
          return ok(hits);
        }
        case 'search_substances': {
          const p = parseSearchSubstances(call.input);
          if (!p.ok) return bad(p.error);
          step(
            p.value.within === 'method'
              ? `Searching the method's flows: "${p.value.query}"`
              : `Searching substances: "${p.value.query}"`,
          );
          return ok(
            await port.searchSubstances(p.value.query, {
              within: p.value.within,
              limit: SEARCH_LIMIT,
            }),
          );
        }
        case 'get_process': {
          const p = parseGetProcess(call.input);
          if (!p.ok) return bad(p.error);
          step(`Reading process #${p.value.processId}`);
          const brief = await port.getProcess(p.value.processId);
          noteProcess(brief.id);
          return ok(brief);
        }
        case 'get_method_coverage': {
          if (task.feature !== 'map-gaps') return bad('Method coverage is not available here.');
          step('Checking method coverage');
          return ok(await port.methodCoverage(task.methodId, task.libraryId));
        }
        case 'propose_mapping': {
          const p = parseProposeMapping(call.input);
          if (!p.ok) return bad(p.error);
          const n = p.value.proposals.length;
          step(`Checking ${n} proposal${n === 1 ? '' : 's'}`);
          const checks = await port.checkProposals(p.value.proposals);
          for (const c of checks) {
            if (c.ok && c.proposal) proposals.set(c.sourceKey, c.proposal);
          }
          return ok(checks.map((c) => ({ source_key: c.sourceKey, ok: c.ok, errors: c.errors })));
        }
        default:
          return bad(`Unknown tool "${call.name}".`);
      }
    } catch (e) {
      return bad(errorMessage(e));
    }
  };

  try {
    for (;;) {
      if (signal?.aborted) return outcome('cancelled', '');
      if (totalTokens(usage) >= tokenCap) {
        return outcome('limit', '', 'The token limit for this run was reached.');
      }
      if (iterations >= maxIterations) {
        return outcome('limit', '', 'The step limit for this run was reached.');
      }
      iterations++;
      step('Asking the model');
      const res = await provider.runTurn(
        {
          model: opts.model,
          system,
          tools,
          messages,
          effort: EFFORT[task.feature],
          maxTokens: MAX_OUTPUT_TOKENS,
        },
        signal,
      );
      usage = addUsage(usage, res.usage);
      model = res.model || model;
      if (signal?.aborted) return outcome('cancelled', res.text);
      step('Asking the model');

      if (res.stopReason === 'refusal') {
        const message = res.refusal ?? 'The model declined this request.';
        return outcome('refused', res.text, message);
      }
      if (res.stopReason === 'max_tokens') {
        return outcome('limit', res.text, 'The answer was cut off at the output limit.');
      }
      const assistant: AiMessage = {
        role: 'assistant',
        text: res.text,
        toolCalls: res.toolCalls,
        providerContent: res.providerContent,
      };
      if (res.stopReason === 'pause') {
        messages.push(assistant);
        continue;
      }
      if (res.toolCalls.length === 0) return outcome('ok', res.text);

      messages.push(assistant);
      const toolResults: AiToolResult[] = [];
      for (const call of res.toolCalls) {
        if (signal?.aborted) return outcome('cancelled', res.text);
        toolResults.push(await runTool(call));
      }
      messages.push({ role: 'user', toolResults });
    }
  } catch (e) {
    if (signal?.aborted || (e instanceof AiProviderError && e.kind === 'cancelled')) {
      return outcome('cancelled', '');
    }
    return outcome('error', '', errorMessage(e));
  }
}
