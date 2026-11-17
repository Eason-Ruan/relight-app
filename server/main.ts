import {mkdirSync} from 'node:fs';
import {acquireDataDirectory} from './DataDirectoryLock';
import {resolve,join} from 'node:path';
import {appleVerifier} from './AppleIdentity';
import {CloudService} from './CloudService';
import {createCloudServer} from './http';
import {smtpCodes} from './SmtpCodes';
const root=resolve(process.env.RELIGHT_SERVER_DATA||'./artifacts/cloud-data');
const production=process.env.NODE_ENV==='production',audience=process.env.APPLE_AUDIENCE??'';
const appleEnabled=process.env.APPLE_LOGIN_ENABLED!=='false';
if(production&&appleEnabled&&!audience)throw new Error('APPLE_AUDIENCE must be configured when Apple login is enabled.');
const port=Number(process.env.PORT??3000),host=process.env.HOST??'127.0.0.1';
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid PORT.');
mkdirSync(root,{recursive:true});
const release=acquireDataDirectory(root);
let service:CloudService;
try{service=new CloudService({databasePath:join(root,'cloud.sqlite'),objectsPath:join(root,'objects'),verifyApple:appleVerifier(audience),appleEnabled,email:smtpCodes(process.env)});}
catch(error){release();throw error;}
const server=createCloudServer(service,entry=>process.stdout.write(JSON.stringify(entry)+'\n'),{trustLoopbackProxy:process.env.TRUST_LOOPBACK_PROXY==='true'});
server.once('error',()=>{service.db.close();release();process.stderr.write('Relight API failed to listen.\n');process.exitCode=1;});
const purge=()=>{try{const result=service.purgeExpiredAccounts();if(result.deleted)process.stdout.write(JSON.stringify({event:'account-purge',deleted:result.deleted})+'\n');
  if(result.filesPending)process.stderr.write('Account deletion files pending cleanup.\n');}
  catch{process.stderr.write('Account deletion cleanup failed; will retry.\n');}};
server.listen(port,host,()=>{purge();process.stdout.write('Relight API listening on '+host+':'+port+'\n');});
const purgeTimer=setInterval(purge,60*60*1000);purgeTimer.unref();
let stopping=false;
function stop(){if(stopping)return;stopping=true;clearInterval(purgeTimer);server.close(()=>{service.db.close();release();process.exit(0);});setTimeout(()=>process.exit(1),10000).unref();}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
