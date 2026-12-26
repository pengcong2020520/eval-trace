// Public test accounts for disposable loopback applications only.
import accounts from './fixtures/demo-accounts.json' with { type: 'json' };
export const demo = Object.freeze(accounts);
export function demoAccounts() {
  return [demo.developer, demo.other, demo.admin].map((username) => ({
    username,
    role: username === demo.admin ? 'admin' : 'user',
    password: demo.password,
  }));
}
export function demoPasswordFor(baseUrl) {
  try {
    const url = new URL(baseUrl);
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    )
      return demo.password;
  } catch {}
  return undefined;
}
