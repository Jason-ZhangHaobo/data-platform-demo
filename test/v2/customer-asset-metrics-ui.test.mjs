import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';

const file=new URL('../../web/src/CustomerAssetMetrics.tsx',import.meta.url);
let code=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{
  jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,
}}).outputText;
code=code.replace('from "react/jsx-runtime"',`from ${JSON.stringify(import.meta.resolve('react/jsx-runtime'))}`)
  .replace("from './customer-analysis-csv'",`from ${JSON.stringify(new URL('./customer-analysis-csv.ts',file).href)}`)
  .replace("import './customer-asset-analysis.css';",'');
const {CustomerAssetMetrics}=await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

test('the stock scope labels the assets and allocation denominator for an all-cash customer',()=>{
  const noHoldings=[{label:'未持仓',marketValue:'0.00',ratio:'0.000000'}];
  const customer={totalAssets:'800.00',holdingMarketValue:'0.00',availableCash:'800.00',securityCount:0,
    nullMarketValueCount:0,assetClasses:noHoldings,industries:noHoldings};
  const markup=renderToStaticMarkup(React.createElement(CustomerAssetMetrics,{customer,stockOnly:true}));
  assert.match(markup,/口径内资产合计（元）/);
  assert.match(markup,/股票持仓市值（元）/);
  assert.match(markup,/股票持仓市值为零，分类占比不适用/);
  assert.doesNotMatch(markup,/客户总资产|0%/);
  assert.match(markup,/资产类别分布/);
  assert.match(markup,/行业分布/);
  const all=renderToStaticMarkup(React.createElement(CustomerAssetMetrics,{customer}));
  assert.match(all,/客户总资产（元）/);
  assert.doesNotMatch(all,/股票持仓市值/);
});
