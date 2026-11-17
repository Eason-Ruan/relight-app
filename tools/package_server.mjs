import {createRequire} from 'node:module';
import {cpSync,mkdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
const require=createRequire(import.meta.url);
const source=dirname(require.resolve('nodemailer/package.json'));
const target=join('artifacts','server','node_modules','nodemailer');
mkdirSync(dirname(target),{recursive:true});
cpSync(source,target,{recursive:true,force:true,dereference:true});
