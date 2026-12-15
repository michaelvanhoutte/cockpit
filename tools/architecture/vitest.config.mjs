import { sessionRunReporter } from '../../scripts/lib/vitest-session-reporter.mjs';
import { setAsidePlugin } from '../../scripts/lib/vitest-set-aside.mjs';

export default { plugins: [setAsidePlugin()], test: { reporters: ['default', sessionRunReporter] } };
