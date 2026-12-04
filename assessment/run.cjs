'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {randomBytes} = require('node:crypto');
const {spawnSync, fork} = require('node:child_process');
const {once} = require('node:events');

const root = path.resolve(__dirname, '..');
const results = path.join(__dirname, 'results');
const driver = process.platform === 'win32' ? '.exe' : '';
const pgTool = name => process.env.PENGUIN_QA_PG_BIN
  ? path.join(process.env.PENGUIN_QA_PG_BIN, name + driver) : name + driver;

function checked(command, args, env) {
  const proc = spawnSync(command, args, {env, stdio: 'inherit', cwd: root});
  if (proc.error) throw proc.error;
  if (proc.status !== 0) throw new Error(path.basename(command) + ' exited with ' + proc.status);
}

async function availablePort() {
  const socket = net.createServer();
  await new Promise((resolve,reject) => socket.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port = socket.address().port;
  await new Promise((resolve,reject) => socket.close(err => err ? reject(err) : resolve()));
  return String(port);
}

async function runUi(env, isReturn) {
  const sdk = process.env.FLUTTER_ROOT;
  if (!sdk || !fs.existsSync(path.join(sdk,'bin','cache','flutter_tools.snapshot'))) {
    throw new Error('Run flutter doctor and set FLUTTER_ROOT to that Flutter SDK before the UI assessment.');
  }
  const testDir = path.join(root,'build','verification-screenshots',isReturn ? 'return' : 'review');
  fs.mkdirSync(testDir,{recursive:true});
  env.QA_FIG = path.join(testDir,'frame');
  env.QA_SCREENSHOT_DIR = testDir;
  env.QA_FONTS = path.join(sdk,'bin','cache','artifacts','material_fonts');
  env.QA_UI_TEST_MAILBOX = path.join(env.QA_TMP,'signup-mail.txt');
  const fixture = fork(path.join(__dirname,'scenarios.cjs'),[root,'serve'],{env,cwd:root,stdio:['ignore','inherit','inherit','ipc']});
  const finished = once(fixture,'exit');
  try {
    await Promise.race([once(fixture,'message'),finished.then(()=>{throw Error('Test fixture exited before startup.');})]);
    const dart = path.join(sdk,'bin','cache','dart-sdk','bin','dart'+driver);
    const snapshot = path.join(sdk,'bin','cache','flutter_tools.snapshot');
    checked(dart,[snapshot,'--no-version-check','--suppress-analytics','test','--dart-define=PENGUIN_API_ORIGIN=http://127.0.0.1:8183','--no-pub','--reporter=expanded',isReturn ? 'verification/return_journey_test.dart' : 'verification/mobile_scenarios.dart'], env);
  } finally {
    if(fixture.connected) fixture.send('stop');
    await finished;
  }
}

async function run(filename) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'penguin-assessment-'));
  const cluster = path.join(directory,'db');
  const passFile = path.join(directory,'bootstrap.secret');
  const password = randomBytes(24).toString('hex');
  let started = false;
  const env = {
    ...process.env, QA_TMP:directory, QA_RESULT_DIR:results,
    PGHOST:'127.0.0.1', PGPORT:await availablePort(), PGUSER:'postgres',
    PGPASSWORD:password, PGDATABASE:'penguin_search_setup_check',
    NODE_PATH:path.join(root,'backend','node_modules')
  };
  try {
    fs.writeFileSync(passFile, password+'\n', {flag:'wx',mode:0o600});
    checked(pgTool('initdb'), ['-D',cluster,'--locale=C','--encoding=UTF8','-U','postgres','--auth=scram-sha-256','--pwfile='+passFile], env);
    fs.unlinkSync(passFile);
    checked(pgTool('pg_ctl'), ['-D',cluster,'-l',path.join(directory,'postgres.log'),'-o',
      "-p "+env.PGPORT+" -c unix_socket_directories='' -c listen_addresses='127.0.0.1'",'-w','start'], env);
    started = true;
    if (filename === 'ui' || filename === 'ui-return') await runUi(env, filename === 'ui-return');
    else checked(process.execPath,[path.join(__dirname,filename),root,'test'],env);
  } finally {
    if (started) checked(pgTool('pg_ctl'), ['-D',cluster,'-m','fast','-w','stop'],env);
    fs.rmSync(directory,{recursive:true,force:true});
  }
}

async function main(){
  const names = {components:'components.cjs',system:'scenarios.cjs',benchmark:'performance.cjs'};
  const requested = process.argv[2] || 'all';
  if (requested !== 'all' && requested !== 'ui' && requested !== 'ui-return' && !names[requested]) throw new Error('Use all, components, system, benchmark, ui or ui-return.');
  fs.mkdirSync(results,{recursive:true});
  for (const file of requested === 'all' ? [names.components,names.system] : [names[requested] || requested]) await run(file);
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
