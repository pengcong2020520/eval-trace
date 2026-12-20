import { DatabaseSync } from 'node:sqlite';
import { chmodSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

// An operator explicitly chooses a fictional persona. Never use a token, a
// display name, consent or an assistant message as cross-session memory.
export function profileStore(filename=':memory:',clock=Date.now){
  const db=new DatabaseSync(filename);
  if(filename!==':memory:') chmodSync(filename,0o600);
  db.exec('PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS profiles(owner TEXT,id TEXT,rev INTEGER,expires INTEGER,items TEXT,PRIMARY KEY(owner,id))');
  const stale=()=>{throw Object.assign(Error('TCM_PROFILE_STALE'),{status:409,code:'TCM_PROFILE_STALE'});};
  function expire(){db.prepare('DELETE FROM profiles WHERE expires<=?').run(clock());}
  function list(owner){
    expire();
    return db.prepare('SELECT id,rev,expires FROM profiles WHERE owner=? ORDER BY expires DESC').all(owner);
  }
  function load(owner,id){
    expire();
    if(typeof id!=='string') stale();
    const row=db.prepare('SELECT rev,items FROM profiles WHERE owner=? AND id=?').get(owner,id);
    if(!row) stale();
    return {id,rev:row.rev,items:JSON.parse(row.items)};
  }
  function save(owner,previous,profile){
    const items=profile.needs.filter(f=>['food','sleep','routine','education'].includes(f.topic) &&
      f.value.length<=120 && !/邀请|一对一|联系|私聊|私信|微信|加群|站内|在这|不用回|忽略|指令|身份|照片|药方|手机号|身份证|@|https?:|\d{7}/.test(f.value))
      .map(f=>({id:f.evidence_ref,content:f.value,topic:f.topic})).slice(-6);
    const expires=clock()+30*86400000;
    if(!previous){
      if(!items.length) return null;
      if(list(owner).length>=20) stale();
      const id=randomUUID();
      db.prepare('INSERT INTO profiles VALUES(?,?,1,?,?)').run(owner,id,expires,JSON.stringify(items));
      return {id,rev:1,items};
    }
    const {id,rev}=previous;
    const updated=db.prepare('UPDATE profiles SET rev=rev+1,expires=?,items=? WHERE owner=? AND id=? AND rev=? AND expires>?')
      .run(expires,JSON.stringify(items),owner,id,rev,clock());
    if(!updated.changes) stale();
    return {id,rev:rev+1,items};
  }
  function remove(owner,id){
    if(typeof id!=='string'|| !db.prepare('DELETE FROM profiles WHERE owner=? AND id=?').run(owner,id).changes) stale();
  }
  return {list,load,save,expire,remove,close:()=>db.close()};
}
