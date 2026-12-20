import { expect, test } from 'vitest';
// 与业务代码一致按需引入（echarts/core + 用到的图表/组件/渲染器），不拉全量包
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { resolveChartColors } from './chartColor';
import { LIGHT, DARK } from './tokens';
import contrastLib from '../../../backend/scripts/lib/contrast';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { parse } from '@babel/parser';
// This SSR test checks paint color, not glyph geometry; real-browser screenshots check layout.
// Supply text metrics so jsdom does not attempt its unavailable native canvas implementation.
echarts.use([LineChart, GridComponent, SVGRenderer]);
echarts.setPlatformAPI({ measureText: text => ({ width: String(text).length * 8 }) });
const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
function renderedAxisColor(theme, optionTransform = x => x) {
  document.documentElement.dataset.theme=theme;
  const option=optionTransform(resolveChartColors({
    grid:{top:40,bottom:40,left:60,right:40},
    xAxis:{type:'category',data:['一','二']},
    yAxis:{type:'value',name:'金额 / 万元'},
    series:[{type:'line',data:[1,2]}],
  }));
  const chart=echarts.init(null,null,{renderer:'svg',ssr:true,width:480,height:300});
  try{
    chart.setOption(option);
    const doc=new DOMParser().parseFromString(chart.renderToSVGString(),'image/svg+xml');
    const label=[...doc.querySelectorAll('text')].find(e=>e.textContent==='金额 / 万元');
    expect(label).toBeTruthy();
    return label.getAttribute('fill');
  }finally{chart.dispose();}
}
test('rendered canvas-equivalent axis names use readable text colors, never line colors',()=>{
  for(const [name,tokens] of [['light',LIGHT],['dark',DARK]]){
    const color=renderedAxisColor(name);
    expect(color.toUpperCase()).toBe((name === 'dark' ? tokens.dim : tokens.faint).toUpperCase());
    expect(contrastLib.contrast(rgb(color),rgb(tokens.panel))).toBeGreaterThanOrEqual(4.5);
  }
});
test('original missing nameTextStyle reproduces the actual low contrast in SVG rendering',()=>{
  const color=renderedAxisColor('light',option=>{delete option.yAxis.nameTextStyle;return option;});
  expect(contrastLib.contrast(rgb(color),rgb(LIGHT.panel))).toBeLessThan(3);
});
test('ASO inverse rank-axis title is placed beside the axis, not on the first date label',()=>{
  const source=fs.readFileSync(path.resolve('src/components/aso/AsoKeywordAnalysisTab.js'),'utf8');
  let callback;
  const visit=node=>{
    if(!node||typeof node!=='object')return;
    if(node.type==='VariableDeclarator'&&node.id?.name==='historyOption')callback=node.init.arguments[0];
    for(const value of Object.values(node))if(Array.isArray(value))value.forEach(visit);else if(value&&typeof value==='object')visit(value);
  };
  visit(parse(source,{sourceType:'module',plugins:['jsx']}));
  expect(callback).toBeTruthy();
  const actual=vm.runInNewContext('('+source.slice(callback.start,callback.end)+')()',{
    historyPoints:[{date:'2026-09-13',rank:1},{date:'2026-09-14',rank:1}],
  });
  expect(actual.yAxis.nameLocation).toBe('middle');
  const chart=echarts.init(null,null,{renderer:'svg',ssr:true,width:680,height:320});
  try{
    chart.setOption(resolveChartColors(JSON.parse(JSON.stringify(actual))));
    const svg=new DOMParser().parseFromString(chart.renderToSVGString(),'image/svg+xml');
    const label=[...svg.querySelectorAll('text')].find(e=>e.textContent==='排名');
    expect(label).toBeTruthy();
    const transform=label.getAttribute('transform');
    expect(transform).toMatch(/^matrix\(/);
    const values=transform.match(/-?[\d.]+/g).map(Number);
    expect(Math.abs(values[0])).toBeLessThan(.001);
    expect(Math.abs(values[3])).toBeLessThan(.001);
    expect(Math.abs(values[1])).toBe(1);
    expect(Math.abs(values[2])).toBe(1);
    expect(values[4]).toBeLessThan(40);
    expect(values[5]).toBeGreaterThan(40);
    expect(values[5]).toBeLessThan(250);
  }finally{chart.dispose();}
});
