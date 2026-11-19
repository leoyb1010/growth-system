const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const parser = require('../../frontend/node_modules/@babel/parser');
const generate = require('../../frontend/node_modules/@babel/generator').default;
const ROOT = path.resolve(__dirname, '../..');
const PAGES = ['DashboardPage','TodayPage','WeekPage','ForecastPage','KpiPage','ProjectPage','MonthlyTaskPage','AchievementPage','WeeklyReportPage','DataEntryPage','UserPage','DepartmentPage','AuditLogPage','CpsPage','AsoPage','AgentAdminPage','LoginPage','PerformancePage'];
const code = node => generate(node, { compact: true, comments: false }).code;
function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  if (node.type) fn(node);
  for (const [k, value] of Object.entries(node)) if (!['loc','start','end','extra','comments','tokens'].includes(k)) {
    if (Array.isArray(value)) value.forEach(n => walk(n, fn)); else if (value && typeof value === 'object') walk(value, fn);
  }
}
function sourceContract(source) {
  const tree = parser.parse(source, { sourceType:'module', plugins:['jsx'] });
  const api = [], fields = [], routes = [];
  walk(tree, node => {
    if (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression' && ['api','cpsApi','asoApi','aiApi'].includes(node.callee.object?.name)) api.push(code(node));
    if (node.type === 'JSXOpeningElement') {
      const name=code(node.name);
      if(name==='Form.Item') { const attr=node.attributes.find(a=>a.name?.name==='name'); if(attr) fields.push(code(attr.value)); }
      if(name==='Route') for(const attr of node.attributes) if(['path','index'].includes(attr.name?.name)) routes.push(`${attr.name.name}:${attr.value?code(attr.value):true}`);
    }
  });
  return { api:api.sort(), fields:fields.sort(), routes:routes.sort() };
}
function filesIn(dir) {
  return fs.readdirSync(path.join(ROOT,dir),{withFileTypes:true}).flatMap(e=>e.isDirectory()?filesIn(`${dir}/${e.name}`):[`${dir}/${e.name}`]);
}
function collect() {
  const files = ['frontend/src/App.js', 'frontend/src/services/notificationApi.js', ...PAGES.map(p=>`frontend/src/pages/${p}.js`), ...filesIn('frontend/src/components').filter(p=>/\.(jsx|js)$/.test(p) && !/\.test\.|PrivateRoute|[Aa]rchive/.test(p))];
  const frontend = Object.fromEntries(files.map(f=>[f,sourceContract(fs.readFileSync(path.join(ROOT,f),'utf8'))]));
  const backendFiles = ['backend/src/controllers','backend/src/middleware','backend/src/routes','backend/src/models','backend/src/services','backend/config'].flatMap(filesIn)
    .filter(f=>f.endsWith('.js') && !/[Aa]rchive|[Pp]rivate|[Hh]ighIntent/.test(f) && !f.endsWith('/emailService.js'));
  const backend = Object.fromEntries(backendFiles.map(f=>[f,crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT,f))).digest('hex')]));
  const emailAst=parser.parse(fs.readFileSync(path.join(ROOT,'backend/src/services/emailService.js'),'utf8'),{sourceType:'script'});
  const emailLogic={};walk(emailAst,n=>{if(n.type==='FunctionDeclaration'&&n.id?.name!=='renderBasicEmail')emailLogic[n.id.name]=crypto.createHash('sha256').update(code(n)).digest('hex')});
  return { frontend, backend, emailLogic };
}
module.exports = { collect, sourceContract };
if(require.main===module) process.stdout.write(JSON.stringify(collect(),null,2));
