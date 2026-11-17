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
    if(version>7)throw new BusinessError('UNSUPPORTED_SCHEMA_VERSION','Server database is newer than this service.');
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
    if(version<3)this.transaction(()=>{
      this.raw.exec(`CREATE TABLE email_accounts(email TEXT PRIMARY KEY,user_id TEXT NOT NULL UNIQUE REFERENCES users(user_id),password_hash TEXT NOT NULL,display_name TEXT NOT NULL);
        CREATE TABLE email_codes(email TEXT NOT NULL,purpose TEXT NOT NULL,code_hash TEXT NOT NULL,password_hash TEXT,display_name TEXT,expires_at INTEGER NOT NULL,not_before INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(email,purpose));
        CREATE INDEX email_codes_expiry ON email_codes(expires_at);
        PRAGMA user_version=3;`);
    });
    if(version<4)this.transaction(()=>{
      this.raw.exec('CREATE TABLE account_deletions(user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(user_id),requested_at INTEGER NOT NULL,delete_after INTEGER NOT NULL);CREATE INDEX account_deletions_due ON account_deletions(delete_after);CREATE TABLE deleted_objects(object_key TEXT PRIMARY KEY NOT NULL);PRAGMA user_version=4;');
    });
    if(version<5)this.transaction(()=>{
      this.raw.exec('CREATE TABLE account_profiles(user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,display_name TEXT NOT NULL,region TEXT NOT NULL DEFAULT \'\',age INTEGER,school TEXT NOT NULL DEFAULT \'\',bio TEXT NOT NULL DEFAULT \'\',avatar_data_uri TEXT);PRAGMA user_version=5;');
    });
    if(version<6)this.transaction(()=>{
      // 幂等：从旧版本升级时列可能已存在（例如被手工降级的库）。
      const columns=(this.raw.prepare('PRAGMA table_info(sessions)').all() as {name:string}[]).map(c=>c.name);
      if(!columns.includes('device_id'))this.raw.exec('ALTER TABLE sessions ADD COLUMN device_id TEXT');
      if(!columns.includes('created_at'))this.raw.exec('ALTER TABLE sessions ADD COLUMN created_at INTEGER');
      this.raw.exec(`CREATE TABLE IF NOT EXISTS email_changes(user_id TEXT NOT NULL REFERENCES users(user_id),old_email TEXT NOT NULL,new_email TEXT NOT NULL,changed_at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS email_changes_user ON email_changes(user_id,changed_at DESC);
        PRAGMA user_version=6;`);
    });
    if(version<7)this.transaction(()=>{
      this.raw.exec('CREATE TABLE IF NOT EXISTS library_deletions(user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,item_id TEXT NOT NULL,deleted_at TEXT NOT NULL,PRIMARY KEY(user_id,item_id));PRAGMA user_version=7;');
    });
  }
  transaction<T>(work:()=>T):T{
    this.raw.exec('BEGIN IMMEDIATE');try{const result=work();this.raw.exec('COMMIT');return result;}catch(e){this.raw.exec('ROLLBACK');throw e;}
  }
  close(){this.raw.close();}
}
