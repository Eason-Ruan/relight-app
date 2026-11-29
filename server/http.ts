import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {createReadStream} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {CloudService} from './CloudService';
import {BusinessError} from '../src/core/models/errors';
import {requireInput} from '../src/core/models/validation';
const statuses:Partial<Record<BusinessError['code'],number>>={INVALID_INPUT:400,UNAUTHENTICATED:401,FORBIDDEN:403,NOT_FOUND:404,ASSET_UNAVAILABLE:409,REMOTE_CONFLICT:409,RATE_LIMITED:429,NETWORK_FAILURE:503,UNSUPPORTED_CAPABILITY:503};
async function json(request:IncomingMessage){
  requireInput(request.headers['content-type']?.split(';')[0]==='application/json','content-type');
  const chunks:Buffer[]=[];let bytes=0;
  for await(const chunk of request){bytes+=chunk.length;if(bytes>8*1024*1024)throw new BusinessError('INVALID_INPUT','Request exceeds 8 MiB.');chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;}catch{throw new BusinessError('INVALID_INPUT','Invalid JSON.');}
}
export function createCloudServer(service:CloudService,log:(entry:{requestId:string;method:string;status:number;durationMs:number;code?:string})=>void=()=>{},options:{trustLoopbackProxy?:boolean}={}){
  const rates=new Map<string,{start:number;count:number}>();
  const server=createServer(async(request,response)=>{
    const requestId=randomUUID(),started=Date.now();let status=500,code:string|undefined;
    response.setHeader('X-Request-Id',requestId);response.setHeader('Cache-Control','no-store');response.setHeader('X-Content-Type-Options','nosniff');
    const send=(value:unknown,code=200)=>{status=code;response.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});response.end(JSON.stringify(value));};
    try{
      const url=new URL(request.url??'/', 'http://localhost'),parts=url.pathname.split('/').filter(Boolean).map(p=>{try{return decodeURIComponent(p);}catch{throw new BusinessError('INVALID_INPUT','Invalid URL encoding.');}});
      const method=request.method??'';
      const templateAware=request.headers['x-relight-template-version']==='3';
      if(method==='GET'&&url.pathname==='/health'){service.db.raw.prepare('SELECT 1').get();send({status:'ok',apiVersion:'1'});return;}
      if(method==='GET'&&url.pathname==='/v1/config'){send(service.configuration());return;}
      if(parts[0]!=='v1')throw new BusinessError('NOT_FOUND','Endpoint not found.');
      service.purgeExpiredAccounts();
      if(parts[1]==='auth'&&method==='POST'){
        const peer=request.socket.remoteAddress??'unknown',forwarded=request.headers['x-real-ip'];
        const key=options.trustLoopbackProxy&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(peer)&&typeof forwarded==='string'&&/^[0-9a-fA-F:.]{3,45}$/.test(forwarded)?forwarded:peer;
        const now=Date.now(),rate=rates.get(key);
        if(!rate||rate.start+60000<now){if(rates.size>10000)rates.clear();rates.set(key,{start:now,count:1});}
        else if(++rate.count>30)throw new BusinessError('RATE_LIMITED','Too many login requests.');
        if(parts[2]==='challenge'&&parts.length===3){send(service.challenge(),201);return;}
        if(parts[2]==='apple'&&parts.length===3){send(await service.signIn(await json(request)));return;}
        if(parts[2]==='email'&&parts.length===4){
          if(!service.email)throw new BusinessError('UNSUPPORTED_CAPABILITY','服务器尚未启用邮箱登录。');
          const body=await json(request);
          if(parts[3]==='register'){send(await service.email.register(body),202);return;}
          if(parts[3]==='register-start'){send(await service.email.startRegistration(body),202);return;}
          if(parts[3]==='register-verify'){send(service.email.verifyRegistration(body));return;}
          if(parts[3]==='register-complete'){send(service.email.completeRegistration(body));return;}
          if(parts[3]==='resend'){send(await service.email.resend(body),202);return;}
          if(parts[3]==='verify'){send(service.email.verify(body));return;}
          if(parts[3]==='login'){send(service.email.login(body));return;}
          if(parts[3]==='login-code-start'){send(await service.email.requestLoginCode(body),202);return;}
          if(parts[3]==='login-code-verify'){send(service.email.loginWithCode(body));return;}
          if(parts[3]==='request-reset'){send(await service.email.requestReset(body),202);return;}
          if(parts[3]==='reset'){send(service.email.reset(body));return;}
        }
      }
      const identity=service.authenticate(request.headers.authorization);
      if(method==='GET'&&url.pathname==='/v1/me'){send(service.account(identity));return;}
      if(method==='GET'&&url.pathname==='/v1/profile'){send(service.profile(identity));return;}
      if(method==='PUT'&&url.pathname==='/v1/profile'){send(service.updateProfile(identity,await json(request)));return;}
      if(method==='DELETE'&&url.pathname==='/v1/session'){service.logout(request.headers.authorization!);send({signedOut:true});return;}
      if(method==='POST'&&url.pathname==='/v1/account/delete-code'){send(await service.requestAccountDeletion(identity),202);return;}
      if(method==='DELETE'&&url.pathname==='/v1/account'){send(service.deleteAccount(identity,(await json(request) as {code?:unknown})?.code));return;}
      if(method==='DELETE'&&url.pathname==='/v1/account/deletion'){send(service.cancelAccountDeletion(identity));return;}
      if(method==='GET'&&url.pathname==='/v1/account/email'){send(service.emailChange(identity));return;}
      if(method==='POST'&&url.pathname==='/v1/account/email/start'){send(await service.startEmailChange(identity,await json(request)),202);return;}
      if(method==='POST'&&url.pathname==='/v1/account/email/verify'){send(service.confirmEmailChange(identity,await json(request)));return;}
      if(parts[1]==='assets'){
        if(method==='POST'&&parts.length===2){send(service.registerAsset(identity,await json(request)),201);return;}
        if(parts.length===4&&parts[3]==='content'){
          if(method==='PUT'){send(await service.upload(identity,parts[2],request));return;}
          if(method==='GET'){
            const asset=service.inspectAsset(identity,parts[2]);
            const size=asset.metadata.byteSize;
            const requested=request.headers.range;
            const match=requested?.match(/^bytes=(\d+)-(\d+)$/);
            const start=match?Number(match[1]):0;
            const end=match?Math.min(Number(match[2]),size-1):size-1;
            if(requested&&(!match||!Number.isSafeInteger(start)||!Number.isSafeInteger(Number(match[2]))||start>end)){
              status=416;
              response.writeHead(status,{'Content-Range':`bytes */${size}`});
              response.end();return;
            }
            status=match?206:200;
            response.writeHead(status,{
              'Content-Type':'application/octet-stream','Content-Length':end-start+1,
              'X-Content-SHA256':asset.metadata.sha256,'Accept-Ranges':'bytes',
              ...(match?{'Content-Range':`bytes ${start}-${end}/${size}`}:{}),
            });
            const file=createReadStream(asset.path,match?{start,end}:undefined);
            file.on('error',()=>response.destroy());
            response.on('close',()=>file.destroy());
            file.pipe(response);return;
          }
        }
      }
      if(method==='POST'&&url.pathname==='/v1/sync/operations'){send(service.mutate(identity,await json(request)));return;}
      if(parts[1]==='projects'&&method==='GET'){
        if(parts.length===2){send(service.listProjects(identity,url.searchParams.get('cursor')??undefined,templateAware));return;}
        if(parts.length===3){send(service.getProject(identity,parts[2],templateAware));return;}
      }
      if(parts[1]==='library'){
        if(parts.length===2&&method==='POST'){send(service.backupLibrary(identity,await json(request),templateAware),201);return;}
        if(parts.length===2&&method==='GET'){send(service.listLibrary(identity));return;}
        if(parts.length===3&&parts[2]==='deletions'&&method==='GET'){send(service.listLibraryDeletions(identity));return;}
        if(parts.length===4&&parts[2]==='items'&&method==='DELETE'){send(service.deleteLibraryItem(identity,parts[3]));return;}
        if(parts.length===3&&method==='GET'){send(service.readLibrary(identity,parts[2],templateAware));return;}
      }
      if(parts[1]==='community'){
        if(parts.length===2&&method==='GET'){send(service.browse(url.searchParams.get('q')??'',url.searchParams.get('cursor')??undefined,templateAware));return;}
        if(parts.length===2&&method==='POST'){send({publicationId:service.publish(identity,await json(request))},201);return;}
        if(parts.length===4&&parts[2]==='revisions'&&method==='GET'){send(service.publicRevision(parts[3],templateAware));return;}
      }
      throw new BusinessError('NOT_FOUND','Endpoint not found.');
    }catch(error){
      const business=error instanceof BusinessError?error:new BusinessError('STORAGE_FAILURE','Service request failed.');
      code=business.code;
      if(!response.headersSent)send({error:{code:business.code,message:business.message},requestId},statuses[business.code]??500);
      else response.destroy();
    }finally{log({requestId,method:request.method??'',status,durationMs:Math.max(0,Date.now()-started),...(code?{code}:{})});}
  });
  server.requestTimeout=60000;server.headersTimeout=15000;server.maxRequestsPerSocket=1000;
  return server;
}
