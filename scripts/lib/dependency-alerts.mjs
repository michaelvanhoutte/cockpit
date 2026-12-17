//
// The open security alerts the nightly dependency fixes work from ("Open one
// pull request a night with every fix that can be applied, and list the rest",
// issue 2420): read all pages of the Dependabot alerts API and keep the ones
// on the app's own lockfile. `poc/` holds proofs of concept that are never
// deployed, so alerts on their lockfiles are left out.
//

/** The lockfile whose alerts are fixed; every other path (the proofs of concept) is ignored. */
export const APP_LOCKFILE = 'pnpm-lock.yaml';

/**
 * @typedef {{ number: number, package: string, range: string, fixed: string|null, severity: string }} Alert
 */

/** The alerts the job acts on, from the rows the API returns. */
export function appAlerts(rows) {
  /** @type {Alert[]} */
  const alerts = [];
  for (const row of rows ?? []) {
    if (row.state !== undefined && row.state !== 'open') continue;
    if (row.dependency?.manifest_path !== APP_LOCKFILE) continue;
    const vulnerability = row.security_vulnerability;
    const name = vulnerability?.package?.name ?? row.dependency?.package?.name;
    if (!name || !vulnerability?.vulnerable_version_range) continue;
    alerts.push({
      number: row.number,
      package: name,
      range: vulnerability.vulnerable_version_range,
      fixed: vulnerability.first_patched_version?.identifier ?? null,
      severity: vulnerability.severity ?? row.security_advisory?.severity ?? 'unknown',
    });
  }
  return alerts;
}

/** The address a `Link` header gives for the next page, or `null` on the last. */
export function nextPage(link) {
  const match = /<([^>]+)>;\s*rel="next"/.exec(String(link ?? ''));
  return match ? match[1] : null;
}

const MOST_PAGES = 50;

/**
 * Every open alert of the repository, however many pages it takes. A page that
 * cannot be read throws, so a night never works from half the alerts.
 *
 * @param {{ repo: string, token: string, fetchImpl?: typeof fetch }} options
 */
export async function readAlerts({ repo, token, fetchImpl = fetch }) {
  const rows = [];
  let url = `https://api.github.com/repos/${repo}/dependabot/alerts?state=open&per_page=100`;
  for (let page = 0; url !== null; page += 1) {
    if (page >= MOST_PAGES) throw new Error(`the alerts run past ${MOST_PAGES} pages`);
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'cockpit-dependency-fixes', authorization: `Bearer ${token}` },
      });
    } catch (error) {
      throw new Error(`the alerts could not be read: ${error.message}`);
    }
    if (!response.ok) throw new Error(`the alerts could not be read: GitHub answered ${response.status}`);
    rows.push(...(await response.json()));
    url = nextPage(response.headers.get('link'));
  }
  return appAlerts(rows);
}
