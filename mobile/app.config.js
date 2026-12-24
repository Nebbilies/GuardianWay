const withMaps = require('react-native-maps/app.plugin').default;

module.exports = ({ config }) => {
  const packageName = process.env.GUARDIANWAY_ANDROID_PACKAGE?.trim();
  const mapsKey = process.env.GUARDIANWAY_ANDROID_MAPS_API_KEY?.trim();
  const appConfig = packageName
    ? { ...config, android: { ...config.android, package: packageName } }
    : config;

  return mapsKey
    ? withMaps(appConfig, { androidGoogleMapsApiKey: mapsKey })
    : appConfig;
};
