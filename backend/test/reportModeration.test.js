const {test} = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {createApp} = require('../server');

const id = '6faceba3-8414-4838-b32f-46e50cec3e47';
const actorId = '6127ab9b-fb9a-430f-bbd7-92461f7160ff';
const token = 'a'.repeat(64);

async function setup(t) {
  const state = {role:'member', queries:0};
  const db = {query(sql, params) {
    ++state.queries;
    if (state.query) return state.query(sql, params);
    throw Error('Unexpected database read');
  },
    connect() { ++state.queries; throw Error('Unexpected database transaction'); }};
  const auth = {async authenticate(raw) {
    return raw === token ? {user:{id:actorId, appRole:state.role}} : null;
  }};
  const server = createApp(undefined, auth, db).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  state.send = (url, method='GET', body, signedIn=true) => fetch(
    'http://127.0.0.1:' + server.address().port + '/api' + url, {
      method,
      headers:{'Content-Type':'application/json', ...(signedIn ? {Authorization:'Bearer ' + token} : {})},
      body:body && JSON.stringify(body),
    });
  return state;
}

test('Moderation queue, decisions, audit log and review photos require administrator sessions', async t => {
  const api = await setup(t);
  for (const [url, method, body] of [
    ['/admin/review-queue'], ['/admin/activity'], ['/admin/reports/' + id],
    ['/admin/reports/' + id + '/photo'], ['/admin/reports/' + id + '/decisions','POST',
      {action:'keep',version:'0:fixture'}],
  ]) {
    assert.equal((await api.send(url,method,body,false)).status,401);
    const denied = await api.send(url,method,body);
    assert.equal(denied.status,403);
    assert.equal((await denied.json()).error.code,'ADMIN_REQUIRED');
  }
  assert.equal(api.queries,0);
});

test('Flag reasons and submission IDs are validated before accessing a report', async t => {
  const api = await setup(t);
  const url = '/reports/' + id + '/flags';
  for (const body of [{reason:'unknown'},{reason:'spam',requestId:'bad-token'},
      {reason:'spam',reporterId:actorId}, {reason:[]}, ['privacy']]) {
    assert.equal((await api.send(url,'POST',body)).status,400);
  }
  api.role = 'moderator';
  assert.equal((await api.send(url,'POST',{reason:'privacy'})).status,403);
  assert.equal(api.queries,0);
});

test('Review actions validate the version, action and owner-facing reason before writing', async t => {
  const api = await setup(t);
  api.role = 'moderator';
  for (const body of [
    {action:'hide',version:'1',reason:' '}, {action:'hide',version:'1',reason:'x'.repeat(301)},
    {action:'delete',version:'1'}, {action:'restore'}, {action:'keep',version:'1',actorId},
  ]) {
    const response = await api.send('/admin/reports/' + id + '/decisions','POST',body);
    assert.equal(response.status,400);
    assert.equal((await response.json()).error.code,'INVALID_DECISION');
  }
  for (const url of ['/admin/review-queue?cursor=bad','/admin/activity?cursor=bad',
      '/admin/reports?visibility=wrong','/admin/reports?q=a&q=b']) {
    assert.equal((await api.send(url)).status,400);
  }
  assert.equal(api.queries,0);
});

test('Both devices keep an acknowledgment for the same student after the review closes', async t => {
  const receipts = new Map();
  let pending = false;
  let newReviews = 0;
  const client = {
    release() {},
    async query(text, params = []) {
      const sql = text.trim();
      if (['BEGIN','COMMIT','ROLLBACK'].includes(sql)) return {};
      if (sql.startsWith('SELECT id FROM public.app_users')) return {rows:[{id:actorId}]};
      if (sql.includes('JOIN public.auth_sessions')) return {rows:[{display_name:'Test member'}]};
      if (sql.includes('FROM public.listings') && sql.includes('FOR UPDATE')) {
        return {rows:[{id,creator_id:'another-member',status:'active'}]};
      }
      if (sql.startsWith('SELECT reason FROM public.report_flag_receipts')) {
        return {rows:receipts.has(params[2]) ? [{reason:receipts.get(params[2])}] : []};
      }
      if (sql.startsWith('SELECT hidden')) return {rows:[]};
      if (sql.startsWith('INSERT INTO public.report_flags(')) {
        if (pending) return {rows:[]};
        pending = true;
        newReviews++;
        return {rows:[{id}]};
      }
      if (sql.startsWith('INSERT INTO public.report_flag_receipts(')) {
        receipts.set(params[2],params[3]);
        return {};
      }
      if (sql.startsWith('INSERT INTO public.report_moderation(')) return {};
      throw Error('Unexpected query: ' + sql);
    },
  };
  const auth = {authenticate:async () => ({user:{id:actorId,appRole:'member'}})};
  const server = createApp(undefined,auth,{connect:async () => client}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const submit = (requestId, reason) => fetch(
    'http://127.0.0.1:' + server.address().port + '/api/reports/' + id + '/flags', {
      method:'POST',headers:{Authorization:'Bearer '+token, 'Content-Type':'application/json'},
      body:JSON.stringify({reason,requestId}),
    });
  const first = '1'.repeat(32);
  const second = '2'.repeat(32);
  assert.equal((await submit(first,'privacy')).status,201);
  assert.equal((await submit(second,'spam')).status,200);
  pending = false; // The administrator finished the original review.
  assert.equal((await submit(second,'spam')).status,200);
  assert.equal((await submit(first,'privacy')).status,200);
  assert.equal((await submit(second,'other')).status,409);
  assert.equal(newReviews,1);
  assert.equal(pending,false);
});

test('A participant must use their student session for private chat, returns and member reports', async t => {
  const api = await setup(t);
  api.role = 'moderator';
  for (const [url, method, body] of [
    ['/claims/' + id + '/messages'],
    ['/claims/' + id + '/messages','POST',{message:'Is this yours?'}],
    ['/claims/' + id + '/messages/read','POST',{}],
    ['/claims/' + id + '/confirm-return','POST',{}],
    ['/claims/handoffs'], ['/me/reports'], ['/me/attention'], ['/reports/' + id],
  ]) {
    const response = await api.send(url, method, body);
    assert.equal(response.status,403);
    assert.equal((await response.json()).error.code,'MEMBER_REQUIRED');
  }
  assert.equal(api.queries,0);
  api.role = 'member'; // Authenticate the same underlying user in their student session.
  api.query = (sql, params) => {
    assert.deepEqual(params,[actorId]);
    return {rows:[]};
  };
  const handoffs = await api.send('/claims/handoffs');
  assert.equal(handoffs.status,200);
  assert.deepEqual(await handoffs.json(),{count:0,handoffs:[]});
  assert.equal(api.queries,1);
});
