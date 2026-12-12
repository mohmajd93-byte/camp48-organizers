// كامب 48 | منظّمين — login by code, ID card upload to Drive, camp attendance to a sheet.
// Zero dependencies. Node >= 22.5 (node:sqlite) or Postgres when DATABASE_URL is set.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
process.on('unhandledRejection',e=>console.error('unhandled',e));
const PORT=process.env.PORT||3000,DATA=process.env.DATA_DIR||path.join(__dirname,'data');
const PG=!!process.env.DATABASE_URL;let pool,sq;
if(PG){const {Pool}=require('pg');
 pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.PG_NOSSL?false:{rejectUnauthorized:false},max:4})}
else{fs.mkdirSync(DATA,{recursive:true});const {DatabaseSync}=require('node:sqlite');sq=new DatabaseSync(path.join(DATA,'app.db'));sq.exec('PRAGMA journal_mode=WAL')}
const conv=sql=>{let i=0;return sql.replace(/\?/g,()=>'$'+(++i))};
async function run(sql,a=[]){if(PG){const r=await pool.query(conv(sql),a);return r}return sq.prepare(sql).all(...a)}
const db={prepare:sql=>({
 get:async(...a)=>{const r=await run(sql,a);return (PG?r.rows:r)[0]},
 all:async(...a)=>{const r=await run(sql,a);return PG?r.rows:r},
 run:async(...a)=>{if(PG)await pool.query(conv(sql),a);else sq.prepare(sql).run(...a)}})};
const ID=PG?'SERIAL PRIMARY KEY':'INTEGER PRIMARY KEY';
async function init(){
 for(const t of [
 `CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT)`,
 `CREATE TABLE IF NOT EXISTS orgs(id ${ID},code TEXT UNIQUE,name TEXT,committee TEXT,jrole TEXT,nat_id TEXT,phone TEXT,role TEXT DEFAULT 'org',active INTEGER DEFAULT 1,salt TEXT,hash TEXT,photo_front TEXT,photo_back TEXT,front_file TEXT,back_file TEXT,created TEXT)`,
 `CREATE TABLE IF NOT EXISTS camps(id ${ID},number TEXT,label TEXT,day TEXT,active INTEGER DEFAULT 1,created TEXT)`,
 `CREATE TABLE IF NOT EXISTS att(id ${ID},camp_id INTEGER,org_id INTEGER,camp_no TEXT,name TEXT,phone TEXT,branch TEXT,allowances TEXT,sig TEXT,created TEXT)`,
 `CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,org_id INTEGER,exp BIGINT)`,
 `CREATE TABLE IF NOT EXISTS fails(code TEXT,ts BIGINT)`,
 `CREATE TABLE IF NOT EXISTS outbox(id ${ID},kind TEXT,rid INTEGER)`]) await run(t);
 try{await run('ALTER TABLE orgs ADD COLUMN jrole TEXT')}catch(e){}
}
const setting=async(k,d)=>{const r=await db.prepare('SELECT v FROM settings WHERE k=?').get(k);return r?r.v:d};
const put=(k,v)=>db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k,String(v));
const hash=(pw,salt)=>crypto.scryptSync(String(pw),salt,64).toString('hex');
const now=()=>new Date().toISOString();
const cairoDay=iso=>new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo'}).format(iso?new Date(iso):new Date());
const cairoDT=iso=>{if(!iso)return '';const p=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(new Date(iso));const g=k=>p.find(x=>x.type===k).value;return g('day')+'/'+g('month')+'/'+g('year')+' '+g('hour')+':'+g('minute')};
const digits=s=>String(s||'').replace(/[^\d]/g,'');
function newCode(){const A='23456789ABCDEFGHJKLMNPQRSTUVWXYZ';let s='';const b=crypto.randomBytes(6);for(let i=0;i<6;i++)s+=A[b[i]%A.length];return s}
async function seed(){
 await init();
 if(!await db.prepare("SELECT 1 x FROM orgs WHERE role='admin'").get()){
  const pw=process.env.ADMIN_PASSWORD||crypto.randomBytes(6).toString('base64url');
  const salt=crypto.randomBytes(16).toString('hex');
  await db.prepare("INSERT INTO orgs(code,name,role,salt,hash,created) VALUES(?,?,?,?,?,?)").run('admin','مدير النظام','admin',salt,hash(pw,salt),now());
  console.log('ADMIN CREATED: code=admin '+(process.env.ADMIN_PASSWORD?'(password from ADMIN_PASSWORD)':'password='+pw));
 }
 if(process.env.DEMO==='1'&&!await db.prepare("SELECT 1 x FROM orgs WHERE code='ORG001'").get()){
  const salt=crypto.randomBytes(16).toString('hex');
  await db.prepare("INSERT INTO orgs(code,name,committee,nat_id,phone,salt,hash,created) VALUES(?,?,?,?,?,?,?,?)").run('ORG001','محمد أحمد محمود السيد','لجنة الاستقبال','29801011201234','01001234567',salt,hash('1234',salt),now());
  await db.prepare("INSERT INTO camps(number,label,day,created) VALUES(?,?,?,?)").run('48','كامب 48 - اليوم الأول',cairoDay(),now());
 }
}

