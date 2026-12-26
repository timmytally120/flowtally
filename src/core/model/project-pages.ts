import { GOAL_SCOPE, type GoalScopeFieldId } from './goal-scope';
import { INTERPRETATION, type InterpretationFieldId } from './interpretation';
import type { ProjectPage, ProjectTexts } from './project-fields';

/** The field ids of each page of texts a project has, by the page's change kind. */
export interface ProjectPageFields {
  'goal-scope': GoalScopeFieldId;
  interpretation: InterpretationFieldId;
}

export type ProjectPageKind = keyof ProjectPageFields;

export type ProjectPageTexts<K extends ProjectPageKind> = ProjectTexts<ProjectPageFields[K]>;

export const PROJECT_PAGES: {
  readonly [K in ProjectPageKind]: ProjectPage<ProjectPageFields[K]>;
} = { 'goal-scope': GOAL_SCOPE, interpretation: INTERPRETATION };
