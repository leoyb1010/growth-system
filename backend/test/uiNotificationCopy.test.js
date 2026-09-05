const test=require('node:test');const assert=require('node:assert/strict');const fs=require('fs');const path=require('path');
const {execFileSync}=require('node:child_process');const root=path.resolve(__dirname,'../..');
function current(file){return fs.readFileSync(path.join(root,file),'utf8');}
function assertOnboardingCopy(source){
  for(const promise of ['重要告警实时推送','测试消息已发到你的 POPO','通知通道已生效','保存并开通'])assert.ok(!source.includes(promise),`onboarding must not promise ${promise}`);
  assert.match(source,/普通成员默认仅收站内通知/);assert.match(source,/填写邮箱不会自动订阅/);assert.match(source,/保存邮箱不会发送测试或欢迎消息/);
}
test('notification email onboarding describes default-deny subscription and no auto-send',()=>{
  const source=process.env.UI_NOTICE_GUARD_REF?execFileSync('git',['show',`${process.env.UI_NOTICE_GUARD_REF}:frontend/src/components/Layout.js`],{cwd:root,encoding:'utf8'}):current('frontend/src/components/Layout.js');
  assertOnboardingCopy(source);
});
test('Web and iOS subscription copy states daily cap, working hours, channel authorization and no test delivery',()=>{
  for(const file of ['frontend/src/components/NotificationCenter.js','ios/GrowthApp/Sources/Features/Notifications/NotificationInboxView.swift']){
    const source=current(file);assert.match(source,/默认仅站内/);assert.match(source,/最多一条/);assert.match(source,/09:00–18:00/);assert.match(source,/外部渠道.{0,4}需单独授权/);assert.match(source,/不.{0,5}发.{0,3}测试/);
  }
});
test('copy guard self-proof rejects the old automatic-enrollment promise',()=>{
  assert.throws(()=>assertOnboardingCopy('保存并开通；重要告警实时推送'),/must not promise/);
});
