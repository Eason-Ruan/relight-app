export type MediaSource = 'camera' | 'photo';
export type ProjectStatus = 'draft' | 'previewed';

export type LightingProject = {
  id: string;
  name: string;
  source: MediaSource;
  /** 本机可读的项目封面（照片项目为源图），没有则显示占位插画。 */
  previewUri?: string;
  /** 云端同步状态：synced=绿，pending=橙，conflict=红 */
  syncState?: 'synced' | 'pending' | 'conflict';
  /** 是否启用了云同步（决定能否「改为仅本地」）。 */
  cloud?: boolean;
  /** 是否已有保存过的版本（用于判断相机空壳是否可见）。 */
  hasRevision?: boolean;
  createdAt: string;
  updatedAt: string;
  status: ProjectStatus;
  style: string;
  lightCount: number;
  intensity: number;
  temperature: number;
};

/** 模板内置的真实灯光参数（imageUV 空间，u/v/depth 均为归一化）。 */
export type TemplateLight = {
  kind: 'point' | 'area' | 'spot';
  u: number;
  v: number;
  depth: number;
  intensity: number;
  rgb?: [number, number, number];
  colorTemperatureK?: number;
  areaWidth?: number;
  areaHeight?: number;
  softness?: number;
  coneAngleDeg?: number;
};

export type LightingTemplate = {
  id: string;
  name: string;
  category: string;
  tags: string[];
  summary: string;
  guide: string;
  lightCount: number;
  style: string;
  /** 套用模板时的环境曝光。 */
  ambientExposure?: number;
  /** 套用模板时写入项目的真实灯光。 */
  lights?: TemplateLight[];
  isPersonal?: boolean;
  kind?: 'cylinder';
  updatedAt?: string;
};

export const sourceNames: Record<MediaSource, string> = {
  camera: '实时相机',
  photo: '图片',
};

export const templates: LightingTemplate[] = [
  {
    id: 'soft', name: '通透柔光', category: '人像', tags: ['自然', '口播', '柔光'],
    summary: '适合室内人像和日常口播。主光柔和，保留自然肤色与轻微面部立体感。',
    guide: '主灯放在人物左前方，略高于眼睛；辅灯放在右前方，亮度低于主灯。',
    lightCount: 2, style: 'soft', ambientExposure: 0.42,
    lights: [
      { kind: 'area', u: 0.34, v: 0.32, depth: 0.9, intensity: 0.75, colorTemperatureK: 4800, areaWidth: 0.42, areaHeight: 0.32, softness: 0.75 },
      { kind: 'area', u: 0.72, v: 0.44, depth: 1.1, intensity: 0.38, colorTemperatureK: 6200, areaWidth: 0.36, areaHeight: 0.30, softness: 0.85 },
    ],
  },
  {
    id: 'warm', name: '日落暖光', category: '人像', tags: ['暖光', '氛围', '人像'],
    summary: '用暖色侧光模拟傍晚氛围，适合人物特写和生活方式内容。',
    guide: '暖色主灯放在人物侧前方，让另一侧保留少量阴影。',
    lightCount: 2, style: 'warm', ambientExposure: 0.34,
    lights: [
      { kind: 'area', u: 0.30, v: 0.30, depth: 0.85, intensity: 0.85, colorTemperatureK: 3000, areaWidth: 0.40, areaHeight: 0.34, softness: 0.7 },
      { kind: 'area', u: 0.78, v: 0.38, depth: 1.3, intensity: 0.45, colorTemperatureK: 2800, areaWidth: 0.34, areaHeight: 0.28, softness: 0.8 },
    ],
  },
  {
    id: 'night', name: '夜间侧光', category: '直播', tags: ['暗调', '冷暖', '直播'],
    summary: '压暗背景并强调脸部轮廓，适合夜间直播或情绪化人像。',
    guide: '主灯放在人物左侧，右后方使用较弱的轮廓灯。',
    lightCount: 2, style: 'night', ambientExposure: 0.18,
    lights: [
      { kind: 'spot', u: 0.28, v: 0.30, depth: 0.8, intensity: 0.9, colorTemperatureK: 4200, coneAngleDeg: 38, softness: 0.35 },
      { kind: 'spot', u: 0.80, v: 0.42, depth: 1.4, intensity: 0.55, colorTemperatureK: 6500, coneAngleDeg: 45, softness: 0.3 },
    ],
  },
  {
    id: 'cool', name: '冷暖对冲', category: '直播', tags: ['冷暖', '直播', '轮廓光'],
    summary: '一侧冷光、一侧暖光，形成鲜明的视觉层次。',
    guide: '暖色主灯在左前方，冷色轮廓灯在右后方。',
    lightCount: 3, style: 'cool', ambientExposure: 0.28,
    lights: [
      { kind: 'area', u: 0.26, v: 0.32, depth: 0.9, intensity: 0.7, colorTemperatureK: 3200, areaWidth: 0.38, areaHeight: 0.32, softness: 0.65 },
      { kind: 'spot', u: 0.82, v: 0.40, depth: 1.35, intensity: 0.6, colorTemperatureK: 7000, coneAngleDeg: 40, softness: 0.4 },
      { kind: 'area', u: 0.55, v: 0.18, depth: 1.5, intensity: 0.35, colorTemperatureK: 5600, areaWidth: 0.5, areaHeight: 0.28, softness: 0.8 },
    ],
  },
  {
    id: 'product', name: '静物通透光', category: '产品', tags: ['高调', '产品', '静物'],
    summary: '均匀照亮商品表面，同时保留清晰边缘。',
    guide: '大面积柔光从商品侧前方照入，另一侧使用反光板。',
    lightCount: 2, style: 'green', ambientExposure: 0.5,
    lights: [
      { kind: 'area', u: 0.40, v: 0.36, depth: 0.95, intensity: 0.8, rgb: [1, 1, 1], areaWidth: 0.55, areaHeight: 0.45, softness: 0.9 },
      { kind: 'area', u: 0.70, v: 0.50, depth: 1.2, intensity: 0.3, rgb: [0.95, 0.98, 1], areaWidth: 0.3, areaHeight: 0.3, softness: 0.95 },
    ],
  },
  {
    id: 'retro', name: '复古胶片光', category: '人像', tags: ['复古', '暖光', '暗调'],
    summary: '暖色调与较深的阴影带来复古人像气氛。',
    guide: '主灯从人物右前方斜照，背景保留暗部。',
    lightCount: 2, style: 'coral', ambientExposure: 0.24,
    lights: [
      { kind: 'area', u: 0.66, v: 0.30, depth: 0.85, intensity: 0.8, colorTemperatureK: 2900, areaWidth: 0.36, areaHeight: 0.32, softness: 0.6 },
      { kind: 'area', u: 0.35, v: 0.55, depth: 1.4, intensity: 0.25, colorTemperatureK: 2700, areaWidth: 0.45, areaHeight: 0.35, softness: 0.85 },
    ],
  },
];

