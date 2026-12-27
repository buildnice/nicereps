import { router } from 'expo-router';

import { writeSetting } from '@/platform/db';
import { Onboarding } from '@/ui/onboarding';

export default function OnboardingRoute() {
  return (
    <Onboarding
      onComplete={(openImport) => {
        writeSetting('onboarded', '1');
        if (openImport) router.replace('/import');
        else router.back();
      }}
    />
  );
}
