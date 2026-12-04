'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {once} = require('node:events');
const {Pool, Client} = require('pg');
const sharp = require('sharp');
const root = path.resolve(process.argv[2]);
// The runner creates a separate SCRAM cluster and a random hex-only credential for each suite.
const clusterPassword=process.env.PGPASSWORD;
if (!/^[0-9a-f]{48}$/.test(clusterPassword || '')) throw Error('Use node assessment/run.cjs for an isolated cluster.');
const mode = process.argv[3];
if (!process.env.QA_TMP || !fs.existsSync(path.join(process.env.QA_TMP,'db','PG_VERSION'))) throw Error('Use the assessment runner, which creates an isolated disposable database.');
const load = name => require(path.join(root,'backend',name));
const mailbox = new Map();
// Replace only the outbound message transport. Register, token issuance, password
// hashing, redemption and session creation are the released production operations.
const nodemailer = require(require.resolve('nodemailer',{paths:[path.join(root,'backend'),...require('node:module').globalPaths]}));
nodemailer.createTransport = () => ({
  sendMail: async msg => {
    mailbox.set(msg.to.address, msg.text);
    if (mode==='serve' && process.env.QA_UI_TEST_MAILBOX && msg.to.address==='qa-new-student@student.ysu.edu') {
      fs.writeFileSync(process.env.QA_UI_TEST_MAILBOX,msg.text,{mode:0o600,flag:'wx'});
    }
    return {accepted:[msg.to.address]};
  },
  close(){}
});
process.env.SMTP_USER='developmentfixture@gmail.com';
process.env.SMTP_APP_PASSWORD='abcdef1234567890';
const {createApp}=load('server');
const {createPostgresReportRepository}=load('repositories/postgresReportRepository');
const {createPostgresUserRepository}=load('repositories/postgresUserRepository');
const {createPostgresSessionRepository}=load('repositories/postgresSessionRepository');
const {createLoginService}=load('services/loginService');
const {changeAdministrator}=load('scripts/manageAdministrator');
const owner='qaowner@student.ysu.edu', tester='qatester@student.ysu.edu', reader='qareader@student.ysu.edu';
const memberPassword='Member passphrase for tests!', adminPassword='Admin passphrase for tests!';
const addresses=[owner,tester,reader], names=['Casey','Jordan','Taylor'];
const token={};
let pool, supervisor, server, origin, requests=0, previous=0, image, activeScenario='', assertions=[];
const rows=[];
async function http(method,route,expected,auth,body){
  const headers={}; if(body!==undefined) headers['content-type']='application/json';
  if(auth) headers.authorization='Bearer '+auth;
  const res=await fetch(origin+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
  requests++;
  const kind=res.headers.get('content-type')||'';
  const data=kind.includes('image/') ? Buffer.from(await res.arrayBuffer()) : kind.includes('json') ? await res.json() : await res.text();
  if(res.status!==expected) throw Error(method+' '+route+' expected '+expected+' got '+res.status+' '+JSON.stringify(data).slice(0,500));
  return data;
}
const get=(url,t,s=200)=>http('GET',url,s,t);
const post=(url,body,t,s=200)=>http('POST',url,s,t,body);
const uid=()=>randomUUID().replaceAll('-','');
function check(ok, fact){assert.ok(ok,fact);assertions.push(fact);}
async function scenario(id,title,fn) {
  activeScenario=id; assertions=[]; previous=requests;
  await fn();
  const result={id,title,requests:requests-previous,observed:assertions};
  rows.push(result);
  console.log(id+' PASS | '+title+' | '+result.requests+' requests | '+assertions.join(' / '));
}
async function setup(){
  const cfg={user:'postgres'};
  const bootstrap=new Client({...cfg,database:'postgres'});await bootstrap.connect();
  await bootstrap.query('CREATE DATABASE penguin_search_setup_check');await bootstrap.end();
  supervisor=new Pool({...cfg});
  await supervisor.query(`CREATE ROLE penguin_app LOGIN PASSWORD '${clusterPassword}'; CREATE ROLE penguin_claim_reviewer NOLOGIN; CREATE ROLE penguin_return_confirmer NOLOGIN;`);
  const where=path.join(root,'database','migrations');
  for(const name of fs.readdirSync(where).filter(n=>n.endsWith('.sql')).sort()) await supervisor.query(fs.readFileSync(path.join(where,name),'utf8'));
  pool=new Pool({user:'penguin_app'});const users=createPostgresUserRepository(pool);
  // Avoid interpreting a product log line as evidence of external Gmail delivery.
  const appLog=console.log;
  console.log=(...args)=>args[0]==='Signup email: Gmail accepted the message for delivery.'
      ? appLog('Test mailbox accepted a verification message (SMTP captured locally).') : appLog(...args);
  const app=createApp(createPostgresReportRepository(pool),createLoginService(users,createPostgresSessionRepository(pool)),pool,path.join(process.env.QA_TMP,'photos'));
  server=app.listen(mode==='serve'?8183:0,'127.0.0.1');await once(server,'listening');
  origin='http://127.0.0.1:'+server.address().port+'/api';
  image=(await sharp({create:{width:60,height:90,channels:3,background:'#3378A7'}}).png().toBuffer()).toString('base64');
  const ver=(await supervisor.query('SHOW server_version')).rows[0].server_version;
  console.log('Production Express HTTP and native PostgreSQL '+ver+'; migrations 001–015; controlled local mail transport; synthetic accounts; image processing with Sharp.');
}
async function enroll(email,name,negative=false){
  await post('/auth/register',{email},null,202);
  if(negative) {
    await post('/auth/login',{email,password:memberPassword},null,401);
    await post('/auth/verify-email',{email,displayName:name,password:memberPassword,token:'invalid'},null,400);
  }
  const received=mailbox.get(email);assert.ok(received,'Message delivered to controlled test mailbox');
  const code=received.split('\n').find(line=>/^([A-F0-9]{4} ){3}[A-F0-9]{4}$/.test(line));assert.ok(code);
  const payload={email,displayName:name,password:memberPassword,token:code};
  const response=await post('/auth/verify-email',payload);
  assert.equal(response.message,'Email verified.');
  if(negative) await post('/auth/verify-email',payload,null,400);
  const user=await post('/auth/login',{email,password:memberPassword});token[email]=user.accessToken;
  assert.equal(user.user.appRole,'member');
  return user;
}
async function grant(){
 const client=await supervisor.connect();try{await changeAdministrator(client,'grant',tester,adminPassword);}finally{client.release();}
 const logged=await post('/auth/login',{email:tester,password:adminPassword});
 assert.equal(logged.user.appRole,'moderator');token.admin=logged.accessToken;
}
const details=(title, category='Books')=>({title,description:'A blue item with a small paper label.',category,location:'Kilcawley Center',occurredAt:'2026-11-20'});
async function create(title,kind,author,category,extra={}){const data=await post('/reports',{...details(title,category),kind,photoBase64:image,...extra},token[author],201);return data.reportId;}
const claim=(id,person,evidence='There is a paper label inside.')=>post('/claims',{reportId:id,evidence},token[person],201).then(o=>o.claim.id);
const review=(id,choice,person=owner)=>post('/claims/'+id+'/review',{decision:choice},token[person]);
const message=(id,body,person)=>post('/claims/'+id+'/messages',{body,key:uid()},token[person],201);
async function seedReadOnlyUI(){
 for (const [i,email] of addresses.entries()) await enroll(email,names[i]);
 await grant();await create('Course notebook','found',owner,'Books');
 const blue=await create('Found blue bottle','found',owner,'Other');
 const c=await claim(blue,tester);await review(c,'approved');
 await message(c,'Can we meet at the student center?',tester);
 await message(c,'Yes, that works for me.',owner);
 console.log('UI_FIXTURE_READY '+origin);
}
async function run(){
 await setup();
 if(mode==='serve'){
   await seedReadOnlyUI();
   await new Promise(resolve=>{process.once('SIGTERM',resolve);process.once('SIGINT',resolve);if (process.send) {process.once('message',resolve);process.send('ready');}});
   return;
 }
 let notebook,bottle,wallet,reportClaim, lostClaim;
 await scenario('S1','Sign up, verify, sign in and sign out',async()=>{
  const user=await enroll(owner,names[0],true);
  check((await get('/auth/me',token[owner])).user.id===user.user.id,'Controlled inbox received a code; pre-verification login returned 401; invalid and reused codes returned 400; a fresh code verified the account.');
  await post('/auth/logout',{},token[owner],204);await get('/auth/me',token[owner],401);
  const fresh=await post('/auth/login',{email:owner,password:memberPassword});
  check(fresh.user.id===user.user.id,'Sign-out returned 204; the old session returned 401; sign-in restored the same member ID.');
  token[owner]=fresh.accessToken;
  await enroll(tester,names[1]);await enroll(reader,names[2]);await grant();
 });
 await scenario('S2','Post, filter campus search, inspect a photo and edit',async()=>{
  notebook=await create('Course notebook','found',owner,'Books');
  bottle=await create('Found blue bottle','found',owner,'Other');
  wallet=await create('Lost blue bag','lost',reader,'Bags');
  const url='/reports?q=notebook&kind=found&category=Books&location=Kilcawley&date=2026-11-20';
  const found=await get(url,token[tester]);
  check(found.count===1 && found.reports[0].id===notebook,'Created two found reports and one lost report (201); keyword, type, category, place and date returned only Course notebook.');
  const pic=await get('/reports/'+notebook+'/photo',token[tester]);
  check(pic[0]===255&&pic[1]===216,'The member received processed JPEG bytes.');
  const before=details('Course notebook'),after={...before,title:'Course notebook revised'};
  await http('PUT','/reports/'+notebook+'/details',204,token[owner],{original:before,details:after});
  const mine=await get('/me/reports',token[owner]);
  check(mine.reports.some(r=>r.id===notebook&&r.title===after.title),'Owner edit returned 204; My reports displayed the revised title.');
 });
 await scenario('S3','Rejected input and an unauthorized handoff request',async()=>{
  const alien=await post('/auth/register',{email:'outside@example.org'},null,400);
  check(alien.error.code==='INVALID_REGISTRATION','Non-YSU registration returned 400.');
  const before=(await get('/reports',token[tester])).count;
  const bad=await post('/reports',{...details('Invalid fixture'),kind:'found',photoBase64:'invalid'},token[owner],400);
  check(bad.error.code==='INVALID_PHOTO' && (await get('/reports',token[tester])).count===before,'Invalid found-item photo returned 400; active report count stayed '+before+'.');
  const c=await claim(bottle,reader);
  await get('/claims/'+c+'/messages',token[reader],404);await review(c,'rejected');
  await get('/claims/'+c+'/messages',token[reader],404);
  check(!(await get('/claims/handoffs',token[reader])).handoffs.some(h=>h.claimId===c),'A pending and then rejected claim returned 404 for chat and created zero approved handoffs.');
 });
 await scenario('S4','Found-item approval, private chat, read badge and return',async()=>{
  reportClaim=await claim(bottle,tester);const cr='/claims/'+reportClaim;
  check((await get('/me/attention',token[owner])).pendingReviews===1 && (await get('/claims/received',token[owner])).claims.some(c=>c.id===reportClaim),'Finder saw one pending review and its private evidence.');
  await review(reportClaim,'approved');await message(reportClaim,'Meet at the student center?',tester);
  const inbox=await get(cr+'/messages',token[owner]);const badge=await get('/me/attention',token[owner]);
  check(badge.unreadMessages===1 && inbox.messages.length===1,'Approved claimant sent a message; finder got one unread message.');
  await post(cr+'/messages/read',{ids:[inbox.messages[0].id]},token[owner],204);
  await message(reportClaim,'Yes, see you there.',owner);
  check((await get('/me/attention',token[owner])).unreadMessages===0 && (await get(cr+'/messages',token[tester])).messages.length===2,'Reading cleared the finder’s badge to zero; the claimant saw both messages.');
  await get(cr+'/messages',token[reader],404);
  const first=await post(cr+'/confirm-return',{},token[owner]);
  const second=await post(cr+'/confirm-return',{},token[tester]);
  check(first.handoff.listingStatus==='active'&&second.handoff.listingStatus==='resolved','Third-party chat returned 404. First confirmation kept the report active; second resolved it.');
  for(const addr of [tester,owner]) assert.ok((await get('/claims/history',token[addr])).returns.some(x=>x.title==='Found blue bottle'));
  check(!(await get('/reports?q=bottle',token[reader])).reports.some(r=>r.id===bottle),'Both participant histories contained the bottle and active search omitted it.');
 });
 await scenario('S5','Finder responds to a lost report',async()=>{
  lostClaim=await claim(wallet,owner);const cr='/claims/'+lostClaim;
  assert.equal((await review(lostClaim,'approved',reader)).claim.status,'approved');
  const h1=(await get('/claims/handoffs',token[owner])).handoffs.find(h=>h.claimId===lostClaim);
  const h2=(await get('/claims/handoffs',token[reader])).handoffs.find(h=>h.claimId===lostClaim);
  check(h1.role==='finder'&&h2.role==='claimant','Posting a response returned 201. Approval assigned the responder as finder and the lost-report author as claimant.');
  await message(lostClaim,'The bag is at the welcome desk.',owner);
  check((await get(cr+'/messages',token[reader])).messages[0].body==='The bag is at the welcome desk.','The report author read the finder’s meeting suggestion.');
  const a=await post(cr+'/confirm-return',{},token[reader]);const b=await post(cr+'/confirm-return',{},token[owner]);
  check(a.handoff.listingStatus==='active'&&b.handoff.listingStatus==='resolved'&&(await get('/claims/history',token[reader])).returns.some(x=>x.title==='Lost blue bag'),'The author’s confirmation left the report active. The finder’s confirmation resolved it; Lost blue bag appeared in history.');
 });
 await scenario('S6','Flag, moderate, correct and restore',async()=>{
  const url='/reports/'+notebook;
  await post(url+'/flags',{reason:'privacy',requestId:randomUUID()},token[tester],201);
  await post(url+'/flags',{reason:'spam',requestId:randomUUID()},token[reader],201);
  const queue=await get('/admin/review-queue',token.admin);check(queue.total===1&&queue.reports[0].flagCount===2,'Two members flagged the same listing; Needs review showed one report with two flags.');
  await get('/admin/review-queue',token[tester],403);await get('/me/reports',token.admin,403);
  const adminUrl='/admin'+url;
  const report=(await get(adminUrl,token.admin)).report;
  await post(adminUrl+'/decisions',{action:'hide',version:report.version,reason:'Cover the identifying detail.'},token.admin);
  await get(url,token[reader],404);await get(url+'/photo',token[reader],404);
  const state=(await get(url,token[owner])).report.moderation;
  check(state.hidden && state.reason==='Cover the identifying detail.','Wrong-role endpoints returned 403; hide blocked peer detail and photo (404); My report exposed the owner’s reason.');
  const replacement=(await sharp({create:{width:40,height:50,channels:3,background:'#887744'}}).png().toBuffer()).toString('base64');
  await http('PUT',url+'/photo',204,token[owner],{version:state.version,photoBase64:replacement});
  const updated=(await get(adminUrl,token.admin)).report;
  await post(adminUrl+'/decisions',{action:'restore',version:updated.version},token.admin);
  const after=await get('/admin/activity',token.admin);const visible=await get('/reports?q=notebook',token[reader]);
  check(after.activity.length===2&&after.activity[0].action==='restore'&&after.activity[1].action==='hide'&&visible.reports.some(r=>r.id===notebook),'The owner replaced the picture (204); restore returned the notebook to search; Activity recorded restore and hide.');
  const submission={reason:'other',requestId:randomUUID()};
  await post(url+'/flags',submission,token[reader],201);
  const fresh=(await get(adminUrl,token.admin)).report;
  await post(adminUrl+'/decisions',{action:'keep',version:fresh.version},token.admin);
  await post(url+'/flags',submission,token[reader],200);
  const empty=await get('/admin/review-queue',token.admin);
  const audit=await get('/admin/activity',token.admin);
  check(empty.total===0 && audit.activity.map(x=>x.action).join(',')==='keep,restore,hide','Keep visible closed a later review. Repeating the same flag did not reopen it; the audit list still held three decisions.');
 });
 console.log('PASS '+rows.length+' system scenarios across '+requests+' HTTP requests. No real inbox was contacted.');
 if(process.env.QA_RESULT_DIR)fs.writeFileSync(path.join(process.env.QA_RESULT_DIR,'observed.json'),JSON.stringify(rows,null,2));
}
async function close(){
 if(server) await new Promise(resolve=>server.close(resolve));
 if(pool) await pool.end();
 if(supervisor) await supervisor.end();
}
run().catch(e=>{console.error('FAIL',activeScenario,e.stack);process.exitCode=1;}).finally(close);
