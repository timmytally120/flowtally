/**
 * EcoSpold importers: EcoSpold2 (`.spold`, ecoinvent 3 release zips) and EcoSpold1
 * (`.xml`, ecoinvent 2). Documented mapping decisions are in the JSDoc of `convertActivity`
 * (EcoSpold2) and `convertDataset` (EcoSpold1).
 */
export {
  ecospold2Importer,
  convertActivity,
  uncertaintyOf,
  ECOSPOLD2_NAMESPACE,
} from './ecospold2';
export {
  ecospold1Importer,
  convertDataset,
  uncertaintyOf1,
  productName,
  ECOSPOLD1_NAMESPACE,
} from './ecospold1';
