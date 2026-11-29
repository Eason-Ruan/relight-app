import React, {forwardRef, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {ActivityIndicator, AppState, Pressable, Text, View} from 'react-native';
import {SpatialRelightView, spatialRelight} from '../../../modules/spatial-relight';
import type {BulbDisplayMode, RelightLook, RenderMode, SessionState, TemplateCylinder, TemplateTool} from '../../../modules/spatial-relight';
import type {PhotoLight} from '../../integration/PhotoLighting';
import type {LightingSnapshotDTO} from '../../core/models/lighting';
import {PhotoPreviewSession} from './PhotoPreviewSession';

export interface PhotoRelightPreviewHandle {capture(ambientExposure?: number): Promise<LightingSnapshotDTO>; previewExposure(value: number): void; completeExposure(value: number): Promise<void>; settleTemplateCylinder(): Promise<TemplateCylinder | undefined>; setTemplateTool(tool: TemplateTool): Promise<void>; setTemplateCylinder(cylinder: TemplateCylinder | null): Promise<void>; placeTemplateCylinder(): Promise<void>; faceTemplateCylinderCamera(): Promise<TemplateCylinder | undefined>; setTemplatePreview(lights: readonly PhotoLight[], ambientExposure: number): Promise<void>; clearTemplatePreview(): Promise<void>; applyTemplate(lights: readonly PhotoLight[], ambientExposure: number): Promise<void>; bringLightIntoView(id: string): Promise<void>}
interface Props {
  workspaceId: string; projectId: string; sourceAssetId: string; sourceUri: string; lights: readonly PhotoLight[];
  activeLightId: string | null; interactionMode?: 'light' | 'aim' | 'template' | 'none';
  relightLook?: RelightLook;
  technicalDemo?: boolean;
  ambientExposure?: number;
  showBulbs?: boolean;
  bulbDisplayMode?: BulbDisplayMode;
  renderMode?: RenderMode;
  onTemplateCylinderChange?(cylinder: TemplateCylinder | undefined, cameraYaw?: number): void;
  onImageSizeChange?(size: {width:number;height:number}): void;
  onSelectLight?(id: string): void;
  onAimComplete?(): void;
  onLightsChange(lights: PhotoLight[]): void;
  onReadyChange?(ready: boolean): void;
}
const displayMode = (props: Props): BulbDisplayMode => props.bulbDisplayMode ?? (props.showBulbs === undefined ? 'body' : props.showBulbs ? 'body' : 'hidden');
/** Native events and acknowledgements are owned by one disposable scene generation. */
export const PhotoRelightPreview = forwardRef<PhotoRelightPreviewHandle, Props>(function PhotoRelightPreview(props, ref) {
  const latest = useRef(props); latest.current = props;
  const controller = useRef<PhotoPreviewSession | null>(null);
  const [state, setState] = useState<SessionState | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const generation = useRef(0), modelInFlight = useRef(false);
  const [working, setWorking] = useState(false);
  useImperativeHandle(ref, () => ({capture: async (ambientExposure?: number) => {
    if (ambientExposure !== undefined) latest.current = {...latest.current, ambientExposure};
    const owner = controller.current;
    if (!owner) throw new Error('请等待照片预览就绪');
    owner.setLights(latest.current.lights, false);
    owner.setAppearance(latest.current.ambientExposure ?? 0.50, displayMode(latest.current), false);
    return owner.capture();
  }, previewExposure: value => {
    latest.current = {...latest.current, ambientExposure: value};
    controller.current?.setAppearance(value, displayMode(latest.current));
  }, completeExposure: async value => {
    latest.current = {...latest.current, ambientExposure: value};
    await controller.current?.completeAppearance(value);
  }, settleTemplateCylinder: async () => controller.current?.settleTemplateCylinder(), setTemplateTool: async tool => {await controller.current?.setTemplateTool(tool);}, setTemplateCylinder: async value => {await controller.current?.setTemplateCylinder(value);},
  placeTemplateCylinder: async () => {await controller.current?.placeTemplateCylinder();},
  faceTemplateCylinderCamera: async () => controller.current?.faceTemplateCylinderCamera(),
  setTemplatePreview: async (lights, ambient) => {await controller.current?.setTemplatePreview(lights, ambient);},
  clearTemplatePreview: async () => {await controller.current?.clearTemplatePreview();},
  applyTemplate: async (lights, ambient) => {await controller.current?.applyTemplate(lights, ambient);},
  bringLightIntoView: async id => {await controller.current?.bringLightIntoView(id);},
  }));
  useEffect(() => {
    const token = ++generation.current;
    const current = () => token === generation.current;
    setState(null); setError(''); setWorking(false); modelInFlight.current = false;
    const owner = new PhotoPreviewSession(spatialRelight, props, {
      currentLights: () => latest.current.lights,
      currentAmbientExposure: () => latest.current.ambientExposure ?? 0.50,
      currentBulbDisplayMode: () => displayMode(latest.current),
      state: value => {if (current()) {
        setState(value);
        latest.current.onTemplateCylinderChange?.(value?.templateCylinder,value?.templateCameraYaw);
        if(value?.imageWidth && value.imageHeight)latest.current.onImageSizeChange?.({width:value.imageWidth,height:value.imageHeight});
      }},
      error: value => {if (current()) setError(value);},
      lights: value => {if (current()) latest.current.onLightsChange(value);},
    }, {technicalDemo: props.technicalDemo});
    controller.current = owner;
    owner.setLights(latest.current.lights, false); owner.setAppearance(latest.current.ambientExposure ?? 0.50, displayMode(latest.current), false); owner.open();
    owner.setForeground(AppState.currentState === 'active');
    const activity = AppState.addEventListener('change', value => owner.setForeground(value === 'active'));
    return () => {++generation.current; controller.current = null; activity.remove(); owner.dispose();};
    // Edits have their own stream and do not recreate scene ownership.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.workspaceId, props.projectId, props.sourceAssetId, props.sourceUri, props.technicalDemo, attempt]);
  useEffect(() => {controller.current?.setLights(props.lights);}, [props.lights]);
  useEffect(() => {controller.current?.setAppearance(props.ambientExposure ?? 0.50, displayMode(props));}, [props.ambientExposure, props.showBulbs, props.bulbDisplayMode]);
  useEffect(() => {props.onReadyChange?.(Boolean(state?.canSave && !error && !working));}, [state?.canSave, error, working, props.onReadyChange]);
  async function changeModel(model: 'daV2Small' | 'da3') {
    const owner = controller.current, token = generation.current;
    if (!owner || modelInFlight.current) return;
    modelInFlight.current = true; setWorking(true); setError(''); owner.setLights(latest.current.lights, false);
    try {await owner.setModel(model);}
    catch (cause) {if (token === generation.current) setError(cause instanceof Error ? cause.message : String(cause));}
    finally {if (token === generation.current) {modelInFlight.current = false; setWorking(false);}}
  }
  const selected = props.lights.find(light => light.id === props.activeLightId);
  return <View style={{flex: 1, minHeight: 0, backgroundColor: '#171D20'}}>
    {state ? <SpatialRelightView testID="photo-relight-preview" style={{flex: 1}} sessionId={state.sessionId} relightLook={props.relightLook} renderMode={props.renderMode ?? 'relight'} interactionMode={props.renderMode === 'camera' ? 'none' : props.interactionMode ?? 'light'} activeLightId={props.activeLightId ?? undefined} placementKind={selected?.kind ?? 'area'} onSelectLight={event => latest.current.onSelectLight?.(event.nativeEvent.lightId)} onAimComplete={() => latest.current.onAimComplete?.()} onPreviewReady={event => controller.current?.previewReady(event.nativeEvent.sessionId)} onViewError={event => controller.current?.viewError(event.nativeEvent)} /> : <ActivityIndicator style={{flex: 1}} color="#DDFB73" />}
    {props.technicalDemo && <View pointerEvents="box-none" testID="photo-demo-depth-model-selector" style={{position: 'absolute', top: 9, left: 9, right: 9, flexDirection: 'row', gap: 6}}>
      {(['daV2Small', 'da3'] as const).map(model => <Pressable key={model} disabled={working || state?.lifecycle !== 'running'} onPress={() => {void changeModel(model);}} accessibilityRole="button" accessibilityState={{selected: state?.depthModel === model, disabled: working || state?.lifecycle !== 'running'}} accessibilityLabel={`切换照片深度模型 ${model}`} style={{backgroundColor: state?.depthModel === model ? '#DDFB73' : '#FFFFFFDD', padding: 8, borderRadius: 12}}><Text style={{fontSize: 10, color: '#202A24'}}>{model === 'da3' ? 'DA3' : 'DA V2'}</Text></Pressable>)}
    </View>}
    {error || !state?.canSave || working ? <View style={{position: 'absolute', bottom: 9, left: 9, right: 9, borderRadius: 10, padding: 10, backgroundColor: '#202A24E8'}}><Text accessibilityRole={error ? 'alert' : undefined} style={{color: '#FFF', fontSize: 11}}>{error || state?.modelMessage || state?.geometryMessage || '正在准备照片深度与法线…'}</Text>{error ? <Pressable onPress={() => setAttempt(value => value + 1)}><Text style={{color: '#DDFB73', marginTop: 7}}>重新加载照片预览</Text></Pressable> : null}</View> : null}
  </View>;
});
