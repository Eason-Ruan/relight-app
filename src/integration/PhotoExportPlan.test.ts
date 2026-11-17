import {describe, expect, it, vi} from 'vitest';
import {lightingExportJSON, loadSavedExportPlan, photoExportRequest} from './PhotoExportPlan';
import type {LightingRevisionDTO, ProjectDTO} from '../features/project/models/contracts';
import type {AssetDTO} from '../features/assets/models/contracts';

const light = {lightId:'saved-light', space:'imageUV', kind:'point', enabled:true,
  pose:{u:0.3,v:0.6,zPreview:0.8,orientationQuat:[0,0,0,1]}, colorMode:'rgb',
  colorInputRGB:[1,0.5,0.2], colorLinearRGB:[1,0.5,0.2],colorTransformVersion:'linear-srgb-v1',intensityScale:1} as const;
function fixture() {
  const project: ProjectDTO = {projectId:'p1',workspaceId:'w1',name:'Portrait',headRevisionId:'new-head',sourceAssetId:'original',syncMode:'localOnly',createdAt:'2026-11-17T00:00:00Z',updatedAt:'2026-11-17T00:00:00Z'};
  const revision: LightingRevisionDTO = {revisionId:'pinned',projectId:'p1',schemaVersion:2,createdAt:'2026-11-16T00:00:00Z',ambientExposure:1.2,lights:[light]};
  const metadata: AssetDTO = {assetId:'original',workspaceId:'w1',kind:'image',contentType:'image/jpeg',sha256:'hash',byteSize:123};
  const repositories = {projects:{get:vi.fn(async()=>project),getRevision:vi.fn(async()=>revision)},
    assets:{getMetadata:vi.fn(async()=>metadata),resolveLocalUri:vi.fn(async()=>'file:///persistent/original.bin')}};
  return {project,revision,metadata,repositories};
}
describe('saved photo export plan',()=>{
  it.each([-0.66,Math.fround(-0.66),-0.2,0,0.2,2])('preserves signed and legacy lamp Z %s in native image and JSON exports',async zPreview=>{
    const f=fixture(); f.revision.lights=[{...light,pose:{...light.pose,zPreview}}];
    const plan=await loadSavedExportPlan(f.repositories,'p1','pinned');
    expect(photoExportRequest(plan,'PNG','original').snapshot.lights[0].pose).toMatchObject({zPreview});
    expect(JSON.parse(lightingExportJSON(plan)).lights[0].pose.zPreview).toBe(zPreview);
  });
  it('pins requested revision, original and ambient and never reads a later head on retry',async()=>{
    const f=fixture(), plan=await loadSavedExportPlan(f.repositories,'p1','pinned');
    f.project.headRevisionId='other'; f.revision.lights=[{...light,intensityScale:4}];
    const first=photoExportRequest(plan,'PNG','original'), retry=photoExportRequest(plan,'JPG','small');
    expect(f.repositories.projects.getRevision).toHaveBeenCalledExactlyOnceWith('pinned');
    expect(first).toMatchObject({revisionId:'pinned',sourceAssetId:'original',sourceUri:'file:///persistent/original.bin',snapshot:{ambientExposure:1.2,lights:[{intensityScale:1}]}});
    expect(retry.snapshot).toEqual(first.snapshot);
    expect(JSON.parse(lightingExportJSON(plan,'now'))).toMatchObject({version:2,revisionId:'pinned',ambientExposure:1.2,exportedAt:'now',lights:[{intensityScale:1}]});
  });
  it('rejects revisions and originals owned by another project/workspace',async()=>{
    const f=fixture(); f.revision.projectId='other';
    await expect(loadSavedExportPlan(f.repositories,'p1','pinned')).rejects.toThrow('不属于当前项目');
    f.revision.projectId='p1'; f.metadata.workspaceId='other';
    await expect(loadSavedExportPlan(f.repositories,'p1','pinned')).rejects.toThrow('不属于当前工作空间');
  });
  it('resolves legacy links once from saved head and keeps AR JSON export available',async()=>{
    const f=fixture(); delete f.project.sourceAssetId;
    const plan=await loadSavedExportPlan(f.repositories,'p1');
    expect(f.repositories.projects.getRevision).toHaveBeenCalledWith('new-head');
    expect(JSON.parse(lightingExportJSON(plan))).toMatchObject({revisionId:'pinned',ambientExposure:1.2});
    expect(()=>photoExportRequest(plan,'JPG','small')).toThrow('没有可导出的图片原素材');
  });
  it('exports JSON without needing the original image file',async()=>{
    const f=fixture(); f.repositories.assets.getMetadata.mockRejectedValue(new Error('missing source'));
    const plan=await loadSavedExportPlan(f.repositories,'p1','pinned',false);
    expect(JSON.parse(lightingExportJSON(plan)).revisionId).toBe('pinned');
    expect(f.repositories.assets.getMetadata).not.toHaveBeenCalled();
  });
  it('uses the same legacy light conversion as preview and preserves disabled archived lights',async()=>{
    const f=fixture(); f.revision.schemaVersion=1;
    const legacy={...light,kind:undefined,photoAppearance:{kind:'area' as const,areaSize:0.4,softness:0.7}};
    f.revision.lights=Array.from({length:128},(_,i)=>({...legacy,lightId:String(i),enabled:i<8}));
    const request=photoExportRequest(await loadSavedExportPlan(f.repositories,'p1','pinned'),'PNG','original');
    expect(request.snapshot.lights).toHaveLength(128);
    expect(request.snapshot.lights[0]).toMatchObject({kind:'area',areaWidth:0.4,areaHeight:0.4,softness:0.7});
    expect(request.snapshot.lights.filter(item=>item.enabled)).toHaveLength(8);
  });
});
