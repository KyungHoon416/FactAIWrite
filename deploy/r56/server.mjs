// Isolated Cloud Run entry point. No account, payment, file or demo routes.
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { openMemberPool } from './scripts/r56-pool.mjs';
import { createMemberGateway } from './scripts/r56-member.mjs';
import { runMemberReview } from './scripts/r56-service.mjs';

const env=process.env;
if(env.K_SERVICE!=='hwt-r56' || env.R56_BUNDLE!=='runtime' || env.FIRESTORE_EMULATOR_HOST ||
  env.FIREBASE_AUTH_EMULATOR_HOST || env.R56_PLATFORM_QA)throw Error('Unexpected runtime configuration');
const app=initializeApp({projectId:'factaiwrite'});
const pool=await openMemberPool();
const failed=()=>Object.assign(Error('Member status unavailable'),{status:503});
async function accountReader(path,authorization,signal){
  if(!['/api/usage','/api/health'].includes(path) || Boolean(authorization)!==(path==='/api/usage'))throw failed();
  const res=await fetch('https://hwt-api-vuw4rbuulq-du.a.run.app'+path,{
    method:'GET',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(9000)]),
    headers:authorization?{authorization}:{}
  });
  if(!res.ok){
    await res.body?.cancel();
    throw Object.assign(failed(),{status:[401,403,429].includes(res.status)?res.status:503});
  }
  return res.json();
}
try {
  const health=await accountReader('/api/health',null,new AbortController().signal);
  if(health.status!=='ok'||health.accounts!=='firebase')throw failed();
  const probe=await runMemberReview({text:'새로 도착한 안내문을 읽었습니다.',genre:'general',required:[]},undefined,pool);
  if(probe.engine!=='rank56'||probe.analysis.rank56Calls!==1)throw failed();
} catch {
  await pool.close();
  throw Error('Startup check failed');
}
const server=createMemberGateway({auth:getAuth(app),db:getFirestore(app),FieldValue,
  accountReader,review:(payload,signal)=>runMemberReview(payload,signal,pool)});
server.listen(Number(env.PORT||8080),'0.0.0.0');
process.once('SIGTERM',()=>server.close(()=>void pool.close()));
