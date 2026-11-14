import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import Slider from '@react-native-community/slider';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SpatialRelightView } from '../../../modules/spatial-relight';
import type { DepthModel, RenderMode } from '../../../modules/spatial-relight/src/types';
import type { EditorViewModel } from './EditorViewModel';

const modes: readonly [RenderMode, string][] = [['camera', '原图'], ['relight', '补光'], ['depth', '深度'], ['normals', '法线']];
const depthModels: readonly [DepthModel, string][] = [['daV2Small', 'DA V2 Small'], ['da3', 'DA3']];
const depthModelLabels: Record<DepthModel, string> = { daV2Small: 'DA V2 Small · 518×392', da3: 'DA3 · 336×252' };
const trackingLabels = { initializing: '初始化', normal: '正常', limited: '受限', relocalizing: '重定位中', unavailable: '不可用' };
const geometryLabels = { waitingCalibration: '等待校准', valid: '可用', stale: '等待刷新', failed: '失败' };
const modelLabels = { ready: '就绪', loading: '加载中', failed: '失败' };

function Button({ label, onPress, disabled = false, selected = false }: { label: string; onPress: () => void; disabled?: boolean; selected?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.button, selected && styles.selected, disabled && styles.disabled, pressed && styles.pressed]}><Text style={[styles.buttonText, selected && styles.selectedText]}>{label}</Text></Pressable>;
}

