import { useEffect, useRef } from 'react';
import { StyleSheet } from 'react-native';
import MapView, { Marker } from 'react-native-maps';
import type { TrackingMapProps } from './tracking-map.types';

export default function TrackingMap({ vehicle, stop }: TrackingMapProps) {
  const map = useRef<MapView>(null);
  const centeredOnVehicle = useRef(false);
  const initialPoint = vehicle ?? stop;
  useEffect(() => {
    if (vehicle && !centeredOnVehicle.current) {
      centeredOnVehicle.current = true;
      map.current?.animateCamera({ center: vehicle }, { duration: 0 });
    }
  }, [vehicle]);
  if (!initialPoint) return null;
  return (
    <MapView
      ref={map}
      style={styles.map}
      accessibilityLabel="Bản đồ chuyến xe"
      initialRegion={{
        latitude: initialPoint.latitude,
        longitude: initialPoint.longitude,
        latitudeDelta: 0.025,
        longitudeDelta: 0.025,
      }}
    >
      {stop && (
        <Marker
          identifier="planned-stop"
          coordinate={stop}
          pinColor="#5F6B73"
          title={stop.label}
        />
      )}
      {vehicle && (
        <Marker
          identifier="last-position"
          coordinate={vehicle}
          title={vehicle.label}
        />
      )}
    </MapView>
  );
}

const styles = StyleSheet.create({
  map: { width: '100%', height: 232, borderRadius: 8 },
});
