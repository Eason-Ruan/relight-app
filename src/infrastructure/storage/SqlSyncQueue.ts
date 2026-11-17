import type {SyncOperationDTO,SyncQueueRepository,SyncConflictDTO} from '../../features/sync/models/contracts';
import type {CloudMutation,CloudReceipt} from '../../features/cloud/models/contracts';
import {canonical,validateCloudMutation} from '../../features/cloud/validation';
import {BusinessError} from '../../core/models/errors';
import {validateId,requireInput} from '../../core/models/validation';
import type {SqlConnection,SqlDatabase} from './SqlDatabase';
import {cloudDocument} from './cloudDocument';
import type {ProjectRow} from './rows';
interface Row{
  op_id:string;workspace_id:string;project_id:string;target_revision_id:string|null;base_remote_version:string|null;
  depends_on_asset_ids_json:string;kind:'upsert'|'delete';state:SyncOperationDTO['state'];outbox_seq:number;
  payload_json:string|null;request_json:string|null;conflict_json:string|null;attempt_count:number;next_attempt_at:number;
  lease_until:number;superseded_by:string|null;
}
export interface ClaimedOperation{operation:SyncOperationDTO;request:CloudMutation}
function dto(r:Row):SyncOperationDTO{return {opId:r.op_id,workspaceId:r.workspace_id,projectId:r.project_id,
  ...(r.target_revision_id?{targetRevisionId:r.target_revision_id}:{}),...(r.base_remote_version?{baseRemoteVersion:r.base_remote_version}:{}),
  dependsOnAssetIds:JSON.parse(r.depends_on_asset_ids_json),kind:r.kind,state:r.state,...(r.superseded_by?{supersededByOpId:r.superseded_by}:{})};}
