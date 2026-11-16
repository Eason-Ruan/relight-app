import {common, d, tgpu, type TgpuRoot} from 'typegpu';
import type {RNCanvasContext} from 'react-native-webgpu';
import type {DepthInferencePlan} from './inference/depthart';
import {MaskedDisparityRangeEstimator} from './reconstructRange';
import type {ReconstructFrameWork, ReconstructLight} from './reconstructContracts';
import {DepthParams, LightParams, RelightParams, depthPrepareKernel, depthPrepareLayout, rangeStabilityLayout, relightFragment, relightFrameLayout, relightLayout, stabilizeRangeKernel, surfaceKernel, surfaceLayout} from './reconstructShaders';

const matrix = (m: readonly number[]) => d.mat3x3f(d.vec3f(m[0],m[1],m[2]), d.vec3f(m[3],m[4],m[5]), d.vec3f(m[6],m[7],m[8]));
const vector = (v: readonly number[], w = 0) => d.vec4f(v[0] ?? 0,v[1] ?? 0,v[2] ?? 0,w);
const zeroLight: ReconstructLight = {kind:0,position:[0,0,0],direction:[0,0,-1],right:[1,0,0],up:[0,1,0],samples:[[0,0,0]],color:[0,0,0],intensity:0,softness:1,coneAngleDeg:45};
const packLight = (light: ReconstructLight) => ({
  position:vector(light.position), direction:vector(light.direction), right:vector(light.right), up:vector(light.up), color:vector(light.color,1),
  samples:Array.from({length:9},(_,i)=>vector(light.samples[i] ?? light.position)),
  kind:light.kind, intensity:light.intensity, softness:light.softness, coneAngleDeg:light.coneAngleDeg,
});

/** All resources belong to the inference device. No G-buffer, mesh or pixels
 * pass through JS. The owner acknowledges native leases only after GPU drain. */
export class ReconstructRenderer {
  private readonly rangeEstimator;
  private readonly frameRange;
  private readonly stableRange;
  private readonly depthParams;
  private readonly relightParams;
  private readonly lights;
  private readonly sampler;
  private readonly history;
  private readonly surface;
  private readonly stabilize;
  private readonly prepare;
  private readonly surfacePipeline;
  private readonly relight;
  private readonly rangeGroup;
  private readonly depthGroup;
  private readonly surfaceGroup;
  private readonly renderGroup;
  private readonly disparity;
  private context?: RNCanvasContext;
  private layerKey = '';
  private firstFrame = true;
  private mappingKey = '';
  private surfaceReady = false;

