import { createHash } from 'node:crypto';
import { encodeReportCsv } from './report-csv.mjs';

const identifier=/^[a-z][a-z0-9_]{0,62}$/;
const sourceName=/^[a-z][a-z0-9_-]{0,62}$/;
const epochID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fields=['position_id','client_id','security_code','asset_class','industry','market_value','trade_date'];
const maxBytes=2*1024*1024;
const fail=(code,message)=>Object.assign(Error(message),{code});
const record=value=>value && typeof value==='object' && !Array.isArray(value);
const exact=(value,keys)=>record(value) && Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));
const digest=text=>createHash('sha256').update(text).digest('hex');

function checkConfig(config){
  if (!exact(config,['epochId','connectorName','database','table','logPrefix']) || !epochID.test(config.epochId) ||
      ![config.database,config.table].every(value=>typeof value==='string'&&identifier.test(value)) ||
      ![config.connectorName,config.logPrefix].every(value=>typeof value==='string'&&sourceName.test(value)))
    throw fail('MYSQL_CDC_CONFIG_INVALID','请提供唯一变更代号、连接器、库表及日志前缀');
}

function acceptedPosition(source, config) {
  const file=typeof source?.file==='string' && /^([a-z][a-z0-9_-]{0,62})\.([0-9]{6})$/.exec(source.file);
  const b=source?.pos, row=source?.row;
  if (!file || file[1]!==config.logPrefix || !Number.isSafeInteger(b) || b<4 || b>=1e12 ||
      !Number.isSafeInteger(row) || row<0 || row>=1e6)
    throw fail('MYSQL_CDC_POSITION_INVALID','原 MySQL 日志文件、事件位置或行号无法核对');
  return ((BigInt(file[2])*10n**12n + BigInt(b))*10n**6n + BigInt(row) + 1n).toString();
}

function cleanDate(value) {
  const parsed=Number.isSafeInteger(value)&&value>=0&&value<50000
    ? new Date(value*86400000).toISOString().slice(0,10) : value;
  if (typeof parsed==='string' && /^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(parsed) &&
      Number.isFinite(Date.parse(parsed)) && new Date(Date.parse(parsed)).toISOString().slice(0,10)===parsed) return parsed;
  throw fail('MYSQL_CDC_ROW_INVALID','证券交易日格式不受支持');
}

function rowValues(value) {
  if (!exact(value,fields) || fields.slice(0,5).some(key=>
    typeof value[key]!=='string' || !value[key].trim() || value[key].length>120 || /[\x00-\x1f]/.test(value[key])) ||
    typeof value.market_value!=='string' || !/^-?(0|[1-9][0-9]{0,15})\.[0-9]{2}$/.test(value.market_value))
    throw fail('MYSQL_CDC_ROW_INVALID','需要登记字段的完整行，金额须为两位小数文本');
  return fields.map(field=>field==='trade_date'?cleanDate(value[field]):value[field]);
}

function rowEvent(value, config, snapshot) {
  const {op,source,before,after}=value;
  if (source?.connector!=='mysql' || source.name!==config.connectorName || source.db!==config.database || source.table!==config.table)
    throw fail('MYSQL_CDC_SOURCE_MISMATCH','日志记录与已登记连接器或库表不同');
  if (snapshot ? op!=='r' || !['first','true','last'].includes(String(source.snapshot)) :
      !['c','u','d'].includes(op) || String(source.snapshot)!=='false')
    throw fail('MYSQL_CDC_PHASE_MISMATCH','快照与日志操作须在各自批次处理');
  if ((op==='d' ? after!==null : op==='u' ? before?.position_id!==after?.position_id : before!==null))
    throw fail('MYSQL_CDC_ROW_INVALID','变更前后行不相符，当前登记的持仓主键须保持稳定');
  const values=rowValues(op==='d'?before:after);
  if(op==='u') rowValues(before);
  const position=acceptedPosition(source,config);
  return {position,anchor:source.file+':'+source.pos,op:op==='d'?'DELETE':'UPSERT',values,snapshot:String(source.snapshot)};
}

