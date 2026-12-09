import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildBundle} from '../scripts/sync-web.mjs';
const files = ['index.html','styles.css','platform.css','experience.css','experience.js','app.js','accessibility.css','accessibility.js','training.css','training.js','impact.css','impact.js','community.css','community.js','domain-boundaries.js','link-scanner.js','link-intelligence.js','fraud-analyzer.js','analysis-worker.js'];
function fixture() {
  const base=mkdtempSync(join(tmpdir(),'la-mobile-')); const source=join(base,'src');
  mkdirSync(source);mkdirSync(join(source,'assets'));
  for(const file of files)writeFileSync(join(source,file),file==='index.html'?'<html><head><link rel="manifest" href="manifest.webmanifest" /></head><body><button id="pwaInstallBtn" hidden>ثبّت التطبيق</button><button id="pwaUpdateBtn" hidden>حدّث التطبيق</button><p id="pwaInstallStatus" role="status">تثبيت</p><script src="pwa.js" defer></script><script src="app.js" defer></script></body></html>':'test');
  writeFileSync(join(source,'assets','icon.txt'),'icon');
  return {base,source,dest:join(base,'out')};
}
test('bundles local assets but removes unsupported browser install and service worker UI',()=>{
  const f=fixture();
  try{
    buildBundle(f.source,f.dest);
    const html=readFileSync(join(f.dest,'index.html'),'utf8');
    assert.doesNotMatch(html,/pwa\.js|pwaInstallBtn|pwaUpdateBtn|rel="manifest"/);
    assert.match(html,/app\.js/);
    assert.ok(existsSync(join(f.dest,'assets','icon.txt')));
    assert.ok(existsSync(join(f.dest,'build-info.json')));
  }finally{rmSync(f.base,{recursive:true,force:true});}
});
test('fails closed if a required source file is missing',()=>{
  const f=fixture();
  try{
    rmSync(join(f.source,'app.js'));
    assert.throws(()=>buildBundle(f.source,f.dest),/Missing required web asset/);
  }finally{rmSync(f.base,{recursive:true,force:true});}
});
test('rejects links to outside files',()=>{
  const f=fixture();
  try{
    rmSync(join(f.source,'assets'),{recursive:true});
    symlinkSync(join(f.base,'outside'),join(f.source,'assets'));
    assert.throws(()=>buildBundle(f.source,f.dest),/Refusing symlink/);
  }finally{rmSync(f.base,{recursive:true,force:true});}
});
