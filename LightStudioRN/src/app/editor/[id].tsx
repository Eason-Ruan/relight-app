import {useLocalSearchParams} from 'expo-router';
import {ProjectEditorScreen} from '@/studio/ProjectEditorScreen';
export default function EditorScreen(){
  const {id,revisionId,fresh}=useLocalSearchParams<{id:string;revisionId?:string;fresh?:string}>();
  return <ProjectEditorScreen key={id+':'+(revisionId??'head')} id={id} revisionId={revisionId} fresh={fresh === '1'}/>;
}
