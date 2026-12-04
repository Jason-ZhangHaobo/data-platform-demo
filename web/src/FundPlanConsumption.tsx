import {useState} from 'react';
import {checkedFundPlanConsumption} from '../../src/v2/fund-plan-consumption-contract.mjs';
import type {FundPlanConsumptionReceipt} from '../../src/v2/fund-plan-consumption-contract.mjs';
import {fundPlanConsumptionPath} from '../../src/v2/service-plan-request.mjs';
import type {PrivateServicePlan} from './private-service-plan';

const applicationStatus={ACTIVE:'有效',EXPIRED:'已到期',REVOKED:'已撤销'};
const units={DAPI:'条敞口明细',XAPI:'个组合日期组'};

export function FundPlanConsumption({plan,read}:{plan:PrivateServicePlan;read:(path:string)=>Promise<unknown>}){
  const [receipt,setReceipt]=useState<FundPlanConsumptionReceipt>(),[loading,setLoading]=useState(false),[error,setError]=useState(false);
  async function check(){
    setLoading(true);setReceipt(undefined);setError(false);
    try {setReceipt(checkedFundPlanConsumption(await read(fundPlanConsumptionPath(plan.id)),plan));}
    catch {setError(true);}
    finally {setLoading(false);}
  }
  return <section className="private-service-source" aria-label="原接口授权调用">
    <button className="button" disabled={loading} onClick={()=>void check()}>{loading?'正在核对原调用…':'核对原授权调用'}</button>
    {error&&<p role="alert">原调用回执暂未确认。可以再次读取保存的记录。</p>}
    {receipt?.status==='UNVERIFIED'&&<p role="status">现有授权或调用记录尚未完整核对。</p>}
    {receipt?.status==='NO_APPLICATION'&&<p role="status">尚未保存与这个接口方案绑定的测试应用。</p>}
    {receipt?.applications.map(app=><div key={app.applicationId} className="fund-consumption-app">
      <header><strong>{app.name}</strong><span className="pill">凭证{applicationStatus[app.status]}</span></header>
      <small>应用 {app.applicationId.slice(0,8)}</small>
      <div className="fund-consumption-channels">
        <section><h5>Agent 签名委托</h5>
          <ul>{app.signed.length?app.signed.map(row=><li key={row.type}><b>{row.type}</b> {row.rowCount} {units[row.type]}<small>固定版本 {row.versionId.slice(0,8)}</small></li>):
            <li>未核实完成的签名委托</li>}</ul>
        </section>
        <section><h5>独立 HTTP 调用</h5>
          <ul>{app.external.map(row=><li key={row.type}><b>{row.type}</b> {row.verifiedCallCount} 次核实调用<small>{row.paginationComplete?'完整分页已核对':'完整分页待核对'}</small></li>)}</ul>
        </section>
      </div>
      {app.signed.length>0&&<details><summary>核对签名结果摘要</summary>{app.signed.map(row=><p key={row.type}>{row.type} <code>{row.rowsDigest}</code></p>)}</details>}
    </div>)}
  </section>;
}