  constructor(private readonly root:TgpuRoot, private readonly plan:DepthInferencePlan) {
    const [width,height] = plan.outputSize;
    this.rangeEstimator = new MaskedDisparityRangeEstimator(root);
    this.frameRange = root.createBuffer(d.vec2f,d.vec2f(0,1)).$usage('storage');
    this.stableRange = root.createBuffer(d.vec2f,d.vec2f(0,1)).$usage('storage');
    this.depthParams = root.createUniform(DepthParams);
    this.relightParams = root.createUniform(RelightParams);
    this.lights = root.createReadonly(d.arrayOf(LightParams,8));
    this.sampler = root.createSampler({magFilter:'linear',minFilter:'linear'});
    this.disparity = root.createBuffer(d.arrayOf(d.vec4f,width*height),plan.outputBuffer).$usage('storage');
    this.history = root.createBuffer(d.arrayOf(d.f32,width*height)).$usage('storage');
    this.surface = root.createTexture({size:[width,height],format:'rgba16float'}).$usage('storage','sampled');
    this.stabilize = root.createComputePipeline({compute:stabilizeRangeKernel});
    this.prepare = root.createComputePipeline({compute:depthPrepareKernel});
    this.surfacePipeline = root.createComputePipeline({compute:surfaceKernel});
    this.relight = root.createRenderPipeline({vertex:common.fullScreenTriangle,fragment:relightFragment,targets:{format:'bgra8unorm'}});
    this.rangeGroup = root.createBindGroup(rangeStabilityLayout,{params:this.depthParams,frameRange:this.frameRange,stableRange:this.stableRange});
    this.depthGroup = root.createBindGroup(depthPrepareLayout,{params:this.depthParams,disparity:this.disparity,stableRange:this.stableRange,history:this.history});
    this.surfaceGroup = root.createBindGroup(surfaceLayout,{params:this.depthParams,depth:this.history,surface:this.surface.createView(d.textureStorage2d('rgba16float','write-only'))});
    this.renderGroup = root.createBindGroup(relightLayout,{params:this.relightParams,lights:this.lights,surface:this.surface.createView(),sampler:this.sampler});
  }
  async initAsync():Promise<void> {
    await Promise.all([this.rangeEstimator.initAsync(),this.stabilize.initAsync(),this.prepare.initAsync(),this.surfacePipeline.initAsync(),this.relight.initAsync()]);
  }
  resetHistory():void {this.firstFrame=true;this.surfaceReady=false;}
  /** Called exactly once for each accepted inference, never for light redraws. */
  encodeSurface(encoder:ReturnType<TgpuRoot['~unstable']['createCommandEncoder']>,work:ReconstructFrameWork):void {
    const [width,height] = this.plan.outputSize;
    const key=JSON.stringify([work.generation,work.modelToImage,work.contentRect]);
    if(key!==this.mappingKey){
      this.firstFrame=true;this.mappingKey=key;
      this.rangeEstimator.attach(this.disparity,this.frameRange,width*height,width,work.contentRect);
    }
    this.depthParams.write({outputSize:d.vec2u(width,height),reset:this.firstFrame?1:0,contentRect:d.vec4f(...work.contentRect as [number,number,number,number]),aspectScale:d.vec2f(...work.render.aspectScale as [number,number])});
    const pass=encoder.beginComputePass();
    this.rangeEstimator.encode(pass);
    this.stabilize.with(pass).with(this.rangeGroup).dispatchWorkgroups(1);
    this.prepare.with(pass).with(this.depthGroup).dispatchWorkgroups(Math.ceil(width*height/64));
    this.surfacePipeline.with(pass).with(this.surfaceGroup).dispatchWorkgroups(Math.ceil(width/8),Math.ceil(height/8));
    pass.end();
    this.firstFrame=false;this.surfaceReady=true;
  }
  encodeDraw(encoder:ReturnType<TgpuRoot['~unstable']['createCommandEncoder']>,frame:GPUExternalTexture,work:ReconstructFrameWork,timestampWrites?:GPURenderPassTimestampWrites):void {
    const key=`${work.layer.pointer}:${work.layer.width}:${work.layer.height}`;
    if(key!==this.layerKey){
      this.context?.unconfigure();
      this.context=RNWebGPU.MakeWebGPUCanvasContextFromNativeWindow(BigInt(work.layer.pointer),work.layer.width,work.layer.height);
      this.context.configure({device:this.root.device,format:'bgra8unorm',alphaMode:'opaque'});
      this.layerKey=key;
    }
    const p=work.render;
    const active=p.lights.filter(light=>light.intensity>0).slice(0,8);
    this.lights.write(Array.from({length:8},(_,i)=>packLight(active[i] ?? zeroLight)));
    this.relightParams.write({displayToImage:matrix(work.cameraDisplayToImage),displayToModel:matrix(work.cameraDisplayToModel),aspectScale:d.vec2f(p.aspectScale[0],p.aspectScale[1]),viewportSize:d.vec2f(work.layer.width,work.layer.height),contentRect:d.vec4f(...work.contentRect as [number,number,number,number]),lightCount:active.length,showBulbs:p.showBulbs?1:0,exposure:p.exposure,relief:p.relief,specular:p.specular,shadow:p.shadow,occlusion:p.occlusion,mode:this.surfaceReady?p.mode:1});
    const group=this.root.createBindGroup(relightFrameLayout,{frame});
    if(timestampWrites&&work.timingDebug===true){
      // A raw pass makes the timestamp descriptor directly auditable at the
      // native WebGPU boundary, independent of TypeGPU's typed pass wrapper.
      const pass=this.root.unwrap(encoder).beginRenderPass({colorAttachments:[{view:this.context!.getCurrentTexture().createView(),loadOp:'clear',storeOp:'store'}],timestampWrites});
      this.relight.with(pass).with(this.renderGroup).with(group).draw(3);pass.end();
    }else{
      const pass=encoder.beginRenderPass({colorAttachments:{view:this.context!}});
      this.relight.with(pass).with(this.renderGroup).with(group).draw(3);pass.end();
    }
  }
  present():void {this.context?.present();}
  detach():void {this.context?.unconfigure();this.context=undefined;this.layerKey='';}
  destroy():void {
    this.detach();
    this.rangeEstimator.destroy();this.frameRange.destroy();this.stableRange.destroy();this.depthParams.buffer.destroy();this.relightParams.buffer.destroy();this.lights.buffer.destroy();this.history.destroy();this.surface.destroy();
    // disparity wraps the inference arena. The plan owns its backing buffer.
  }
}
