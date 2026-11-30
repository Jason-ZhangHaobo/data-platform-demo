// Inspect an existing CI artifact; never build, execute its code, or contact a cloud provider.
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const check=(v,c)=>{if(!v)throw Error(c);};
const sha=b=>createHash('sha256').update(b).digest('hex');
export const controlArtifactSources=Object.freeze(['fc-ingress','server','cloud-server','public-status','auth','private-application','request-lane','static-response','cloud-state-coordinator','public-development-access','public-publication-access','cloud-publication','private-release-timer','public-service-access','private-data-services','data-services','private-task-consumption','budget','durable-agent','model','model-diagnostics','agent-event-driver','agent-development-workflow'].map(n=>`src/v2/${n}.mjs`));
const repairSources=['sql-repair-feedback','sql-repair-progress','sql-repair-source','validation-details','publication-request','private-service-routes','private-task-consumption','consumer-source','agent-context-derivation','service-plan-source','service-plan-request','service-agent-context-client','service-plan-proposal','private-service-agent-policy','durable-service-agent','worker-result-evidence','cloud-release-evidence','agent-review-evidence','remote-spark','remote-spark-queue','cloud-execution-state','durable-development','fund-preparation','fund-preparation-request','delivery','fund-delivery','private-release-source','fund-agent-task-consumption','distribution-services','private-batch-report'].map(name=>`src/v2/${name}.mjs`);
// Source checkout, not archive contents, determines required checks. Legacy
// applications may predate these modules; a new archive cannot omit one that
// its immutable application source contains and still pass inspection.
export const splitStartupArtifactSources=Object.freeze([
 'src/v2/cloud-application.mjs',
 'src/v2/request-scope.mjs',
 'src/v2/context.mjs',
 'fixtures/holdings/context.json',
 'fixtures/holdings/reference.sql',
 'fixtures/holdings/stock-cash-reference.sql',
]);
export function controlArtifactSourceChecks(sourceRoot, exists=existsSync){
 const sources=[...controlArtifactSources,...repairSources.filter(name=>exists(resolve(sourceRoot,name)))];
 if(exists(resolve(sourceRoot,splitStartupArtifactSources[0]))){
  check(splitStartupArtifactSources.slice(1).every(name=>exists(resolve(sourceRoot,name))),'STARTUP_SOURCE_CHECKOUT_INCOMPLETE');
  sources.push(...splitStartupArtifactSources);
 }
 return Object.freeze(sources);
}
export function verifyControlArtifactSources(sourceRoot,extract){
 const sources=controlArtifactSourceChecks(sourceRoot);
 for(const name of sources){
  check(sha(extract(name))===sha(readFileSync(resolve(sourceRoot,name))),'SOURCE_MISMATCH');
 }
 return sources;
}
const controlBuildWorkflow='.github/workflows/build-v2-control-plane.yml';
const ciWorkflow='.github/workflows/ci.yml';
const trackedBuildProtocol='shuduo-control-build-source/v2';

export function requiresTrackedControlSources(build, workflow, requireDeclaration=false) {
 const marker=workflow.match(/^\s*V2_CONTROL_BUILD_PROTOCOL:\s*(\S+)\s*$/m);
 if(marker || requireDeclaration) check(marker?.[1]===trackedBuildProtocol && build?.protocol===trackedBuildProtocol,'BUILD_SOURCE_PROTOCOL_MISMATCH');
 return build?.protocol===trackedBuildProtocol;
}

export function verifyTrackedControlSources(sourceRoot,archive) {
 const helper=fileURLToPath(new URL('./control-package-sources.py',import.meta.url));
 const result=execFileSync('python3',[helper,'inspect',sourceRoot,archive],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000});
 return JSON.parse(result);
}

export function validateArtifactIdentity(run,artifact,{source,buildRunId,artifactId},build){
 check(/^[a-f0-9]{40}$/.test(source)&&/^\d+$/.test(buildRunId)&&/^\d+$/.test(artifactId),'IDENTITY_INVALID');
 const fromCI=run.name==='CI';
 check(String(run.id)===buildRunId&&(fromCI||run.name==='Build V2 control plane package')&&run.conclusion==='success'&&run.status==='completed','BUILD_NOT_VERIFIED');
 if(fromCI){
  check(run.path===ciWorkflow&&run.event==='push'&&run.head_branch==='main'&&run.head_sha===source&&
    build?.protocol===trackedBuildProtocol,'BUILD_SOURCE_NOT_VERIFIED');
 } else if(build || run.head_sha!==source){
  check(['shuduo-control-build-source/v1',trackedBuildProtocol].includes(build?.protocol)&&run.path===controlBuildWorkflow&&run.event==='workflow_dispatch'&&
    (run.head_sha===source||run.head_branch==='main')&&/^[a-f0-9]{40}$/.test(run.head_sha??''),'BUILD_SOURCE_NOT_VERIFIED');
 }
 if(build) check(build.workflowSource===run.head_sha&&build.applicationSource===source&&build.buildRunId===buildRunId&&
    Number.isSafeInteger(run.run_attempt)&&run.run_attempt>0&&build.buildAttempt===String(run.run_attempt),'BUILD_SOURCE_NOT_VERIFIED');
 const expectedName=`shuduo-v2-control-${source}`+(fromCI ? `-attempt-${run.run_attempt}` : '');
 check(String(artifact.id)===artifactId&&!artifact.expired&&String(artifact.workflow_run?.id)===buildRunId&&artifact.name===expectedName&&/^sha256:[a-f0-9]{64}$/.test(artifact.digest??''),'ARTIFACT_NOT_VERIFIED');
 return fromCI ? ciWorkflow : controlBuildWorkflow;
}

