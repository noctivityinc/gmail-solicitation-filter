#!/usr/bin/env node
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

const stopped=()=>Error('Setup interrupted. Rerun the same command to resume.');

export function terminalIO(input=process.stdin,output=process.stdout){
 if(!input.isTTY||!output.isTTY||typeof input.setRawMode!=='function')throw Error('Run setup in a private interactive terminal (no pipes, recordings or captured output).');
 const print=text=>output.write(`${text}\n`);
 const ask=prompt=>new Promise((resolve,reject)=>{
  const rl=createInterface({input,output,terminal:true,historySize:0});
  rl.once('close',()=>reject(stopped()));
  rl.once('SIGINT',()=>rl.close());
  rl.question(`${prompt}: `,line=>{resolve(line);rl.close();});
 });
 const confirm=async prompt=>{
  for(;;){
   const answer=(await ask(`${prompt} [y/N]`)).trim().toLowerCase();
   if(answer==='y'||answer==='yes')return true;
   if(answer===''||answer==='n'||answer==='no')return false;
   print('Enter yes or no; Enter alone means no.');
  }
 };
 const secret=prompt=>new Promise((resolve,reject)=>{
  const previous=!!input.isRaw;
  let value='';
  let finished=false;
  const end=()=>finish(stopped());
  function finish(error){
   if(finished)return;finished=true;
   input.off('data',data);input.off('end',end);input.off('error',end);
   for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.off(sig,end);
   input.pause();
   try{input.setRawMode(previous);}catch{error=stopped();}
   print('');
   if(error)reject(error);else resolve(value);
  }
  function data(chunk){
   for(const char of chunk.toString()){
    if(char==='\x03'||char==='\x04')return end();
    if(char==='\r'||char==='\n')return finish();
    if(char==='\x7f'||char==='\b'){value=value.slice(0,-1);continue;}
    if(!/^[!-~]$/.test(char)||value.length>=4096)return finish(Error('Invalid key input. Enter only the API key in the hidden prompt.'));
    value+=char;
   }
  }
  try{input.setRawMode(true);}catch{return reject(Error('Could not disable terminal echo. No key was read.'));}
  input.on('data',data);input.once('end',end);input.once('error',end);
  for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.once(sig,end);
  output.write(`${prompt}: `);
  input.resume();
 });
 return {ask,confirm,print,secret};
}

export async function main(args=process.argv.slice(2)){
 if(args.length===1&&['--help','-h'].includes(args[0])){
  console.log('npm run setup [-- --config ABSOLUTE_PRIVATE_PATH] [--slack | --slack-only]\nRun in a private interactive Linux terminal with Node.js 22+ and npm ci already completed. Add --slack to revisit a skipped Slack setup, or --slack-only on an existing install without redoing Google or Jev. Setup does not start a worker.');
  return;
 }
 let configFile,revisitSlack=false,slackOnly=false;
 for(let i=0;i<args.length;i++){
  if(args[i]==='--slack'&&!revisitSlack){revisitSlack=true;continue;}
  if(args[i]==='--slack-only'&&!slackOnly){slackOnly=true;continue;}
  if(args[i]==='--config'&&!configFile&&args[i+1]?.startsWith('/')){configFile=args[++i];continue;}
  throw Error('Usage: npm run setup [-- --config ABSOLUTE_PRIVATE_PATH] [--slack | --slack-only]');
 }
 if(slackOnly&&revisitSlack)throw Error('Choose either --slack or --slack-only, not both.');
 if(process.platform!=='linux'||Number(process.versions.node.split('.')[0])<22)throw Error('Terminal setup requires Linux and Node.js 22 or later.');
 const io=terminalIO();
 if(slackOnly){
  const {setupSlackOnly}=await import('../src/setup-slack.js');
  await setupSlackOnly({configFile,io});return;
 }
 const {runSetup}=await import('../src/interactive-setup.js');
 await runSetup({configFile,io,revisitSlack});
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 main().catch(error=>{
  console.error(`Setup stopped: ${error.code==='ERR_MODULE_NOT_FOUND'?'Install the checkout dependencies with npm ci, then retry.':error.code==='EEXIST'?'A file/lock already exists. Verify no installer is active and see docs/terminal-setup.md before resuming.':error.message}`);
  process.exitCode=1;
 });
}
