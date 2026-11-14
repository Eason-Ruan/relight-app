import {BusinessError} from '../../core/models/errors';
export type SqlValue=string|number|null;
export interface SqlConnection{
  exec(sql:string):Promise<void>;
  run(sql:string,params?:readonly SqlValue[]):Promise<{changes:number}>;
  get<T>(sql:string,params?:readonly SqlValue[]):Promise<T|null>;
  all<T>(sql:string,params?:readonly SqlValue[]):Promise<T[]>;
}
export class SerialQueue{
  private tail:Promise<unknown>=Promise.resolve();
  run<T>(work:()=>Promise<T>):Promise<T>{
    const result=this.tail.then(work);this.tail=result.catch(()=>undefined);return result;
  }
}
function safeError(error:unknown):BusinessError{
  return error instanceof BusinessError?error:new BusinessError('STORAGE_FAILURE','本机数据库操作失败，请重试。');
}
/** Dedicated connection: all operations are serialized, raw SQL errors never leave this boundary. */
export class SqlDatabase{
  private readonly queue=new SerialQueue();
  private unusable=false;
  constructor(private readonly connection:SqlConnection,private readonly closeConnection:()=>Promise<void>){}
  read<T>(work:(connection:SqlConnection)=>Promise<T>):Promise<T>{
    return this.queue.run(async()=>{
      if(this.unusable)throw safeError(null);
      try{return await work(this.connection);}catch(error){throw safeError(error);}
    });
  }
  transaction<T>(work:(connection:SqlConnection)=>Promise<T>):Promise<T>{
    return this.queue.run(async()=>{
      if(this.unusable)throw safeError(null);
      let begun=false;
      try{
        await this.connection.exec('BEGIN IMMEDIATE');begun=true;
        const result=await work(this.connection);
        await this.connection.exec('COMMIT');begun=false;
        return result;
      }catch(error){
        if(begun){try{await this.connection.exec('ROLLBACK');}catch{this.unusable=true;}}
        throw safeError(error);
      }
    });
  }
  close():Promise<void>{return this.queue.run(async()=>{this.unusable=true;await this.closeConnection();});}
}
