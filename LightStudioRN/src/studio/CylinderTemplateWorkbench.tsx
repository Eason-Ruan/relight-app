import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import Slider from '@react-native-community/slider';
import {useLocale} from './i18n';
import {
  captureCylinderTemplate,
  resolveCylinderTemplate,
  type CylinderReference,
  type CylinderTemplatePayload,
  type LightDraft,
  type LocalStore,
  type TemplatePlacement,
} from '@relight/mobile';

type Entry = {id: string; name: string; head: string; revision: string; payload: CylinderTemplatePayload};
type ImageSize = {width: number; height: number};
export interface CylinderTemplateOwner {
  settle(): Promise<{lights: LightDraft[]; ambientExposure: number}>;
  setCylinder(value: (CylinderReference & {restoreOrientation?: boolean}) | null): Promise<void>;
  faceCamera(): Promise<void>;
  setTool(tool: 'place' | 'scale' | 'aim'): Promise<void>;
  flushCylinder(): Promise<CylinderReference | undefined>;
  initializeCylinder(): Promise<void>;
  preview(lights: LightDraft[], ambientExposure: number): Promise<void>;
  clear(): Promise<void>;
  apply(
    lights: LightDraft[],
    ambientExposure: number,
    placement: TemplatePlacement,
    mode: 'append' | 'replace',
    replacing?: TemplatePlacement,
  ): Promise<void>;
}
/** Trial lighting belongs to the renderer until one acknowledged apply; closing never edits the draft. */
export function CylinderTemplateWorkbench({
  mode,
  store,
  owner,
  space,
  cylinder: observedCylinder,
  imageSize,
  maxLights = 8,
  initialPlacement,
  initialPresetId,
  onInteractionEnabledChange,
  onClose,
}: {
  mode: 'save' | 'library';
  store: LocalStore;
  owner: CylinderTemplateOwner;
  space: CylinderReference['space'];
  cylinder?: CylinderReference | null;
  imageSize?: ImageSize;
  maxLights?: number;
  initialPlacement?: TemplatePlacement;
  initialPresetId?: string;
  onInteractionEnabledChange?(enabled: boolean): void;
  onClose(): void;
}) {
  const {t} = useLocale();
  const ownerRef = useRef(owner);
  ownerRef.current = owner;
  const [step, setStep] = useState<'library' | 'save' | 'place' | 'trial'>(mode);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selected, setSelected] = useState<Entry | null>(null);
  const [baseline, setBaseline] = useState<{lights: LightDraft[]; ambientExposure: number} | null>(null);
  const [cylinder, setCylinder] = useState<CylinderReference | null>(observedCylinder ?? null);
  const [tool, setTool] = useState<'place' | 'scale' | 'aim'>('place');
  const [name, setName] = useState(t("我的布光模板"));
  const [updateId, setUpdateId] = useState<string | null>(null);
  const [useTemplateExposure, setUseTemplateExposure] = useState(false);
  const [combine, setCombine] = useState<'append' | 'replace'>('replace');
  const [toggles, setToggles] = useState<Record<string, boolean>>({});
  const [ids, setIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const [legacyCount, setLegacyCount] = useState(0);
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameName, setRenameName] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [versions, setVersions] = useState<Entry[]>([]);
  const previewQueue = useRef(Promise.resolve());
  const previewPending = useRef<{lights: LightDraft[]; ambientExposure: number} | null>(null);
  const previewRunning = useRef(false);
  const cylinderPending = useRef<CylinderReference | null>(null);
  const cylinderRunning = useRef(false);
  const cylinderQueue = useRef(Promise.resolve());
  const mounted = useRef(true);
  useEffect(() => {
    onInteractionEnabledChange?.(!busy && step !== 'library');
  }, [busy, step, onInteractionEnabledChange]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      previewPending.current = null;
      void ownerRef.current.clear().catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (observedCylinder && !cylinderRunning.current)
      setCylinder((current) =>
        JSON.stringify(current) === JSON.stringify(observedCylinder) ? current : observedCylinder,
      );
  }, [observedCylinder]);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const settled = await ownerRef.current.settle();
        const roots = await store.presets.listMine(store.workspace.workspaceId, undefined, 100);
        const revisions = await Promise.all(
          roots.presets.map(async (root) => ({
            root,
            revision: await store.presets.getRevision(root.headPresetRevisionId),
          })),
        );
        if (!active) return;
        setBaseline(settled);
        setLegacyCount(revisions.filter((item) => !item.revision.cylinderTemplate).length);
        setEntries(
          revisions.flatMap(({root, revision}) =>
            revision.cylinderTemplate
              ? [
                  {
                    id: root.presetId,
                    name: root.name,
                    head: root.headPresetRevisionId,
                    revision: revision.presetRevisionId,
                    payload: revision.cylinderTemplate,
                  },
                ]
              : [],
          ),
        );
        if (initialPlacement) {
          const revision = await store.presets.getRevision(initialPlacement.presetRevisionId);
          const root = await store.presets
            .get(revision.presetId)
            .catch(() => ({
              presetId: revision.presetId,
              name: t("已删除的模板"),
              headPresetRevisionId: revision.presetRevisionId,
            }));
          if (active && revision.cylinderTemplate)
            await choose({
              id: root.presetId,
              name: root.name,
              head: root.headPresetRevisionId,
              revision: revision.presetRevisionId,
              payload: revision.cylinderTemplate,
            }, settled);
        }
        if (initialPresetId) {
          const root = await store.presets.get(initialPresetId);
          const revision = await store.presets.getRevision(root.headPresetRevisionId);
          if (active && revision.cylinderTemplate) await choose({
            id: root.presetId, name: root.name, head: root.headPresetRevisionId,
            revision: revision.presetRevisionId, payload: revision.cylinderTemplate,
          }, settled);
        }
        if (mode === 'save' && active) {
          const initial = observedCylinder ?? {
            space,
            center: {x: 0, y: space === 'arWorld' ? 0.75 : 0, z: space === 'arWorld' ? -1 : 1},
            diameter: 0.6,
            height: 1.5,
            yaw: 0,
          };
          setCylinder(initial);
          await ownerRef.current.setTool('place');
          await ownerRef.current.setCylinder(initial);
          if (!observedCylinder) await ownerRef.current.initializeCylinder();
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : t("模板操作失败，请重试"));
      } finally {
        if (active) setBusy(false);
      }
    })();
    return () => {
      active = false;
    }; // This effect initializes one mounted transaction, including its original placement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, mode, space]);
  const resolved = useMemo(() => {
    if (!selected || !cylinder) return null;
    try {
      return resolveCylinderTemplate(selected.payload, cylinder, {
        imageSize,
        lightIds: ids,
        enabled: selected.payload.lights.map((light, index) => toggles[ids[index]] ?? light.enabled),
      });
    } catch {
      return null;
    }
  }, [selected, cylinder, imageSize, ids, toggles]);
  const trial = useMemo(() => {
    if (!resolved || !baseline) return [];
    const additions = resolved.lights;
    return (
      combine === 'append'
        ? [
            ...baseline.lights.filter((light) => !initialPlacement?.lightIds.includes(light.lightId)),
            ...additions,
          ]
        : additions
    ).map((light) => ({...light, enabled: toggles[light.lightId] ?? light.enabled !== false}));
  }, [resolved, baseline, combine, toggles, initialPlacement]);
  const enabled = trial.filter((light) => light.enabled !== false).length;
  const exposure =
    useTemplateExposure && selected ? selected.payload.ambientExposure : (baseline?.ambientExposure ?? 0.5);
  useEffect(() => {
    if (busy || (step !== 'trial' && step !== 'place') || !resolved) return;
    let count = 0;
    const display = trial.map((light) =>
      light.enabled !== false && ++count > maxLights ? {...light, enabled: false} : light,
    );
    previewPending.current = {lights: display, ambientExposure: exposure};
    if (previewRunning.current) return;
    previewRunning.current = true;
    previewQueue.current = (async () => {
      try {
        while (previewPending.current && mounted.current) {
          const next = previewPending.current;
          previewPending.current = null;
          await ownerRef.current.preview(next.lights, next.ambientExposure);
        }
      } catch (cause) {
        if (mounted.current) setError(cause instanceof Error ? cause.message : t("模板操作失败，请重试"));
      } finally {
        previewRunning.current = false;
      }
    })();
  }, [busy, step, trial, exposure, maxLights, resolved, t]);
  async function choose(entry: Entry, draft = baseline) {
    if (!draft) return;
    setBusy(true);
    try {
      const reopening = initialPlacement?.presetRevisionId === entry.revision;
      const initial = cylinder ?? {
        space,
        center: {x: 0, y: space === 'arWorld' ? 0.75 : 0, z: space === 'arWorld' ? -1 : 1},
        diameter: 0.6,
        height: 1.5,
        yaw: 0,
      };
      let lightIds = entry.payload.lights.map((_, index) => `template-${Date.now()}-${index}`);
      if (reopening) {
        const placement = initialPlacement!;
        const sourceIds = placement.sourceLightIds ?? entry.payload.lights.map(light => light.lightId);
        const members = placement.lightIds.flatMap((lightId, index) => {
          const light = draft.lights.find(item => item.lightId === lightId);
          return light && sourceIds[index] ? [{light, sourceId: sourceIds[index]}] : [];
        });
        const captured = captureCylinderTemplate(
          members.map(member => member.light), placement.cylinder, entry.payload.ambientExposure, imageSize,
        );
        entry = {...entry, payload: {
          ...captured,
          lights: captured.lights.map((light, index) => ({...light, lightId: members[index].sourceId})),
        }};
        lightIds = members.map(member => member.light.lightId);
      }
      setError('');
      setUseTemplateExposure(false);
      setSelected(entry);
      setCombine(initialPlacement ? 'append' : 'replace');
      setToggles({});
      setIds(lightIds);
      setCylinder(initial);
      setStep('place');
      await ownerRef.current.setTool('place');
      if (!mounted.current) return;
      await ownerRef.current.setCylinder(reopening ? {...initial, restoreOrientation: true} : initial);
      if (!cylinder && mounted.current) await ownerRef.current.initializeCylinder();
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : t("模板操作失败，请重试"));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function changeCylinder(patch: Partial<CylinderReference>) {
    if (!cylinder) return;
    const next = {...cylinder, ...patch};
    setCylinder(next);
    cylinderPending.current = next;
    if (cylinderRunning.current) return;
    cylinderRunning.current = true;
    cylinderQueue.current = (async () => {
      try {
        while (cylinderPending.current && mounted.current) {
          const value = cylinderPending.current;
          cylinderPending.current = null;
          await ownerRef.current.setCylinder(value);
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : t("模板操作失败，请重试"));
      } finally {
        cylinderRunning.current = false;
      }
    })();
    await cylinderQueue.current;
  }
  async function close() {
    setBusy(true);
    try {
      await cylinderQueue.current;
      await previewQueue.current;
      await ownerRef.current.clear();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("模板操作失败，请重试"));
      setBusy(false);
    }
  }
  async function saveTemplate() {
    if (!baseline || !cylinder || !name.trim()) return;
    setBusy(true);
    setError('');
    try {
      await cylinderQueue.current;
      const finalCylinder = (await ownerRef.current.flushCylinder()) ?? cylinder;
      const payload = captureCylinderTemplate(
        baseline.lights,
        finalCylinder,
        baseline.ambientExposure,
        imageSize,
      );
      const target = entries.find((item) => item.id === updateId);
      await store.presets.saveFromCylinderTemplate(
        payload,
        target ? {name: name.trim(), presetId: target.id, expectedHead: target.head} : {name: name.trim()},
      );
      await ownerRef.current.clear();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("模板操作失败，请重试"));
      setBusy(false);
    }
  }
  async function apply() {
    if (!selected || !cylinder || !resolved || enabled > maxLights) return;
    setBusy(true);
    setError('');
    try {
      await cylinderQueue.current;
      await previewQueue.current;
      const finalCylinder = (await ownerRef.current.flushCylinder()) ?? cylinder;
      const finalResolved = resolveCylinderTemplate(selected.payload, finalCylinder, {
        imageSize,
        lightIds: ids,
        enabled: selected.payload.lights.map((light, index) => toggles[ids[index]] ?? light.enabled),
      });
      const finalLights = (
        combine === 'append'
          ? [
              ...baseline!.lights.filter((light) => !initialPlacement?.lightIds.includes(light.lightId)),
              ...finalResolved.lights,
            ]
          : finalResolved.lights
      ).map((light) => ({...light, enabled: toggles[light.lightId] ?? light.enabled !== false}));
      // Drain any render scheduled by the final native gesture, then acknowledge the exact commit candidate.
      previewPending.current = null;
      await previewQueue.current;
      await ownerRef.current.preview(finalLights, exposure);
      await ownerRef.current.apply(
        finalLights,
        exposure,
        {
          presetRevisionId: selected.revision,
          cylinder: finalCylinder,
          lightIds: finalResolved.lights.map((light) => light.lightId),
          sourceLightIds: selected.payload.lights.map((light) => light.lightId),
        },
        combine,
        initialPlacement,
      );
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("模板操作失败，请重试"));
      setBusy(false);
    }
  }
  async function rename() {
    if (!renameId || !renameName.trim()) return;
    setBusy(true);
    setError('');
    try {
      const updated = await store.presets.rename(renameId, renameName.trim());
      setEntries((current) =>
        current.map((entry) => (entry.id === renameId ? {...entry, name: updated.name} : entry)),
      );
      setRenameId(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("模板操作失败，请重试"));
    } finally {
      setBusy(false);
    }
  }
  async function history(entry: Entry) {
    if (expanded === entry.id) {
      setExpanded(null);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const page = await store.presets.listRevisions(entry.id, undefined, 100);
      setVersions(
        page.items.flatMap((revision) =>
          revision.cylinderTemplate
            ? [{...entry, revision: revision.presetRevisionId, payload: revision.cylinderTemplate}]
            : [],
        ),
      );
      setExpanded(entry.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("模板操作失败，请重试"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <View style={styles.sheet} testID="cylinder-template-workbench">
        <View style={styles.row}>
          <Text style={styles.title}>
            {step === 'library'
              ? t("布光模板")
              : step === 'save'
                ? t("保存当前布光为模板")
                : step === 'place'
                  ? t("放置主体圆柱")
                  : (selected?.name ?? t("试用模板"))}
          </Text>
          <Pressable
            accessibilityLabel={t("取消模板操作")}
            disabled={busy}
            onPress={() => {
              void close();
            }}
            style={{padding: 10}}
          >
            <Text style={styles.text}>{t("取消")}</Text>
          </Pressable>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingBottom: 28}}>
          {busy ? <ActivityIndicator color="#202A24" /> : null}
          {step === 'library' ? (
            <>
              <Text style={styles.help}>{t("选择模板后，先用圆柱对准主体，再试用灯光。")}</Text>
              {entries.map((entry) => (
                <View key={entry.id}>
                  <View style={styles.row}>
                    <Button
                      title={t("{name} · {n} 盏灯",{name:entry.name,n:entry.payload.lights.length})}
                      disabled={busy}
                      onPress={() => {
                        void choose(entry);
                      }}
                    />
                    <Pressable
                      accessibilityLabel={t("查看{name}历史版本",{name:entry.name})}
                      onPress={() => {
                        void history(entry);
                      }}
                      style={{padding: 12}}
                    >
                      <Text style={styles.text}>{t("历史")}</Text>
                    </Pressable>
                    <Pressable
                      accessibilityLabel={t("重命名{name}",{name:entry.name})}
                      onPress={() => {
                        setRenameId(entry.id);
                        setRenameName(entry.name);
                      }}
                      style={{padding: 8}}
                    >
                      <Text style={styles.text}>{t("命名")}</Text>
                    </Pressable>
                  </View>
                  {renameId === entry.id ? (
                    <>
                      <TextInput
                        accessibilityLabel={t("修改模板名称")}
                        value={renameName}
                        onChangeText={setRenameName}
                        maxLength={80}
                        style={styles.input}
                      />
                      <Button
                        title={t("保存名称")}
                        disabled={busy || !renameName.trim()}
                        onPress={() => {
                          void rename();
                        }}
                      />
                    </>
                  ) : null}
                  {expanded === entry.id
                    ? versions.map((version, index) => (
                        <Button
                          key={version.revision}
                          secondary
                          title={t(index===0?"最新版本 {version} · {n} 盏灯":"历史版本 {version} · {n} 盏灯",{version:versions.length-index,n:version.payload.lights.length})}
                          onPress={() => {
                            void choose(version);
                          }}
                        />
                      ))
                    : null}
                </View>
              ))}
              {!entries.length ? (
                <Text style={styles.help}>{t("尚无主体圆柱模板。请从灯光管理中保存当前布光。")}</Text>
              ) : null}
              {legacyCount ? (
                <Text style={styles.help}>
                  {t("{n} 个旧版模板没有主体圆柱；在原项目中打开后重新保存即可使用。",{n:legacyCount})}
                </Text>
              ) : null}
            </>
          ) : null}
          {(step === 'save' || step === 'place' || step === 'trial') && cylinder ? (
            <>
              <View style={styles.row}>
                {(['place', 'scale', 'aim'] as const).map((value) => (
                  <Button
                    key={value}
                    title={`${tool === value ? '✓ ' : ''}${{place: t("摆放"), scale: t("缩放"), aim: t("指向")}[value]}`}
                    secondary={tool !== value}
                    onPress={() => {
                      setTool(value);
                      void ownerRef.current.setTool(value).catch((cause) => setError(cause instanceof Error ? cause.message : t("模板操作失败，请重试")));
                    }}
                  />
                ))}
              </View>
              <Text style={styles.help}>
                {
                  {
                    place: t("轻点画面放置，拖动圆柱移动，双指调整前后距离。"),
                    scale: t("拖动圆柱或尺寸手柄调整大小，双指等比缩放；圆柱底部保持原位。"),
                    aim: t("拖动圆柱调整正面朝向，也可以点击“正面朝向相机”。"),
                  }[tool]
                }
                {t("圆柱仅用于对齐主体，不会出现在导出图中。")}
              </Text>
              <Control
                label={t("主体直径")}
                value={cylinder.diameter}
                min={0.1}
                max={3}
                onChange={(value) => {
                  void changeCylinder({diameter: value});
                }}
              />
              <Control
                label={t("主体高度")}
                value={cylinder.height}
                min={0.1}
                max={4}
                onChange={(value) => {
                  void changeCylinder({
                    height: value,
                    center: {...cylinder.center, y: cylinder.center.y + (value - cylinder.height) / 2},
                  });
                }}
              />
              <Control
                label={t("正面朝向")}
                value={(cylinder.yaw * 180) / Math.PI}
                min={-180}
                max={180}
                onChange={(value) => {
                  void changeCylinder({yaw: (value * Math.PI) / 180});
                }}
              />
              <Button
                secondary
                title={t("圆柱正面朝向相机")}
                disabled={busy}
                onPress={() => {
                  void ownerRef.current.faceCamera().catch((cause) => setError(cause instanceof Error ? cause.message : t("模板操作失败，请重试")));
                }}
              />
            </>
          ) : null}
          {step === 'save' ? (
            <>
              <Text style={styles.help}>
                {t("保存的是本次操作开始时已完成手势的当前草稿，包含关闭的灯光与环境亮度。")}
              </Text>
              <TextInput
                accessibilityLabel={t("模板名称")}
                value={name}
                onChangeText={setName}
                placeholder={t("模板名称")}
                maxLength={80}
                style={styles.input}
              />
              <Button
                secondary
                title={updateId ? t("改为新建模板") : t("✓ 新建模板")}
                onPress={() => setUpdateId(null)}
              />
              {entries.map((entry) => (
                <Button
                  key={entry.id}
                  secondary
                  title={`${updateId === entry.id ? '✓ ' : ''}${t("更新「{name}」为新版本",{name:entry.name})}`}
                  onPress={() => {
                    setUpdateId(entry.id);
                    setName(entry.name);
                  }}
                />
              ))}
              <Button
                title={updateId ? t("保存模板新版本") : t("创建模板")}
                disabled={busy || !baseline || !name.trim()}
                onPress={() => {
                  void saveTemplate();
                }}
              />
            </>
          ) : null}
          {step === 'place' || step === 'trial' ? (
            <View style={styles.row}>
              <Text style={[styles.text, {flex: 1}]}>{t("使用模板环境亮度")}</Text>
              <Switch
                accessibilityLabel={t("使用模板环境亮度")}
                value={useTemplateExposure}
                onValueChange={setUseTemplateExposure}
              />
            </View>
          ) : null}
          {step === 'place' ? (
            <Button
              title={t("试用这个布光")}
              disabled={busy || !resolved}
              onPress={() => {
                setStep('trial');
                setWarning(
                  resolved?.intensityLimited
                    ? t("部分强度已达到当前设备上限")
                    : resolved?.geometryLimited
                      ? t("部分灯形或深度已限制到当前设备范围")
                      : '',
                );
              }}
            />
          ) : null}
          {step === 'trial' ? (
            <>
              <View style={styles.row}>
                <Button
                  title={`${combine === 'replace' ? '✓ ' : ''}${t("替换当前布光")}`}
                  secondary
                  onPress={() => {
                    setCombine('replace');
                    setToggles({});
                  }}
                />
                <Button
                  title={`${combine === 'append' ? '✓ ' : ''}${t("追加灯光")}`}
                  secondary
                  onPress={() => {
                    setCombine('append');
                    setToggles({});
                  }}
                />
              </View>
              <Text style={styles.help}>
                {t("已开启 {enabled}/{max}。可保留任意关闭的灯光；确认后一次应用灯光和环境亮度。",{enabled,max:maxLights})}
              </Text>
              {trial.map((light, index) => (
                <View key={light.lightId} style={styles.row}>
                  <Text style={[styles.text, {flex: 1}]}>
                    {index + 1} · {{point: t("点光源"), area: t("面光源"), spot: t("聚光灯")}[light.kind ?? 'point']}
                    {baseline?.lights.some((item) => item.lightId === light.lightId) ? t(" · 原有灯光") : ''}
                  </Text>
                  <Switch
                    accessibilityLabel={t("试用灯光 {n}",{n:index+1})}
                    value={light.enabled !== false}
                    onValueChange={(value) => setToggles((current) => ({...current, [light.lightId]: value}))}
                  />
                </View>
              ))}
              {enabled > maxLights ? (
                <Text accessibilityRole="alert" style={styles.error}>
                  {t("请关闭至少 {n} 盏灯后确认。预览暂显示前 {max} 盏已开启灯光。",{n:enabled-maxLights,max:maxLights})}
                </Text>
              ) : null}
              <Button
                title={t("确认应用")}
                disabled={busy || enabled > maxLights}
                onPress={() => {
                  void apply();
                }}
              />
            </>
          ) : null}
          {warning ? <Text style={styles.help}>{warning}</Text> : null}
          {error ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          ) : null}
        </ScrollView>
      </View>
    </View>
  );
}
function Button({
  title,
  onPress,
  secondary,
  disabled,
}: {
  title: string;
  onPress(): void;
  secondary?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      accessibilityState={{disabled: !!disabled}}
      onPress={onPress}
      style={{
        flex: 1,
        marginTop: 8,
        padding: 12,
        minHeight: 44,
        borderRadius: 13,
        backgroundColor: secondary ? '#FFF' : '#DDFB73',
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Text style={[styles.text, {textAlign: 'center'}]}>{title}</Text>
    </Pressable>
  );
}
function Control({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange(value: number): void;
}) {
  return (
    <View style={{marginTop: 8}}>
      <Text style={styles.help}>
        {label} · {value.toFixed(2)}
      </Text>
      <Slider
        accessibilityLabel={label}
        minimumValue={min}
        maximumValue={max}
        value={value}
        onValueChange={onChange}
        minimumTrackTintColor="#9FAF68"
        thumbTintColor="#202A24"
      />
    </View>
  );
}
const styles = StyleSheet.create({
  sheet: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    maxHeight: '51%',
    backgroundColor: '#F4F5EF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 18,
  },
  row: {flexDirection: 'row', alignItems: 'center', gap: 8},
  title: {flex: 1, color: '#202A24', fontSize: 18, fontWeight: '800'},
  help: {color: '#6E786F', fontSize: 12, lineHeight: 18, marginTop: 8},
  text: {color: '#202A24', fontSize: 13},
  input: {backgroundColor: '#FFF', color: '#202A24', borderRadius: 13, padding: 13, marginTop: 10},
  error: {color: '#A34534', fontSize: 12, lineHeight: 18, marginTop: 10},
});