export function relativeDate(iso: string): string {
  const days = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
  return days === 0 ? '今天' : days === 1 ? '昨天' : `${days} 天前`;
}

/**
 * 把模板的预览空间参数换算成「相对相机」的实时灯位意图（v2 intent）。
 * u/v 是画面归一化坐标：u 控制左右（±1.2m），v 控制高低（±0.8m），depth 决定前方距离。
 */
export function templateIntents(template: LightingTemplate) {
  if (!template.lights?.length) return null;
  return template.lights.map((light, index) => {
    const x = (light.u - 0.5) * 2.4;
    const y = (0.5 - light.v) * 1.6;
    const z = -Math.max(0.4, light.depth);
    const distance = Math.hypot(x, y, z) || 1;
    return {
      lightId: `template-${template.id}-${index}`,
      directionRelative: { x: x / distance, y: y / distance, z: z / distance },
      distanceScale: distance,
      orientationQuat: [0, 0, 0, 1] as [number, number, number, number],
      color: light.colorTemperatureK !== undefined
        ? { colorMode: 'temperature' as const, colorTemperatureK: light.colorTemperatureK }
        : { colorMode: 'rgb' as const, colorInputRGB: (light.rgb ?? [1, 1, 1]) as [number, number, number] },
      intensityScale: light.intensity,
      cameraPositionM: { x, y, z },
      cameraOrientationQuat: [0, 0, 0, 1] as [number, number, number, number],
      kind: light.kind,
      enabled: true,
      ambientExposure: template.ambientExposure ?? 0.5,
      ...(light.kind === 'area'
        ? { areaWidth: light.areaWidth ?? 0.4, areaHeight: light.areaHeight ?? 0.3, softness: light.softness ?? 0.5 }
        : {}),
      ...(light.kind === 'spot' ? { coneAngleDeg: light.coneAngleDeg ?? 40, softness: light.softness ?? 0.4 } : {}),
    };
  });
}
