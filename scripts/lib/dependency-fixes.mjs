//
// Which versions the nightly dependency fixes put in the lockfile, and which
// alerts they leave open ("Open one pull request a night with every fix that can
// be applied, and list the rest", issue 2420; the design is in the parent issue
// "Security fixes for dependencies wait for a manual merge...", "Technical
// design"). Alerts, lockfile and the registry's answers go in, a
// plan comes out; nothing here reads a file, the network or the clock, so every
// rule is asserted by `node --test`. scripts/dependency-fixes.mjs does the reading.
//
// The rules, in one place:
// - per package and line (the first number; for 0.x the second too), the
//   lowest version that clears every alert on it, taken as the highest
//   `first patched version` among them, never a newer one;
// - only a small step: a fix on another line is "only a new major version";
// - released at least 3 days ago, unless the version is the first fix of a
//   critical alert; a version that is only too new waits and is not stuck;
// - a package moves with what must share its version (an exact `peerDependencies`
//   match, as `vitest` and its coverage packages), and with the direct
//   dependency whose newer version is the only way its parent lets the fix in;
// - a package Cockpit patches at one exact version cannot move, nor can what
//   needs it to.
//

import { compareVersions, inAdvisoryRange, lineOf, parseVersion, raiseRange, satisfiesRange } from './semver.mjs';

/** How old a release must be, in milliseconds, before the job takes it. */
export const MIN_AGE_MS = 3 * 24 * 60 * 60 * 1000;

/** How many versions of one parent are tried before the search for a way in gives up. */
const MOST_PARENT_TRIES = 8;
/** How far up the chain of parents a fix is followed. */
const MOST_DEPTH = 4;

/**
 * What the registry knows of a package, as the job asks for it.
 * @typedef {{ versions: Record<string, { dependencies?: Record<string, string>, optionalDependencies?: Record<string, string>, peerDependencies?: Record<string, string> }>, time: Record<string, string> }} Manifest
 */

/**
 * Why a package is listed. `kind` is one of `no-fix`, `major`, `patched`,
 * `parent`, `companion`; `detail` names a package where that helps.
 * @typedef {{ kind: string, detail?: string }} Reason
 */

const keyOf = (name, line) => `${name}@${line}`;

/**
 * Each package line with an alert that applies to a version the lockfile holds.
 * @returns {Map<string, { name: string, line: string, copies: Set<string>, alerts: import('./dependency-alerts.mjs').Alert[] }>}
 */
export function affectedLines(alerts, lockfile) {
  const groups = new Map();
  for (const alert of alerts) {
    for (const copy of lockfile.installed.get(alert.package) ?? []) {
      if (!inAdvisoryRange(copy.version, alert.range)) continue;
      const line = lineOf(copy.version);
      const key = keyOf(alert.package, line);
      if (!groups.has(key)) groups.set(key, { name: alert.package, line, copies: new Set(), alerts: [] });
      const group = groups.get(key);
      group.copies.add(copy.version);
      if (!group.alerts.includes(alert)) group.alerts.push(alert);
    }
  }
  return groups;
}

/**
 * The fixed versions a package line moves to, what moves with them, the ranges to edit, and what waits or is stuck.
 *
 * @param {{
 *   alerts: import('./dependency-alerts.mjs').Alert[],
 *   lockfile: ReturnType<typeof import('./dependency-lockfile.mjs').parseLockfile>,
 *   registry: (name: string) => Promise<Manifest>,
 *   patched?: { name: string, version: string }[],
 *   now: number,
 *   held?: (group: { group: string, name: string, line: string, version: string }) => Reason | null,
 * }} input held says a package line is left out tonight, with the reason, from what an earlier night found (a package at fault, tried again after 7 days or with a newer fix)
 */
