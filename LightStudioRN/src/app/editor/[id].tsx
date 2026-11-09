import {useLocalSearchParams} from 'expo-router';
import {ProjectEditorScreen} from '@/studio/ProjectEditorScreen';
export default function EditorScreen(){
  const {id,revisionId}=useLocalSearchParams<{id:string;revisionId?:string}>();
  return <ProjectEditorScreen key={id+':'+(revisionId??'head')} id={id} revisionId={revisionId}/>;
}
