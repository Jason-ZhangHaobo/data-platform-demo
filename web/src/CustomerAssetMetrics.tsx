import type {CustomerAssetAnalysis} from '../../src/v2/customer-asset-analysis-client.mjs';
import {customerAnalysisLabels,displayHoldingRatio} from './customer-analysis-csv';
import './customer-asset-analysis.css';

type Customer=CustomerAssetAnalysis['customers'][number];

export function CustomerPicker({customers,value,onChange}:{
  customers:Customer[];value:string;onChange:(key:string)=>void;
}){
  const labels=customerAnalysisLabels(customers);
  return <label>客户<select aria-label="选择报表客户" value={value} onChange={event=>onChange(event.currentTarget.value)}>
    {customers.map(customer=><option key={customer.customerKey} value={customer.customerKey}>{labels.get(customer.customerKey)}</option>)}
  </select></label>;
}

const money=(value:string)=>{
  const [whole,decimal]=value.split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')+'.'+decimal;
};
function Distribution({title,groups,zero}:{title:string;groups:Customer['industries'];zero:boolean}){
  return <section className="wealth-allocation" aria-label={title}><h4>{title}</h4>
    {groups.length>0?<table><thead><tr><th scope="col">分类</th><th scope="col">市值（元）</th><th scope="col">占比</th></tr></thead>
      <tbody>{groups.map(item=><tr key={item.label}><th scope="row">{item.label}
        {!zero&&item.ratio&&<span aria-hidden="true" className="wealth-ratio-track"><i style={{width:displayHoldingRatio(item.ratio)}}/></span>}
      </th><td>{money(item.marketValue)}</td><td>{!zero&&item.ratio?displayHoldingRatio(item.ratio):'不适用'}</td></tr>)}</tbody></table>:
      <p>该客户当日无持仓分类。</p>}
  </section>;
}

export function CustomerAssetMetrics({customer,stockOnly=false}:{customer:Customer;stockOnly?:boolean}){
  const zero=customer.holdingMarketValue==='0.00';
  const holdingLabel=stockOnly?'股票持仓市值':'持仓市值';
  return <>
    <div className="wealth-balance">
      <div className="wealth-total"><span>{stockOnly?'口径内资产合计（元）':'客户总资产（元）'}</span><strong>{money(customer.totalAssets)}</strong></div>
      <dl className="wealth-breakdown">
        <div><dt>{holdingLabel}（元）</dt><dd>{money(customer.holdingMarketValue)}</dd></div>
        <div><dt>可用现金（元）</dt><dd>{money(customer.availableCash)}</dd></div>
        <div><dt>证券数量</dt><dd>{customer.securityCount} <small>只</small></dd></div>
      </dl>
    </div>
    <div className="wealth-allocations"><Distribution title="资产类别分布" groups={customer.assetClasses} zero={zero}/>
      <Distribution title="行业分布" groups={customer.industries} zero={zero}/></div>
    <p className="wealth-definition">{zero?`该客户当日${holdingLabel}为零，分类占比不适用。`:`两张分布表均以该客户当日${holdingLabel}为分母。`}
      {stockOnly?'口径内资产合计＝股票持仓市值＋可用现金。':'总资产＝持仓市值＋可用现金。'}行业按原持仓标签分组，证券数量按证券代码去重。</p>
    {customer.nullMarketValueCount>0&&<p role="status">{customer.nullMarketValueCount} 条持仓的市值为空，按本次登记口径计为零。</p>}
  </>;
}
