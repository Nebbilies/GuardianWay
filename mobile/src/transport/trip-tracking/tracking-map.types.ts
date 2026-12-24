export type TrackingMapProps = {
  vehicle: { latitude: number; longitude: number; label: string } | null;
  stop: { latitude: number; longitude: number; label: string } | null;
};
