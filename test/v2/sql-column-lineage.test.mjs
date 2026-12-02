import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { MetadataStore } from '../../src/v2/store.mjs';
import { publishedSqlColumnLineage, sqlLineageSchemaHash } from '../../src/v2/sql-column-lineage.mjs';
import { getContext, referenceSqlForContext } from '../../src/v2/context.mjs';
import { seedLocalServiceSource } from './fixtures/local-service-sources.mjs';
import { AssetCatalogManager } from '../../src/v2/assets.mjs';
import { DataContractManager } from '../../src/v2/contracts.mjs';
import { BusinessQueryStore, DataServiceManager } from '../../src/v2/data-services.mjs';
import{sqlConditionReferences}from'../../src/v2/sql-condition-references.mjs';
const python = existsSync('.runtime/python/bin/python') ? '.runtime/python/bin/python' : 'python3', fields = ['client_id', 'holding_market_value', 'available_cash', 'total_assets', 'security_count'];
const harness = `import importlib.util,json,sys\ns=importlib.util.spec_from_file_location('worker','src/v2/worker.py');w=importlib.util.module_from_spec(s);s.loader.exec_module(w)\np=json.load(sys.stdin);print(json.dumps(w.analyze_column_lineage(p['sql'],p['context'],p['outputs']),ensure_ascii=False))`;
function analyze(sql = referenceSqlForContext('holdings-t1'), outputs = fields) { const c = getContext('holdings-t1'), metadata = { id: c.id, advisorId: c.advisorId, businessDate: c.businessDate, tables: c.tables.map(t => ({ name: t.name, columns: t.columns })) }, r = spawnSync(python, ['-c', harness], { input: JSON.stringify({ sql, context: metadata, outputs }), encoding: 'utf8', timeout: 5000, maxBuffer: 200000 }); assert.equal(r.error, undefined); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); }
test('the existing Spark-dialect parser traces nested CTE aggregates to independently expected securities fields', () => {
    const result = analyze();
    assert.equal(result.status, 'COMPLETE');
    assert.equal(result.rowSetImpactAnalyzed, false);
    assert.equal(result.schemaHash, sqlLineageSchemaHash(getContext('holdings-t1')));
    assert.equal(result.sourceSqlHash, createHash('sha256').update(referenceSqlForContext('holdings-t1')).digest('hex'));
    assert.deepEqual(Object.fromEntries(result.fields.map(f => [f.target, f.sources.map(s => `${s.table}.${s.column}`)])), { client_id: ['accounts.client_id'], holding_market_value: ['positions.market_value'], available_cash: ['cash.available_cash'], total_assets: ['cash.available_cash', 'positions.market_value'], security_count: ['positions.security_code'] });
    assert(result.fields.every(f => f.status === 'RESOLVED'));
    assert.match(result.fields[3].expression, /DECIMAL\(18, 2\)/);
});
test('CASE expression and scalar constants retain value dependencies without leaking literal values or comments', () => {
    const r = analyze("SELECT CASE WHEN market_value > 123456.78 THEN 'PRIVATE_LITERAL' ELSE 'OTHER_LITERAL' END AS category /* PRIVATE_COMMENT */ FROM positions", ['category']);
    assert.equal(r.status, 'COMPLETE');
    assert.deepEqual(r.fields[0].sources, [{ table: 'positions', column: 'market_value' }]);
    for (const secret of ['123456.78', 'PRIVATE_LITERAL', 'OTHER_LITERAL', 'PRIVATE_COMMENT'])
        assert(!JSON.stringify(r).includes(secret));
    const constant = analyze("SELECT 'PRIVATE_CONSTANT' AS total_assets", ['total_assets']);
    assert.equal(constant.fields[0].status, 'CONSTANT');
    assert.deepEqual(constant.fields[0].sources, []);
    assert(!JSON.stringify(constant).includes('PRIVATE_CONSTANT'));
});
test('unknown or ambiguous columns and mismatched output structures never produce complete lineage', () => {
    for (const [sql, outputs] of [["SELECT missing_field AS total_assets FROM positions", ['total_assets']], ["SELECT client_id FROM accounts JOIN positions ON accounts.client_id = positions.client_id", ['client_id']], ["SELECT client_id FROM accounts", ['total_assets']], ["SELECT * FROM external_table", fields]]) {
        const r = analyze(sql, outputs);
        assert.equal(r.status, 'UNAVAILABLE');
        assert.deepEqual(r.fields, []);
    }
    const rowset = analyze('SELECT COUNT(*) AS customer_count FROM accounts', ['customer_count']);
    assert.equal(rowset.status, 'PARTIAL');
    assert.equal(rowset.fields[0].status, 'UNRESOLVED');
});
test('saved lineage is bound to the exact release revision, registered schema and output fields; read does not write', t => {
    const store = new MetadataStore(':memory:'), project = 'synthetic-column-lineage';
    t.after(() => store.close());
    const seed = seedLocalServiceSource({ store, project }), analysis = analyze(), run = store.update('release_run', seed.batches[0].id, project, { columns: fields.map(name => ({ name, type: 'string' })), columnLineage: analysis });
    const read = () => publishedSqlColumnLineage({ store, project, run: store.get('release_run', run.id, project) }), before = store.db.prepare('SELECT data FROM documents ORDER BY id').all();
    let value = read();
    assert.equal(value.status, 'COMPLETE');
    assert.equal(value.revisionId, seed.revision.id);
    assert.equal(value.runId, run.id);
    assert.deepEqual(store.db.prepare('SELECT data FROM documents ORDER BY id').all(), before);
    for (const patch of [{ columnLineage: { ...analysis, sourceSqlHash: 'a'.repeat(64) } }, { columnLineage: { ...analysis, schemaHash: 'b'.repeat(64) } }, { columns: [{ name: 'different_field' }] }, { columnLineage: { ...analysis, fields: analysis.fields.map((f, i) => i === 0 ? { ...f, sources: [{ table: 'cash', column: 'unknown' }] } : f) } }]) {
        store.update('release_run', run.id, project, { ...run, ...patch });
        assert.equal(read().status, 'UNAVAILABLE');
        assert.deepEqual(read().fields, []);
    }
    store.update('release_run', run.id, project, { ...run, columnLineage: undefined });
    assert.equal(read().status, 'UNAVAILABLE');
});
test('CI and Spark packaging use the same pinned SQL parser', () => {
    const pin = readFileSync('deploy/sql-lineage-requirements.txt', 'utf8').split('\n').find(x => x.startsWith('sqlglot=='));
    assert(pin);
    assert(readFileSync('deploy/spark-worker/requirements.txt', 'utf8').split('\n').includes(pin));
});
test('contract assessment follows exact Spark and service versions and requires re-review after drift', async t => {
    const store = new MetadataStore(':memory:');
    const businessStore = new BusinessQueryStore(':memory:');
    t.after(() => { businessStore.close(); store.close(); });
    const project = 'synthetic-contract-field-impact';
    const seed = seedLocalServiceSource({ store, project });
    const analysis = analyze();
    for (const batch of seed.batches) store.update('release_run', batch.id, project, {
        columns: fields.map(name => ({ name, type: 'string' })), columnLineage: analysis,
    });
    const dataServices = new DataServiceManager({ store, businessStore, project,
        releaseRunFor: id => store.get('release_run', id, project) });
    const assets = new AssetCatalogManager({ store, project, dataServices });
    const contracts = new DataContractManager({ store, assets, project });
    const dataset = assets.detail('dataset:customer_assets_t1');
    async function publishDapi(slug, columns, runId = dataset.versionId) {
        const draft = dataServices.createDapi({ slug, name: slug, sourceReleaseRunId: runId,
            fields: columns, timeoutMs: 500, rateLimitPerMinute: 60 });
        await dataServices.test(draft.id, { clientId: 'CLIENT-001' });
        return dataServices.publish(draft.id).service;
    }
    const holdings = await publishDapi('holdings-impact', ['client_id', 'holding_market_value']);
    const totals = await publishDapi('totals-impact', ['client_id', 'total_assets']);
    const history = await publishDapi('historical-impact', ['client_id', 'holding_market_value'],
        seed.batches.find(batch => batch.id !== dataset.versionId).id);
    const xapi = dataServices.createXapi({ name: '虚构组合查询', slug: 'asset-impact', steps: [
        { alias: 'holdings', dapiId: holdings.id }, { alias: 'totals', dapiId: totals.id },
    ] });
    const contract = contracts.create({ assetId: 'fixture:positions', code: 'positions_contract',
        name: '虚构持仓契约', owner: '虚构负责人', description: '评估资产批次的字段依赖',
        compatibility: 'BACKWARD' });
    const without = name => contract.currentVersion.fields.filter(field => field.name !== name);
    const changed = contracts.assess(contract.id, { fields: without('market_value') });
    assert.equal(changed.status, 'BREAKING');
    assert.deepEqual(changed.fieldImpact.changedFields, ['market_value']);
    assert.deepEqual(changed.fieldImpact.references.find(row => row.assetId === dataset.id).fields.map(field => [field.kind, field.value]),
        [['CONDITION', 'DISTINCT'], ['OUTPUT', 'holding_market_value'], ['OUTPUT', 'total_assets']]);
    assert.deepEqual(changed.fieldImpact.references.find(row => row.assetId === 'service:' + holdings.id).fields.map(field => field.value),
        ['holding_market_value']);
    assert.deepEqual(changed.fieldImpact.references.find(row => row.assetId === 'service:' + xapi.id).fields.map(field => field.value),
        ['holdings.holding_market_value', 'totals.total_assets']);
    assert.equal(changed.fieldImpact.references.some(row => row.assetId === 'service:' + history.id), false);
    assert.equal(changed.fieldImpact.partialAssets.some(row => row.assetId === 'service:' + history.id), true);
    assert.doesNotMatch(JSON.stringify(changed.fieldImpact), /CAST|DECIMAL|PRIVATE_LITERAL/);
    const condition = contracts.assess(contract.id, { fields: without('trade_date') });
    assert.deepEqual(condition.fieldImpact.references.flatMap(row => row.fields),
        [{ sourceField: 'trade_date', kind: 'CONDITION', value: 'WHERE' }]);
    dataServices.createDapiVersion(holdings.id, { sourceReleaseRunId: dataset.versionId,
        fields: ['client_id', 'holding_market_value'], timeoutMs: 600 });
    await dataServices.test(holdings.id, { clientId: 'CLIENT-001' });
    dataServices.publish(holdings.id);
    const pinnedChild = contracts.assess(contract.id, { fields: without('market_value') });
    assert.deepEqual(pinnedChild.fieldImpact.references.find(row => row.assetId === 'service:' + xapi.id).fields.map(field => field.value),
        ['totals.total_assets']);
    assert.ok(pinnedChild.fieldImpact.partialAssets.some(row => row.assetId === 'service:' + xapi.id));
    dataServices.activate(holdings.id, holdings.publishedVersionId);
    store.update('release_run', dataset.versionId, project, { columnLineage: { ...analysis, sourceSqlHash: '0'.repeat(64) } });
    assert.throws(() => contracts.createVersion(contract.id, { assessmentId: changed.id, acknowledgeBreaking: true }),
        { code: 'CONTRACT_FIELD_IMPACT_STALE' });
    assert.equal(contracts.detail(contract.id).currentVersion.versionNumber, 1);
    const stale = contracts.assess(contract.id, { fields: without('market_value') });
    assert.deepEqual(stale.fieldImpact.references, []);
    assert.ok(stale.fieldImpact.partialAssets.some(row => row.assetId === dataset.id));
    store.update('release_run', dataset.versionId, project, { columnLineage: analysis });
    const applied = contracts.createVersion(contract.id, { assessmentId: changed.id, acknowledgeBreaking: true });
    assert.equal(applied.currentVersion.versionNumber, 2);
    assert.deepEqual(applied.assessments.find(record => record.id === changed.id).fieldImpact, changed.fieldImpact);
});
test('reachable WHERE, JOIN, GROUP and DISTINCT references trace original securities keys without claiming semantic impact',()=>{
 const r=analyze(),c=r.conditionReferences;assert.equal(c.status,'COMPLETE');assert.equal(c.semanticImpactAnalyzed,false);assert.equal(c.totalClauses,9);assert.equal(c.clauses.filter(x=>x.kind==='WHERE').length,3);assert.equal(c.clauses.filter(x=>x.kind==='GROUP_BY').length,2);assert.equal(c.clauses.filter(x=>x.kind==='JOIN_ON').length,2);assert.equal(c.clauses.filter(x=>x.kind==='DISTINCT').length,2);
 assert.deepEqual(c.clauses.filter(x=>x.kind==='WHERE').flatMap(x=>x.sources.map(s=>`${s.table}.${s.column}`)).sort(),['accounts.advisor_id','cash.trade_date','positions.trade_date']);assert(c.clauses.find(x=>x.kind==='DISTINCT'&&x.sources.some(s=>s.column==='position_id')));assert(c.clauses.filter(x=>x.kind==='JOIN_ON').every(x=>x.joinType==='LEFT'&&x.sources.length===2));
 assert(sqlConditionReferences(c,{sourceSqlHash:r.sourceSqlHash,schemaHash:r.schemaHash,tables:getContext('holdings-t1').tables}));
});
test('ranked holdings expose window partition and ordering sources alongside the deduplication filter', () => {
    const result = analyze(`
      WITH ranked AS (
        SELECT position_id, market_value, ROW_NUMBER() OVER (
          PARTITION BY client_id, position_id ORDER BY market_value DESC, security_code ASC
        ) AS rn
        FROM positions
        WHERE trade_date = 'PRIVATE_DATE'
      )
      SELECT position_id, market_value FROM ranked WHERE rn=1`, ['position_id', 'market_value']);
    const conditions = result.conditionReferences;
    assert.equal(conditions.status, 'COMPLETE');
    assert.equal(conditions.semanticImpactAnalyzed, false);
    const expected = {
        WINDOW_PARTITION: ['positions.client_id', 'positions.position_id'],
        WINDOW_ORDER: ['positions.market_value', 'positions.security_code'],
    };
    for (const [kind, sources] of Object.entries(expected)) {
        const clause = conditions.clauses.find(item => item.kind === kind);
        assert.equal(clause.scopeLabel, 'ranked');
        assert.deepEqual(clause.sources.map(source => source.table + '.' + source.column), sources);
    }
    const rankingFilter = conditions.clauses.find(item => item.kind === 'WHERE' && item.scopeLabel === '主查询');
    assert.deepEqual(rankingFilter.sources.map(source => source.column), ['client_id', 'market_value', 'position_id', 'security_code']);
    assert(!JSON.stringify(conditions).includes('PRIVATE_DATE'));
    const binding = {sourceSqlHash: result.sourceSqlHash, schemaHash: result.schemaHash, tables: getContext('holdings-t1').tables};
    const summary = sqlConditionReferences(conditions, {...binding, summary: true});
    assert.equal(summary.clauses.find(item => item.kind === 'WINDOW_ORDER').expression, undefined);
    assert.equal(summary.clauses.find(item => item.kind === 'WINDOW_ORDER').sources.length, 2);
});
test('named ranking windows recover the same keys and downstream filter as inline windows', () => {
    const query = name => `
        WITH ranked AS (
          SELECT position_id, market_value, ROW_NUMBER() OVER ${name} AS rn
          FROM positions WINDOW base_rank AS (
            PARTITION BY client_id, position_id ORDER BY market_value DESC, security_code ASC
          ), chosen AS base_rank
        )
        SELECT position_id, market_value FROM ranked WHERE rn=1`;
    for (const named of ['base_rank', '(base_rank)', 'chosen']) {
        const sql = query(named);
        const result = analyze(sql, ['position_id', 'market_value']);
        assert.equal(result.sourceSqlHash, createHash('sha256').update(sql).digest('hex'));
        const conditions = result.conditionReferences;
        assert.equal(conditions.status, 'COMPLETE');
        assert.deepEqual(conditions.clauses.find(item => item.kind === 'WINDOW_PARTITION').sources.map(c => c.column),
            ['client_id', 'position_id']);
        assert.deepEqual(conditions.clauses.find(item => item.kind === 'WINDOW_ORDER').sources.map(c => c.column),
            ['market_value', 'security_code']);
        assert.deepEqual(conditions.clauses.find(item => item.kind === 'WHERE').sources.map(c => c.column),
            ['client_id', 'market_value', 'position_id', 'security_code']);
        assert.equal(conditions.clauses.some(item => item.kind === 'WINDOW'), false);
    }
});

