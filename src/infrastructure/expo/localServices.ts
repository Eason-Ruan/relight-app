import type {LightTranslationService} from '../../features/translation/models/contracts';
import {BusinessError} from '../../core/models/errors';
import {readNativeArchiveFiles} from '../../../modules/spatial-relight';
import {openExpoLocalStore} from './openLocalStore';
import type {LocalStore} from '../storage/LocalStore';
let pending:Promise<LocalStore>|undefined;
let translation:LightTranslationService|undefined;
/** Configure the real owner's provider before App starts localServices(). No mock is registered here. */
export function configureLocalTranslation(provider:LightTranslationService):void{
  if(pending)throw new BusinessError('INVALID_INPUT','请在本机服务初始化前配置转换服务。');
  translation=provider;
}
export function localServices():Promise<LocalStore>{
  pending??=openExpoLocalStore(readNativeArchiveFiles,translation).catch(error=>{pending=undefined;throw error;});
  return pending;
}