export function verifyControlBuildBytes(build,applicationTree,bytes){
 check(build?.applicationTree===applicationTree&&/^[a-f0-9]{40}$/.test(applicationTree)&&
   build.bytes===bytes.length&&build.sha256===sha(bytes),'BUILD_BYTES_NOT_VERIFIED');
}

export async function inspectControlArtifact(env=process.env){
 check(env.GITHUB_ACTIONS==='true'&&env.GITHUB_REF==='refs/heads/main'&&/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY??''),'PROTECTED_INSPECTION_REQUIRED');
 const identity={source:env.V2_INSPECT_SOURCE,buildRunId:env.V2_INSPECT_BUILD,artifactId:env.V2_INSPECT_ARTIFACT};
 check(/^[a-f0-9]{40}$/.test(identity.source??'')&&/^\d+$/.test(identity.buildRunId??'')&&/^\d+$/.test(identity.artifactId??''),'IDENTITY_INVALID');
 const api=async path=>{const r=await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/${path}`,{headers:{Authorization:`Bearer ${env.GH_TOKEN}`,Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(20000)});check(r.ok,'BUILD_READ_FAILED');return r.json();};
 const run=await api(`actions/runs/${identity.buildRunId}`),artifact=await api(`actions/artifacts/${identity.artifactId}`);
 const buildPath='.artifact-package/control-build-source.json';
 const build=existsSync(buildPath)?JSON.parse(readFileSync(buildPath,'utf8')):undefined;
 const workflowPath=validateArtifactIdentity(run,artifact,identity,build);
 const path='.artifact-package/v2-function.zip',bytes=readFileSync(path);check(bytes.length>0&&bytes.length<73400320,'PACKAGE_SIZE_INVALID');
 const sourceRef=ref=>execFileSync('git',['-C','.artifact-source','rev-parse',ref],{encoding:'utf8'}).trim();
 check(sourceRef('HEAD')===identity.source,'SOURCE_CHECKOUT_MISMATCH');
 if(build)verifyControlBuildBytes(build,sourceRef('HEAD^{tree}'),bytes);
 execFileSync('unzip',['-tq',path],{stdio:'pipe',timeout:30000});
 const names=execFileSync('unzip',['-Z1',path],{encoding:'utf8'}).trim().split('\n');
 check(!names.some(n=>/(^|\/)(\.env(?:\..*)?|[^/]+\.(?:pem|key))$/.test(n)||n.startsWith('/')||n.split('/').includes('..')),'UNSAFE_PACKAGE');
 const extract=name=>execFileSync('unzip',['-p',path,name],{maxBuffer:10000000});
 // Read the declaration from the build run's Git revision, independently of
 // the downloaded manifest. A missing or downgraded v2 receipt must fail.
 const workflow=await api(`contents/${workflowPath}?ref=${run.head_sha}`);
 check(workflow.encoding==='base64'&&typeof workflow.content==='string','BUILD_WORKFLOW_NOT_VERIFIED');
 const tracked=requiresTrackedControlSources(build,Buffer.from(workflow.content,'base64').toString('utf8'),workflowPath===ciWorkflow);
 const sources=tracked ? verifyTrackedControlSources('.artifact-source',path) : verifyControlArtifactSources('.artifact-source',extract);
 const index=extract('web-dist/index.html');
 const report={protocol:'shuduo-control-artifact-inspection/v1',operatorSource:env.GITHUB_SHA,inspectionRunId:env.GITHUB_RUN_ID,applicationSource:identity.source,buildRunId:identity.buildRunId,artifactId:identity.artifactId,artifactDigest:artifact.digest,sha256:sha(bytes),bytes:bytes.length,webIndexSha256:sha(index),webIndexBytes:index.length,sourceChecks:sources.length,sourceFiles:sources,zipValid:true,sensitivePaths:0,
  ...(tracked?{sourceCheckMode:'GIT_TRACKED_APPLICATION_TREE',buildProtocol:trackedBuildProtocol}:{}),
  ...(build?{buildWorkflowSource:build.workflowSource,applicationTree:build.applicationTree,buildAttempt:build.buildAttempt}:{})};
 writeFileSync('control-artifact-inspection.json',JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(report));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))inspectControlArtifact().catch(()=>{console.error('ARTIFACT_INSPECTION_FAILED');process.exitCode=1;});
