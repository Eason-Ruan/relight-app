import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';
import { AccountFeature, AccountRequiredContent } from '@/studio/account-gate';
import { useStudio } from '@/studio/store';
import { Page } from '@/studio/ui';

export default function AuthRequiredScreen() {
  const { feature, templateId, projectId } = useLocalSearchParams<{ feature?: string; templateId?: string; projectId?: string }>();
  const store = useStudio();
  const selected: AccountFeature = feature === 'projects' || feature === 'plans' ? feature : 'favorites';
  useFocusEffect(useCallback(() => {
    if (!store.guestSession) router.dismissTo('/(tabs)');
  }, [store.guestSession]));
  if (!store.guestSession) return null;
  return <Page><AccountRequiredContent feature={selected} context={{ templateId, projectId }} /></Page>;
}
