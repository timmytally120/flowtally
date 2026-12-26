/**
 * The assistant's `propose_mapping` checks: a proposal is kept only when its
 * source is a flow of the task, its target is a flow of the method, the pair was not rejected
 * before and the units convert (or the model gave a factor). Pure; the messages are phrased for
 * the model to fix its proposal.
 */
import type { AiCheckedProposal, AiProposalCheck, AiProposalInput } from '../ai/types';
import type { UnitTable } from '../model';
import type { FlowDescriptor } from './descriptors';
import { unitFactor } from './match';
import { reviewFlow } from './review';

export interface AiCheckContext {
  /** The flows the task is about, by the key the model was given. */
  readonly sources: ReadonlyMap<string, FlowDescriptor>;
  /** The flows of the method (the only valid targets). */
  readonly targets: readonly FlowDescriptor[];
  readonly units: UnitTable;
  /** Pairs a person rejected before. */
  readonly isRejected?: (source: FlowDescriptor, target: FlowDescriptor) => boolean;
}

const norm = (s: string): string => s.trim().toLowerCase();

/** Bounds for a factor the model gives between units that don't convert. */
const MIN_FACTOR = 1e-12;
const MAX_FACTOR = 1e12;

const SEARCH_HINT =
  'Search the method with search_substances (within "method") and copy a result exactly.';

function findTarget(
  input: AiProposalInput['target'],
  targets: readonly FlowDescriptor[],
): { target?: FlowDescriptor; error?: string } {
  const inList = (t: FlowDescriptor) => input.list === undefined || t.list === input.list;
  if (input.uuid !== undefined && input.uuid.trim() !== '') {
    const u = norm(input.uuid);
    const hit = targets.find((t) => t.uuid !== undefined && norm(t.uuid) === u && inList(t));
    if (hit) return { target: hit };
    return { error: `The target uuid ${input.uuid} is not a flow of the method. ${SEARCH_HINT}` };
  }
  const name = norm(input.name);
  const context = norm(input.context);
  const byNameContext = targets.filter(
    (t) => inList(t) && norm(t.name) === name && norm(t.context) === context,
  );
  const exact = byNameContext.find((t) => t.unit === input.unit.trim());
  if (exact) return { target: exact };
  if (byNameContext.length > 0) {
    const units = [...new Set(byNameContext.map((t) => t.unit))].join(', ');
    return {
      error:
        `"${input.name}" (${input.context}) is in the method with unit ${units}, not ` +
        `${input.unit}. Use that unit.`,
    };
  }
  return {
    error: `No flow "${input.name}" (${input.context}, ${input.unit}) in the method. ${SEARCH_HINT}`,
  };
}

/** Checks the model's proposals; the result has one entry per input, in order. */
export function checkAiProposals(
  inputs: readonly AiProposalInput[],
  ctx: AiCheckContext,
): AiProposalCheck[] {
  return inputs.map((input): AiProposalCheck => {
    const sourceKey = input.sourceKey;
    const refuse = (error: string): AiProposalCheck => ({ sourceKey, ok: false, errors: [error] });
    const source = ctx.sources.get(sourceKey);
    if (!source) {
      return refuse(`Unknown source_key ${sourceKey}; use a key from the task.`);
    }
    const found = findTarget(input.target, ctx.targets);
    if (!found.target) return refuse(found.error ?? 'Unknown target.');
    const target = found.target;
    if (ctx.isRejected?.(source, target)) {
      return refuse(
        `The user rejected this pair before: "${source.name}" to "${target.name}". Propose another target or none.`,
      );
    }
    // Units that convert decide the factor; the model's own factor is only for units that don't
    // (e.g. a mass flow to a volume flow), so it can't contradict the unit table.
    let factor: number;
    const f = unitFactor(source.unit, target.unit, ctx.units);
    if (f !== undefined) {
      if (input.factor !== undefined && Math.abs(input.factor - f) > 1e-9 * Math.abs(f)) {
        return refuse(
          `The units ${source.unit} and ${target.unit} convert with factor ${f}; ` +
            'send factor null (it is applied by itself).',
        );
      }
      factor = f;
    } else if (input.factor === undefined) {
      return refuse(
        `The units ${source.unit} and ${target.unit} don't convert; give factor ` +
          `(amount in ${target.unit} per 1 ${source.unit}).`,
      );
    } else if (
      !Number.isFinite(input.factor) ||
      !(input.factor >= MIN_FACTOR && input.factor <= MAX_FACTOR)
    ) {
      return refuse(`The factor must be a number from ${MIN_FACTOR} to ${MAX_FACTOR}.`);
    } else {
      factor = input.factor;
    }
    const proposal: AiCheckedProposal = {
      sourceKey,
      source: reviewFlow(source),
      target: reviewFlow(target),
      factor,
      condition: input.condition,
      confidence: input.confidence,
      rationale: input.rationale,
    };
    return { sourceKey, ok: true, errors: [], proposal };
  });
}
