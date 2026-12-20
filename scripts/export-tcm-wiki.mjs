// Optional, private Markdown rendering of the same versioned graph mounted by Pi.
// The running service never executes or re-imports Markdown from this directory.
import { existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { openLibrary } from '../app/eval/acquisition/tcm/library.mjs';
import { digest } from '../app/eval/acquisition/campaign/ledger.mjs';

const file=process.argv[2];
if(!file) throw Error('TCM_LIBRARY_REQUIRED');
const library=openLibrary(resolve(file));
const {wiki}=library;
const base=resolve('.project-inputs','wiki');
mkdirSync(base,{recursive:true,mode:0o700});
const dest=join(base,wiki.stats.version),tmp=mkdtempSync(join(base,'.building-'));
const write=(name,body)=>writeFileSync(join(tmp,name),body+'\n',{mode:0o600,flag:'wx'});
const topicId=t=>'topic-'+digest(t).slice(0,12)+'.md';
const link=t=>'['+t+']('+topicId(t)+')';
const pageLink=page=>'['+page.id+']('+page.id+'.md)';
const literal=s=>s.split('\n').map(l=>'    '+l).join('\n');
try{
  if(existsSync(dest)) throw Error('TCM_WIKI_VERSION_EXISTS');
  const index=['# 本地资料索引','','每个条目保留原始位置与相关页面。原文供查阅，不能视为个人诊疗建议。',''];
  for(const [name,ids] of wiki.topics){
    index.push('- '+link(name)+' · '+ids.length+' 页');
    write(topicId(name),['# '+name,'','[返回索引](index.md)','',...ids.map(id=>{
      const page=wiki.pages.get(id);
      return '- '+pageLink(page)+' · '+page.sources[0].category+' · 第 '+page.sources[0].start+' 行';
    })].join('\n'));
  }
  for(const page of wiki.pages.values()){
    write(page.id+'.md',['# '+page.topics.join(' / '),'',page.topics.map(link).join(' · '),'',
      '## 原文定位','',...page.sources.map(r=>literal(r.path+' · '+r.start+'–'+r.end)),'',
      '## 摘录候选','',page.excerpts.length?literal(page.excerpts.map(e=>e.text).join('\n')):'仅供本地查阅。','',
      '## 原文','',literal(page.body),'','## 相关页面','',page.links.map(id=>pageLink(wiki.pages.get(id))).join(' · '),
      '','[返回索引](index.md)'].join('\n'));
  }
  write('index.md',index.join('\n'));
  write('manifest.json',JSON.stringify({archive:library.summary.archive,...wiki.stats},null,2));
  renameSync(tmp,dest);
  console.log(join(dest,'index.md'));
} finally {
  library.close();
  rmSync(tmp,{force:true,recursive:true});
}