export async function decideFixes({ alerts, lockfile, registry, patched = [], now, held }) {
  const manifests = new Map();
  const manifest = async (name) => {
    if (!manifests.has(name)) manifests.set(name, registry(name));
    return manifests.get(name);
  };
  const patchOf = (name) => patched.find((each) => each.name === name) ?? null;
  const releasedAt = async (name, version) => {
    const stamp = (await manifest(name)).time?.[version];
    const ms = stamp ? Date.parse(stamp) : Number.NaN;
    return Number.isFinite(ms) ? ms : null;
  };
  /** Old enough, or exempt: a fix for a critical alert does not wait. */
  const allowedByAge = async (name, version, exempt) => {
    if (exempt) return true;
    const released = await releasedAt(name, version);
    return released !== null && now - released >= MIN_AGE_MS;
  };
  /** The range a version of `parent` asks of `child`, or `undefined` where the registry does not say. */
  const declaredRange = async (parent, version, child) => {
    const own = (await manifest(parent)).versions?.[version];
    if (!own) return undefined;
    return own.dependencies?.[child] ?? own.optionalDependencies?.[child] ?? own.peerDependencies?.[child];
  };
  /** Versions of a package on the same line as `from`, newer than it, newest first. */
  const newerOnLine = async (name, from) => {
    const line = lineOf(from);
    const prerelease = parseVersion(from).pre.length > 0;
    return Object.keys((await manifest(name)).versions ?? {})
      .filter((version) => lineOf(version) === line && compareVersions(version, from) > 0 && (prerelease || parseVersion(version).pre.length === 0))
      .sort((a, b) => compareVersions(b, a));
  };

  /**
   * How a parent that does not allow `child.version` can be lifted so that it does: the versions it
   * would move to, from the parent up to the direct dependency that has to be raised.
   * @returns {Promise<{ ok: true, steps: { name: string, line: string, version: string }[] } | { ok: false, blocked: Reason } | { ok: false, waiting: true }>}
   */
  async function admit(parent, child, exempt, depth) {
    const declared = await declaredRange(parent.name, parent.version, child.name);
    if (declared === undefined || satisfiesRange(child.version, declared)) return { ok: true, steps: [] };
    const patch = patchOf(parent.name);
    if (patch) return { ok: false, blocked: { kind: 'patched', detail: `${patch.name}@${patch.version}` } };
    if (depth >= MOST_DEPTH) return { ok: false, blocked: { kind: 'parent', detail: parent.name } };

    const allowing = [];
    for (const version of await newerOnLine(parent.name, parent.version)) {
      const range = await declaredRange(parent.name, version, child.name);
      if (range !== undefined && satisfiesRange(child.version, range)) allowing.push(version);
    }
    if (allowing.length === 0) return { ok: false, blocked: { kind: 'parent', detail: parent.name } };

    const usable = [];
    for (const version of allowing) if (await allowedByAge(parent.name, version, exempt)) usable.push(version);
    if (usable.length === 0) return { ok: false, waiting: true };

    const isDirect = (lockfile.direct.get(parent.name) ?? []).some((use) => use.version === parent.version);
    let last = { ok: false, blocked: { kind: 'parent', detail: parent.name } };
    for (const version of usable.slice(0, MOST_PARENT_TRIES)) {
      const step = { name: parent.name, line: lineOf(version), version };
      if (isDirect) return { ok: true, steps: [step] };
      const above = lockfile.parents.get(`${parent.name}@${parent.version}`) ?? [];
      const steps = [step];
      let failure = null;
      for (const grandparent of above) {
        const result = await admit(grandparent, { name: parent.name, version }, exempt, depth + 1);
        if (!result.ok) {
          failure = result;
          break;
        }
        steps.push(...result.steps);
      }
      if (failure === null && above.length > 0) return { ok: true, steps };
      last = failure ?? last;
    }
    return last;
  }

  /** What must move alongside `name` going to `version`: packages that pin its old version exactly as a peer. */
  async function companionsOf(name, line, from, version, exempt) {
    const found = [];
    for (const [other, copies] of lockfile.installed) {
      for (const copy of copies) {
        const asked = copy.peers?.[name];
        if (!asked || !parseVersion(asked) || !from.has(asked)) continue;
        if (found.some((each) => each.name === other && each.from === copy.version)) continue;
        if (satisfiesRange(version, asked)) continue;
        const prerelease = parseVersion(copy.version).pre.length > 0;
        const candidates = Object.entries((await manifest(other)).versions ?? {})
          .filter(([each]) => lineOf(each) === lineOf(copy.version) && compareVersions(each, copy.version) >= 0 && (prerelease || parseVersion(each).pre.length === 0))
          .filter(([, entry]) => entry.peerDependencies?.[name] !== undefined && satisfiesRange(version, entry.peerDependencies[name]))
          .map(([each]) => each)
          .sort(compareVersions);
        if (candidates.length === 0) return { ok: false, blocked: { kind: 'companion', detail: other } };
        if (!(await allowedByAge(other, candidates[0], exempt))) return { ok: false, waiting: true };
        found.push({ name: other, line: lineOf(candidates[0]), version: candidates[0], from: copy.version });
      }
    }
    return { ok: true, found };
  }

  const groups = affectedLines(alerts, lockfile);
  /** @type {Map<string, Reason>} */
  const blocked = new Map();
  const waitingGroups = new Set();
  const waitingAlerts = new Set();
  /** @type {Map<string, { name: string, line: string, version: string, exempt: boolean, owners: Set<string> }>} */
  const entries = new Map();

  const add = (name, line, version, exempt, owner) => {
    const key = keyOf(name, line);
    const present = entries.get(key);
    if (!present) entries.set(key, { name, line, version, exempt, owners: new Set([owner]) });
    else {
      present.owners.add(owner);
      const order = compareVersions(version, present.version);
      if (order > 0) Object.assign(present, { version, exempt });
      else if (order === 0) present.exempt ||= exempt;
    }
  };

  /** Stops a group and takes back what only it asked for. */
  const stop = (group, outcome) => {
    if (outcome.waiting) waitingGroups.add(group);
    else blocked.set(group, outcome.blocked);
    for (const [key, entry] of entries) {
      entry.owners.delete(group);
      if (entry.owners.size === 0) entries.delete(key);
    }
  };

  // 1. Per package line: the version, and the parents that have to move to allow it.
  for (const [group, { name, line, copies, alerts: onLine }] of groups) {
    const patch = patchOf(name);
    if (patch) {
      blocked.set(group, { kind: 'patched', detail: `${patch.name}@${patch.version}` });
      continue;
    }
    const fixable = onLine.filter((alert) => alert.fixed && lineOf(alert.fixed) === line);
    if (fixable.length === 0) continue;
    const fixes = [...new Set(fixable.map((alert) => alert.fixed))].sort((a, b) => compareVersions(b, a));
    let chosen = null;
    for (const fix of fixes) {
      const critical = fixable.some((alert) => alert.fixed === fix && alert.severity === 'critical');
      const released = await releasedAt(name, fix);
      if (released === null) {
        blocked.set(group, { kind: 'no-fix' });
        chosen = false;
        break;
      }
      if (critical || now - released >= MIN_AGE_MS) {
        chosen = { version: fix, exempt: critical };
        break;
      }
    }
    if (chosen === false) continue;
    for (const alert of fixable) if (!chosen || compareVersions(alert.fixed, chosen.version) > 0) waitingAlerts.add(alert.number);
    if (chosen === null) {
      waitingGroups.add(group);
      continue;
    }
    // Forcing a line forces every copy of it, so a copy above the fix is kept where it is, never taken down.
    const top = (lockfile.installed.get(name) ?? []).map((copy) => copy.version).filter((version) => lineOf(version) === line).sort(compareVersions).at(-1);
    const target = compareVersions(top, chosen.version) > 0 ? top : chosen.version;

    const hold = held?.({ group, name, line, version: target }) ?? null;
    if (hold) {
      blocked.set(group, hold);
      continue;
    }

    const steps = [{ name, line, version: target }];
    let outcome = null;
    for (const old of copies) {
      for (const parent of lockfile.parents.get(`${name}@${old}`) ?? []) {
        const result = await admit(parent, { name, version: target }, chosen.exempt, 0);
        if (!result.ok) {
          outcome = result;
          break;
        }
        steps.push(...result.steps);
      }
      if (outcome) break;
    }
    if (outcome) {
      stop(group, outcome);
      continue;
    }
    for (const step of steps) add(step.name, step.line, step.version, chosen.exempt, group);
  }

  // 2. What moves with each version, and the ranges that must be edited for it to be allowed.
  const edits = new Map();
  const done = new Set();
  for (let again = true; again; ) {
    again = false;
    for (const [key, entry] of [...entries]) {
      const mark = `${key}=${entry.version}`;
      if (done.has(mark) || !entries.has(key)) continue;
      done.add(mark);
      again = true;
      const from = new Set(
        (lockfile.installed.get(entry.name) ?? []).map((copy) => copy.version).filter((version) => lineOf(version) === entry.line && compareVersions(version, entry.version) < 0),
      );
      const company = await companionsOf(entry.name, entry.line, from, entry.version, entry.exempt);
      if (!company.ok) {
        for (const owner of [...entry.owners]) stop(owner, company);
        continue;
      }
      for (const each of company.found) for (const owner of entry.owners) add(each.name, each.line, each.version, entry.exempt, owner);

      for (const use of lockfile.direct.get(entry.name) ?? []) {
        if (lineOf(use.version) !== entry.line || satisfiesRange(entry.version, use.specifier)) continue;
        const raised = raiseRange(use.specifier, entry.version);
        if (raised === null) {
          for (const owner of [...entry.owners]) stop(owner, { blocked: { kind: 'parent', detail: entry.name } });
          break;
        }
        edits.set(`${use.importer}|${entry.name}|${use.specifier}`, { importer: use.importer, name: entry.name, from: use.specifier, to: raised });
      }
    }
  }
  // An edit whose package was dropped meanwhile is no edit.
  const kept = [...edits.values()].filter((edit) => {
    // By what the raised range allows, not by its text: `~1.3.0` has no line of its own, and another line of the package must not decide this one.
    return [...entries.values()].some((each) => each.name === edit.name && satisfiesRange(each.version, edit.to));
  });

  return {
    units: unitsOf(entries, kept),
    forced: [...entries.values()].map(({ name, line, version, exempt }) => ({ name, line, version, exempt })).sort((a, b) => a.name.localeCompare(b.name) || a.line.localeCompare(b.line)),
    edits: kept,
    blocked,
    waitingGroups,
    waitingAlerts,
  };
}

