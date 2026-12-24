import { AppText } from '@/components/app-text';
import type { TrackingMapProps } from './tracking-map.types';

export default function TrackingMap({ vehicle, stop }: TrackingMapProps) {
  if (!vehicle && !stop) return null;
  return (
    <AppText variant="compact" tone="muted">
      Bản đồ có trên ứng dụng điện thoại.
    </AppText>
  );
}
