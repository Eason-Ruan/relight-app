import {useLocalSearchParams} from 'expo-router';
import {ProjectEditorScreen} from '@/studio/ProjectEditorScreen';
export default function EditorScreen(){
  const {id,revisionId,fresh,templateId}=useLocalSearchParams<{id:string;revisionId?:string;fresh?:string;templateId?:string}>();
  return <ProjectEditorScreen key={id+':'+(revisionId??'head')} id={id} revisionId={revisionId} fresh={fresh === '1'} templateId={templateId}/>;
}
