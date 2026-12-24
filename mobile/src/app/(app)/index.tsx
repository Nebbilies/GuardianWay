import { Link, router } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { useAuthStore } from '@/auth/auth-store';
import { AccountHeader } from '@/components/account-header';
import { AppText } from '@/components/app-text';
import { Screen } from '@/components/screen';
import { Stack } from '@/components/stack';
import { Button, Card } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { colors, radius, spacing } from '@/constants/theme';
import DriverTripsScreen from '@/transport/trips/driver-trips-screen';

export default function HomeScreen() {
  const role = useAuthStore((state) => state.user?.role);
  const generation = useAuthStore((state) => state.sessionGeneration);
  if (role === 'DRIVER') return <DriverTripsScreen key={generation} />;
  return <ParentHome key={generation} />;
}

function ParentHome() {
  return (
    <View style={styles.page}>
      <AccountHeader title="Trang chủ" />
      <Screen
        scroll
        edges={['left', 'right', 'bottom']}
        style={styles.page}
        contentContainerStyle={styles.content}
      >
        <Card style={styles.service}>
          <Stack gap="lg">
            <Stack direction="row" gap="md" align="center">
              <View style={styles.icon}>
                <MaterialIcon
                  name="directions_bus"
                  color={colors.accent}
                  size={24}
                />
              </View>
              <Stack gap="xs" style={styles.serviceCopy}>
                <AppText variant="sectionTitle" accessibilityRole="header">
                  Đăng ký xe
                </AppText>
                <AppText tone="muted">
                  Tạo đơn đi xe cho con và theo dõi kết quả duyệt của trường.
                </AppText>
              </Stack>
            </Stack>
            <Button fullWidth onPress={() => router.navigate('/registrations')}>
              Xem đăng ký
            </Button>
          </Stack>
        </Card>
        <Link href="/trip-tracking" asChild>
          <Button
            variant="secondary"
            fullWidth
            style={styles.absenceLink}
            leftIcon={
              <MaterialIcon name="location_on" color={colors.primary} />
            }
          >
            Theo dõi xe
          </Button>
        </Link>
        <Link href="/absences" asChild>
          <Button variant="secondary" fullWidth style={styles.absenceLink}>
            Báo nghỉ xe
          </Button>
        </Link>
        <Link href="/trip-results" asChild>
          <Button variant="secondary" fullWidth style={styles.absenceLink}>
            Lịch sử chuyến
          </Button>
        </Link>
        <Link href="/stop-changes" asChild>
          <Button
            variant="secondary"
            fullWidth
            style={styles.absenceLink}
            leftIcon={
              <MaterialIcon name="location_on" color={colors.primary} />
            }
          >
            Đổi điểm đón/trả
          </Button>
        </Link>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.surface },
  content: { paddingBottom: spacing.layout + spacing.xl },
  service: { padding: spacing.xl },
  absenceLink: { marginTop: spacing.lg },
  serviceCopy: { flex: 1, minWidth: 0 },
  icon: {
    alignSelf: 'flex-start',
    borderRadius: radius.md,
    borderCurve: 'continuous',
    padding: spacing.md,
    backgroundColor: colors.surfaceSelected,
  },
});
