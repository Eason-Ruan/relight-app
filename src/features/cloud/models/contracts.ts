import type {ProjectDTO,LightingRevisionDTO,ARMapDTO} from '../../project/models/contracts';
import type {AssetDTO} from '../../assets/models/contracts';
import type {PresetRevisionDTO} from '../../preset/models/contracts';
import type {UserDTO} from '../../auth/models/contracts';
export interface CloudDocument{
  project:ProjectDTO;
  revisions:readonly LightingRevisionDTO[];
  maps:readonly ARMapDTO[];
  presets:readonly PresetRevisionDTO[];
  assets:readonly AssetDTO[];
  deletedAt?:string;
}
export interface CloudMutation{
  opId:string;projectId:string;targetRevisionId?:string;baseRemoteVersion:string|null;
  kind:'upsert'|'delete';document:CloudDocument;
}
export interface CloudRecord{remoteVersion:string;document:CloudDocument}
export type CloudReceipt=
 | {status:'acknowledged';opId:string;projectId:string;targetRevisionId?:string;remoteVersion:string}
 | {status:'conflict';opId:string;projectId:string;targetRevisionId?:string;remoteVersion:string};
export interface CloudIdentity{user:UserDTO;workspaceId:string;email?:string;provider?:'apple'|'email';deleteAfter?:string}
export interface CloudCredential extends CloudIdentity{token:string;expiresAt:string;provider?:'apple'|'email'}
export interface AppleChallenge{challengeId:string;nonce:string}
export interface CloudApi{
  identity():Promise<CloudIdentity>;
  upload(metadata:AssetDTO,bytes:Uint8Array):Promise<{assetId:string;objectKey:string}>;
  download(assetId:string):Promise<Uint8Array>;
  mutate(input:CloudMutation):Promise<CloudReceipt>;
  getProject(projectId:string):Promise<CloudRecord>;
  listProjects(cursor?:string):Promise<{projects:readonly CloudRecord[];nextCursor?:string}>;
}
