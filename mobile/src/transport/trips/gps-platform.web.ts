import type { GpsAccess, GpsFix } from './gps-tracking';

export const gpsPlatform = {
  async online() {
    return true;
  },
  onNetworkChange(_update: (online: boolean) => void) {
    return { remove() {} };
  },
  async access(_prompt: boolean): Promise<GpsAccess> {
    return 'unsupported';
  },
  async watch(_receive: (fix: GpsFix) => void, _failed: () => void) {
    throw new Error('GPS collection is only available on the mobile app');
  },
};
