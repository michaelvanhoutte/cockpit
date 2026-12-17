//
// What the nightly dependency fixes read out of the workspace's lockfile, its
// `pnpm-workspace.yaml` and its `package.json` files ("Open one pull request a
// night with every fix that can be applied, and list the rest", issue 2420).
// The job installs nothing, so no YAML package is available: a lockfile is
// block mappings only (flow forms stay as text), which a short reader covers.
// Pure: text in, plain data out.
//

const KEY = /^(.+?):(?:\s+(.*))?$/;

const unquote = (text) => {
  const quoted = /^'((?:[^']|'')*)'$/.exec(text) ?? /^"([^"]*)"$/.exec(text);
  return quoted ? quoted[1].replace(/''/g, "'") : text;
};

/**
 * A YAML document made only of block mappings as a tree of plain objects. A
 * value written on the key's own line stays a string, flow forms (`{ … }`,
 * `[ … ]`) included; a key with nothing after it holds the lines under it.
 */
export function parseBlockMap(text) {
  const root = {};
  const stack = [{ indent: -1, node: root }];
  for (const raw of String(text).split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const match = KEY.exec(raw.trim());
    if (!match) continue;
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
    const parent = stack[stack.length - 1].node;
    const key = unquote(match[1]);
    if (match[2] === undefined || match[2] === '') {
      const child = {};
      parent[key] = child;
      stack.push({ indent, node: child });
    } else parent[key] = unquote(match[2].trim());
  }
  return root;
}

/** `name` and `version` of `name@1.2.3(peers)`, or `null` for a key that is not a registry package (a link, a file, a tarball). */
export function splitKey(key) {
  const bare = String(key).split('(')[0];
  const at = bare.lastIndexOf('@');
  if (at <= 0) return null;
  const version = bare.slice(at + 1);
  if (!/^\d/.test(version)) return null;
  return { name: bare.slice(0, at), version };
}

const resolvedVersion = (value) => String(value ?? '').split('(')[0];

/**
 * The lockfile as the job asks about it:
 *
 * - `installed`: each package name with every version it holds and what that
 *   version's own `peerDependencies` ask for;
 * - `parents`: for `name@version`, the packages that depend on it;
 * - `direct`: for a name, each place a workspace asks for it with the range it
 *   wrote, so a range that has to move can be found and edited.
 *
 * @param {string} text pnpm-lock.yaml
 */
export function parseLockfile(text) {
  const tree = parseBlockMap(text);
  /** @type {Map<string, { version: string, peers: Record<string, string> }[]>} */
  const installed = new Map();
  for (const [key, entry] of Object.entries(tree.packages ?? {})) {
    const split = splitKey(key);
    if (!split) continue;
    const peers = typeof entry === 'object' ? (entry.peerDependencies ?? {}) : {};
    if (!installed.has(split.name)) installed.set(split.name, []);
    installed.get(split.name).push({ version: split.version, peers });
  }

  /** @type {Map<string, { name: string, version: string }[]>} */
  const parents = new Map();
  for (const [key, entry] of Object.entries(tree.snapshots ?? {})) {
    const owner = splitKey(key);
    if (!owner || typeof entry !== 'object') continue;
    for (const section of ['dependencies', 'optionalDependencies']) {
      for (const [name, value] of Object.entries(entry[section] ?? {})) {
        // An alias (`string-width-cjs: string-width@4.2.3`) names the package it really is.
        const alias = splitKey(String(value).includes('@') ? value : `${name}@${value}`);
        const child = alias ?? { name, version: resolvedVersion(value) };
        const id = `${child.name}@${child.version}`;
        const list = parents.get(id) ?? [];
        if (!list.some((parent) => parent.name === owner.name && parent.version === owner.version)) list.push(owner);
        parents.set(id, list);
      }
    }
  }

  /** @type {Map<string, { importer: string, section: string, specifier: string, version: string }[]>} */
  const direct = new Map();
  for (const [importer, entry] of Object.entries(tree.importers ?? {})) {
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      for (const [name, value] of Object.entries(entry[section] ?? {})) {
        if (typeof value !== 'object' || String(value.version).startsWith('link:')) continue;
        const list = direct.get(name) ?? [];
        list.push({ importer, section, specifier: value.specifier, version: resolvedVersion(value.version) });
        direct.set(name, list);
      }
    }
  }
  return { installed, parents, direct };
}

/** The package and version each `patchedDependencies` line of `pnpm-workspace.yaml` pins, e.g. `wrangler@4.128.0`. */
export function patchedPackages(workspaceText) {
  const found = [];
  let inside = false;
  for (const line of String(workspaceText).split(/\r?\n/)) {
    if (/^patchedDependencies:\s*$/.test(line)) inside = true;
    else if (/^\S/.test(line) && !line.startsWith('#')) inside = false;
    else if (inside) {
      const match = /^\s+['"]?([^'":]+)['"]?:/.exec(line);
      const split = match ? splitKey(match[1]) : null;
      if (split) found.push(split);
    }
  }
  return found;
}

/**
 * The text of a `package.json` with one dependency's range replaced, nothing
 * else touched (the file is not re-serialised, so its formatting stays). Throws
 * where the range is not written as expected, so a stale edit never applies silently.
 */
export function editRange(text, name, from, to) {
  const needle = `"${name}": "${from}"`;
  let found = false;
  // Only inside the maps that install the package; the same text in `peerDependencies` or an override is somebody's other decision.
  const edited = String(text).replace(/("(?:dependencies|devDependencies|optionalDependencies)"\s*:\s*\{)([^{}]*)(\})/g, (whole, open, body, close) => {
    if (!body.includes(needle)) return whole;
    found = true;
    return `${open}${body.split(needle).join(`"${name}": "${to}"`)}${close}`;
  });
  if (!found) throw new Error(`${name} is not written as "${from}" here`);
  return edited;
}

/** `overrides:` lines for `pnpm-workspace.yaml`, one `name@line` key each, as the job forces versions. */
export function overridesBlock(forced) {
  const lines = forced.map(({ name, line, version }) => `  '${name}@${line}': '${version}'`);
  return `\noverrides:\n${lines.join('\n')}\n`;
}

/** The exclusions for pnpm's own age check, one `name@version` each, so a critical fix that is a day old is not refused. */
export function releaseAgeBlock(minutes, exclude) {
  const lines = [`\nminimumReleaseAge: ${minutes}`];
  if (exclude.length > 0) lines.push('minimumReleaseAgeExclude:', ...exclude.map((entry) => `  - '${entry}'`));
  return `${lines.join('\n')}\n`;
}