export function EditorView({ viewModel, onBack, templatePanel, onExport, showCalibrationPanel = false, showBackButton = true }: { viewModel: EditorViewModel; onBack: () => void; templatePanel?:React.ReactNode; onExport?:(type:'image'|'video'|'lights')=>void; showCalibrationPanel?:boolean; showBackButton?:boolean }) {
  const state = useSyncExternalStore(viewModel.subscribe, viewModel.getSnapshot, viewModel.getSnapshot);
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const landscape = width > height;
  const [panel, setPanel] = useState<'放置' | '灯光' | '对比' | '存档' | '校准'>('放置');
  useEffect(() => {
    const disconnect = viewModel.connect();
    viewModel.setAppActive(AppState.currentState === 'active');
    const subscription = AppState.addEventListener('change', (status) => viewModel.setAppActive(status === 'active'));
    return () => { subscription.remove(); disconnect(); };
  }, [viewModel]);
  const session = state.session;
  const light = state.drafts[0];
  const base = session?.lights.find((item) => item.lightId === light?.lightId)?.basePositionM;
  const lightHeight = light && base ? Math.max(0, Math.min(3, light.pose.positionM.y - base.y)) : 0.6;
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
        <View pointerEvents={(panel === '放置' || panel === '校准') && session?.lifecycle === 'running' && !state.busy ? 'auto' : 'none'} style={[styles.preview, { width: previewWidth, aspectRatio: landscape ? 4 / 3 : 3 / 4 }]}>
          {session ? <SpatialRelightView
            key={session.sessionId} testID="spatial-relight-preview" sessionId={session.sessionId} renderMode={panel === '校准' ? 'calibration' : state.renderMode} interactionMode={panel === '校准' ? 'calibrate' : state.interactionMode}
            style={StyleSheet.absoluteFill}
            onPreviewReady={(event) => viewModel.previewReady(event.nativeEvent.sessionId, event.nativeEvent.viewportRevision)}
            onViewError={(event) => viewModel.viewError(event.nativeEvent)}
          /> : <View style={styles.previewEmpty}><Text style={styles.emptyIcon}>◉</Text><Text style={styles.emptyText}>{state.phase === 'unsupported' ? '此设备不支持 AR' : state.phase === 'error' ? '场景未就绪' : '正在启动相机…'}</Text></View>}
          {session && !session.previewReady && <View pointerEvents="none" style={styles.previewNotice}><Text style={styles.previewNoticeText}>等待原生相机预览</Text></View>}
        </View>
        {session && <Text style={styles.status}>追踪：{trackingLabels[session.tracking]}　几何：{geometryLabels[session.geometryStatus]}{state.applying ? '　应用参数中' : ''}</Text>}
      </View>
      <ScrollView key={panel} testID="editor-scroll" style={{ flex: 1, alignSelf: 'stretch' }} contentContainerStyle={styles.panel} keyboardShouldPersistTaps="handled">
        <View testID="editor-controls" collapsable={false} style={styles.controls}>
        {state.error && <Text accessibilityRole="alert" style={styles.error}>{state.error}</Text>}
        {state.notice && panel === '放置' && <Text testID="editor-notice" style={styles.notice}>{state.notice}</Text>}
        {session?.modelMessage && <Text style={styles.status}>{session.modelMessage}</Text>}
        {session?.geometryMessage && <Text style={styles.status}>{session.geometryMessage}</Text>}
        {session?.message && <Text style={styles.status}>{session.message}</Text>}
        {panel === '校准' && <View style={styles.card}>
          <Text style={styles.sectionTitle}>校准可视化</Text>
          <Text style={styles.helper}>斜拍桌边或地面的纹理，缓慢左右移动手机。青色虚线是已识别的边界；绿色区域内可以点选，选中后会出现黄色校准框。</Text>
          <Text style={styles.label}>{!session?.calibrationSelected ? '等待选择平面' : session.geometryStatus === 'valid' ? '当前深度已校准，可用于补光' : '已选择区域，等待有效深度'}</Text>
        </View>}
        {panel === '对比' && <View style={styles.card}>
        <View style={styles.row}>{modes.map(([mode, label]) => <Button key={mode} label={label} selected={mode === state.renderMode} onPress={() => viewModel.setRenderMode(mode)} disabled={!session} />)}</View>
        <View testID="depth-model-selector" style={styles.row}>{depthModels.filter(([model]) => state.capabilities?.models.includes(model)).map(([model, label]) =>
          <Button key={model} label={label} selected={session?.depthModel === model}
            onPress={() => { void viewModel.setDepthModel(model); }}
            disabled={!session || state.busy || session.lifecycle === 'closed' || session.lifecycle === 'failed'} />)}</View>
        {session && <Text testID="selected-depth-model" style={styles.status}>当前模型：{depthModelLabels[session.depthModel]}</Text>}
        {session && <Text style={styles.status}>深度模型：{modelLabels[session.modelState]}</Text>}
        </View>}
        {panel === '放置' && <View testID="editor-placement-card" collapsable={false} style={styles.card}>
          <Text style={styles.sectionTitle}>点击预览放置</Text>
          <View style={styles.row}>
            <Button label="① 校准平面" selected={state.interactionMode === 'calibrate'} onPress={() => viewModel.setInteractionMode('calibrate')} disabled={session?.lifecycle !== 'running' || state.busy} />
            <Button label="② 放置 / 移动灯" selected={state.interactionMode === 'light'} onPress={() => viewModel.setInteractionMode('light')} disabled={session?.lifecycle !== 'running' || !session.calibrationSelected || state.busy} />
          </View>
          <Text testID="editor-placement-help" style={styles.helper}>{showCalibrationPanel ? '打开底部「校准」查看可点选的绿色区域。选好后，回到这里点「放置 / 移动灯」。' : '先选择可识别的平面，再点击放灯。再次点击可移动现有灯光。'}</Text>
        </View>}
        {panel === '灯光' && <View style={styles.card}>
          <Text style={styles.sectionTitle}>灯光</Text>
          {!light && <Text style={styles.helper}>在场景中放置一盏灯后调整参数。</Text>}
          <View style={styles.labelRow}><Text style={styles.label}>离地高度</Text><Text style={styles.value}>{lightHeight.toFixed(2)} m</Text></View>
          <Slider accessibilityLabel="灯光离地高度，零到三米" minimumValue={0} maximumValue={3} value={lightHeight} disabled={!editable} onValueChange={viewModel.setHeight} onSlidingComplete={viewModel.completeHeight} minimumTrackTintColor="#D6F28D" maximumTrackTintColor="#3B4853" thumbTintColor="#D6F28D" />
          <View style={styles.labelRow}><Text style={styles.label}>强度</Text><Text style={styles.value}>{(light?.intensityScale ?? 1).toFixed(2)} ×</Text></View>
          <Slider accessibilityLabel="灯光强度，零到四倍" minimumValue={0} maximumValue={4} value={light?.intensityScale ?? 1} disabled={!editable} onValueChange={viewModel.setIntensity} onSlidingComplete={viewModel.completeIntensity} minimumTrackTintColor="#D6F28D" maximumTrackTintColor="#3B4853" thumbTintColor="#D6F28D" />
          <Text style={styles.label}>RGB 颜色</Text>
          <View style={styles.row}>
            <TextInput accessibilityLabel="六位 RGB 颜色" style={styles.colorInput} value={state.colorHex} onChangeText={viewModel.setColorInput} editable={editable} autoCapitalize="characters" autoCorrect={false} maxLength={7} returnKeyType="done" onSubmitEditing={() => viewModel.applyColor()} />
            <Button label="应用" disabled={!editable} onPress={() => viewModel.applyColor()} />
          </View>
          <View style={styles.row}>{[['#FFFFFF', '白色'], ['#FFE0B8', '暖色'], ['#A9CDFF', '冷色'], ['#FF7D9C', '粉色']].map(([hex, label]) => <Pressable key={hex} accessibilityRole="button" accessibilityLabel={`${label} ${hex}`} disabled={!editable} onPress={() => viewModel.applyColor(hex)} style={[styles.swatch, { backgroundColor: hex }, !editable && styles.disabled]} />)}</View>
        </View>}
        {panel === '存档' && <>
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>本机保存</Text>
          <Text style={styles.helper}>保存 AR 地图、灯光与参考图。恢复需返回同一场景，等待重定位并重新校准。</Text>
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
    <View style={styles.toolbar}>{(['放置', '校准', '灯光', '对比', '存档'] as const).filter(item => item !== '校准' || showCalibrationPanel).map(item =>
      <Button key={item} label={item} selected={panel === item} onPress={() => setPanel(item)} />
    )}</View>
  </View>;
}

const styles = StyleSheet.create({
  workspace: { flex: 1, paddingHorizontal: 12, alignItems: 'center', gap: 8 },
  panel: { paddingVertical: 8, paddingHorizontal: 4 },
  toolbar: { flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 8, backgroundColor: '#182027' },
  root: { flex: 1, backgroundColor: '#0D1319' }, header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 12, gap: 15 }, heading: { gap: 3 }, title: { color: '#F4F2E9', fontSize: 23, fontWeight: '700' }, subtitle: { color: '#91A0AC', fontSize: 12 }, content: { padding: 20, paddingTop: 6, gap: 20, paddingBottom: 40 }, landscape: { flexDirection: 'row', alignItems: 'flex-start' }, previewColumn: { alignItems: 'center', gap: 12 }, preview: { backgroundColor: '#06090D', borderRadius: 18, overflow: 'hidden' }, previewEmpty: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20, gap: 18 }, emptyIcon: { color: '#4A5D6A', fontSize: 58 }, emptyText: { color: '#AAB7C1', fontSize: 16, textAlign: 'center' }, previewNotice: { position: 'absolute', top: 14, left: 14, right: 14, alignItems: 'center' }, previewNoticeText: { color: '#E0E8ED', backgroundColor: '#182027DD', padding: 8, borderRadius: 8 }, controls: { gap: 14, minWidth: 0 }, card: { backgroundColor: '#182027', borderRadius: 18, padding: 18, gap: 12 }, sectionTitle: { fontSize: 17, fontWeight: '600', color: '#F4F2E9' }, row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' }, button: { paddingHorizontal: 13, paddingVertical: 11, backgroundColor: '#25313B', borderRadius: 10 }, selected: { backgroundColor: '#D6F28D' }, buttonText: { color: '#DEE5EB', fontSize: 14, fontWeight: '500' }, selectedText: { color: '#1A2510' }, disabled: { opacity: 0.35 }, pressed: { opacity: 0.7 }, helper: { color: '#A5B3BE', lineHeight: 21, fontSize: 13 }, notice: { color: '#DAE6BB', lineHeight: 23, fontSize: 14 }, error: { color: '#FFB0A8', backgroundColor: '#3A2228', borderRadius: 12, padding: 14, lineHeight: 22 }, status: { color: '#A5B3BE', fontSize: 12, alignSelf: 'flex-start' }, labelRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }, label: { color: '#D6DFE6', fontSize: 14 }, value: { color: '#D6F28D', fontSize: 14, fontVariant: ['tabular-nums'] }, colorInput: { flex: 1, minWidth: 120, backgroundColor: '#0D1319', color: '#F4F2E9', borderWidth: 1, borderColor: '#36444F', borderRadius: 10, padding: 12, fontSize: 16 }, swatch: { width: 38, height: 38, borderRadius: 19, borderWidth: 2, borderColor: '#52606C', marginRight: 4 }, reference: { gap: 8 }, referenceImage: { width: '100%', height: 140, backgroundColor: '#0D1319', borderRadius: 10 },
});
