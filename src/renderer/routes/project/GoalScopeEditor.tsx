import type { GoalScope, GoalScopeGroup } from '../../../core/model';
import type { GoalScopeDoc } from '../../../shared/dto';
import { TEST_IDS } from '../../../shared/testids';
import { useInvoke } from '../../lib/hooks';
import { invoke } from '../../lib/ipc';
import { useRepeatedMethodNames } from '../../lib/method-names';
import { methodLabel } from '../calculate/setup-helpers';
import {
  type FieldGroup,
  ProjectFieldsEditor,
  ProjectFieldsScreen,
  useProjectParam,
} from './ProjectFieldsEditor';

const GROUPS: readonly (FieldGroup & { group: GoalScopeGroup })[] = [
  { group: 'study', title: 'Study' },
  {
    group: 'goal',
    title: 'Goal',
    intro: 'What the study is for and who it is for (ISO 14044, 4.2.2).',
  },
  {
    group: 'scope',
    title: 'Scope',
    intro: 'What is studied and how (ISO 14044, 4.2.3).',
  },
];

/** A project's goal and scope. */
export function GoalScopeEditor() {
  const libraryId = useProjectParam();
  const doc = useInvoke('goal-scope:get', [{ libraryId: libraryId ?? 0 }], [libraryId], {
    skip: libraryId === undefined,
    refreshOn: ['goal-scope'],
  });
  return (
    <ProjectFieldsScreen
      heading="Goal and scope"
      testId={TEST_IDS.goalScopeEditor}
      libraryId={libraryId}
      doc={doc}
    >
      {(d) => (
        <ProjectFieldsEditor
          key={d.libraryId}
          kind="goal-scope"
          title="the Goal and scope"
          doc={d}
          groups={GROUPS}
          notes={{ impactAssessment: <DefaultMethod doc={d} /> }}
          saveTestId={TEST_IDS.saveGoalScope}
          onSave={(fields: GoalScope) =>
            invoke('goal-scope:save', { libraryId: d.libraryId, fields })
          }
        />
      )}
    </ProjectFieldsScreen>
  );
}

function DefaultMethod({ doc }: { doc: GoalScopeDoc }) {
  const repeated = useRepeatedMethodNames();
  const m = doc.defaultMethod;
  return (
    <span className="muted gs-note">
      Project default method:{' '}
      {m ? (
        <>
          {methodLabel(m, repeated)}
          {m.nwSet && ` / ${m.nwSet}`}
        </>
      ) : (
        'none yet (set it in a calculation setup)'
      )}
    </span>
  );
}
