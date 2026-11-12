import React from 'react';
import {Text} from 'react-native';
import {CloudPanel} from '@relight/cloud';
import {useStudio} from '@/studio/store';
import {Page,PageTitle} from '@/studio/ui';
export default function CloudScreen(){
  const {localStore,cloudAuth,cloudSession,cloud,appleError}=useStudio();
  return <Page><PageTitle title="账号与云备份" subtitle="本机保存与云端确认分别显示"/>
    {appleError?<Text accessibilityRole="alert">{appleError}</Text>:null}
    {localStore?<CloudPanel key={localStore.workspace.workspaceId} auth={cloudAuth} session={cloudSession} store={localStore} cloud={cloud}/>:<Text>正在打开资料库…</Text>}
  </Page>;
}
