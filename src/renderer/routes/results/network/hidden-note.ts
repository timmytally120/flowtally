import type { NetworkDto } from '../../../../shared/dto';

const processes = (n: number) => `${n} ${n === 1 ? 'process' : 'processes'}`;

/** The line above the network: how many processes are hidden and why, and what dashed boxes are. */
export function hiddenNote(
  d: Pick<NetworkDto, 'nodes' | 'hiddenByCutoff' | 'hiddenByMaxNodes'>,
): string | undefined {
  const { hiddenByCutoff: cutoff, hiddenByMaxNodes: max } = d;
  const connectors = d.nodes.filter((n) => n.connector).length;
  const parts: string[] = [];
  if (cutoff > 0 && max > 0) {
    parts.push(`${processes(cutoff + max)} hidden: ${cutoff} by the cut-off, ${max} by Max nodes`);
  } else if (cutoff > 0) parts.push(`${processes(cutoff)} hidden by the cut-off`);
  else if (max > 0) parts.push(`${processes(max)} hidden by Max nodes`);
  if (connectors > 0) {
    parts.push(
      `${processes(connectors)} with a dashed outline shown only to link the others to the top`,
    );
  }
  return parts.length > 0 ? parts.join('. ') : undefined;
}
