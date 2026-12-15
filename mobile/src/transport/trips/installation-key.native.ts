import { randomUUID } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

const key = 'guardianway.installation';
let loading: Promise<string> | undefined;

export function getInstallationKey() {
  loading ??= (async () => {
    const saved = await SecureStore.getItemAsync(key);
    if (saved) return saved;
    const value = randomUUID();
    await SecureStore.setItemAsync(key, value);
    return value;
  })().catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}
