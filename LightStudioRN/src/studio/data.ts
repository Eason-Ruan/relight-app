export type MediaSource = 'camera' | 'photo' | 'video';
export type ProjectStatus = 'draft' | 'previewed';

export type LightingProject = {
  id: string;
  name: string;
  source: MediaSource;
  updatedAt: string;
  status: ProjectStatus;
  style: string;
  lightCount: number;
  intensity: number;
  temperature: number;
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
  isPersonal?: boolean;
};

export const sourceNames: Record<MediaSource, string> = {
  camera: '实时相机',
  photo: '图片',
  video: '视频',
};

export const templates: LightingTemplate[] = [
  { id: 'soft', name: '通透柔光', category: '人像', tags: ['自然', '口播', '柔光'], summary: '适合室内人像和日常口播。主光柔和，保留自然肤色与轻微面部立体感。', guide: '主灯放在人物左前方，略高于眼睛；辅灯放在右前方，亮度低于主灯。', lightCount: 2, style: 'soft' },
  { id: 'warm', name: '日落暖光', category: '人像', tags: ['暖光', '氛围', '人像'], summary: '用暖色侧光模拟傍晚氛围，适合人物特写和生活方式内容。', guide: '暖色主灯放在人物侧前方，让另一侧保留少量阴影。', lightCount: 2, style: 'warm' },
  { id: 'night', name: '夜间侧光', category: '直播', tags: ['暗调', '冷暖', '直播'], summary: '压暗背景并强调脸部轮廓，适合夜间直播或情绪化短视频。', guide: '主灯放在人物左侧，右后方使用较弱的轮廓灯。', lightCount: 2, style: 'night' },
  { id: 'cool', name: '冷暖对冲', category: '直播', tags: ['冷暖', '视频', '轮廓光'], summary: '一侧冷光、一侧暖光，形成鲜明的视觉层次。', guide: '暖色主灯在左前方，冷色轮廓灯在右后方。', lightCount: 3, style: 'cool' },
  { id: 'product', name: '静物通透光', category: '产品', tags: ['高调', '产品', '静物'], summary: '均匀照亮商品表面，同时保留清晰边缘。', guide: '大面积柔光从商品侧前方照入，另一侧使用反光板。', lightCount: 2, style: 'green' },
  { id: 'retro', name: '复古胶片光', category: '人像', tags: ['复古', '暖光', '暗调'], summary: '暖色调与较深的阴影带来复古人像气氛。', guide: '主灯从人物右前方斜照，背景保留暗部。', lightCount: 2, style: 'coral' },
];

export function relativeDate(iso: string): string {
  const days = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
  return days === 0 ? '今天' : days === 1 ? '昨天' : `${days} 天前`;
}
