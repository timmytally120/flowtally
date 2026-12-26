import { describe, expect, it } from 'vitest';
import { checkCommitRequest } from './validate';

const target = {
  list: 'Flowtally',
  name: 'Carbon dioxide',
  context: 'Air/(unspecified)',
  unit: 'kg',
};
const good = {
  sessionId: 's',
  library: { name: 'Mini', kind: 'library' },
  decisions: [
    { key: 'k1', action: 'accept', target, factor: 2 },
    { key: 'k2', action: 'reject' },
  ],
};

describe('checkCommitRequest', () => {
  it('accepts a well-formed request and drops unknown fields', () => {
    const r = checkCommitRequest({ ...good, extra: 1 });
    expect(r).toEqual(good);
    expect(r).not.toHaveProperty('extra');
  });

  it('takes the database parameters to replace, as a list of names', () => {
    const replaceDatabaseParameters = ['grid'];
    expect(checkCommitRequest({ ...good, replaceDatabaseParameters })).toEqual({
      ...good,
      replaceDatabaseParameters,
    });
    expect(() => checkCommitRequest({ ...good, replaceDatabaseParameters: 'grid' })).toThrow(
      /must be a list/,
    );
    expect(() => checkCommitRequest({ ...good, replaceDatabaseParameters: [1] })).toThrow(
      /parameter name must be text/,
    );
  });

  it('names what is wrong', () => {
    const bad = (patch: object) => checkCommitRequest({ ...good, ...patch });
    expect(() => checkCommitRequest(null)).toThrow(/expected an object/);
    expect(() => bad({ library: undefined })).toThrow(/choose the library/);
    expect(() => bad({ library: { name: 'x', kind: 'other' } })).toThrow(/library kind/);
    expect(() => bad({ decisions: 'all' })).toThrow(/decisions must be a list/);
    expect(() => bad({ decisions: [{ key: 'k', action: 'maybe' }] })).toThrow(/unknown action/);
    expect(() => bad({ decisions: [{ key: 'k', action: 'accept', factor: '5' }] })).toThrow(
      /positive number/,
    );
    expect(() => bad({ decisions: [{ key: 'k', action: 'accept', factor: 0 }] })).toThrow(
      /positive number/,
    );
    expect(() =>
      bad({ decisions: [{ key: 'k', action: 'accept', target: { ...target, context: 3 } }] }),
    ).toThrow(/target\.context/);
    expect(() =>
      bad({ decisions: [{ key: 'k', action: 'accept', target: { ...target, name: ' ' } }] }),
    ).toThrow(/name is empty/);
  });
});
