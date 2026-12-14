import { useEffect, useState } from 'react';
import { Screen } from '@/components/screen';
import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { Button } from '@/components/ui';
import { preview, scenarios } from '../../../fixtures/transport/preview';
const fixtureFieldSeparator = ' \u00b7 ';

function scenarioLabel(label: string) {
  const [title, detail] = label.split(fixtureFieldSeparator);
  return detail ? title + ' (' + detail + ')' : title;
}

export default function FixtureScreen() {
  const [index, select] = useState(0);
  const [rows, setRows] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    if (__DEV__)
      preview(scenarios[index]).then((lines) => {
        if (active) setRows(lines);
      });
    return () => {
      active = false;
    };
  }, [index]);
  return (
    <Screen scroll>
      <Stack gap="md">
        <AppText variant="sectionTitle">
          Fixture đăng ký và vận hành chuyến
        </AppText>
        <AppText>{scenarioLabel(scenarios[index].label)}</AppText>
        {rows.map((line) => (
          <Stack key={line} gap="xs">
            {line.split(fixtureFieldSeparator).map((field, index) => (
              <AppText key={index} tone={index === 0 ? 'default' : 'muted'}>
                {field}
              </AppText>
            ))}
          </Stack>
        ))}
        {scenarios.map((s, i) => (
          <Button
            key={scenarioLabel(s.label)}
            size="compact"
            variant={index === i ? 'primary' : 'secondary'}
            onPress={() => select(i)}
          >
            {scenarioLabel(s.label)}
          </Button>
        ))}
      </Stack>
    </Screen>
  );
}
