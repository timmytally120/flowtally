import { describe, expect, it } from 'vitest';
import { openItemOf, selectedNodeId } from './explorer-nodes';

describe('route helpers', () => {
  it('maps the open route to a tree node id', () => {
    expect(selectedNodeId('/explorer/process/12')).toBe('p:12');
    expect(selectedNodeId('/explorer/stage/3')).toBe('s:3');
    expect(selectedNodeId('/explorer/parameters/2')).toBe('params:2');
    expect(selectedNodeId('/explorer/database-parameters')).toBe('database-parameters');
    expect(selectedNodeId('/explorer/goal-scope/5')).toBe('goal-scope:5');
    expect(selectedNodeId('/explorer/project-libraries/5')).toBe('project-libraries:5');
    expect(selectedNodeId('/explorer/interpretation/5')).toBe('interpretation:5');
    expect(selectedNodeId('/explorer/process/new')).toBeUndefined();
    expect(selectedNodeId('/explorer')).toBeUndefined();
  });
  it('finds the open process or stage', () => {
    expect(openItemOf('/explorer/process/12')).toEqual({ kind: 'process', id: 12 });
    expect(openItemOf('/explorer/stage/4/')).toEqual({ kind: 'stage', id: 4 });
    expect(openItemOf('/explorer/parameters/2')).toBeUndefined();
    expect(openItemOf('/explorer/goal-scope/2')).toBeUndefined();
    expect(openItemOf('/explorer/project-libraries/2')).toBeUndefined();
    expect(openItemOf('/explorer/interpretation/2')).toBeUndefined();
  });
});
