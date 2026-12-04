// Run only against the fresh disposable cluster created by assessment/run.cjs.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {once} = require('node:events');
const {performance} = require('node:perf_hooks');
const {createRequire} = require('node:module');
const appRoot = path.resolve(process.argv[2]);
const clusterPassword=process.env.PGPASSWORD;
if (!process.env.QA_TMP || !fs.existsSync(path.join(process.env.QA_TMP,'db','PG_VERSION')) || !/^[0-9a-f]{48}$/.test(clusterPassword || '')) throw Error('Use node assessment/run.cjs benchmark.');
const fromApp = createRequire(path.join(appRoot,'backend/server.js'));
const {Client,Pool} = fromApp('pg');
const {createApp} = fromApp('./server');
const {createPostgresUserRepository} = fromApp('./repositories/postgresUserRepository');
const {createPostgresSessionRepository} = fromApp('./repositories/postgresSessionRepository');
const {createPostgresReportRepository} = fromApp('./repositories/postgresReportRepository');
const {createLoginService} = fromApp('./services/loginService');
const {hashPassword} = fromApp('./services/passwordService');
let admin, pool, server;
const round = x=>Math.round(x*10)/10;
const nearest = (values,p)=>values[Math.ceil(p*values.length)-1];
function stats(observations){
 const v=observations.map(o=>o.ms).sort((a,b)=>a-b);
 return {n:v.length,p50:round(nearest(v,0.5)),p95:round(nearest(v,0.95)),max:round(v.at(-1))};
}
async function main() {
 // The wrapper starts this cluster under a temporary path on a private loopback port.
 assert.ok(process.env.QA_TMP && fs.existsSync(path.join(process.env.QA_TMP,'db/PG_VERSION')));
 const bootstrap=new Client({user:'postgres',database:'postgres'});await bootstrap.connect();
 try{
  await bootstrap.query('CREATE DATABASE penguin_search_setup_check');
  await bootstrap.query(`CREATE ROLE penguin_app LOGIN PASSWORD '${clusterPassword}'; CREATE ROLE penguin_claim_reviewer NOLOGIN; CREATE ROLE penguin_return_confirmer NOLOGIN;`);
 } finally {await bootstrap.end();}
 admin=new Pool({user:'postgres'}); pool=new Pool({user:'penguin_app',max:5,connectionTimeoutMillis:5000,idleTimeoutMillis:30000});
 const migrationDir=path.join(appRoot,'database/migrations');
 const migrations=fs.readdirSync(migrationDir).filter(n=>/^\d{3}.*\.sql$/.test(n)).sort();
 for(const name of migrations)await admin.query(fs.readFileSync(path.join(migrationDir,name),'utf8'));
 const users=createPostgresUserRepository(pool);
 server=createApp(createPostgresReportRepository(pool),createLoginService(users,createPostgresSessionRepository(pool)),pool).listen(0,'127.0.0.1');
 await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port+'/api';
 const ids=[],tokens=[],pass='Synthetic benchmark account only',passwordHash=await hashPassword(pass);
 for(let i=0;i<10;i++){
  const email='load-'+i+'@student.ysu.edu';
  const u=await users.createUserIfAbsent({email,displayName:'Load '+i,passwordHash});ids.push(u.id);
  await users.completeEmailVerification(u.id,passwordHash);
  const r=await fetch(origin+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:pass})});
  assert.equal(r.status,200);tokens.push((await r.json()).accessToken);
 }
 await admin.query(`INSERT INTO public.listings(creator_id,type,title,description,location_label,category,item_date)
 SELECT ($1::uuid[])[1+(i%10)], CASE WHEN (i/4)%2=0 THEN 'found' ELSE 'lost' END,
 (ARRAY['Notebook','Umbrella','Headphones','Backpack'])[1+i%4] || ' #' || lpad(i::text,5,'0'),
 'Synthetic benchmark listing', (ARRAY['Maag Library','Cafaro Hall','Kilcawley Center'])[1+i%3],
 (ARRAY['Books','Other','Electronics','Bags'])[1+i%4], DATE '2026-11-20' + (i%7)
 FROM generate_series(0,9999) AS s(i)`,[ids]);
 await admin.query("INSERT INTO public.listing_images(listing_id, object_key,content_type,size_bytes,sort_order) SELECT id,'local-v1/' || id::text || '.jpg','image/jpeg',1000,1 FROM public.listings");
 await admin.query('ANALYZE public.listings');await admin.query('ANALYZE public.listing_images');
 const filtered=Array.from({length:10000},(_,i)=>i).filter(i=>i%4===0 && Math.floor(i/4)%2===0 && i%3===0 && i%7===0).length;
 const qs=[
  {name:'no match',q:'q=nonexistenttestvalue',count:0},
  {name:'unique title fragment',q:'q=%2309999',count:1},
  {name:'keyword',q:'q=notebook',count:2500},
  {name:'category and place',q:'category=Books&location=Maag',count:834},
  {name:'keyword, type, category, place, date',q:'q=notebook&kind=found&category=Books&location=Maag&date=2026-11-20',count:filtered},
  {name:'all active listings',q:'',count:10000}
 ];
 // Warm every query once, then launch six waves of ten different signed-in identities.
 async function measure(query,worker,wave){
  const t=performance.now();
  const resp=await fetch(origin+'/reports?'+query.q,{headers:{Authorization:'Bearer '+tokens[worker]}});
  const body=await resp.json(); const ms=performance.now()-t;
  assert.equal(resp.status,200);assert.equal(body.count,query.count);assert.equal(body.reports.length,query.count);
  return {wave,worker,query:query.name,rows:body.count,status:resp.status,ms};
 }
 for(let i=0;i<qs.length;i++)await measure(qs[i],i,-1);
 const obs=[];
 for(let w=0;w<qs.length;w++){
   obs.push(...await Promise.all(tokens.map((_,worker)=>measure(qs[(worker+w)%qs.length],worker,w+1))));
 }
 const result={serverVersion:(await admin.query('SHOW server_version')).rows[0].server_version,node:process.version,fixture:{activeListings:10000,imageMetadata:10000,users:10,concurrentRequestsPerWave:10,waves:6,excludedWarmups:6,dbPoolMax:5},scope:'Loopback HTTP client starting fetch to full JSON receipt and decode. Excludes fixture setup, login, photo bytes, device rendering, campus network and pre-run queries.',method:'Nearest-rank p50 and p95; milliseconds.',errors:0,overTwoSeconds:obs.filter(x=>x.ms>2000).length,overThreeSeconds:obs.filter(x=>x.ms>3000).length,...stats(obs),byQuery:qs.map(q=>({name:q.name,rows:q.count,...stats(obs.filter(o=>o.query===q.name))})),observations:obs};
 fs.writeFileSync(path.join(process.env.QA_RESULT_DIR || __dirname,'performance.json'),JSON.stringify(result,null,2)+'\n');
 console.log('Penguin Search search benchmark | local loopback HTTP | PostgreSQL '+result.serverVersion+' | Node '+result.node);
 console.log('10,000 active synthetic listings and image metadata rows; 10 verified users; 10 concurrent requests; 6 warmups excluded; 5 database connections.');
 console.log('Query | rows per response | timed requests | median ms | p95 ms | max ms');
 for(const s of result.byQuery)console.log([s.name,s.rows,s.n,s.p50,s.p95,s.max].join(' | '));
 console.log('Overall | '+result.n+' timed | '+result.errors+' errors | p50 '+result.p50+' ms | p95 '+result.p95+' ms | max '+result.max+' ms | over 2 s: '+result.overTwoSeconds+' | over 3 s: '+result.overThreeSeconds);
 console.log(result.scope);
}
main().catch(e=>{console.error(e.stack);process.exitCode=1}).finally(async()=>{if(server)await new Promise(resolve=>server.close(resolve));if(pool)await pool.end();if(admin)await admin.end();});
