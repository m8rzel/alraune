// Detection of the harnesses (which + --version + login hint). The actual check lives in each adapter's detect();
// this file bundles access for routing and UI.
export { cachedHarness, listHarnesses, refreshHarnesses } from './registry'
export { findBinary, searchPath } from './util'
