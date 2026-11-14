import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {BusinessError} from '../src/core/models/errors';
export class CloudDatabase{
  readonly raw:DatabaseSync;
  constructor(path:string){
    mkdirSync(dirname(path),{recursive:true});this.raw=new DatabaseSync(path);
    this.raw.exec('PRAGMA foreign_keys=ON;PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000');
    const version=(this.raw.prepare('PRAGMA user_version').get() as {user_version:number}).user_version;
    if(version>2)throw new BusinessError('UNSUPPORTED_SCHEMA_VERSION','Server database is newer than this service.');
    if(!version)this.transaction(()=>{
      this.raw.exec(String.raw`
        CREATE TABLE users(user_id TEXT PRIMARY KEY,apple_subject TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL);
        CREATE TABLE challenges(challenge_id TEXT PRIMARY KEY,nonce TEXT NOT NULL,expires_at INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(user_id),expires_at INTEGER NOT NULL);
        CREATE TABLE assets(user_id TEXT NOT NULL REFERENCES users(user_id),asset_id TEXT NOT NULL,metadata_json TEXT NOT NULL,object_key TEXT NOT NULL UNIQUE,ready INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user_id,asset_id));
        CREATE TABLE projects(user_id TEXT NOT NULL REFERENCES users(user_id),project_id TEXT NOT NULL,remote_version TEXT NOT NULL,document_json TEXT NOT NULL,PRIMARY KEY(user_id,project_id));
        CREATE TABLE operations(user_id TEXT NOT NULL REFERENCES users(user_id),op_id TEXT NOT NULL,fingerprint TEXT NOT NULL,receipt_json TEXT NOT NULL,PRIMARY KEY(user_id,op_id));
        CREATE TABLE project_versions(user_id TEXT NOT NULL,project_id TEXT NOT NULL,remote_version TEXT NOT NULL,document_json TEXT NOT NULL,PRIMARY KEY(user_id,project_id,remote_version));
        CREATE TABLE publications(publication_id TEXT PRIMARY KEY,author_id TEXT NOT NULL REFERENCES users(user_id),source_revision_id TEXT NOT NULL,source_json TEXT NOT NULL,preset_json TEXT NOT NULL,name TEXT NOT NULL,published_at TEXT NOT NULL,UNIQUE(author_id,source_revision_id));
        CREATE INDEX sessions_expiry ON sessions(expires_at);
        CREATE INDEX community_recent ON publications(published_at DESC,publication_id DESC);
        PRAGMA user_version=1;
      `);
    });
    if(version<2)this.transaction(()=>{
      this.raw.exec('CREATE TABLE library_backups(backup_id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(user_id),fingerprint TEXT NOT NULL,document_json TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(user_id,fingerprint));CREATE INDEX library_backups_user ON library_backups(user_id,created_at DESC,backup_id DESC);PRAGMA user_version=2;');
    });
  }
  transaction<T>(work:()=>T):T{
    this.raw.exec('BEGIN IMMEDIATE');try{const result=work();this.raw.exec('COMMIT');return result;}catch(e){this.raw.exec('ROLLBACK');throw e;}
  }
  close(){this.raw.close();}
}
