import { describe, expect, it } from 'vitest';
import { classifyContext, nativeSubCompartment } from './contexts';

describe('context crosswalk', () => {
  it.each([
    // FEDEFL (USLCI writes it behind "Elementary flows/")
    ['Elementary flows/emission/air', 'air', '(unspecified)', 'fedefl'],
    ['emission/water/fresh water body', 'water', 'fresh water body', 'fedefl'],
    ['Elementary flows/emission/ground', 'soil', '(unspecified)', 'fedefl'],
    ['Elementary flows/resource/ground', 'raw', 'ground', 'fedefl'],
    ['resource/biotic', 'raw', 'biotic', 'fedefl'],
    // openLCA reference flows
    [
      'Elementary flows/Emission to air/high population density',
      'air',
      'high population density',
      'openLCA',
    ],
    ['Elementary flows/Emission to water/unspecified', 'water', '(unspecified)', 'openLCA'],
    ['Elementary flows/Resource/in ground', 'raw', 'in ground', 'openLCA'],
    // ILCD / EF
    ['Emissions/Emissions to air/Emissions to air, unspecified', 'air', '(unspecified)', 'ilcd'],
    [
      'Emissions/Emissions to water/Emissions to sea water',
      'water',
      'Emissions to sea water',
      'ilcd',
    ],
    [
      'Resources/Resources from ground/Non-renewable element resources from ground',
      'raw',
      'Resources from ground/Non-renewable element resources from ground',
      'ilcd',
    ],
    ['Land use/Land occupation', 'raw', 'Land use/Land occupation', 'ilcd'],
    // ecoinvent
    ['air/urban air close to ground', 'air', 'urban air close to ground', 'ecoinvent'],
    ['natural resource/in ground', 'raw', 'in ground', 'ecoinvent'],
    ['soil/agricultural', 'soil', 'agricultural', 'ecoinvent'],
    // the app's own
    ['Air/low. pop.', 'air', 'low. pop.', 'native'],
    ['Raw/in ground', 'raw', 'in ground', 'native'],
    ['Emissions to water', 'water', '(unspecified)', 'native'],
  ])('%s', (context, compartment, sub, style) => {
    expect(classifyContext(context)).toEqual({ compartment, subCompartment: sub, style });
  });

  it.each([
    ['Elementary flows/emission/non-FEDEFL/water/fresh water body', 'water', 'fresh water body'],
    ['Elementary flows/emission/non-FEDEFL/ground/human-dominated', 'soil', 'human-dominated'],
    ['Elementary flows/emission/non-FEDEFL/economic', 'economic', '(unspecified)'],
    ['Elementary flows/resource/non-FEDEFL/ground/subterranean', 'raw', 'ground/subterranean'],
    ['Elementary flows/Immaterial emission/unspecified', 'non-material', '(unspecified)'],
    ['Elementary flows/Economic/unspecified', 'economic', '(unspecified)'],
    ['Elementary flows/Economic factor/unspecified', 'economic', '(unspecified)'],
    ['Elementary flows/Inventory indicator/waste', 'waste', '(unspecified)'],
  ])('places %s', (context, compartment, sub) => {
    expect(classifyContext(context)).toMatchObject({ compartment, subCompartment: sub });
  });

  it('leaves unknown contexts without a compartment', () => {
    expect(classifyContext('Elementary flows/emission/non-FEDEFL').compartment).toBeUndefined();
    expect(classifyContext('Ecosystem Services')).toEqual({ subCompartment: 'Ecosystem Services' });
    expect(classifyContext('Other elementary flows').compartment).toBeUndefined();
  });

  it('reads EcoSpold1 resources with the ecoinvent hint', () => {
    expect(classifyContext(['resource', 'in ground'], 'ecoinvent')).toEqual({
      compartment: 'raw',
      subCompartment: 'in ground',
      style: 'ecoinvent',
    });
  });

  it('translates sub-compartments to native wording where clear', () => {
    expect(nativeSubCompartment('urban air close to ground')).toBe('high. pop.');
    expect(nativeSubCompartment('Emissions to sea water')).toBe('ocean');
    expect(
      nativeSubCompartment('Resources from ground/Non-renewable element resources from ground'),
    ).toBe('in ground');
    expect(nativeSubCompartment('unspecified')).toBe('(unspecified)');
    expect(nativeSubCompartment('somewhere else')).toBeUndefined();
  });
});

describe('openLCA unmapped elementary flows', () => {
  const U = 'Elementary flows/Unmapped Elementary flows/';
  const G = U + 'Gabi flows/';
  it.each([
    [U + 'Emission to Soil unmapped/agricultural unmapped', 'soil', 'agricultural'],
    [U + 'Emission to Soil unmapped/unspecified unmapped', 'soil', '(unspecified)'],
    [
      U + 'Emission to air unmapped/high population density unmapped',
      'air',
      'high population density',
    ],
    [
      U + 'Emission to air unmapped/low population density, long-term unmapped',
      'air',
      'low population density, long-term',
    ],
    [U + 'Emission to air unmapped/unspecified unmapped', 'air', '(unspecified)'],
    [U + 'Emission to water unmapped/ground water unmapped', 'water', 'ground water'],
    [U + 'Emission to water unmapped/river unmapped', 'water', 'river'],
    [U + 'Resource unmapped', 'raw', '(unspecified)'],
    [U + 'Resource unmapped/biotic unmapped', 'raw', 'biotic'],
    [U + 'Resource unmapped/fossil- unmapped', 'raw', 'fossil-'],
    [U + 'Resource unmapped/in ground unmapped', 'raw', 'in ground'],
    [U + 'Resource unmapped/land unmapped', 'raw', 'land'],
    [U + 'final-waste-flow unmapped/unspecified unmapped', 'waste', '(unspecified)'],
    [U + 'non-material unmapped/unspecified unmapped', 'non-material', '(unspecified)'],
    [
      G +
        'Mapped flows/Emissions unmapped - Gabi/Emissions to air unmapped - Gabi/Heavy metals to air',
      'air',
      '(unspecified)',
    ],
    [
      G +
        'Mapped flows/Emissions unmapped - Gabi/Emissions to water unmapped - Gabi/ecoinvent long-term to fresh water',
      'water',
      '(unspecified)',
    ],
    [
      G + 'Mapped flows/Energy carriers and technologies - Gabi/Crude oil - Gabi',
      'raw',
      '(unspecified)',
    ],
    [
      G + 'Mapped flows/Resources unmapped - Gabi/Resources from water unmapped - Gabi',
      'raw',
      '(unspecified)',
    ],
    [G + 'Unmapped flows/Deposited or treated waste - Gabi', 'waste', '(unspecified)'],
    [G + 'Unmapped flows/Emission output to atmosphere - Gabi', 'air', '(unspecified)'],
    [G + 'Unmapped flows/Emission output to freshwater - Gabi', 'water', '(unspecified)'],
    [
      G + 'Unmapped flows/Resource water needed during mine operations - Gabi',
      'raw',
      '(unspecified)',
    ],
  ])('places %s', (context, compartment, sub) => {
    expect(classifyContext(context)).toEqual({
      compartment,
      subCompartment: sub,
      style: 'openLCA',
    });
  });

  it('leaves "others unmapped" without a compartment', () => {
    const c = classifyContext('Elementary flows/Unmapped Elementary flows/others unmapped');
    expect(c.compartment).toBeUndefined();
    expect(c.subCompartment).toBe('Elementary flows/Unmapped Elementary flows/others unmapped');
  });
});
