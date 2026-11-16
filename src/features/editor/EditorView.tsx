import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import Slider from '@react-native-community/slider';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SpatialRelightView } from '../../../modules/spatial-relight';
import type { DepthModel, LightKind, RelightLook, RenderMode } from '../../../modules/spatial-relight/src/types';
import {lightAngles, lightQuaternion} from '../../shared/lightOrientation';
import {linearRGBToHex} from '../../shared/color';
import type { EditorViewModel } from './EditorViewModel';
import {reconstructionPipelines,reconstructionMetricsText} from './reconstructionPresentation';

const modes: readonly [RenderMode, string][] = [['camera', '原图'], ['relight', '补光'], ['depth', '深度'], ['normals', '法线']];
const depthModels: readonly [DepthModel, string][] = [['depthartSmall', 'DepthART Small'], ['depthartBase', 'DepthART Base'], ['depthartLarge', 'DepthART Large'], ['daV2Small', 'DA V2 Small'], ['da3', 'DA3']];
const depthModelLabels: Record<DepthModel, string> = { daV2Small: 'DA V2 Small · 518×392', da3: 'DA3 · 336×252', depthartSmall: 'DepthART Small · 448×448', depthartBase: 'DepthART Base · 448×448', depthartLarge: 'DepthART Large · 448×448' };
const trackingLabels = { initializing: '初始化', normal: '正常', limited: '受限', relocalizing: '重定位中', unavailable: '不可用', notApplicable: '不适用' };
const geometryLabels = { waitingCalibration: '等待校准', valid: '可用', stale: '等待刷新', failed: '失败' };
const modelLabels = { ready: '就绪', loading: '加载中', failed: '失败' };

function Button({ label, onPress, disabled = false, selected = false }: { label: string; onPress: () => void; disabled?: boolean; selected?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.button, selected && styles.selected, disabled && styles.disabled, pressed && styles.pressed]}><Text style={[styles.buttonText, selected && styles.selectedText]}>{label}</Text></Pressable>;
}

const kindLabels: Record<LightKind, string> = {point: '点光源', area: '面光源', spot: '聚光灯'};
const kinds: LightKind[] = ['point', 'area', 'spot'];

function Range({label, value, min, max, unit, onChange, disabled}: {
  label: string; value: number; min: number; max: number; unit: string; onChange: (value: number) => void; disabled?: boolean;
}) {
  return <View>
    <View style={styles.labelRow}><Text style={styles.label}>{label}</Text><Text style={styles.value}>{unit === 'm' ? value.toFixed(2) : Math.round(value)} {unit}</Text></View>
    <Slider accessibilityLabel={label} value={value} minimumValue={min} maximumValue={max} disabled={disabled}
      onValueChange={onChange} onSlidingComplete={onChange} minimumTrackTintColor="#D6F28D" thumbTintColor="#D6F28D" />
  </View>;
}

