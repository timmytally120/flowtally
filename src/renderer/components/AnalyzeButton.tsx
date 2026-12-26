import { useNavigate } from 'react-router';
import { TEST_IDS } from '../../shared/testids';

/**
 * Analyze for an editor's item: opens a new calculation setup that already holds 1 unit
 * of the item's product. The calculation reads the database, so it needs the item saved.
 */
export function AnalyzeButton(props: {
  /** From `analyzeLink`; undefined when the item has no product to calculate. */
  link: string | undefined;
  /** Stored and without unsaved changes. */
  saved: boolean;
  /** Why there is nothing to analyse when `link` is undefined. */
  noProduct: string;
}) {
  const navigate = useNavigate();
  const { link, saved } = props;
  const hint = !saved ? 'Save first' : link === undefined ? props.noProduct : undefined;
  return (
    <button
      type="button"
      className="btn"
      data-testid={TEST_IDS.analyze}
      disabled={hint !== undefined}
      title={hint ?? 'Open a calculation setup for 1 unit of this product'}
      onClick={() => link !== undefined && void navigate(link)}
    >
      Analyze
    </button>
  );
}
