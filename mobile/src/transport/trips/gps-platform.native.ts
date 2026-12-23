import * as Location from 'expo-location';
import * as Network from 'expo-network';
import type { GpsAccess, GpsFix } from './gps-tracking';

function connected(state: Network.NetworkState) {
  return state.isConnected === true && state.isInternetReachable !== false;
}

export const gpsPlatform = {
  async online() {
    return connected(await Network.getNetworkStateAsync());
  },
  onNetworkChange(update: (online: boolean) => void) {
    return Network.addNetworkStateListener((state) => update(connected(state)));
  },
  async access(prompt: boolean): Promise<GpsAccess> {
    if (!(await Location.hasServicesEnabledAsync())) return 'services';
    let permission = await Location.getForegroundPermissionsAsync();
    if (prompt && !permission.granted && permission.canAskAgain) {
      permission = await Location.requestForegroundPermissionsAsync();
    }
    return permission.granted
      ? 'granted'
      : permission.canAskAgain
        ? 'permission'
        : 'settings';
  },
  watch(receive: (fix: GpsFix) => void, failed: () => void) {
    return Location.watchPositionAsync(
      { accuracy: Location.Accuracy.Balanced, timeInterval: 10_000 },
      ({ timestamp, coords }) =>
        receive({
          timestamp,
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracy: coords.accuracy,
        }),
      failed,
    );
  },
};