export function prepareMysqlCdcCsv(text, config, kind) {
  checkConfig(config);
  if (!['SNAPSHOT','CHANGES'].includes(kind))
    throw fail('MYSQL_CDC_PHASE_MISMATCH','请选择初始快照或已提交的日志批次');
  if (typeof text!=='string' || !text.endsWith('\n') || Buffer.byteLength(text)>maxBytes)
    throw fail('MYSQL_CDC_JOURNAL_INVALID','日志批次须为完整且有界的 JSON 行文件');
  const lines=text.slice(0,-1).split(/\r?\n/);
  if (!lines.length || lines.length>3000)
    throw fail('MYSQL_CDC_JOURNAL_INVALID','日志批次行数超过上限');
  const events=[], keys=new Set(), transactionIds=new Set();
  let transaction, commits=0, emptyTransactions=0;
  for(const line of lines){
    let value;
    try {value=JSON.parse(line);} catch {throw fail('MYSQL_CDC_JOURNAL_INVALID','日志批次存在不完整的 JSON 行');}
    if(!record(value)) throw fail('MYSQL_CDC_JOURNAL_INVALID','日志批次仅接收已登记的记录和事务边界');
    if(kind==='CHANGES' && (value.status==='BEGIN' || value.status==='END')){
      if(typeof value.id!=='string' || !value.id || value.id.length>160)
        throw fail('MYSQL_CDC_TRANSACTION_INVALID','无法识别 MySQL 原事务');
      if(value.status==='BEGIN'){
        if(transaction || transactionIds.has(value.id))
          throw fail('MYSQL_CDC_TRANSACTION_INVALID','日志存在交错或重复的事务边界');
        transaction={id:value.id,seen:0};
        transactionIds.add(value.id);
      }else{
        if(!transaction || transaction.id!==value.id || value.event_count!==transaction.seen)
          throw fail('MYSQL_CDC_TRANSACTION_INVALID','原事务未完整提交或记录数不匹配');
        if(transaction.seen>0)commits++;
        else emptyTransactions++;
        transaction=undefined;
      }
      continue;
    }
    if(kind==='CHANGES' && (!transaction || transaction.id!==value.transaction?.id ||
        transaction.seen+1!==value.transaction?.total_order))
      throw fail('MYSQL_CDC_TRANSACTION_INVALID','原事务的变更顺序或身份不完整');
    const event=rowEvent(value,config,kind==='SNAPSHOT');
    if(kind==='CHANGES'){
      if(events.length && BigInt(event.position)<=BigInt(events.at(-1).position))
        throw fail('MYSQL_CDC_POSITION_INVALID','日志批次须提交有序且互异的事件位置');
      transaction.seen++;
    }else{
      if(events.at(-1)?.snapshot==='last' || keys.has(event.values[0]) ||
          (events.length && (event.snapshot==='first' || events[0].anchor!==event.anchor)))
        throw fail('MYSQL_CDC_SNAPSHOT_INVALID','初始快照记录重复、位置不一致或已经结束');
      keys.add(event.values[0]);
    }
    events.push(event);
    if(events.length>1000) throw fail('MYSQL_CDC_JOURNAL_INVALID','业务变更记录数超过本机上限');
  }
  if(transaction || !events.length || (kind==='SNAPSHOT' && (events.at(-1).snapshot!=='last' ||
      (events.length>1 && events[0].snapshot!=='first'))))
    throw fail('MYSQL_CDC_JOURNAL_INCOMPLETE','初始快照或末尾事务未完整结束，未生成可落地文件');
  const csv=encodeReportCsv([[...fields,'op','seq'],...events.map(event=>[
    ...event.values,event.op,kind==='SNAPSHOT'?'0':event.position,
  ])]);
  return {csv,receipt:{scope:'DEBEZIUM_MYSQL_ARCHIVED_BATCH',kind,epochId:config.epochId,connectorName:config.connectorName,
    database:config.database,table:config.table,transactions:commits,emptyTransactions,rowEvents:events.length,
    deleteEvents:events.filter(event=>event.op==='DELETE').length,firstPosition:events[0].position,
    lastPosition:events.at(-1).position,archiveSha256:digest(text),csvSha256:digest(csv)}};
}
