/**
 * The address a phone on the same Wi-Fi reaches this computer at, for
 * `pnpm dev --phone`.
 *
 * **A private IPv4 address of a real network card**, preferring a home or
 * office network's `192.168.*` over `10.*` and `172.16-31.*`, because a laptop
 * with WSL, Docker or Hyper-V also carries virtual adapters in those ranges
 * that no phone can reach. `COCKPIT_DEV_PHONE_HOST` names the address outright
 * where the guess is wrong.
 */

/** Adapters a phone can never reach: the ones virtual machines and containers add. */
const VIRTUAL = /vethernet|wsl|docker|virtualbox|vmware|hyper-v|vbox|utun|bridge|br-|veth|tailscale|zerotier/i;

/** How likely an address is to be the Wi-Fi a phone is on: lower is likelier, null is never. */
function rank(address) {
  if (/^192\.168\./.test(address)) return 0;
  if (/^10\./.test(address)) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return 2;
  return null;
}

/**
 * Picks the address from what `os.networkInterfaces()` answers, or names the
 * one asked for in `env`. Answers null where there is none to pick.
 */
export function phoneAddress(interfaces, env = {}) {
  const asked = env.COCKPIT_DEV_PHONE_HOST?.trim();
  if (asked) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(asked)) throw new Error(`COCKPIT_DEV_PHONE_HOST must be an IPv4 address such as 192.168.1.23, not ${asked}.`);
    return asked;
  }
  const candidates = Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL.test(name))
    .flatMap(([, addresses]) => addresses ?? [])
    .filter((one) => (one.family === 'IPv4' || one.family === 4) && !one.internal)
    .map((one) => ({ address: one.address, rank: rank(one.address) }))
    .filter((one) => one.rank !== null);
  candidates.sort((a, b) => a.rank - b.rank);
  return candidates[0]?.address ?? null;
}

/** Whether `--phone` was asked for. */
export function wantsPhone(argv) {
  return argv.includes('--phone');
}
