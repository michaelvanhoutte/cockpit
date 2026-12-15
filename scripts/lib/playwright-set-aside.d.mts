import type { TestInfo } from '@playwright/test';

/** A test's full name, describe titles joined by ` > `, from `testInfo.titlePath` and `testInfo.file`. */
export function walkName(titlePath: readonly string[], file: string): string;

/** The auto fixture that skips the tests on the set-aside list: `base.extend({ setAside: setAsideFixture })`. */
export const setAsideFixture: [(fixtures: object, use: () => Promise<void>, testInfo: TestInfo) => Promise<void>, { auto: true }];