export function EditorView({ viewModel, onBack, templatePanel, onExport, showCalibrationPanel = false, showBackButton = true, active = true }: { viewModel: EditorViewModel; onBack: () => void; templatePanel?:React.ReactNode; onExport?:(type:'image'|'video'|'lights')=>void; showCalibrationPanel?:boolean; showBackButton?:boolean; active?:boolean }) {
  const state = useSyncExternalStore(viewModel.subscribe, viewModel.getSnapshot, viewModel.getSnapshot);
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const landscape = width > height;
  const [lookSelection, setLookSelection] = useState<{sessionId: string; look: RelightLook} | null>(null);
  const relightLook = lookSelection && lookSelection.sessionId === state.session?.sessionId ? lookSelection.look : 'classic';
  const setRelightLook = (look: RelightLook) => { if (state.session) setLookSelection({sessionId: state.session.sessionId, look}); };
  const [panel, setPanel] = useState<'放置' | '灯光' | '对比' | '存档' | '校准'>('放置');
  useEffect(() => {
    return viewModel.connect();
  }, [viewModel]);
  useEffect(() => {
    viewModel.setAppActive(active && AppState.currentState === 'active');
    const subscription = AppState.addEventListener('change', status => viewModel.setAppActive(active && status === 'active'));
    return () => {subscription.remove(); viewModel.setAppActive(false);};
  }, [viewModel, active]);
  const session = state.session;
  const reconstructed=!viewModel.technicalDemo || !!session?.pipeline || viewModel.reconstruct;
  const reconstructionDisabled=!session || state.busy || state.reconstructionBusy || session.lifecycle==='closed';
  const light = state.drafts.find(item => item.lightId === state.selectedLightId);
  const rollHint = useRef<{id: string; value: number} | null>(null);
  const angles = light && lightAngles(light.pose.orientationQuat, rollHint.current?.id === light.lightId ? rollHint.current.value : 0);
  const enabledCount = state.drafts.filter(item => item.enabled !== false).length;
  const limit = state.capabilities?.maxLights ?? 1;
  const canManage = session?.lifecycle === 'running' && !state.busy && !state.restorationPending;
  const placing = panel === '放置' && !!state.placement;
  const sensorDepth = session?.depthSource === 'sceneDepth';
  const previewMode = panel === '校准' && !reconstructed ? sensorDepth ? 'none' : 'calibrate' : panel === '放置' ? state.interactionMode : 'none';
  const base = session?.lights.find((item) => item.lightId === light?.lightId)?.basePositionM;
  const lightHeight = light?.space === 'arWorld' && base ? Math.max(0, Math.min(3, light.pose.positionM.y - base.y)) : 0.6;
  const editable = !!light && session?.lifecycle === 'running' && !state.busy && !state.restorationPending;
  const saveEnabled = !!session?.canSave && !state.busy && !state.restorationPending;
  const referenceUri=state.referenceImageUri??state.lastSnapshot?.referenceImageUri;
  // The parent SafeAreaView already applies insets. Measure its actual child
  // viewport so a landscape row never sizes itself from unbounded text content.
  const viewportWidth = measuredWidth ?? Math.max(0, width - insets.left - insets.right);
  const contentWidth = Math.max(0, viewportWidth - 40);
  const previewWidth = landscape ? Math.min(contentWidth * 0.57, Math.max(0, height - 178) * 4 / 3) : Math.min(contentWidth, height * 0.36);
  return <View style={styles.root}>
    <View style={styles.header}>
      {showBackButton && <Button label="‹ 返回" onPress={onBack} />}
      <View style={styles.heading}><Text style={styles.title}>空间补光</Text><Text style={styles.subtitle}>本机编辑</Text></View>
    </View>
    <View onLayout={(event) => setMeasuredWidth(event.nativeEvent.layout.width)} style={[styles.workspace, landscape && styles.landscape]}>
      <View style={[styles.previewColumn, { width: previewWidth }]}>
        <View pointerEvents={(panel === '放置' || panel === '校准') && session?.lifecycle === 'running' && !state.busy && session.appliedDraftSeq >= state.draftSeq ? 'auto' : 'none'} style={[styles.preview, { width: previewWidth, aspectRatio: landscape ? 4 / 3 : 3 / 4 }]}>
          {session ? <SpatialRelightView
            key={session.sessionId} relightLook={relightLook} testID="spatial-relight-preview" sessionId={session.sessionId} renderMode={panel === '校准' && !reconstructed ? sensorDepth ? 'depth' : 'calibration' : state.renderMode} interactionMode={previewMode}
            activeLightId={placing ? state.placement?.lightId : state.selectedLightId} placementKind={placing ? state.placement?.kind : undefined}
            style={StyleSheet.absoluteFill}
            onPreviewReady={(event) => viewModel.previewReady(event.nativeEvent.sessionId, event.nativeEvent.viewportRevision)}
            onViewError={(event) => viewModel.viewError(event.nativeEvent)}
          /> : <View style={styles.previewEmpty}><Text style={styles.emptyIcon}>◉</Text><Text style={styles.emptyText}>{state.phase === 'unsupported' ? '此设备不支持 AR' : state.phase === 'error' ? '场景未就绪' : '正在启动相机…'}</Text></View>}
          {session && !session.previewReady && <View pointerEvents="none" style={styles.previewNotice}><Text style={styles.previewNoticeText}>等待原生相机预览</Text></View>}
        </View>
        {session && <Text style={styles.status}>追踪：{trackingLabels[session.tracking]}　深度：{session.depthStatus === 'preparing' ? '准备中' : session.depthStatus === 'waiting' ? '等待恢复' : reconstructed && session.geometryStatus === 'waitingCalibration' ? '等待深度' : geometryLabels[session.geometryStatus]}　来源：{session.depthSource === 'sceneDepth' ? 'LiDAR' : depthModelLabels[session.depthModel]}{state.applying ? '　应用参数中' : ''}</Text>}
      </View>
      <ScrollView key={panel} testID="editor-scroll" style={{ flex: 1, alignSelf: 'stretch' }} contentContainerStyle={styles.panel} keyboardShouldPersistTaps="handled">
        <View testID="editor-controls" collapsable={false} style={styles.controls}>
        {state.error && <Text accessibilityRole="alert" style={styles.error}>{state.error}</Text>}
        {state.notice && panel === '放置' && <Text testID="editor-notice" style={styles.notice}>{state.notice}</Text>}
        {session?.modelMessage && <Text style={styles.status}>{session.modelMessage}</Text>}
        {session?.geometryMessage && <Text style={styles.status}>{session.geometryMessage}</Text>}
        {session?.message && <Text style={styles.status}>{session.message}</Text>}
        {panel === '校准' && !reconstructed && <View style={styles.card}>
          <Text style={styles.sectionTitle}>{sensorDepth ? 'LiDAR 传感器深度' : '自动选面与手动锁定'}</Text>
          <Text style={styles.helper}>{sensorDepth ? '当前显示原始 sceneDepth；没有传感器数据时等待恢复，不使用单目回退。此模式无需选择校准区域。' : `自动选择可见的 36 厘米区域${session && session.depthModel !== 'da3' ? '，需要充足的远近跨度' : ''}。青色为边界，绿色为候选范围，黄色为当前区域。点选后手动锁定。`}</Text>
          {!sensorDepth && <Text style={styles.label}>{session?.calibrationMode === 'manualLocked' ? '手动锁定' : '自动选面'} · {session?.candidateCount ?? 0} 个候选 · {session?.calibrationRegionId?.slice(0,8) ?? '等待区域'}</Text>}
          {!sensorDepth && <Button label="恢复自动选面" disabled={!canManage} onPress={() => {void viewModel.resumeAutomaticCalibration();}} />}
        </View>}
        {panel === '对比' && <View style={styles.card}>
        {viewModel.technicalDemo && (reconstructed ? <>
          <Text style={styles.sectionTitle}>计算管线{state.reconstructionBusy?' · 切换中…':''}</Text>
          <View testID="reconstruction-pipeline-selector" style={styles.row}>
            {reconstructionPipelines.filter(([pipeline])=>state.capabilities?.reconstructCombinations?.some(pair=>pair.pipeline===pipeline)).map(([pipeline,label])=>
              <Button key={pipeline} label={label} selected={session?.pipeline===pipeline} disabled={reconstructionDisabled}
                onPress={()=>{void viewModel.setReconstruction({pipeline});}} />)}
          </View>
          {!state.capabilities?.reconstructCombinations?.length && <Text style={styles.helper}>请更新开发构建以使用计算管线对比。</Text>}
          <View testID="reconstruction-model-selector" style={styles.row}>
            {depthModels.filter(([model])=>state.capabilities?.reconstructCombinations?.some(pair=>pair.pipeline===session?.pipeline&&pair.model===model)).map(([model,label])=>
              <Button key={model} label={label} selected={session?.depthModel===model} disabled={reconstructionDisabled}
                onPress={()=>{void viewModel.setReconstruction({model});}} />)}
          </View>
          <Text style={styles.label}>画面与深度的时间对齐</Text>
          <View testID="reconstruction-timing-selector" style={styles.row}>
            <Button label="同帧" selected={session?.timing==='matched'} disabled={reconstructionDisabled} onPress={()=>{void viewModel.setReconstruction({timing:'matched'});}} />
            <Button label="实时" selected={session?.timing==='live'} disabled={reconstructionDisabled} onPress={()=>{void viewModel.setReconstruction({timing:'live'});}} />
            <Button label={session?.showBulbs===false?'灯泡：隐藏':'灯泡：显示'} selected={session?.showBulbs!==false} disabled={reconstructionDisabled} onPress={()=>{void viewModel.setReconstruction({showBulbs:session?.showBulbs===false});}} />
          </View>
          <Text style={styles.helper}>{session?.timing==='live'?'实时模式使用最新相机画面与最近完成的深度，移动时可能出现轮廓错位。':'同帧模式将同一次拍摄的画面与深度一起显示；模型较慢时，画面更新也会较慢。'}</Text>
          {state.metrics && <Text testID="reconstruction-metrics" style={styles.status}>{reconstructionMetricsText(state.metrics,session?.pipeline)}</Text>}
          <Text style={styles.helper}>呈现/提交包含重复画面；TypeGPU 以已完成的呈现提交计数。{session?.pipeline==='typegpu'?'纯 TypeGPU 绘制 GPU 计数尚未可靠验证，暂不显示。':'GPU 时间仅显示实际可用的测量值。'}</Text>
        </> : <>
          <Text style={styles.sectionTitle}>补光外观 · 同一组灯光</Text>
          <View testID="relight-look-selector" style={styles.row}>
            <Button label="经典" selected={relightLook === 'classic'} disabled={!session} onPress={() => setRelightLook('classic')} />
            <Button label="TypeGPU" selected={relightLook === 'typegpu'} disabled={!session} onPress={() => setRelightLook('typegpu')} />
          </View>
          <Text style={styles.helper}>切换外观后选择补光或法线查看差异；阴影仅来自当前画面内可见几何。</Text>
          {showCalibrationPanel && state.metrics && <Text style={styles.status}>
            {state.metrics.fps.toFixed(1)} FPS　GPU {state.metrics.gpuMilliseconds?.toFixed(1) ?? '—'} ms　推理 {state.metrics.inferenceMilliseconds?.toFixed(1) ?? '—'} ms　覆盖 {Math.round(state.metrics.coverage * 100)}%
            {'\n'}后端 {session?.inferenceBackend ?? '—'} · 实际推理 {state.metrics.successfulPredictionCount ?? 0} 次 · 首次可用 {state.metrics.firstDepthReadyMilliseconds?.toFixed(0) ?? '—'} ms · 换面 {state.metrics.lastRegionSwitchMilliseconds?.toFixed(0) ?? '—'} ms{'\n'}深度年龄 {state.metrics.depthAgeMilliseconds?.toFixed(0) ?? '—'} ms · 有效强度 {state.metrics.depthFreshness == null ? '—' : Math.round(state.metrics.depthFreshness * 100) + '%'}{'\n'}P95 帧间隔 {state.metrics.p95FrameMilliseconds?.toFixed(1) ?? '—'} ms　温控 {state.metrics.thermalState ?? '—'}
          </Text>}
          <View testID="depth-model-selector" style={styles.row}><Button label="设备默认" selected={session?.depthSelection === 'deviceDefault'} disabled={!session || state.busy} onPress={() => {void viewModel.useDeviceDepth();}} />{depthModels.filter(([model]) => state.capabilities?.models.includes(model) && (viewModel.technicalDemo || !model.startsWith('depthart'))).map(([model, label]) =>
            <Button key={model} label={label} selected={session?.depthSelection !== 'deviceDefault' && session?.depthModel === model}
              onPress={() => { void viewModel.setDepthModel(model); }}
              disabled={!session || state.busy || session.lifecycle === 'closed' || session.lifecycle === 'failed'} />)}</View>
        </>)}
        {!viewModel.technicalDemo && <>
          <View style={styles.row}><Button label={state.showBulbs ? '隐藏灯体' : '显示灯体'} selected={state.showBulbs} disabled={!session || state.busy} onPress={() => {void viewModel.toggleBulbs();}} /></View>
          <View style={styles.labelRow}><Text style={styles.label}>环境亮度</Text><Text style={styles.value}>{state.ambientExposure.toFixed(2)}</Text></View>
          <Slider accessibilityLabel="环境亮度" minimumValue={0} maximumValue={1.20} step={0.05} value={state.ambientExposure} disabled={!canManage} onValueChange={viewModel.setAmbientExposure} onSlidingComplete={viewModel.completeAmbientExposure} minimumTrackTintColor="#D6F28D" thumbTintColor="#D6F28D" />
          <Button label="重置环境亮度" disabled={!canManage} onPress={viewModel.resetAmbientExposure} />
        </>}
        <View style={styles.row}>{modes.filter(([mode])=>viewModel.technicalDemo || mode==='camera' || mode==='relight').map(([mode, label]) => <Button key={mode} label={label} selected={mode === state.renderMode} onPress={() => viewModel.setRenderMode(mode)} disabled={!session} />)}</View>
        {viewModel.technicalDemo && session && <Text testID="selected-depth-model" style={styles.status}>当前来源：{session.depthSource === 'sceneDepth' ? '原始 LiDAR sceneDepth' : depthModelLabels[session.depthModel]}</Text>}
        {viewModel.technicalDemo && session && <Text style={styles.status}>深度模型：{modelLabels[session.modelState]} · {session.inferenceBackend ?? 'CoreML CPU+ANE'} · 实际推理 {session.successfulPredictionCount ?? 0} 次</Text>}
        </View>}
        {panel === '放置' && <View testID="editor-placement-card" collapsable={false} style={styles.card}>
          <Text style={styles.sectionTitle}>{placing ? (reconstructed?'点击位置添加':'点击平面添加') + kindLabels[state.placement!.kind] : previewMode === 'aim' ? '点击要照亮的位置' : '点击预览放置'}</Text>
          {(placing || previewMode === 'aim') && <Button label="取消" onPress={() => {viewModel.cancelPlacement(); setPanel('灯光');}} />}
          <View style={styles.row}>
            <Button label="放置 / 移动灯" selected={state.interactionMode === 'light'} onPress={() => light ? viewModel.setInteractionMode('light') : viewModel.beginPlacement('point')} disabled={session?.lifecycle !== 'running' || state.busy} />
          </View>
          <Text testID="editor-placement-help" style={styles.helper}>{reconstructed?'点击位置在相机前方 1 米处放灯；单指拖动移动，双指捏合调整距离。无需选择校准平面。':'缓慢移动设备扫描场景，直接点击目标放置点光源。再次点击可移动选中灯；未命中时继续点选。'}</Text>
        </View>}
        {panel === '灯光' && <View style={styles.card}>
          <Text style={styles.sectionTitle}>灯光</Text>
          <Text style={styles.helper}>{enabledCount} / {limit} 盏已启用{enabledCount >= limit ? ' · 请先关闭一盏再添加' : ''}</Text>
          <View style={styles.row}>{kinds.map(kind => <Button key={kind} label={'＋' + kindLabels[kind]}
            disabled={!canManage || enabledCount >= limit}
            onPress={() => {viewModel.beginPlacement(kind); setPanel('放置');}} />)}</View>
          <Text style={styles.helper}>点击目标放灯，深度就绪后自动显示补光。</Text>
          {state.drafts.map((item, index) => {
            const actual = session?.lights.find(saved => saved.lightId === item.lightId);
            const rgb = item.colorInputRGB ?? actual?.colorLinearRGB ?? [1,1,1];
            return <View style={styles.row} key={item.lightId}>
              <View accessibilityLabel={'灯光颜色 ' + linearRGBToHex(rgb)} style={[styles.dot, {backgroundColor: linearRGBToHex(rgb)}]} />
              <Button label={kindLabels[item.kind ?? 'point'] + ' ' + (index + 1)} selected={item.lightId === state.selectedLightId}
                onPress={() => viewModel.selectLight(item.lightId)} />
              <Button label={item.enabled === false ? '已关闭' : '已启用'} disabled={!canManage} onPress={() => viewModel.toggleLight(item.lightId)} />
              <Button label="删除" disabled={!canManage} onPress={() => viewModel.deleteLight(item.lightId)} />
            </View>;
          })}
          {light && <View style={styles.row}>
            <Button label="移动选中灯" disabled={!editable} onPress={() => {viewModel.setInteractionMode('light'); setPanel('放置');}} />
            {light.kind && light.kind !== 'point' && <Button label="点选照向位置" disabled={!editable}
              onPress={() => {viewModel.setInteractionMode('aim'); setPanel('放置');}} />}
          </View>}
          <View style={styles.labelRow}><Text style={styles.label}>{reconstructed?'相对灯座高度':'离地高度'}</Text><Text style={styles.value}>{lightHeight.toFixed(2)} m</Text></View>
          <Slider accessibilityLabel={reconstructed?'相对灯座高度，零到三米':'灯光离地高度，零到三米'} minimumValue={0} maximumValue={3} value={lightHeight} disabled={!editable} onValueChange={viewModel.setHeight} onSlidingComplete={viewModel.completeHeight} minimumTrackTintColor="#D6F28D" maximumTrackTintColor="#3B4853" thumbTintColor="#D6F28D" />
          <View style={styles.labelRow}><Text style={styles.label}>强度</Text><Text style={styles.value}>{(light?.intensityScale ?? 1).toFixed(2)} ×</Text></View>
          <Slider accessibilityLabel="灯光强度，零到四倍" minimumValue={0} maximumValue={4} value={light?.intensityScale ?? 1} disabled={!editable} onValueChange={viewModel.setIntensity} onSlidingComplete={viewModel.completeIntensity} minimumTrackTintColor="#D6F28D" maximumTrackTintColor="#3B4853" thumbTintColor="#D6F28D" />
          {angles && light && (light.kind === 'area' || light.kind === 'spot') && <>
            {(['yaw', 'pitch', ...(light.kind === 'area' ? ['roll'] : [])] as ('yaw'|'pitch'|'roll')[]).map(axis =>
              <Range key={axis} label={{yaw:'水平朝向',pitch:'俯仰',roll:'面内旋转'}[axis]} value={angles[axis]}
                min={axis === 'pitch' ? -90 : -180} max={axis === 'pitch' ? 90 : 180} unit="°" disabled={!editable}
                onChange={value => {
                  const next = {...angles, [axis]: value};
                  rollHint.current = {id: light.lightId, value: next.roll};
                  viewModel.setOrientation(lightQuaternion(next));
                }} />)}
            {light.kind === 'area' && <>
              <Range label="灯面宽度" value={light.areaWidth} min={0.05} max={2} unit="m" disabled={!editable}
                onChange={value => viewModel.setShapeValue('areaWidth',value)} />
              <Range label="灯面高度" value={light.areaHeight} min={0.05} max={2} unit="m" disabled={!editable}
                onChange={value => viewModel.setShapeValue('areaHeight',value)} />
            </>}
            {light.kind === 'spot' && <Range label="光束全角" value={light.coneAngleDeg} min={5} max={120} unit="°" disabled={!editable}
              onChange={value => viewModel.setShapeValue('coneAngleDeg',value)} />}
            <Range label="边缘柔和度" value={light.softness * 100} min={0} max={100} unit="%" disabled={!editable}
              onChange={value => viewModel.setShapeValue('softness',value / 100)} />
          </>}
          <View style={styles.row}>
            <Button label="RGB 颜色" selected={light?.colorMode === 'rgb'} disabled={!editable} onPress={() => viewModel.applyColor()} />
            <Button label="色温" selected={light?.colorMode === 'temperature'} disabled={!editable} onPress={() => viewModel.setTemperature(light?.colorTemperatureK ?? 5500)} />
          </View>
          {light?.colorMode === 'temperature' && <Range label="色温" min={2700} max={8000} value={light.colorTemperatureK ?? 5500} unit="K"
            disabled={!editable} onChange={viewModel.setTemperature} />}

          <View style={styles.row}>
            <TextInput accessibilityLabel="六位 RGB 颜色" style={styles.colorInput} value={state.colorHex} onChangeText={viewModel.setColorInput} editable={editable} autoCapitalize="characters" autoCorrect={false} maxLength={7} returnKeyType="done" onSubmitEditing={() => viewModel.applyColor()} />
            <Button label="应用" disabled={!editable} onPress={() => viewModel.applyColor()} />
          </View>
          <View style={styles.row}>{[['#FFFFFF', '白色'], ['#FFE0B8', '暖色'], ['#A9CDFF', '冷色'], ['#FF7D9C', '粉色']].map(([hex, label]) => <Pressable key={hex} accessibilityRole="button" accessibilityLabel={`${label} ${hex}`} disabled={!editable} onPress={() => viewModel.applyColor(hex)} style={[styles.swatch, { backgroundColor: hex }, !editable && styles.disabled]} />)}</View>
        </View>}
        {panel === '存档' && <>
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>本机保存</Text>
          <Text style={styles.helper}>保存 AR 地图、灯光与参考图。{reconstructed?'恢复需返回同一场景并等待重定位。':'恢复需返回同一场景，等待重定位并重新校准。'}</Text>
          <View style={styles.row}>
            <Button label="新场景" disabled={state.busy || !state.capabilities?.arSupported} onPress={() => { void viewModel.newScene(); }} />
            <Button label={state.busy ? '处理中…' : '保存'} disabled={!saveEnabled} onPress={() => { void viewModel.save(); }} />
            <Button label="恢复最近" disabled={state.busy || (!state.lastSnapshot && !state.savedRevisionId) || !state.capabilities?.arSupported} onPress={() => { void viewModel.restoreLatest(); }} />
          </View>
          {referenceUri && <View style={styles.reference}><Image source={{ uri: referenceUri }} resizeMode="contain" style={styles.referenceImage} accessibilityLabel="最近存档的原场景参考图" /><Text style={styles.helper}>最近存档的场景参考图</Text></View>}
        </View>
        {templatePanel}
        {onExport && <Button label="导出已保存布光方案" disabled={state.busy || !state.savedRevisionId} onPress={() => onExport('lights')} />}
        </>}
        </View>
      </ScrollView>
    </View>
    <View style={styles.toolbar}>{(['放置', '校准', '灯光', '对比', '存档'] as const).filter(item => item !== '校准' || (showCalibrationPanel && !reconstructed)).map(item =>
      <Button key={item} label={item} selected={panel === item} onPress={() => {if (item !== '放置' && (state.placement || state.interactionMode === 'aim')) viewModel.cancelPlacement(); setPanel(item);}} />
    )}</View>
  </View>;
}

