'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {once} = require('node:events');
const {randomUUID} = require('node:crypto');
const {Client,Pool} = require('pg');
const sharp = require('sharp');
const root = path.resolve(process.argv[2]);
// The runner creates a separate SCRAM cluster and a random hex-only credential for each suite.
const clusterPassword=process.env.PGPASSWORD;
if (!/^[0-9a-f]{48}$/.test(clusterPassword || '')) throw Error('Use node assessment/run.cjs for an isolated cluster.');
if (!process.env.QA_TMP || !fs.existsSync(path.join(process.env.QA_TMP,'db','PG_VERSION'))) throw Error('Start this check with the isolated assessment runner.');
const appFile = name=>path.join(root,'backend',name);
const load = name=>require(appFile(name));
const service = load('config/mailTransport');
const mailbox = new Map();
service.createMailTransport = () => ({async sendMail({to,text}){
  const code = text.split('\n').find(line=>/^[A-F0-9]{4}( [A-F0-9]{4}){3}$/.test(line));
  assert.ok(code); mailbox.set(to.address, code); return {accepted:[to.address]};
},close(){}});
const {createApp}=load('server');
const {createLoginService}=load('services/loginService');
const {createPostgresSessionRepository}=load('repositories/postgresSessionRepository');
const {createPostgresUserRepository}=load('repositories/postgresUserRepository');
const {createPostgresReportRepository}=load('repositories/postgresReportRepository');
const {changeAdministrator}=load('scripts/manageAdministrator');
const {hashPassword}=load('services/passwordService');
const entryUser='Campus QA member only';
const special='Campus QA admin only';
const mail=['member-a@student.ysu.edu','member-b@student.ysu.edu','member-c@student.ysu.edu'];
const logs=[];
let server, pool, adminDb, endpoint, n=0;
async function api(method,url,expected,token,body){
 const headers={}; if(token)headers.Authorization='Bearer '+token;
 if(body!==undefined)headers['Content-Type']='application/json';
 const response=await fetch(endpoint+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const type=response.headers.get('Content-Type')||''; const value=type.includes('json')? await response.json():type.startsWith('image/')?Buffer.from(await response.arrayBuffer()):await response.text();
 ++n; if(response.status!==expected)throw Error(method+' '+url+' expected '+expected+' got '+response.status+' '+String(JSON.stringify(value)).slice(0,260));
 return value;
}
const get=(url,code,token)=>api('GET',url,code,token);
const post=(url,code,token,data)=>api('POST',url,code,token,data);
const put=(url,code,token,data)=>api('PUT',url,code,token,data);
async function note(id,component,kind,steps,expected,run) {
 const start=n;
 try{
  const actual=await run();
  logs.push({id,component,kind,steps,expected,actual,status:'PASS',requests:n-start});
  console.log('PASS '+id+' | '+actual+'.');
 }catch(e){
  logs.push({id,component,kind,steps,expected,actual:e.message,status:'FAIL',requests:n-start});
  console.error('FAIL '+id+' | '+e.message);throw e;
 }finally{fs.writeFileSync(path.join(process.env.QA_RESULT_DIR || __dirname,'components.json'),JSON.stringify(logs,null,2));}
}
const eq=assert.equal, listHas=(rows,id)=>rows.some(r=>r.id===id);
async function main(){
 const system=new Client({user:'postgres',database:'postgres'});await system.connect();
 try{await system.query('CREATE DATABASE penguin_search_setup_check');await system.query(`CREATE ROLE penguin_app LOGIN PASSWORD '${clusterPassword}'; CREATE ROLE penguin_claim_reviewer NOLOGIN; CREATE ROLE penguin_return_confirmer NOLOGIN;`);}finally{await system.end();}
 adminDb=new Pool({user:'postgres'}); pool=new Pool({user:'penguin_app'});
 const migrations=path.join(root,'database/migrations');
 const files=fs.readdirSync(migrations).filter(x=>/^\d{3}.*\.sql$/.test(x)).sort();assert.equal(files.length,15);
 for(const file of files)await adminDb.query(fs.readFileSync(path.join(migrations,file),'utf8'));
 console.log('Environment: '+(await adminDb.query('SHOW server_version')).rows[0].server_version+' PostgreSQL; '+process.version+' Node; migrations '+files[0].slice(0,3)+'-'+files.at(-1).slice(0,3)+'. Runtime role penguin_app. Generated test images and local capture mailbox.');
 const users=createPostgresUserRepository(pool);
 const app=createApp(createPostgresReportRepository(pool),createLoginService(users,createPostgresSessionRepository(pool)),pool,path.join(process.env.QA_TMP,'photos'));
 server=app.listen(0,'127.0.0.1');await once(server,'listening');endpoint='http://127.0.0.1:'+server.address().port+'/api';
 const credentials=(i)=>({email:mail[i],displayName:'Member '+String.fromCharCode(65+i),password:entryUser});
 const login=(i,p=entryUser,code=200)=>post('/auth/login',code,null,{email:mail[i],password:p});
 let ta,tb,tc,adm,found,lost,claim,version,mid,flagKey;
 const createRegistration=i=>post('/auth/register',202,null,{email:mail[i]});
 const complete=i=>post('/auth/verify-email',200,null,{...credentials(i),token:mailbox.get(mail[i])});
 await note('A1','Signup and sessions','Normal','Request a code for member A. Read it from the local capture mailbox, verify it and sign in.','Registration is accepted, verification succeeds and the member session opens.',async()=>{
  await createRegistration(0);assert.ok(mailbox.has(mail[0]));await complete(0);const s=await login(0);ta=s.accessToken;eq(s.user.appRole,'member');return '202 register, 200 verify, 200 sign-in; session role member';
 });
 await note('A2','Signup and sessions','Edge','Use A’s successfully redeemed code a second time.','The one-time code is rejected.',async()=>{
  const err=await post('/auth/verify-email',400,null,{...credentials(0),token:mailbox.get(mail[0])});eq(err.error.code,'INVALID_VERIFICATION');return '400 INVALID_VERIFICATION on the second redemption';
 });
 await note('A3','Signup and sessions','Error','Submit an email ending in @example.org. Check the capture mailbox.','Registration fails and no code is delivered.',async()=>{
  const err=await post('/auth/register',400,null,{email:'person@example.org'});eq(err.error.code,'INVALID_REGISTRATION');eq(mailbox.has('person@example.org'),false);return '400 INVALID_REGISTRATION; zero messages for the external address';
 });
 for(const i of [1,2]){await createRegistration(i);await complete(i);}
 tb=(await login(1)).accessToken;tc=(await login(2)).accessToken;
 const ac=await adminDb.connect();try{await changeAdministrator(ac,'grant',mail[0],special);}finally{ac.release();}
 adm=(await login(0,special)).accessToken;ta=(await login(0)).accessToken;
 const png=await sharp({create:{width:8,height:7,channels:3,background:'navy'}}).png().toBuffer();
 const fields={title:'Blue notebook',description:'Lined campus notebook',location:'Maag Library',category:'Books',occurredAt:'2026-11-30'};
 const putReport=(kind,token,f=fields)=>post('/reports',201,token,{...f,kind,photoBase64:png.toString('base64')});
 await note('B1','Report creation and search','Normal','Create a found Blue notebook with a PNG. Search its title, kind, location, category and date from B; open its photo.','The new report matches all filters and the stored photo opens.',async()=>{
  found=(await putReport('found',ta)).reportId;
  const q=await get('/reports?q=notebook&kind=found&location=Maag&category=Books&date=2026-11-30',200,tb);eq(q.count,1);eq(q.reports[0].id,found);
  const img=await get('/reports/'+found+'/photo',200,tb);eq(img[0],255);eq(img[1],216);return '201 created; one matching notebook; photo returned 200 with JPEG signature';
 });
 await note('B2','Report creation and search','Edge','Search for NO-SUCH-ITEM in the same populated feed.','No matches returns a successful, empty list.',async()=>{
  const q=await get('/reports?q=NO-SUCH-ITEM',200,tb);eq(q.count,0);eq(q.reports.length,0);return '200 with count 0 and an empty reports array';
 });
 await note('B3','Report creation and search','Error','Search for the impossible date February 30, 2026.','The API returns a date validation error.',async()=>{
  const err=await get('/reports?date=2026-02-30',400,tb);eq(err.error.code,'INVALID_DATE');return '400 INVALID_DATE';
 });
 const evidence='Initials beneath the cover.';
 await note('C1','Claims and review','Normal','B submits an identifying detail for A’s found notebook. A opens Received claims.','One pending claim appears for the report creator.',async()=>{
  const saved=(await post('/claims',201,tb,{reportId:found,evidence})).claim;claim=saved.id;eq(saved.status,'pending');const inbox=await get('/claims/received',200,ta);eq(inbox.count,1);eq(inbox.claims[0].id,claim);return '201 pending; A’s received-claims count was 1 with the same claim ID';
 });
 await note('C2','Claims and review','Edge','B resubmits a claim for the same notebook before a decision.','The database and API allow only one claim from B on this listing.',async()=>{
  const err=await post('/claims',409,tb,{reportId:found,evidence});eq(err.error.code,'ALREADY_CLAIMED');eq((await get('/claims/received',200,ta)).count,1);return '409 ALREADY_CLAIMED; received-claims count stayed 1';
 });
 await note('C3','Claims and review','Error','Before approval, B requests the private conversation.','No chat can be opened for a pending claim.',async()=>{
  await get('/claims/'+claim+'/messages',404,tb);return '404 for the pending claim’s messages';
 });
 eq((await post('/claims/'+claim+'/review',200,ta,{decision:'approved'})).claim.status,'approved');
 const txt='Meet at the student center.';const key='12'.repeat(16);
 await note('D1','Conversation and unread badges','Normal','A sends “Meet at the student center.” B checks unread count, opens chat and acknowledges that message.','B receives the text and the badge clears when the message is read.',async()=>{
  await post('/claims/'+claim+'/messages',201,ta,{body:txt,key});eq((await get('/me/attention',200,tb)).unreadMessages,1);
  const r=await get('/claims/'+claim+'/messages',200,tb);eq(r.messages[0].body,txt);mid=r.messages[0].id;
  await post('/claims/'+claim+'/messages/read',204,tb,{ids:[mid]});eq((await get('/me/attention',200,tb)).unreadMessages,0);return '201 sent; B read the exact text; unread count changed from 1 to 0';
 });
 await note('D2','Conversation and unread badges','Edge','Retry A’s message using the same send key and identical text.','The retry succeeds once without duplicating the conversation entry.',async()=>{
  await post('/claims/'+claim+'/messages',200,ta,{body:txt,key});eq((await get('/claims/'+claim+'/messages',200,tb)).messages.length,1);return '200 on retry; conversation still contained 1 message';
 });
 await note('D3','Conversation and unread badges','Error','C opens the approved A–B chat using the same claim ID.','A third member cannot read it.',async()=>{
  await get('/claims/'+claim+'/messages',404,tc);return '404; no message text returned to C';
 });
 const lostFields={...fields,title:'Lost notebook',location:'Kilcawley Center'};
 lost=(await putReport('lost',tb,lostFields)).reportId;
 const lostpath='/reports/'+lost;
 const flag=(tk,key)=>post(lostpath+'/flags',201,tk,{reason:'privacy',requestId:key});
 const inspect=async()=>(await get('/admin/reports/'+lost,200,adm)).report;
 const decide=(action,v,reason,code=200)=>post('/admin/reports/'+lost+'/decisions',code,adm,{action,version:v,reason});
 await note('E1','Administrator review','Normal','A and C each flag B’s lost report. Open the administrator queue.','One report is queued with two flags.',async()=>{
  flagKey=randomUUID();await flag(ta,flagKey);await flag(tc,randomUUID());const rows=await get('/admin/review-queue',200,adm);
  eq(rows.total,1);eq(rows.reports[0].id,lost);eq(rows.reports[0].flagCount,2);return 'Two 201 flags; distinct queue count 1; report’s flag count 2';
 });
 await note('E2','Administrator review','Edge','Hide the report with a correction note. Repeat the identical decision and check the audit log.','The retry succeeds, records one decision, and the owner can read the note.',async()=>{
  version=(await inspect()).version;const reason='Cover the identifying detail.';
  await decide('hide',version,reason);await decide('hide',version,reason);const log=await get('/admin/activity',200,adm);
  eq(log.activity.filter(a=>a.reportId===lost&&a.action==='hide').length,1);eq((await get(lostpath,200,tb)).report.moderation.reason,reason);return 'Both decisions returned 200; one hide entry; owner saw “Cover the identifying detail.”';
 });
 await note('E3','Administrator review','Error','B edits the hidden title. Try restoring with the administrator’s earlier version, then refresh and restore.','The stale decision fails. A current decision restores the edited report.',async()=>{
  const v=(await inspect()).version;const details={...lostFields,title:'Corrected notebook'};
  await put(lostpath+'/details',204,tb,{original:lostFields,details});const err=await decide('restore',v,'Corrected.',409);eq(err.error.code,'REVIEW_CHANGED');
  await get(lostpath,404,tc);await decide('restore',(await inspect()).version,'Corrected.');
  const result=(await get(lostpath,200,tc)).report;eq(result.title,details.title);return '409 REVIEW_CHANGED; hidden detail 404; fresh restore 200 and C saw “Corrected notebook”';
 });
 await note('F1','Return and history','Error','C tries to confirm the handoff belonging to A and B.','The endpoint rejects the request without recording a return.',async()=>{
  const err=await post('/claims/'+claim+'/confirm-return',404,tc,{});eq(err.error.code,'CLAIM_NOT_FOUND');eq((await get('/claims/history',200,tc)).returns.length,0);return '404 CLAIM_NOT_FOUND; C’s return history was empty';
 });
 await note('F2','Return and history','Edge','Only A confirms the return; A retries the same confirmation.','A’s timestamp is retained and the report stays active until B confirms.',async()=>{
  const confirm=()=>post('/claims/'+claim+'/confirm-return',200,ta,{});
  const a=(await confirm()).handoff;const b=(await confirm()).handoff;eq(a.finderConfirmedAt,b.finderConfirmedAt);assert.ok(a.finderConfirmedAt);eq(b.claimantConfirmedAt,null);eq(b.listingStatus,'active');eq((await get('/claims/history',200,ta)).returns.length,0);return 'Two 200 confirmations with one finder timestamp; active report; history count 0';
 });
 await note('F3','Return and history','Normal','B supplies the second confirmation. Check active search and both participants’ histories.','Both confirmations archive the report and each participant can find it in history.',async()=>{
  const h=(await post('/claims/'+claim+'/confirm-return',200,tb,{})).handoff;eq(h.listingStatus,'resolved');eq(listHas((await get('/reports?q=Blue',200,tc)).reports,found),false);
  for(const tk of [ta,tb])assert.ok((await get('/claims/history',200,tk)).returns.some(r=>r.title===fields.title));return 'Listing resolved; no active Blue notebook; both A and B saw the return in history';
 });
 console.log('SUMMARY '+logs.filter(t=>t.status==='PASS').length+'/'+logs.length+' component cases passed across '+new Set(logs.map(t=>t.component)).size+' components; '+n+' actual HTTP responses.');
}
main().catch(ex=>{console.error(ex.stack);process.exitCode=1;}).finally(async()=>{
 if(server)await new Promise(done=>server.close(done)); if(pool)await pool.end();if(adminDb)await adminDb.end();
});
