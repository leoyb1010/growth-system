const test=require('node:test');const assert=require('node:assert/strict');const fs=require('fs');const path=require('path');
const parser=require('../../frontend/node_modules/@babel/parser');
const generate=require('../../frontend/node_modules/@babel/generator').default;
const {execFileSync}=require('node:child_process');
function annualModalReachable(source){
  const ast=parser.parse(source,{sourceType:'module',plugins:['jsx']});let found=0;
  function walk(node,ancestors=[]){
    if(!node||typeof node!=='object')return;
    if(node.type==='JSXElement'){
      const open=node.openingElement.attributes.find(a=>a.name?.name==='open');
      if(open?.value?.expression?.name==='annualModalVisible'){
        found++;
        const blocked=ancestors.filter(a=>a.type==='ConditionalExpression'&&/\bmainTab\b/.test(generate(a.test).code));
        assert.equal(blocked.length,0,'annual modal must be mounted outside mainTab branches, otherwise its button cannot open it');
      }
    }
    for(const [key,value]of Object.entries(node))if(!['loc','start','end','comments','tokens'].includes(key)){
      if(Array.isArray(value))value.forEach(v=>walk(v,[...ancestors,node]));else if(value&&typeof value==='object')walk(value,[...ancestors,node]);
    }
  }
  walk(ast);assert.equal(found,1,'exactly one annual modal must remain available');
}
test('annual KPI modal stays reachable while annual tab is selected',()=>{
  const source=process.env.UI_KPI_GUARD_REF?execFileSync('git',['show',`${process.env.UI_KPI_GUARD_REF}:frontend/src/pages/KpiPage.js`],{cwd:path.resolve(__dirname,'../..'),encoding:'utf8'}):fs.readFileSync(path.resolve(__dirname,'../../frontend/src/pages/KpiPage.js'),'utf8');
  annualModalReachable(source);
});
test('reachability guard self-proof rejects the original misplaced else-branch shape',()=>{
  assert.throws(()=>annualModalReachable("function X(){return <>{mainTab==='annual'?<button/>:<><Modal open={annualModalVisible}/></>}</>}"),/outside mainTab/);
  assert.throws(()=>annualModalReachable('function X(){return <div/>}'),/exactly one/);
});
