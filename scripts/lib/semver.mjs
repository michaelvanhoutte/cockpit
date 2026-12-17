//
// The few version rules the nightly dependency fixes need ("Open one pull
// request a night with every fix that can be applied, and list the rest",
// issue 2420), written out here because that job installs nothing and so has no
// `semver` package to ask. Two kinds of range are read: an advisory's
// (`>= 7.0.0, < 7.1.1`, every comparator must hold) and a package's own
// (`^4.1.0 || ~5.2`, as npm reads it). Pure: strings in, answers out.
//

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** `{ major, minor, patch, pre }` of a version, or `null` for text that is not one. */
export function parseVersion(text) {
  const match = VERSION.exec(String(text ?? '').trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] ? match[4].split('.') : [] };
}

const comparePre = (a, b) => {
  if (a.length === 0 || b.length === 0) return a.length === 0 ? (b.length === 0 ? 0 : 1) : -1;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    const numeric = /^\d+$/.test(a[i]) && /^\d+$/.test(b[i]);
    if (numeric && Number(a[i]) !== Number(b[i])) return Number(a[i]) < Number(b[i]) ? -1 : 1;
    if (!numeric && a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
};

/** -1, 0 or 1; a prerelease is lower than its release. A text that is no version sorts lowest. */
export function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return a ? 1 : b ? -1 : 0;
  for (const part of ['major', 'minor', 'patch']) if (a[part] !== b[part]) return a[part] < b[part] ? -1 : 1;
  return comparePre(a.pre, b.pre);
}

/**
 * What "a small step" means: the first number, and for a 0.x package the
 * second too, since there a new minor version is what a new major is elsewhere.
 * `4.13.16` is line `4`; `0.30.2` is line `0.30`.
 */
export function lineOf(version) {
  const parsed = parseVersion(version);
  if (!parsed) return null;
  return parsed.major > 0 ? String(parsed.major) : `0.${parsed.minor}`;
}

function holds(version, operator, bound) {
  const order = compareVersions(version, bound);
  switch (operator) {
    case '<': return order < 0;
    case '<=': return order <= 0;
    case '>': return order > 0;
    case '>=': return order >= 0;
    default: return order === 0;
  }
}

/** Whether a version is inside an advisory's vulnerable range: comma-separated comparators that must all hold. */
export function inAdvisoryRange(version, range) {
  if (!parseVersion(version)) return false;
  const parts = String(range ?? '').split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) => {
    const match = /^(<=|>=|<|>|=)?\s*(\S+)$/.exec(part);
    return match !== null && parseVersion(match[2]) !== null && holds(version, match[1] ?? '=', match[2]);
  });
}

// A partial version (`1`, `1.2`, `1.x`, `*`) as its lower bound and the bound it stays under.
function expandPartial(text) {
  const match = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text);
  if (!match) return null;
  const wild = (part) => part === undefined || /^[xX*]$/.test(part);
  const [major, minor, patch] = [match[1], match[2], match[3]];
  const pre = match[4] ? `-${match[4]}` : '';
  if (wild(major)) return { floor: '0.0.0', ceiling: null, exact: false, any: true, parts: 0 };
  const parts = wild(minor) ? 1 : wild(patch) ? 2 : 3;
  return { major: Number(major), minor: wild(minor) ? 0 : Number(minor), patch: wild(patch) ? 0 : Number(patch), pre, parts, any: false };
}

function comparatorsOf(token) {
  const match = /^(\^|~>?|<=|>=|<|>|=)?\s*(\S+)$/.exec(token);
  if (!match) return null;
  const operator = match[1] ?? '';
  const partial = expandPartial(match[2]);
  if (!partial) return null;
  if (partial.any) return operator === '<' || operator === '>' ? null : [];
  const { major, minor, patch, pre, parts } = partial;
  const floor = `${major}.${minor}.${patch}${pre}`;
  const next = {
    1: `${major + 1}.0.0`,
    2: `${major}.${minor + 1}.0`,
    3: `${major}.${minor}.${patch + 1}`,
  }[parts];
  if (operator === '^') {
    const ceiling = major > 0 || parts === 1 ? `${major + 1}.0.0` : minor > 0 || parts === 2 ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
    return [['>=', floor], ['<', ceiling]];
  }
  if (operator === '~' || operator === '~>') return [['>=', floor], ['<', parts === 1 ? `${major + 1}.0.0` : `${major}.${minor + 1}.0`]];
  if (operator === '' || operator === '=') return parts === 3 ? [['=', floor]] : [['>=', floor], ['<', next]];
  if (operator === '>=') return [['>=', floor]];
  if (operator === '<') return [['<', floor]];
  if (operator === '<=') return parts === 3 ? [['<=', floor]] : [['<', next]];
  return parts === 3 ? [['>', floor]] : [['>=', next]];
}

function setHolds(version, set) {
  const comparators = [];
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(set.trim());
  const tokens = hyphen ? [`>=${hyphen[1]}`, `<=${hyphen[2]}`] : set.trim().split(/\s+/).filter(Boolean);
  // `>= 1.2.3` written with a space is one comparator.
  const joined = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (/^(\^|~>?|<=|>=|<|>|=)$/.test(tokens[i]) && tokens[i + 1] !== undefined) {
      joined.push(`${tokens[i]}${tokens[i + 1]}`);
      i += 1;
    } else joined.push(tokens[i]);
  }
  for (const token of joined) {
    const found = comparatorsOf(token);
    if (found === null) return false;
    comparators.push(...found);
  }
  if (!comparators.every(([operator, bound]) => holds(version, operator, bound))) return false;
  // A prerelease satisfies a range only when some comparator names a prerelease of the same release.
  const parsed = parseVersion(version);
  if (parsed.pre.length === 0) return true;
  return comparators.some(([, bound]) => {
    const other = parseVersion(bound);
    return other.pre.length > 0 && other.major === parsed.major && other.minor === parsed.minor && other.patch === parsed.patch;
  });
}

/**
 * Whether a version satisfies a package's own range as npm reads it: `^`, `~`,
 * `x` ranges, comparators, hyphen ranges and `||`. Anything it cannot read (a
 * tag, a `workspace:` or `npm:` form, a URL) is `false`, so the cautious answer
 * is "this range does not allow it".
 */
export function satisfiesRange(version, range) {
  if (!parseVersion(version)) return false;
  const text = String(range ?? '').trim();
  if (text === '' || text === '*' || text === 'x') return parseVersion(version).pre.length === 0;
  return text.split('||').some((set) => setHolds(version, set));
}

/**
 * The same range with its first version replaced by `version`, for a direct
 * dependency that must be raised: `^4.1.10` and `4.13.2` become `^4.1.11` and
 * `4.13.16`. `null` for a range that is more than one version with an optional
 * `^`, `~` or `>=` in front, since there the edit would be a guess.
 */
export function raiseRange(range, version) {
  const match = /^(\^|~|>=)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(String(range ?? '').trim());
  if (!match || !parseVersion(version)) return null;
  return `${match[1] ?? ''}${version}`;
}