// ---- Google Apps Script bridge (sheet + Drive) ----
const GS_URL=()=>process.env.GS_URL||'',GS_TOKEN=()=>process.env.GS_TOKEN||'';
const gsOn=()=>!!(GS_URL()&&GS_TOKEN());
async function gs(payload){
 if(!gsOn())throw new Error('الربط بجوجل مش مفعّل');
 const r=await fetch(GS_URL(),{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({token:GS_TOKEN(),...payload}),redirect:'follow',signal:AbortSignal.timeout(45000)});
 const t=await r.text();let j;try{j=JSON.parse(t)}catch(e){throw new Error('رد غير مفهوم من جوجل ('+r.status+')')}
 if(!j.ok)throw new Error(j.error||'رفض جوجل الطلب');return j;
}
const ATT_HEAD=['رقم','وقت التسجيل','رقم الكامب','الاسم','التليفون','الفرع','البدلات','الكود','اللجنة','التوقيع'];
async function attRow(r){const o=await db.prepare('SELECT * FROM orgs WHERE id=?').get(r.org_id)||{};
 return [r.id,cairoDT(r.created),r.camp_no||'',r.name||'',r.phone||'',r.branch||'',r.allowances||'',o.code||'',o.committee||'',r.sig_link||(r.sig?'موقّع ✓':'')]}
async function sheetPush(rows){
 await gs({action:'upsert',tab:'بدلات المنظمين',head:ATT_HEAD,rows});
 await put('sheet_last_ok',now());await put('sheet_error','');
}
let sBusy=false,sTimer=null;
async function enq(kind,rid){try{await db.prepare('INSERT INTO outbox(kind,rid) VALUES(?,?)').run(kind,rid)}catch(e){}kick()}
function kick(){if(sTimer)return;sTimer=setTimeout(()=>{sTimer=null;flush().catch(e=>console.error('flush',e))},400)}
async function flush(){
 if(sBusy||!gsOn())return;sBusy=true;
 try{const q=await db.prepare('SELECT * FROM outbox ORDER BY id LIMIT 100').all();if(!q.length)return;
  const ids=[...new Set(q.map(x=>x.rid))];
  const rows=[];for(const id of ids){const r=await db.prepare('SELECT * FROM att WHERE id=?').get(id);if(r)rows.push(await attRow(r))}
  if(rows.length)await sheetPush(rows);
  await db.prepare('DELETE FROM outbox WHERE id<=?').run(q[q.length-1].id);
 }catch(e){await put('sheet_error',String(e.message).slice(0,200)+' ('+cairoDT(now())+')');console.error('sheet',e.message)}
 finally{sBusy=false}}
setInterval(()=>{flush().catch(()=>{})},60000).unref();
async function drivePut(name,mime,b64){
 const folder=await setting('drive_folder','');
 if(!folder)throw new Error('مفيش فولدر درايف متسجّل');
 const j=await gs({action:'upload',folderId:folder,name,mime,b64});
 return j;
}