test('ranking requires an exact window in the same SELECT and explicit keys', () => {
    for (const sql of [
        'SELECT ROW_NUMBER() AS rn FROM positions',
        'SELECT ROW_NUMBER() OVER (PARTITION BY client_id) AS rn FROM positions',
        'SELECT ROW_NUMBER() OVER (ORDER BY position_id) AS rn FROM positions',
        'SELECT ROW_NUMBER() OVER missing AS rn FROM positions WINDOW ranking AS (PARTITION BY client_id ORDER BY position_id)',
        'SELECT ROW_NUMBER() OVER RANKING AS rn FROM positions WINDOW ranking AS (PARTITION BY client_id ORDER BY position_id)',
        'SELECT ROW_NUMBER() OVER w AS rn FROM positions WINDOW w AS (PARTITION BY client_id)',
        'SELECT ROW_NUMBER() OVER one AS rn FROM positions WINDOW one AS two, two AS one',
        'SELECT ROW_NUMBER() OVER one AS rn FROM positions WINDOW one AS two, two AS base, base AS (PARTITION BY client_id ORDER BY position_id)',
        'SELECT ROW_NUMBER() OVER w AS rn FROM positions WINDOW w AS (PARTITION BY client_id ORDER BY position_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)',
        'WITH other AS (SELECT position_id FROM positions WINDOW w AS (PARTITION BY client_id ORDER BY position_id)) SELECT ROW_NUMBER() OVER w AS rn FROM other',
    ]) {
        assert.equal(analyze(sql, ['rn']).status, 'UNAVAILABLE');
    }
    const aggregate = analyze(`
      SELECT SUM(market_value) OVER w AS amount
      FROM positions WINDOW w AS (PARTITION BY client_id ORDER BY position_id)`, ['amount']);
    assert.equal(aggregate.conditionReferences.status, 'PARTIAL');
    assert.deepEqual(aggregate.conditionReferences.clauses.map(item => [item.kind, item.status]), [['WINDOW', 'UNRESOLVED']]);
});
test('using joins, unused CTEs, nested subqueries and row-count-only conditions preserve their distinct evidence boundaries',()=>{
 const using=analyze('SELECT a.client_id FROM accounts a JOIN cash b USING (client_id)',['client_id']).conditionReferences;assert.equal(using.status,'COMPLETE');assert.deepEqual(using.clauses[0].sources,[{table:'accounts',column:'client_id'},{table:'cash',column:'client_id'}]);
 const cross=analyze('SELECT a.client_id FROM accounts a CROSS JOIN cash b',['client_id']).conditionReferences;assert.equal(cross.clauses[0].joinType,'CROSS');assert.equal(cross.clauses[0].status,'NO_COLUMN_REFERENCE');
 const unused=analyze('WITH unused AS (SELECT client_id FROM cash WHERE available_cash>2) SELECT client_id FROM accounts',['client_id']).conditionReferences;assert.equal(unused.clauses.length,0);assert.equal(unused.scopeCount,1);
 for(const sql of ['SELECT a.client_id FROM accounts a WHERE a.client_id IN (SELECT client_id FROM cash)','SELECT client_id FROM positions GROUP BY client_id HAVING COUNT(*)>1']){const c=analyze(sql,['client_id']).conditionReferences;assert.equal(c.status,'PARTIAL');assert(c.clauses.some(x=>x.status==='UNRESOLVED'));assert.equal(c.semanticImpactAnalyzed,false);}
 const literals=analyze("SELECT DISTINCT 'PRIVATE_CONDITION_VALUE' AS client_id FROM accounts WHERE advisor_id='PRIVATE_ADVISOR' /* PRIVATE_CONDITION_COMMENT */",['client_id']).conditionReferences;assert.equal(literals.status,'COMPLETE');assert(!JSON.stringify(literals).includes('PRIVATE_'));assert.equal(literals.clauses.find(c=>c.kind==='DISTINCT').status,'NO_COLUMN_REFERENCE');
});
test('condition projections bind original hashes and schema, reject malformed claims and strip expression text from repair summaries',()=>{
 const r=analyze(),binding={sourceSqlHash:r.sourceSqlHash,schemaHash:r.schemaHash,tables:getContext('holdings-t1').tables},c=r.conditionReferences;
 const summary=sqlConditionReferences(c,{...binding,summary:true});assert.equal(summary.protocol,'shuduo-sql-condition-reference-summary/v1');assert.equal(summary.clauses.length,9);assert(!JSON.stringify(summary).includes('expression'));assert(!JSON.stringify(summary).includes('scopeLabel'));assert(sqlConditionReferences(summary,{...binding,summary:true}));assert.equal(sqlConditionReferences(summary,binding),undefined);
 for(const patch of [{sourceSqlHash:'a'.repeat(64)},{schemaHash:'b'.repeat(64)},{semanticImpactAnalyzed:true},{scopeCount:0},{totalClauses:99},{clauses:[{...c.clauses[0],sources:[{table:'cash',column:'unregistered'}]}]},{clauses:c.clauses.map((x,i)=>i?x:{...x,status:'NO_COLUMN_REFERENCE'})}])assert.equal(sqlConditionReferences({...c,...patch},binding),undefined);
 const clauses=Array.from({length:100},(_,i)=>({id:`C${i+1}`,scopeId:'S1',scopeLabel:'主查询',kind:'WHERE',status:'NO_COLUMN_REFERENCE',expression:'? = ?',sources:[]})),large={...c,status:'PARTIAL',scopeCount:1,totalClauses:101,truncated:true,clauses};assert(sqlConditionReferences(large,binding));assert.equal(sqlConditionReferences({...large,status:'COMPLETE'},binding),undefined);assert.equal(sqlConditionReferences({...large,scopeCount:0},binding),undefined);
 const store=new MetadataStore(':memory:'),project='synthetic-condition-binding';try{const seed=seedLocalServiceSource({store,project}),run=store.update('release_run',seed.batches[0].id,project,{columns:fields.map(name=>({name,type:'string'})),columnLineage:{...r,conditionReferences:{...c,sourceSqlHash:'a'.repeat(64)}}}),value=publishedSqlColumnLineage({store,project,run});assert.equal(value.status,'COMPLETE');assert.equal(value.fields.length,5);assert.equal(value.conditionReferences.status,'UNAVAILABLE');}finally{store.close();}
});
