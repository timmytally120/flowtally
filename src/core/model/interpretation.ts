/**
 * A project's interpretation: general fields first, then the points of ISO 14044 §4.5 that
 * they don't cover.
 */
import { type ProjectField, type ProjectTexts, projectPage } from './project-fields';

export type InterpretationGroup = 'interpretation' | 'iso';

export const INTERPRETATION_FIELDS = [
  { id: 'general', label: 'Interpretation in general', group: 'interpretation', origin: 'study' },
  {
    id: 'consistencyCheck',
    label: 'Consistency check',
    group: 'interpretation',
    origin: 'study',
  },
  {
    id: 'contributionAnalysis',
    label: 'Contribution analysis',
    group: 'interpretation',
    origin: 'study',
  },
  { id: 'anomalies', label: 'Anomalies', group: 'interpretation', origin: 'study' },
  {
    id: 'mismatches',
    label: 'Mismatches between inventory and impact assessment',
    group: 'interpretation',
    origin: 'study',
  },
  { id: 'summary', label: 'Summary of results', group: 'interpretation', origin: 'study' },
  {
    id: 'goalScopeValidity',
    label: 'Validity of the goal and scope choices',
    group: 'interpretation',
    origin: 'study',
  },
  {
    id: 'methodAppropriateness',
    label: 'Suitability of the impact assessment method',
    group: 'interpretation',
    origin: 'study',
  },
  {
    id: 'uncertainties',
    label: 'Main uncertainties in data and model',
    group: 'interpretation',
    origin: 'study',
  },
  {
    id: 'conclusions',
    label: 'Conclusions and recommendations',
    group: 'interpretation',
    origin: 'study',
  },
  // ISO 14044 §4.5: what the fields above don't name.
  { id: 'significantIssues', label: 'Significant issues', group: 'iso', origin: 'iso' },
  { id: 'completenessCheck', label: 'Completeness check', group: 'iso', origin: 'iso' },
  { id: 'sensitivityCheck', label: 'Sensitivity check', group: 'iso', origin: 'iso' },
  { id: 'limitations', label: 'Limitations', group: 'iso', origin: 'iso' },
] as const satisfies readonly Omit<ProjectField<InterpretationGroup>, 'input'>[];

export type InterpretationFieldId = (typeof INTERPRETATION_FIELDS)[number]['id'];

/** A project's interpretation: only fields with text are present. */
export type Interpretation = ProjectTexts<InterpretationFieldId>;

/** Every field takes several lines of text. */
export const INTERPRETATION = projectPage<InterpretationFieldId>(
  'interpretation',
  INTERPRETATION_FIELDS.map((f) => ({ ...f, input: 'text' as const })),
);
