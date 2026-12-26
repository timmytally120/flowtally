import type { Interpretation, InterpretationGroup } from '../../../core/model';
import { TEST_IDS } from '../../../shared/testids';
import { useInvoke } from '../../lib/hooks';
import { invoke } from '../../lib/ipc';
import {
  type FieldGroup,
  ProjectFieldsEditor,
  ProjectFieldsScreen,
  useProjectParam,
} from './ProjectFieldsEditor';

const GROUPS: readonly (FieldGroup & { group: InterpretationGroup })[] = [
  {
    group: 'interpretation',
    title: 'Interpretation',
    intro: 'What the results mean for the goal and scope of the study.',
  },
  {
    group: 'iso',
    title: 'More points from ISO 14044',
    intro: 'What ISO 14044, 4.5 asks for besides the points above.',
  },
];

/** A project's interpretation. */
export function InterpretationEditor() {
  const libraryId = useProjectParam();
  const doc = useInvoke('interpretation:get', [{ libraryId: libraryId ?? 0 }], [libraryId], {
    skip: libraryId === undefined,
    refreshOn: ['interpretation'],
  });
  return (
    <ProjectFieldsScreen
      heading="Interpretation"
      testId={TEST_IDS.interpretationEditor}
      libraryId={libraryId}
      doc={doc}
    >
      {(d) => (
        <ProjectFieldsEditor
          key={d.libraryId}
          kind="interpretation"
          title="the Interpretation"
          doc={d}
          groups={GROUPS}
          saveTestId={TEST_IDS.saveInterpretation}
          onSave={(fields: Interpretation) =>
            invoke('interpretation:save', { libraryId: d.libraryId, fields })
          }
        />
      )}
    </ProjectFieldsScreen>
  );
}
