#!/usr/bin/env node
import {setupSlackOnly} from '../src/setup-slack.js';
import {validateSlackConfig} from '../src/review-alerts.js';

const help='npm run slack:setup -- --channel CHANNEL_ID --token-file ABSOLUTE_PRIVATE_PATH --send-test [--config ABSOLUTE_PRIVATE_CONFIG]';
async function main(args){
 if(args.length===1&&['--help','-h'].includes(args[0])){console.log(help);return;}
 if(process.platform!=='linux'||Number(process.versions.node.split('.')[0])<22)throw Error('Slack setup requires Linux and Node.js 22 or later.');
 const opts=new Map();
 for(let i=0;i<args.length;i++){
  const arg=args[i];
  if(opts.has(arg)||!['--channel','--token-file','--config','--send-test'].includes(arg))throw Error(help);
  if(arg==='--send-test'){opts.set(arg,true);continue;}
  const value=args[++i];if(!value||value.startsWith('--'))throw Error(help);
  opts.set(arg,value);
 }
 const {channelId,tokenFile}=validateSlackConfig({channelId:opts.get('--channel'),tokenFile:opts.get('--token-file')});
 if(!opts.has('--send-test'))throw Error('No test was sent. Obtain approval for the exact Slack channel before using --send-test.');
 const answers=[channelId,tokenFile];
 await setupSlackOnly({configFile:opts.get('--config'),expected:{channelId,tokenFile},io:{ask:async()=>answers.shift(),confirm:async()=>true,print:console.log,secret:async()=>{throw Error('Supply the private bot token file path.');}}});
}
main(process.argv.slice(2)).catch(error=>{
 console.error(error.syscall||error.path||error instanceof SyntaxError?'Could not access the required private configuration. Check the path and permissions.':error.message);
 process.exitCode=1;
});
