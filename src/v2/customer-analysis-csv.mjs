import {encodeReportCsv, encodeSpreadsheetSafeCsv} from './report-csv.mjs';

export function displayHoldingRatio(ratio) {
  const [whole,tail]=ratio.split('.');
  const digits=(whole+tail.slice(0,2)).replace(/^0+(?=\d)/,'');
  const fraction=tail.slice(2).replace(/0+$/,'');
  return digits+(fraction?'.'+fraction:'')+'%';
}

export function customerAnalysisSourceLabel(source) {
  if(source.sourceType==='LOCAL_CSV') return 'CSV 完整持仓快照（'+source.targetRows+' 行）';
  if(source.syncMode==='INCREMENTAL_MIRROR') return 'MySQL 完整镜像快照（'+source.targetRows+' 行）';
  return source.syncMode==='INCREMENTAL_UPSERT'
    ? 'MySQL 增量持仓归档（保留 '+source.retainedRows+' 行）'
    : 'MySQL 全量持仓归档';
}

export function customerAnalysisLabels(customers) {
  const labels = new Map();
  const byMask = new Map();
  for (const {clientLabel,customerKey} of customers) {
    const group = byMask.get(clientLabel);
    if (group) group.push(customerKey);
    else byMask.set(clientLabel, [customerKey]);
  }
  for (const [mask, group] of byMask) {
    group.forEach((key, index) => {
      labels.set(key, group.length === 1 ? mask : `${mask}（${index + 1}）`);
    });
  }
  return labels;
}

function selectedCustomerCsv(verified, customerKey, displayedDigest, {businessDate, fileId, stockOnly, origins, encode}) {
  if(verified.digest!==displayedDigest) throw Error('报表依据已变化，请重新读取后导出。');
  const index = verified.customers.findIndex(customer => customer.customerKey === customerKey);
  if(index<0) throw Error('当前客户不在这次报表的已核对范围内。');
  const customer = verified.customers[index];
  const clientLabel = customerAnalysisLabels(verified.customers).get(customerKey);
  const rows=[['客户','业务日','项目','分类','数值','单位','持仓市值占比','口径或来源']];
  function add(project, grouping, value, unit, ratio, note) {
    rows.push([clientLabel,businessDate,project,grouping,value,unit,ratio,note]);
  }
  const holding=stockOnly?'股票持仓市值':'持仓市值';
  add(stockOnly?'口径内资产合计':'客户总资产','',customer.totalAssets,'元（CNY）','','本次'+holding+'＋可用现金');
  add(holding,'',customer.holdingMarketValue,'元（CNY）','',stockOnly?'该客户当日股票持仓合计':'该客户当日持仓合计');
  add('可用现金','',customer.availableCash,'元（CNY）','',stockOnly?'仅计入口径内资产合计':'仅计入总资产');
  add('证券数量','',String(customer.securityCount),'只','','按证券代码去重');
  for(const [title,group] of [['资产类别分布',customer.assetClasses],['行业分布',customer.industries]]) {
    for(const item of group) add(title,item.label,item.marketValue,'元（CNY）',
      customer.holdingMarketValue==='0.00'?'不适用':displayHoldingRatio(item.ratio),
      (title==='行业分布'?'按原持仓行业标签分组。':'')+'分母为该客户当日'+holding+'，现金单列');
  }
  if(customer.nullMarketValueCount>0) add('空市值持仓','',String(customer.nullMarketValueCount),'条','','按登记口径以零计入');
  for(const [label,value,note] of origins) add('来源',label,value,'','',note);
  const prefix=customerKey.slice(0,8);
  const fileLabel=verified.customers.some((item,at)=>at!==index && item.customerKey.startsWith(prefix))
    ? 'customer-'+(index+1) : prefix;
  return {name:'shuduo-customer-assets-'+businessDate+'-'+fileId.slice(0,8)+'-'+fileLabel+'.csv',content:encode(rows)};
}

export function customerAnalysisCsv(verified, customerKey, displayedDigest) {
  const {source,report}=verified;
  return selectedCustomerCsv(verified,customerKey,displayedDigest,{
    businessDate:source.businessDate, fileId:report.runId, stockOnly:false, encode:encodeReportCsv,
    origins:[['发布批次',source.batchId,'第 '+source.sequence+' 批'],['报表运行',report.runId,customerAnalysisSourceLabel(source)],
      ['持仓快照摘要',source.landingSnapshotHash,'SHA-256']],
  });
}

export function privateBatchCustomerCsv(verified, customerKey, displayedDigest) {
  const {source,provenance,context}=verified;
  return selectedCustomerCsv(verified,customerKey,displayedDigest,{
    businessDate:provenance.businessDate, fileId:source.batchId, stockOnly:context.id.startsWith('stock-cash-'), encode:encodeSpreadsheetSafeCsv,
    origins:[['发布批次',source.batchId,''],['发布版本',source.releaseId,''],['代码版本',source.revisionId,''],
      ['交付包摘要',source.packageDigest,'SHA-256'],['服务快照摘要',provenance.snapshotDigest,'SHA-256'],['冻结输入摘要',provenance.fixturesSha256,'SHA-256']],
  });
}
