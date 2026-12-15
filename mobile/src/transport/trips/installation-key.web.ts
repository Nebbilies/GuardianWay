const key = 'guardianway.installation';

export async function getInstallationKey() {
  return globalThis.navigator.locks.request(key, () => {
    const saved = globalThis.localStorage.getItem(key);
    if (saved) return saved;
    const value = globalThis.crypto.randomUUID();
    globalThis.localStorage.setItem(key, value);
    return value;
  });
}
