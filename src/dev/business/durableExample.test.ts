import {it,expect} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runDurableExample} from './durableExample';
it('demonstrates real saved files/database, reopen and new revision restoration',async()=>{
  const root=mkdtempSync(join(process.env.TEMP??tmpdir(),'relight-example-'));
  try{
    const result=await runDurableExample(root,line=>console.log(line));
    expect(result.revisions).toHaveLength(3);expect(new Set(result.revisions).size).toBe(3);
  }finally{rmSync(root,{recursive:true,force:true});}
});