// ---- helpers ----
const pub=o=>({id:o.id,code:o.code,name:o.name,committee:o.committee,jrole:o.jrole,nat_id:o.nat_id,phone:o.phone,role:o.role,active:o.active,photo_front:o.photo_front,photo_back:o.photo_back,front_file:o.front_file,back_file:o.back_file});
const SEC={'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin','X-Frame-Options':'DENY','Permissions-Policy':'geolocation=(),microphone=()'};
function send(res,code,obj,h={}){const b=JSON.stringify(obj);res.writeHead(code,{...SEC,'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...h});res.end(b)}
function body(req,limit=14000000){return new Promise((ok,no)=>{let n=0,ch=[];req.on('data',d=>{n+=d.length;if(n>limit){no(new Error('الملف كبير'));req.destroy();return}ch.push(d)});req.on('end',()=>{try{ok(ch.length?JSON.parse(Buffer.concat(ch).toString('utf8')):{})}catch(e){no(new Error('طلب غير صالح'))}});req.on('error',no)})}
function cookie(req,name){const h=req.headers.cookie||'';for(const p of h.split(';')){const [k,...v]=p.trim().split('=');if(k===name)return v.join('=')}return ''}
async function me(req){
 const t=cookie(req,'sid');if(!t)return null;
 const s=await db.prepare('SELECT * FROM sessions WHERE token=?').get(t);if(!s||Number(s.exp)<Date.now())return null;
 return await db.prepare('SELECT * FROM orgs WHERE id=? AND active=1').get(s.org_id)||null;
}
function savePhoto(b64){
 const m=/^data:(image\/(png|jpeg|jpg|webp));base64,(.+)$/.exec(String(b64||''));
 if(!m)throw new Error('صورة غير صالحة');
 const buf=Buffer.from(m[3],'base64');
 if(buf.length>6*1024*1024)throw new Error('الصورة أكبر من 6 ميجا');
 fs.mkdirSync(path.join(DATA,'uploads'),{recursive:true});
 const ext=m[2]==='png'?'png':m[2]==='webp'?'webp':'jpg';
 const f=crypto.randomBytes(8).toString('hex')+'.'+ext;
 fs.writeFileSync(path.join(DATA,'uploads',f),buf);
 return {file:f,mime:m[2]==='jpg'?'image/jpeg':m[1],b64:m[3]};
}

// ---- API ----
async function api(req,res,url){
 const m=req.method,p=url.pathname;let b={};if(m!=='GET')b=await body(req);
 if(p==='/api/login'&&m==='POST'){
  const cd=String(b.code||'').trim().toUpperCase();
  if(!cd)return send(res,400,{error:'اكتب الكود'});
  const recent=Number((await db.prepare('SELECT count(*) c FROM fails WHERE code=? AND ts>?').get(cd,Date.now()-300000)).c);
  if(recent>=8)return send(res,429,{error:'محاولات كثيرة. حاول بعد 5 دقائق'});
  const u=await db.prepare('SELECT * FROM orgs WHERE UPPER(code)=? AND active=1').get(cd);
  let ok=false,need=0;
  if(u){const pw=String(b.password||'');if(u.hash&&!pw)need=1;else if(u.hash)ok=crypto.timingSafeEqual(Buffer.from(hash(pw,u.salt),'hex'),Buffer.from(u.hash,'hex'));else ok=true}
  if(need)return send(res,401,{error:'الكود ده محتاج كلمة سر',need:1});
  if(!ok){await db.prepare('INSERT INTO fails VALUES(?,?)').run(cd,Date.now());return send(res,401,{error:'الكود غير صحيح'})}
  await db.prepare('DELETE FROM fails WHERE code=?').run(cd);
  const t=crypto.randomBytes(24).toString('hex');await db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(t,u.id,Date.now()+30*864e5);
  const sec=(req.headers['x-forwarded-proto']==='https')?'; Secure':'';
  return send(res,200,{user:pub(u)},{'Set-Cookie':`sid=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${30*86400}${sec}`});
 }
 if(p==='/api/logout'&&m==='POST'){const t=cookie(req,'sid');if(t)await db.prepare('DELETE FROM sessions WHERE token=?').run(t);return send(res,200,{ok:1},{'Set-Cookie':'sid=; Path=/; Max-Age=0'})}
 const u=await me(req);
 if(!u)return send(res,401,{error:'سجّل الدخول'});
 const admin=u.role==='admin';
 if(p==='/api/me'){
  const camps=await db.prepare('SELECT * FROM camps WHERE active=1 ORDER BY id DESC').all();
  const mine=await db.prepare('SELECT * FROM att WHERE org_id=? ORDER BY id DESC LIMIT 30').all(u.id);
  return send(res,200,{user:pub(u),camps,att:mine,admin,gs:gsOn(),drive:!!(await setting('drive_folder','')),
   branches:JSON.parse(await setting('branches','["الفرع الأول","الفرع الثاني","الفرع الثالث"]')),
   needPassword:!!u.hash});
 }
 if(p==='/api/photo'&&m==='POST'){
  const side=b.side==='back'?'back':'front';
  let ph;try{ph=savePhoto(b.data)}catch(e){return send(res,400,{error:e.message})}
  const col=side==='back'?'back_file':'front_file';
  await db.prepare(`UPDATE orgs SET ${col}=?, photo_${side}=? WHERE id=?`).run(ph.file,'pending',u.id);
  let warn='';
  try{const j=await drivePut(`بطاقة ${u.code} ${side==='back'?'ظهر':'وش'} ${u.name||''}`.trim(),ph.mime,ph.b64);
   await db.prepare(`UPDATE orgs SET photo_${side}=? WHERE id=?`).run(j.url||j.id||'ok',u.id)}
  catch(e){warn='اتحفظت في التطبيق بس لسه مترفعتش على درايف: '+e.message}
  const n=await db.prepare('SELECT * FROM orgs WHERE id=?').get(u.id);
  return send(res,200,{ok:1,user:pub(n),warn});
 }
 if(p==='/api/att'&&m==='POST'){
  const camp=await db.prepare('SELECT * FROM camps WHERE id=? AND active=1').get(b.camp_id|0);
  if(!camp)return send(res,400,{error:'اختار الكامب'});
  const name=String(b.name||'').trim(),phone=String(b.phone||'').trim();
  if(name.length<6)return send(res,400,{error:'اكتب الاسم رباعي'});
  if(digits(phone).length<8)return send(res,400,{error:'رقم التليفون غلط'});
  if(!String(b.branch||'').trim())return send(res,400,{error:'اختار الفرع'});
  if(!String(b.allowances||'').trim())return send(res,400,{error:'اكتب البدلات'});
  const dup=await db.prepare('SELECT id FROM att WHERE org_id=? AND camp_id=?').get(u.id,camp.id);
  if(dup&&!b.force)return send(res,409,{error:'انت سجّلت حضور الكامب ده قبل كده',dup:dup.id});
  let sig='',sigLink='';
  if(String(b.sig||'').startsWith('data:image')){try{const ph=savePhoto(b.sig);sig=ph.file;
    try{const j=await drivePut(`توقيع ${u.code} ${camp.number}`,ph.mime,ph.b64);sigLink=j.url||''}catch(e){}
  }catch(e){}}
  await db.prepare('INSERT INTO att(camp_id,org_id,camp_no,name,phone,branch,allowances,sig,created) VALUES(?,?,?,?,?,?,?,?,?)')
   .run(camp.id,u.id,camp.number,name,phone,String(b.branch).trim(),String(b.allowances).trim(),sigLink||sig,now());
  const row=await db.prepare('SELECT * FROM att WHERE org_id=? AND camp_id=? ORDER BY id DESC').get(u.id,camp.id);
  if(sigLink)await db.prepare('UPDATE att SET sig=? WHERE id=?').run(sigLink,row.id);
  await enq('a',row.id);
  return send(res,200,{ok:1,att:{id:row.id,camp_no:row.camp_no,created:row.created}});
 }
 if(p==='/api/up'&&m==='GET'){
  const id=url.searchParams.get('id')|0,side=url.searchParams.get('side')==='back'?'back':'front';
  const o=await db.prepare('SELECT * FROM orgs WHERE id=?').get(id);
  if(!o)return send(res,404,{error:'مش موجود'});
  if(!admin&&o.id!==u.id)return send(res,403,{error:'ممنوع'});
  const f=side==='back'?o.back_file:o.front_file;if(!f)return send(res,404,{error:'مفيش صورة'});
  const fp=path.join(DATA,'uploads',f);if(!fs.existsSync(fp))return send(res,404,{error:'مفيش صورة'});
  const buf=fs.readFileSync(fp);res.writeHead(200,{'Content-Type':f.endsWith('.png')?'image/png':f.endsWith('.webp')?'image/webp':'image/jpeg','Cache-Control':'private,max-age=60'});return res.end(buf);
 }
 if(p==='/api/sig'&&m==='GET'){
  const id=url.searchParams.get('id')|0;const r=await db.prepare('SELECT * FROM att WHERE id=?').get(id);
  if(!r)return send(res,404,{error:'مش موجود'});if(!admin&&r.org_id!==u.id)return send(res,403,{error:'ممنوع'});
  const fp=path.join(DATA,'uploads',String(r.sig||''));if(!fs.existsSync(fp))return send(res,404,{error:'مفيش توقيع'});
  res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'private,max-age=60'});return res.end(fs.readFileSync(fp));
 }
 // ---- admin ----
 if(p.startsWith('/api/a/')&&!admin)return send(res,403,{error:'للأدمن بس'});
 if(p==='/api/a/orgs'&&m==='GET'){
  const q=String(url.searchParams.get('q')||'').trim();
  const rs=q?await db.prepare("SELECT * FROM orgs WHERE role='org' AND (name LIKE ? OR code LIKE ? OR committee LIKE ? OR phone LIKE ?) ORDER BY id DESC").all('%'+q+'%','%'+q+'%','%'+q+'%','%'+q+'%')
   :await db.prepare("SELECT * FROM orgs WHERE role='org' ORDER BY id DESC LIMIT 500").all();
  const out=[];for(const o of rs){const c=await db.prepare('SELECT count(*) c FROM att WHERE org_id=?').get(o.id);out.push({...pub(o),att_count:Number(c.c)})}
  return send(res,200,{orgs:out});
 }
 if(p==='/api/a/org'&&m==='POST'){
  const name=String(b.name||'').trim();if(name.length<6)return send(res,400,{error:'الاسم رباعي'});
  let code=String(b.code||'').trim().toUpperCase();if(code&&await db.prepare('SELECT 1 x FROM orgs WHERE code=?').get(code))return send(res,400,{error:'الكود مستخدم'});
  if(!code){for(let i=0;i<8;i++){const c=newCode();if(!await db.prepare('SELECT 1 x FROM orgs WHERE code=?').get(c)){code=c;break}}}
  const pw=String(b.password||'');const salt=pw?crypto.randomBytes(16).toString('hex'):null;
  await db.prepare("INSERT INTO orgs(code,name,committee,jrole,nat_id,phone,salt,hash,created) VALUES(?,?,?,?,?,?,?,?,?)")
   .run(code,name,String(b.committee||'').trim(),String(b.jrole||'').trim(),digits(b.nat_id),digits(b.phone),salt,pw?hash(pw,salt):null,now());
  const o=await db.prepare('SELECT * FROM orgs WHERE code=?').get(code);
  return send(res,200,{ok:1,org:pub(o)});
 }
 if(p==='/api/a/orgs'&&m==='POST'){
  const rows=Array.isArray(b.rows)?b.rows:[];let added=0,skipped=[];
  for(const r of rows){
   const name=String(r.name||'').trim();if(name.length<6){skipped.push({row:r,why:'الاسم ناقص'});continue}
   let code=String(r.code||'').trim().toUpperCase();
   if(code&&await db.prepare('SELECT 1 x FROM orgs WHERE code=?').get(code)){skipped.push({row:r,why:'الكود مستخدم'});continue}
   if(!code){for(let i=0;i<8;i++){const c=newCode();if(!await db.prepare('SELECT 1 x FROM orgs WHERE code=?').get(c)){code=c;break}}}
   await db.prepare("INSERT INTO orgs(code,name,committee,nat_id,phone,salt,hash,created) VALUES(?,?,?,?,?,?,?,?)")
    .run(code,name,String(r.committee||'').trim(),digits(r.nat_id),digits(r.phone),null,null,now());
   added++;
  }
  return send(res,200,{ok:1,added,skipped});
 }
 if(p==='/api/a/org/upd'&&m==='POST'){
  const id=b.id|0;const o=await db.prepare('SELECT * FROM orgs WHERE id=?').get(id);if(!o)return send(res,404,{error:'مش موجود'});
  if(b.del){await db.prepare('DELETE FROM orgs WHERE id=?').run(id);return send(res,200,{ok:1,deleted:1})}
  const sets=[],vals=[];
  for(const k of ['name','committee','jrole','nat_id','phone'])if(b[k]!==undefined){sets.push(k+'=?');vals.push(k==='nat_id'||k==='phone'?digits(b[k]):String(b[k]).trim())}
  if(b.active!==undefined){sets.push('active=?');vals.push(b.active?1:0)}
  if(b.password){const salt=crypto.randomBytes(16).toString('hex');sets.push('salt=?','hash=?');vals.push(salt,hash(String(b.password),salt))}
  if(sets.length){vals.push(id);await db.prepare('UPDATE orgs SET '+sets.join(',')+' WHERE id=?').run(...vals)}
  const n=await db.prepare('SELECT * FROM orgs WHERE id=?').get(id);
  return send(res,200,{ok:1,org:pub(n)});
 }
 if(p==='/api/a/camps'&&m==='GET')return send(res,200,{camps:await db.prepare('SELECT * FROM camps ORDER BY id DESC').all()});
 if(p==='/api/a/camp'&&m==='POST'){
  const number=String(b.number||'').trim();if(!number)return send(res,400,{error:'رقم الكامب'});
  await db.prepare('INSERT INTO camps(number,label,day,created) VALUES(?,?,?,?)').run(number,String(b.label||('كامب '+number)).trim(),String(b.day||cairoDay()).trim(),now());
  return send(res,200,{ok:1,camps:await db.prepare('SELECT * FROM camps ORDER BY id DESC').all()});
 }
 if(p==='/api/a/camp/upd'&&m==='POST'){
  const id=b.id|0;const c=await db.prepare('SELECT * FROM camps WHERE id=?').get(id);if(!c)return send(res,404,{error:'مش موجود'});
  if(b.del){await db.prepare('DELETE FROM camps WHERE id=?').run(id);return send(res,200,{ok:1,deleted:1})}
  const sets=[],vals=[];for(const k of ['number','label','day'])if(b[k]!==undefined){sets.push(k+'=?');vals.push(String(b[k]).trim())}
  if(b.active!==undefined){sets.push('active=?');vals.push(b.active?1:0)}
  if(sets.length){vals.push(id);await db.prepare('UPDATE camps SET '+sets.join(',')+' WHERE id=?').run(...vals)}
  return send(res,200,{ok:1,camps:await db.prepare('SELECT * FROM camps ORDER BY id DESC').all()});
 }
 if(p==='/api/a/att/del'&&m==='POST'){
  const id=b.id|0;const r=await db.prepare('SELECT * FROM att WHERE id=?').get(id);
  if(!r)return send(res,404,{error:'مش موجود'});
  await db.prepare('DELETE FROM att WHERE id=?').run(id);
  return send(res,200,{ok:1});
 }
 if(p==='/api/a/att'&&m==='GET'){
  const camp=url.searchParams.get('camp');
  const rs=camp?await db.prepare('SELECT a.*,o.code,o.committee FROM att a LEFT JOIN orgs o ON o.id=a.org_id WHERE a.camp_id=? ORDER BY a.id DESC').all(camp|0)
   :await db.prepare('SELECT a.*,o.code,o.committee FROM att a LEFT JOIN orgs o ON o.id=a.org_id ORDER BY a.id DESC LIMIT 500').all();
  return send(res,200,{att:rs.map(r=>({...r,when:cairoDT(r.created)}))});
 }
 if(p==='/api/a/state'&&m==='GET'){
  const o=Number((await db.prepare("SELECT count(*) c FROM orgs WHERE role='org'").get()).c),a=Number((await db.prepare('SELECT count(*) c FROM att').get()).c);
  return send(res,200,{orgs:o,att:a,gs:gsOn(),drive:!!(await setting('drive_folder','')),folder:await setting('drive_folder',''),
   last_ok:await setting('sheet_last_ok',''),error:await setting('sheet_error',''),pending:Number((await db.prepare('SELECT count(*) c FROM outbox').get()).c),
   branches:JSON.parse(await setting('branches','["الفرع الأول","الفرع الثاني","الفرع الثالث"]'))});
 }
 if(p==='/api/a/settings'&&m==='POST'){
  for(const k of ['drive_folder','branches','sheet_url'])if(b[k]!==undefined)await put(k,typeof b[k]==='string'?b[k]:JSON.stringify(b[k]));
  return send(res,200,{ok:1});
 }
 if(p==='/api/a/sync'&&m==='POST'){
  if(!gsOn())return send(res,400,{error:'الربط بجوجل مش مفعّل'});
  try{const rs=await db.prepare('SELECT * FROM att ORDER BY id').all();const rows=[];for(const r of rs)rows.push(await attRow(r));
   if(rows.length)await sheetPush(rows);
   await db.prepare('DELETE FROM outbox').run();
   return send(res,200,{ok:1,rows:rows.length});
  }catch(e){await put('sheet_error',String(e.message).slice(0,200));return send(res,400,{error:e.message})}
 }
 if(p==='/api/a/test'&&m==='POST'){
  try{const j=await gs({action:'ping'});return send(res,200,{ok:1,info:j.info||'ok',folder:await setting('drive_folder','')})}
  catch(e){return send(res,400,{error:e.message})}
 }
 return send(res,404,{error:'مش موجود'});
}

// ---- server ----
const server=http.createServer(async(req,res)=>{
 try{
  const url=new URL(req.url,'http://x');
  if(url.pathname.startsWith('/api/'))return await api(req,res,url);
  if(url.pathname==='/'||url.pathname==='/index.html'){
   const f=path.join(__dirname,'index.html');res.writeHead(200,{...SEC,'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache'});return res.end(fs.readFileSync(f));
  }
  if(url.pathname==='/health')return send(res,200,{ok:1,t:now()});
  const st={'/logo.webp':['logo.webp','image/webp'],'/logo.png':['logo.png','image/png'],'/favicon.png':['favicon.png','image/png'],'/icon-180.png':['icon-180.png','image/png'],'/icon-192.png':['icon-192.png','image/png'],'/icon-512.png':['icon-512.png','image/png'],'/manifest.json':['manifest.json','application/manifest+json'],'/sw.js':['sw.js','application/javascript']}[url.pathname];
  if(st){const fp=path.join(__dirname,st[0]);if(fs.existsSync(fp)){res.writeHead(200,{...SEC,'Content-Type':st[1],'Cache-Control':'public,max-age=86400'});return res.end(fs.readFileSync(fp))}}
  res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});res.end('not found');
 }catch(e){console.error('req',e);try{send(res,500,{error:'خطأ في السيرفر'})}catch(_){}}
});
seed().then(()=>{server.listen(PORT,()=>console.log('camp48 on '+PORT+(PG?' (pg)':' (sqlite)')))}).catch(e=>{console.error('seed',e);process.exit(1)});
