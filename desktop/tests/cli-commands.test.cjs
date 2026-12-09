'use strict';
const assert=require('node:assert/strict');const {test}=require('node:test');const {catalog,buildArgs}=require('../main/commands.cjs');
const {parse:parseCore}=require('../../bin/rental-setup.cjs');const {parsePlatform}=require('../../bin/platform.cjs');
const {CORE_COMMAND_NAMES}=require('../../bin/rental-setup.cjs');const {COMMANDS:PLATFORM_COMMANDS}=require('../../bin/platform.cjs');
const project='ohsung-rental';
test('catalog set equals the actual core and Firebase platform parser sets',()=>assert.deepEqual(Object.keys(catalog).sort(),[...CORE_COMMAND_NAMES,...Object.keys(PLATFORM_COMMANDS)].sort()));
test('read-only command',()=>assert.deepEqual(buildArgs({project,command:'list',values:{grade:'1'}}),['--project',project,'list','--grade=1']));
test('write modes differ only by apply',()=>{const request={project,command:'register',values:{roster:'C:\\Users\\User\\학생 명단.json',activate:true,'initial-password':'123456'}};assert.deepEqual(buildArgs({...request,apply:true}),[...buildArgs(request),'--apply']);});
test('all commands build with minimum valid arguments and reject apply on reads',()=>{
const sample={student:'2600001',name:'테스트',grade:'1',roster:'/tmp/students.json',journal:'/tmp/journal.json','initial-password':'test1234',activate:true,concurrency:'5',query:'가상',domain:'example.test',location:'asia-northeast3','app-id':'1:123:web:abc',ruleset:'ruleset123',category:'우산',number:'1',id:'product1',file:'/tmp/products.json',email:'admin@example.test'};
for(const c of Object.values(catalog)){const keys=[...c.required,...c.optional,...(c.positional?['student']:[])];const values=Object.fromEntries(keys.map(k=>[k,sample[k]]));assert.doesNotThrow(()=>buildArgs({project,command:c.key,values}));if(c.write)assert.equal(buildArgs({project,command:c.key,values,apply:true}).at(-1),'--apply');else assert.throws(()=>buildArgs({project,command:c.key,values,apply:true}));}
});
test('all 44 catalog entries are accepted by their real CLI parser with matching read/write mode',()=>{
const sample={student:'2600001',name:'가상 사용자',grade:'1',roster:'/tmp/students.json',journal:'/tmp/journal.json','initial-password':'TestPass123!',activate:true,concurrency:'5',query:'가상',domain:'example.test',location:'asia-northeast3','app-id':'1:123:web:abc',ruleset:'ruleset123',category:'가상 물품',number:'1',id:'product1',file:'/tmp/products.json',email:'admin@example.test'};
for(const command of Object.keys(catalog)){
 const values=Object.fromEntries([...catalog[command].required,...catalog[command].optional,...(catalog[command].positional?['student']:[])].map(k=>[k,sample[k]]));
 const parse=args=>parsePlatform(args)??parseCore(args);
 const args=buildArgs({project,command,values}).slice(2);
 assert.equal(parse(args).cmd,command,`${command} should parse`);
 if(catalog[command].write){
  assert.equal(parse(buildArgs({project,command,values,apply:true}).slice(2)).o.apply,true,`${command} should accept --apply`);
 }else assert.throws(()=>parse([...args,'--apply']),`${command} must remain read-only`);
}
});
test('reject unknown command/options, malformed values and missing required input',()=>{for(const request of [{command:'exec'},{command:'__proto__'},{command:'list',values:{apply:true}},{command:'show',values:{student:'bad'}},{command:'register'},{command:'edit',values:{student:'2600001'}},{command:'products-edit',values:{id:'abc'}},{command:'register',values:{roster:'students.json',activate:true}},{command:'list',values:{grade:'4'}},{command:'list',values:{query:'x\ny'}}])assert.throws(()=>buildArgs({project,...request}));});
test('argument starting with a dash stays an option value',()=>assert.deepEqual(buildArgs({project,command:'list',values:{query:'--apply'}}),['--project',project,'list','--query=--apply']));
