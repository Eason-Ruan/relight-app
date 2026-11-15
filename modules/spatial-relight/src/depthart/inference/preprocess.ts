import { d, std, tgpu, type TgpuComputePass, type TgpuRoot } from 'typegpu';
import type { Hwc4TensorBuffer } from './tensor-arena';

/** Same-frame, native full-sensor letterbox mapping; never a center crop. */
export interface DepthFrameOptions {
  readonly modelToImage: readonly number[];
  readonly contentRect: readonly number[];
  readonly imageWidth: number;
  readonly imageHeight: number;
}
const Params = d.struct({
  modelToImage: d.mat3x3f,
  contentRect: d.vec4f,
  sourceSize: d.vec2f,
  outputSize: d.vec2u,
});
const layout = tgpu.bindGroupLayout({
  params: { uniform: Params },
  frame: { externalTexture: d.textureExternal() },
  sampler: { sampler: 'filtering' },
  output: { storage: d.arrayOf(d.vec4f), access: 'mutable' },
});
const taps = [-1, 0, 1, 2] as const;
function cubicWeight(distance: number): number {
  'use gpu';
  const x = std.abs(distance);
  if (x <= 1) return 1.25 * x * x * x - 2.25 * x * x + 1;
  if (x < 2) return -0.75 * x * x * x + 3.75 * x * x - 6 * x + 3;
  return d.f32(0);
}
const preprocess = tgpu.computeFn({in: {gid: d.builtin.globalInvocationId}, workgroupSize: [64]})(({gid}) => {
  'use gpu';
  const p = layout.$.params;
  const index = gid.x;
  if (index >= p.outputSize.x * p.outputSize.y) return;
  const pixel = d.vec2f(index % p.outputSize.x, std.intdiv(index, p.outputSize.x));
  const uv = std.div(std.add(pixel, 0.5), d.vec2f(p.outputSize));
  const rect = p.contentRect;
  // Zero normalized RGB is ImageNet mean padding. Its output is masked in Swift.
  if (uv.x < rect.x || uv.y < rect.y || uv.x >= rect.z || uv.y >= rect.w) {
    layout.$.output[index] = d.vec4f(0);
    return;
  }
  const mapped = std.mul(p.modelToImage, d.vec3f(pixel, 1));
  const sourcePixel = mapped.xy;
  const base = std.floor(sourcePixel);
  let rgb = d.vec3f(0);
  let weightSum = d.f32(0);
  for (const y of tgpu.unroll(taps)) {
    const sampleY = base.y + y;
    const wy = cubicWeight(sourcePixel.y - sampleY);
    for (const x of tgpu.unroll(taps)) {
      const sampleX = base.x + x;
      const weight = wy * cubicWeight(sourcePixel.x - sampleX);
      const clamped = std.clamp(d.vec2f(sampleX, sampleY), d.vec2f(0), std.sub(p.sourceSize, 1));
      const sampleUV = std.div(std.add(clamped, 0.5), p.sourceSize);
      const color = std.textureSampleBaseClampToEdge(layout.$.frame, layout.$.sampler, sampleUV).rgb;
      rgb = std.add(rgb, std.mul(color, weight));
      weightSum += weight;
    }
  }
  rgb = std.div(rgb, weightSum);
  layout.$.output[index] = d.vec4f(std.div(std.sub(rgb, d.vec3f(0.485, 0.456, 0.406)), d.vec3f(0.229, 0.224, 0.225)), 0);
});

export class DepthFramePreprocessor {
  private readonly params;
  private readonly sampler;
  private readonly pipeline;
  constructor(private readonly root: TgpuRoot, private readonly output: Hwc4TensorBuffer, private readonly size: readonly [number, number]) {
    this.params = root.createUniform(Params);
    this.sampler = root.createSampler({magFilter: 'nearest', minFilter: 'nearest'});
    this.pipeline = root.createComputePipeline({compute: preprocess});
  }
  async initAsync(): Promise<void> { await this.pipeline.initAsync(); }
  encode(pass: TgpuComputePass, frame: GPUExternalTexture, options: DepthFrameOptions): void {
    const m = options.modelToImage, r = options.contentRect;
    this.params.write({
      modelToImage: d.mat3x3f(d.vec3f(m[0],m[1],m[2]), d.vec3f(m[3],m[4],m[5]), d.vec3f(m[6],m[7],m[8])),
      contentRect: d.vec4f(r[0],r[1],r[2],r[3]), sourceSize: d.vec2f(options.imageWidth, options.imageHeight), outputSize: d.vec2u(this.size[0],this.size[1]),
    });
    const group = this.root.createBindGroup(layout, {params: this.params, frame, sampler: this.sampler, output: this.output});
    this.pipeline.with(pass).with(group).dispatchWorkgroups(Math.ceil(this.size[0]*this.size[1]/64));
  }
  destroy(): void { this.params.buffer.destroy(); }
}
