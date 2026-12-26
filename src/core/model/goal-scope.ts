/**
 * A project's goal and scope: general facts about the study, then the elements ISO 14044 §4.2 asks
 * for.
 */
import { type ProjectField, type ProjectTexts, projectPage } from './project-fields';

export type GoalScopeGroup = 'study' | 'goal' | 'scope';

export const GOAL_SCOPE_FIELDS = [
  // Study
  { id: 'date', label: 'Date', group: 'study', input: 'date', origin: 'study' },
  { id: 'author', label: 'Author', group: 'study', input: 'line', origin: 'study' },
  {
    id: 'lcaType',
    label: 'LCA type',
    group: 'study',
    input: 'choice',
    origin: 'study',
    // The default, Unspecified, is the empty value.
    choices: [
      { value: '', label: 'Unspecified' },
      ...[
        'Screening for internal use',
        'Full study for internal use',
        'Published product declaration',
        'Published comparison',
      ].map((t) => ({ value: t, label: t })),
    ],
  },
  { id: 'comment', label: 'Comment', group: 'study', input: 'text', origin: 'study' },
  // Goal (ISO 14044 §4.2.2)
  { id: 'goal', label: 'Goal', group: 'goal', input: 'text', origin: 'study' },
  {
    id: 'intendedApplication',
    label: 'Intended application',
    group: 'goal',
    input: 'text',
    origin: 'iso',
  },
  { id: 'reason', label: 'Reason for the study', group: 'goal', input: 'text', origin: 'study' },
  {
    id: 'intendedAudience',
    label: 'Intended audience',
    group: 'goal',
    input: 'text',
    origin: 'iso',
  },
  {
    id: 'comparativeAssertion',
    label: 'Comparative assertion disclosed to the public',
    group: 'goal',
    input: 'choice',
    origin: 'iso',
    choices: [
      { value: '', label: 'Not stated' },
      { value: 'yes', label: 'Yes' },
      { value: 'no', label: 'No' },
    ],
  },
  { id: 'commissioner', label: 'Commissioner', group: 'goal', input: 'line', origin: 'study' },
  {
    id: 'interestedParty',
    label: 'Interested party',
    group: 'goal',
    input: 'line',
    origin: 'study',
  },
  { id: 'practitioner', label: 'Practitioner', group: 'goal', input: 'line', origin: 'study' },
  // Scope (ISO 14044 §4.2.3)
  {
    id: 'productSystem',
    label: 'Product system and its functions',
    group: 'scope',
    input: 'text',
    origin: 'iso',
  },
  {
    id: 'functionalUnit',
    label: 'Functional unit',
    group: 'scope',
    input: 'text',
    origin: 'study',
  },
  {
    id: 'referenceFlows',
    label: 'Reference flows',
    group: 'scope',
    input: 'text',
    origin: 'study',
  },
  {
    id: 'alternativeScenarios',
    label: 'Alternative scenarios',
    group: 'scope',
    input: 'text',
    origin: 'study',
  },
  { id: 'systemBoundary', label: 'System boundary', group: 'scope', input: 'text', origin: 'iso' },
  {
    id: 'allocation',
    label: 'Allocation procedures',
    group: 'scope',
    input: 'text',
    origin: 'iso',
  },
  {
    id: 'impactAssessment',
    label: 'Impact categories and LCIA method',
    group: 'scope',
    input: 'text',
    origin: 'iso',
  },
  {
    id: 'dataQuality',
    label: 'Data and data quality requirements',
    group: 'scope',
    input: 'text',
    origin: 'iso',
  },
  {
    id: 'assumptions',
    label: 'Assumptions and value choices',
    group: 'scope',
    input: 'text',
    origin: 'iso',
  },
  { id: 'limitations', label: 'Limitations', group: 'scope', input: 'text', origin: 'iso' },
  { id: 'criticalReview', label: 'Critical review', group: 'scope', input: 'text', origin: 'iso' },
  {
    id: 'reportFormat',
    label: 'Type and format of the report',
    group: 'scope',
    input: 'line',
    origin: 'iso',
  },
] as const satisfies readonly ProjectField<GoalScopeGroup>[];

export type GoalScopeFieldId = (typeof GOAL_SCOPE_FIELDS)[number]['id'];

/** A project's goal and scope: only fields with text are present. */
export type GoalScope = ProjectTexts<GoalScopeFieldId>;

export const GOAL_SCOPE = projectPage<GoalScopeFieldId>('goal and scope', GOAL_SCOPE_FIELDS);