export class SqlSyncQueue implements SyncQueueRepository{
  constructor(private readonly db:SqlDatabase,readonly workspaceId:string,private readonly time:()=>number=Date.now){}
  private async row(c:SqlConnection,id:string):Promise<Row>{
    validateId(id);const r=await c.get<Row>('SELECT * FROM sync_operations WHERE op_id=? AND workspace_id=?',[id,this.workspaceId]);
    if(!r)throw new BusinessError('NOT_FOUND','Sync operation not found.');return r;
  }
  async listPending(workspaceId:string){
    requireInput(workspaceId===this.workspaceId,'workspaceId');
    return this.db.read(async c=>(await c.all<Row>("SELECT * FROM sync_operations WHERE workspace_id=? AND state!='synced' AND superseded_by IS NULL ORDER BY outbox_seq",[workspaceId])).map(dto));
  }
  async claim(forceRetry=false,projectIds?:ReadonlySet<string>,kind?:'delete'):Promise<ClaimedOperation|null>{
    return this.db.transaction(async c=>{
      const rows=await c.all<Row>("SELECT * FROM sync_operations WHERE workspace_id=? AND state!='synced' AND superseded_by IS NULL ORDER BY outbox_seq",[this.workspaceId]);
      const blocked=new Set<string>();const now=this.time();
      for(const row of rows){
        if(projectIds&&!projectIds.has(row.project_id))continue;
        if(kind&&row.kind!==kind)continue;
        if(blocked.has(row.project_id))continue;blocked.add(row.project_id);
        if(row.state==='conflict'||(row.state==='syncing'&&row.lease_until>now)||(!forceRetry&&row.next_attempt_at>now))continue;
        const p=await c.get<ProjectRow&{remote_version:string|null;sync_mode:string}>('SELECT * FROM projects WHERE project_id=? AND workspace_id=?',[row.project_id,this.workspaceId]);
        requireInput(p&&p.sync_mode==='cloud','sync.project');
        let document=row.payload_json?JSON.parse(row.payload_json):await cloudDocument(c,{...p,head_revision_id:row.target_revision_id},row.kind,new Date(now).toISOString());
        const request:CloudMutation=row.request_json?JSON.parse(row.request_json):{opId:row.op_id,projectId:row.project_id,
          ...(row.target_revision_id?{targetRevisionId:row.target_revision_id}:{}),baseRemoteVersion:p.remote_version,
          kind:row.kind,document};
        validateCloudMutation(request);
        await c.run("UPDATE sync_operations SET payload_json=?,request_json=?,base_remote_version=?,state='syncing',attempt_count=attempt_count+1,lease_until=?,updated_at=? WHERE op_id=?",
          [row.payload_json??JSON.stringify(document),row.request_json??canonical(request),request.baseRemoteVersion,now+120000,new Date(now).toISOString(),row.op_id]);
        return {operation:dto({...row,state:'syncing'}),request:JSON.parse(canonical(request)) as CloudMutation};
      }
      return null;
    });
  }
  async acknowledge(opId:string,remoteVersion:string){
    validateId(remoteVersion);
    await this.db.transaction(async c=>{
      const r=await this.row(c,opId);
      if(r.state==='synced'){
        const old=JSON.parse(r.conflict_json??'null') as CloudReceipt|null;
        requireInput(old?.remoteVersion===remoteVersion,'receipt.remoteVersion');return;
      }
      requireInput(r.request_json,'receipt.unsubmitted');
      const receipt={status:'acknowledged',opId,projectId:r.project_id,targetRevisionId:r.target_revision_id??undefined,remoteVersion};
      await c.run("UPDATE sync_operations SET state='synced',lease_until=0,last_error_code=NULL,conflict_json=?,updated_at=? WHERE op_id=?",[JSON.stringify(receipt),new Date(this.time()).toISOString(),opId]);
      if(!r.superseded_by)await c.run('UPDATE projects SET remote_version=?,remote_head_revision_id=?,remote_ack_order=? WHERE project_id=? AND workspace_id=? AND remote_ack_order<?',
        [remoteVersion,r.target_revision_id,r.outbox_seq,r.project_id,this.workspaceId,r.outbox_seq]);
    });
  }
  async markConflict(opId:string,conflict:SyncConflictDTO){
    validateId(conflict.remoteVersion);
    await this.db.transaction(async c=>{
      const r=await this.row(c,opId);
      requireInput(conflict.opId===r.op_id&&conflict.projectId===r.project_id&&conflict.localRevisionId===(r.target_revision_id??undefined),'conflict');
      if(r.state==='synced'||r.superseded_by)return;
      await c.run("UPDATE sync_operations SET state='conflict',lease_until=0,conflict_json=?,updated_at=? WHERE op_id=?",[JSON.stringify(conflict),new Date(this.time()).toISOString(),opId]);
    });
  }
  async markFailed(opId:string,_message:string){
    await this.db.transaction(async c=>{
      const r=await this.row(c,opId);if(r.state==='synced'||r.state==='conflict'||r.superseded_by)return;
      const delay=Math.min(300000,1000*2**Math.min(r.attempt_count,8));
      await c.run("UPDATE sync_operations SET state='failed',lease_until=0,last_error_code='NETWORK_OR_STORAGE_FAILURE',next_attempt_at=?,updated_at=? WHERE op_id=?",[this.time()+delay,new Date(this.time()).toISOString(),opId]);
    });
  }
  async verifyReceipt(request:CloudMutation,receipt:CloudReceipt){
    requireInput(receipt!==null&&typeof receipt==='object'&&['acknowledged','conflict'].includes(receipt.status),'receipt');
    requireInput(receipt.opId===request.opId&&receipt.projectId===request.projectId&&receipt.targetRevisionId===request.targetRevisionId,'receipt.operation');
    validateId(receipt.remoteVersion);
    if(receipt.status==='acknowledged')await this.acknowledge(receipt.opId,receipt.remoteVersion);
    else await this.markConflict(receipt.opId,{opId:receipt.opId,projectId:receipt.projectId,localRevisionId:receipt.targetRevisionId,remoteVersion:receipt.remoteVersion});
  }
  async conflict(opId:string){
    return this.db.read(async c=>{const r=await this.row(c,opId);requireInput(r.state==='conflict'&&!r.superseded_by,'conflict.state');return JSON.parse(r.conflict_json!) as SyncConflictDTO;});
  }
  async status(projectId:string){
    return this.db.read(async c=>{
      const p=await c.get<{head_revision_id:string|null;remote_head_revision_id:string|null;remote_version:string|null;sync_mode:string}>('SELECT * FROM projects WHERE project_id=? AND workspace_id=?',[projectId,this.workspaceId]);
      if(!p)throw new BusinessError('NOT_FOUND','Project not found.');
      const rows=await c.all<Row>("SELECT * FROM sync_operations WHERE project_id=? AND workspace_id=? AND state!='synced' AND superseded_by IS NULL",[projectId,this.workspaceId]);
      return {localRevisionId:p.head_revision_id,confirmedRevisionId:p.remote_head_revision_id,remoteVersion:p.remote_version,
        state:p.sync_mode==='localOnly'?'localOnly':rows.some(r=>r.state==='conflict')?'conflict':rows.some(r=>r.state==='failed')?'failed':rows.length?'pending':p.remote_version?'synced':'localOnly'};
    });
  }
}
