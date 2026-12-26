import { useMemo } from 'react';
import { repeatedMethodNames } from '../routes/calculate/setup-helpers';
import { useInvoke } from './hooks';

/**
 * Method names that more than one library has. Screens that name a method add its
 * library only for these, so a method whose name is unique reads as before.
 */
export function useRepeatedMethodNames(): ReadonlySet<string> {
  const methods = useInvoke('method:list', [], [], { refreshOn: 'all' });
  return useMemo(() => repeatedMethodNames(methods.data ?? []), [methods.data]);
}