const styles = StyleSheet.create({
  workspace: { flex: 1, paddingHorizontal: 12, alignItems: 'center', gap: 8 },
  dot: {width: 14, height: 14, borderRadius: 7, borderWidth: 1, borderColor: '#A0ADB1'},
  panel: { paddingVertical: 8, paddingHorizontal: 4 },
  toolbar: { flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 8, backgroundColor: '#182027' },
  root: { flex: 1, backgroundColor: '#0D1319' }, header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 12, gap: 15 }, heading: { gap: 3 }, title: { color: '#F4F2E9', fontSize: 23, fontWeight: '700' }, subtitle: { color: '#91A0AC', fontSize: 12 }, content: { padding: 20, paddingTop: 6, gap: 20, paddingBottom: 40 }, landscape: { flexDirection: 'row', alignItems: 'flex-start' }, previewColumn: { alignItems: 'center', gap: 12 }, preview: { backgroundColor: '#06090D', borderRadius: 18, overflow: 'hidden' }, previewEmpty: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20, gap: 18 }, emptyIcon: { color: '#4A5D6A', fontSize: 58 }, emptyText: { color: '#AAB7C1', fontSize: 16, textAlign: 'center' }, previewNotice: { position: 'absolute', top: 14, left: 14, right: 14, alignItems: 'center' }, previewNoticeText: { color: '#E0E8ED', backgroundColor: '#182027DD', padding: 8, borderRadius: 8 }, controls: { gap: 14, minWidth: 0 }, card: { backgroundColor: '#182027', borderRadius: 18, padding: 18, gap: 12 }, sectionTitle: { fontSize: 17, fontWeight: '600', color: '#F4F2E9' }, row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' }, button: { paddingHorizontal: 13, paddingVertical: 11, backgroundColor: '#25313B', borderRadius: 10 }, selected: { backgroundColor: '#D6F28D' }, buttonText: { color: '#DEE5EB', fontSize: 14, fontWeight: '500' }, selectedText: { color: '#1A2510' }, disabled: { opacity: 0.35 }, pressed: { opacity: 0.7 }, helper: { color: '#A5B3BE', lineHeight: 21, fontSize: 13 }, notice: { color: '#DAE6BB', lineHeight: 23, fontSize: 14 }, error: { color: '#FFB0A8', backgroundColor: '#3A2228', borderRadius: 12, padding: 14, lineHeight: 22 }, status: { color: '#A5B3BE', fontSize: 12, alignSelf: 'flex-start' }, labelRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }, label: { color: '#D6DFE6', fontSize: 14 }, value: { color: '#D6F28D', fontSize: 14, fontVariant: ['tabular-nums'] }, colorInput: { flex: 1, minWidth: 120, backgroundColor: '#0D1319', color: '#F4F2E9', borderWidth: 1, borderColor: '#36444F', borderRadius: 10, padding: 12, fontSize: 16 }, swatch: { width: 38, height: 38, borderRadius: 19, borderWidth: 2, borderColor: '#52606C', marginRight: 4 }, reference: { gap: 8 }, referenceImage: { width: '100%', height: 140, backgroundColor: '#0D1319', borderRadius: 10 },
});
