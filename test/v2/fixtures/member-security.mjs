import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AuthManager } from "../../../src/v2/auth.mjs";
import { createFcIngress } from "../../../src/v2/fc-ingress.mjs";
import { IngestionManager, LandingStore, identityPositionMapping } from "../../../src/v2/ingestion.mjs";
import { createV2Server, PROJECT } from "../../../src/v2/server.mjs";
import { MetadataStore } from "../../../src/v2/store.mjs";

const csv=[
  "position_id,client_id,security_code,asset_class,industry,market_value,trade_date",
  "POS-ONE,CLIENT-001,SEC-ONE,股票,私有行业,1050.00,2026-09-10",
  "POS-TWO,CLIENT-002,SEC-TWO,基金,私有行业,825.00,2026-09-10",
  "POS-THREE,CLIENT-003,SEC-THREE,股票,私有行业,5000.00,2026-09-10",
].join("\n")+"\n";
const password="Fixture-Only#2026";

export function memberSecurityFixture(root, { now = Date.now, origin } = {}) {
  const fixtureRoot=join(root,"sources");
  mkdirSync(fixtureRoot,{recursive:true});
  writeFileSync(join(fixtureRoot,"positions.csv"),csv,{mode:0o600});
  const store=new MetadataStore(join(root,"member-security.sqlite"));
  const landingStore=new LandingStore(join(root,"landing.sqlite"));
  const ingestion=new IngestionManager({store,landingStore,project:PROJECT,fixtureRoot,now});
  const source=ingestion.createSource({name:"受邀虚构证券持仓",sourceType:"LOCAL_CSV",fileName:"positions.csv"});
  ingestion.testConnection(source.id);
  ingestion.collectMetadata(source.id);
  const task=ingestion.createTask({name:"受邀持仓准备",sourceId:source.id,targetTable:"raw_positions",mode:"FULL",
    mapping:identityPositionMapping,keyFields:["position_id"]});
  const run=ingestion.runTask(task.id);
  const auth=new AuthManager({store,project:PROJECT,env:{},now});
  const owner=auth.bootstrapAdmin({email:"owner@example.invalid",displayName:"虚构管理员",password});
  const members=["甲","乙","未分配"].map((label,index)=>{
    const email="member"+index+"@example.invalid";
    const issued=auth.createInvitation({user:owner,role:"ADMIN"},{email,role:"VIEWER"});
    const {user}=auth.redeemInvitation({inviteCode:issued.inviteCode,displayName:"虚构受邀"+label,password});
    return {email,password,id:user.id};
  });
  const assetId="landing:raw_positions", expiresAt=new Date(now()+60*60*1000).toISOString();
  const app=createV2Server({root,store,landingStore,now,ingress:createFcIngress({
    publicHttpEnabled:true,publicReadOnly:true,memberSecurityEnabled:true,
  }),env:{
    V2_LOCAL_DEVELOPMENT:"false",V2_ALLOW_INSECURE_PUBLIC_COOKIES:"true",V2_PUBLIC_ORIGIN:origin,
    V2_INVITED_SECURITY_SCOPES:JSON.stringify(members.slice(0,2).map((member,index)=>({
      userId:member.id,assetId,clientId:index===0?"CLIENT-001":"CLIENT-002",expiresAt,
    }))),
  }});
  const close=async()=>{
    if(app.server.listening) {
      app.server.closeAllConnections();
      await new Promise(done=>app.server.close(done));
    }
    app.dispose();landingStore.close();store.close();
  };
  return {app,store,members,assetId,expiresAt,run,close};
}
