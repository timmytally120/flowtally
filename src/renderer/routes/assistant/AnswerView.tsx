import { Link } from 'react-router';
import type { AiAnswer, AiDecideResult } from '../../../shared/dto';
import { LINKS, TEST_IDS } from '../../../shared/testids';
import { formatRunCost } from '../../lib/ai-format';
import {
  decisionText,
  proposalDetail,
  proposalSummary,
  stripBullet,
  statusMessage,
} from './assistant-helpers';

type Node = string | JSX.Element;

/** Answer text with process links; plain text only, list-looking lines become list items. */
export function AnswerText({ answer }: { answer: AiAnswer }) {
  // Cut the segments into lines; a link stays on the line it appears in.
  const lines: Node[][] = [[]];
  answer.segments.forEach((seg, i) => {
    if (seg.type === 'process') {
      const pr = seg.process;
      lines[lines.length - 1]?.push(
        <Link key={i} to={LINKS.process(pr.id)} data-testid={TEST_IDS.assistantProcessLink}>
          {pr.name + ' [' + pr.library + ']'}
        </Link>,
      );
      return;
    }
    seg.text.split(/\r?\n/).forEach((part, n) => {
      if (n > 0) lines.push([]);
      if (part !== '') lines[lines.length - 1]?.push(part);
    });
  });

  const out: JSX.Element[] = [];
  let items: JSX.Element[] = [];
  const flushItems = () => {
    if (items.length > 0) out.push(<ul key={'u' + out.length}>{items}</ul>);
    items = [];
  };
  lines.forEach((nodes, n) => {
    if (nodes.length === 0) {
      flushItems();
      return;
    }
    const first = nodes[0];
    const bullet = typeof first === 'string' ? stripBullet(first) : undefined;
    if (bullet !== undefined) {
      items.push(<li key={n}>{[bullet, ...nodes.slice(1)]}</li>);
      return;
    }
    flushItems();
    out.push(<p key={'p' + n}>{nodes}</p>);
  });
  flushItems();
  return <div className="asst-answer-text">{out}</div>;
}

/** The status note and usage line under an answer. */
export function AnswerFooter({ answer }: { answer: AiAnswer }) {
  const note = statusMessage(answer.status, answer.message);
  return (
    <>
      {note && (
        <div className="banner" role="status">
          {note}
        </div>
      )}
      <p className="muted asst-usage" data-testid={TEST_IDS.assistantUsage}>
        {formatRunCost(answer.usage, answer.costUsd)}
      </p>
    </>
  );
}

/** Proposals from a map-gaps run, with Accept and Reject. */
export function ProposalList({
  answer,
  decisions,
  busyId,
  onDecide,
}: {
  answer: AiAnswer;
  decisions: Record<string, AiDecideResult>;
  busyId?: string;
  onDecide: (proposalId: string, action: 'accept' | 'reject') => void;
}) {
  if (answer.proposals.length === 0) return null;
  return (
    <ul className="asst-proposals">
      {answer.proposals.map((p) => {
        const d = decisions[p.id];
        return (
          <li key={p.id} className="asst-proposal" data-testid={TEST_IDS.assistantProposal}>
            <div className="asst-proposal-head">{proposalSummary(p)}</div>
            <div className="muted">{proposalDetail(p)}</div>
            <div className="asst-rationale">{p.rationale}</div>
            {d ? (
              <div className="asst-decision" role="status">
                {decisionText({ decision: d.decision })}
              </div>
            ) : (
              <div className="toolbar asst-proposal-actions">
                <button
                  type="button"
                  className="btn btn-small btn-primary"
                  disabled={busyId === p.id}
                  data-testid={TEST_IDS.assistantProposalAccept}
                  onClick={() => onDecide(p.id, 'accept')}
                >
                  Accept
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  disabled={busyId === p.id}
                  data-testid={TEST_IDS.assistantProposalReject}
                  onClick={() => onDecide(p.id, 'reject')}
                >
                  Reject
                </button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