/**
 * The units a night's set is made of: the packages that stand or fall together. Two package lines
 * that asked for the same entry (a shared parent, a shared companion) are one unit, and so is
 * everything one of them brought along. A unit's owners are the package lines with an alert
 * behind them; its members also hold the parents and companions raised for them.
 *
 * @returns {{ id: string, owners: { package: string, line: string, version: string }[], members: { name: string, line: string, version: string, exempt: boolean }[], edits: object[] }[]}
 */
function unitsOf(entries, edits) {
  const root = new Map();
  const find = (key) => {
    while (root.get(key) !== key) {
      root.set(key, root.get(root.get(key)));
      key = root.get(key);
    }
    return key;
  };
  for (const entry of entries.values()) {
    const owners = [...entry.owners];
    for (const owner of owners) if (!root.has(owner)) root.set(owner, owner);
    for (const owner of owners.slice(1)) root.set(find(owner), find(owners[0]));
  }
  const units = new Map();
  for (const [key, entry] of entries) {
    const id = [...entry.owners].map(find).sort()[0];
    if (!units.has(id)) units.set(id, { owners: new Set(), members: [], edits: [] });
    const unit = units.get(id);
    for (const owner of entry.owners) unit.owners.add(owner);
    unit.members.push({ name: entry.name, line: entry.line, version: entry.version, exempt: entry.exempt, key });
  }
  for (const edit of edits) {
    for (const unit of units.values()) if (unit.members.some((member) => member.name === edit.name && satisfiesRange(member.version, edit.to))) unit.edits.push(edit);
  }
  return [...units.values()]
    .map((unit) => {
      const owners = [...unit.owners].sort().map((owner) => {
        const at = owner.lastIndexOf('@');
        return { package: owner.slice(0, at), line: owner.slice(at + 1), version: unit.members.find((member) => member.key === owner)?.version ?? entries.get(owner)?.version ?? '' };
      });
      const members = unit.members.map(({ key, ...member }) => member).sort((a, b) => a.name.localeCompare(b.name) || a.line.localeCompare(b.line));
      return { id: [...unit.owners].sort()[0], owners, members, edits: unit.edits };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * What is left after the lockfile was resolved: each package line that still
 * holds a version with an open alert, why, and whether part of it did move.
 * Lines that only wait for a release to turn 3 days old are not stuck.
 *
 * @returns {{ package: string, line: string, reason: Reason, partly: boolean }[]}
 */
export function stuckAfter({ alerts, before, after, decided }) {
  const was = affectedLines(alerts, before);
  const now = affectedLines(alerts, after);
  const stuck = [];
  for (const [key, group] of now) {
    if (decided.waitingGroups.has(key)) continue;
    const open = group.alerts.filter((alert) => !decided.waitingAlerts.has(alert.number));
    if (open.length === 0) continue;
    const inLine = open.some((alert) => alert.fixed && lineOf(alert.fixed) === group.line);
    let reason;
    if (inLine) reason = decided.blocked.get(key) ?? { kind: 'parent' };
    else if (open.some((alert) => alert.fixed)) reason = { kind: 'major' };
    else reason = { kind: 'no-fix' };
    const partly = group.copies.size < (was.get(key)?.copies.size ?? 0);
    stuck.push({ package: group.name, line: group.line, reason, partly });
  }
  // A line the resolve took away entirely, or one blocked before any copy was left, never reaches `now`; blocked ones that are still there do.
  return stuck.sort((a, b) => a.package.localeCompare(b.package) || a.line.localeCompare(b.line));
}

/** What really moved, from the lockfiles before and after: `name`, its line, and the versions it held and holds. */
export function appliedMoves(forced, before, after) {
  const moves = [];
  for (const { name, line } of forced) {
    const held = (lockfile) => (lockfile.installed.get(name) ?? []).map((copy) => copy.version).filter((version) => lineOf(version) === line);
    const from = held(before);
    const to = held(after);
    if (from.length === to.length && from.every((version) => to.includes(version))) continue;
    moves.push({ name, line, from: from.filter((version) => !to.includes(version)).sort(compareVersions), to: to.filter((version) => !from.includes(version)).sort(compareVersions) });
  }
  return moves.sort((a, b) => a.name.localeCompare(b.name) || a.line.localeCompare(b.line));
}
