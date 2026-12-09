'use strict';
const path=require('node:path');
// GUI command catalog, based on rental-setup CLI v3.0.1. No shell commands.
// This module is an implementation starting point, not authorization or Firebase validation.
const fields = {
  student: {label:'학생 ID (7자리)', type:'text', pattern:'^[0-9]{7}$'},
  query: {label:'이름 또는 학생 ID',type:'text'},
  grade: {label:'학년',type:'select', choices:['1','2','3']},
  name: {label:'이름',type:'text'},
  roster: {label:'학생 명단 JSON',type:'file'},
  journal: {label:'기존 발급 기록 JSON',type:'file'},
  'initial-password':{label:'초기 비밀번호 (비우면 자동 발급)',type:'password'},
  activate:{label:'공통 비밀번호 발급과 동시에 활성화',type:'boolean'},
  concurrency:{label:'동시 처리 수',type:'select',choices:Array.from({length:10},(_,i)=>String(i+1))},
  domain:{label:'승인 도메인 (호스트명만)',type:'text'},
  location:{label:'Firestore 위치',type:'text'},
  'app-id':{label:'Firebase 웹 앱 ID',type:'text'},
  ruleset:{label:'이전 Ruleset ID',type:'text'},
  category:{label:'카테고리',type:'text'},
  number:{label:'물품 번호',type:'text',pattern:'^[0-9]{1,4}$'},
  id:{label:'물품 문서 ID',type:'text'},
  file:{label:'물품 JSON',type:'file'},
  email:{label:'관리자 이메일',type:'text'},
};
const catalog={};
function add(group,key,label,write=false,required=[],optional=[],positional=false,advanced=false){
  if(Object.hasOwn(catalog,key)) throw Error('Duplicate command');
  catalog[key]={group,key,label,write,required,optional,positional,advanced};
}
const S='학생 관리',F='Firebase 초기 설정',A='관리자',P='물품 및 대여',M='점검 및 유지보수',Y='학년도 갱신';
add(M,'help','명령어 도움말');
add(M,'private-path','개인 작업 폴더 위치');
add(M,'audit','감사 로그 위치');
add(M,'doctor','학생 계정 정합성 점검');
add(S,'list','학생 목록 및 검색',false,[],['query','grade']);
add(S,'show','학생 상세 조회',false,[],[],true);
add(S,'register','학생 일괄 등록',true,['roster'],['journal','initial-password','activate']);
add(S,'add','학생 개별 등록',true,['name'],['grade','initial-password','activate'],true);
add(S,'edit','학생 이름·학년 수정',true,[],['name','grade','concurrency'],true);
add(S,'reset','학생 비밀번호 초기화',true,[],['initial-password','concurrency'],true);
add(S,'reset-all','전체 학생 비밀번호 초기화',true,[],['initial-password','concurrency'],false,true);
for(const [cmd,label] of [['enable','활성화'],['disable','비활성화'],['delete','Auth 계정 삭제'],['purge','보관 프로필 제거']]){
  add(S,cmd,`학생 ${label}`,true,[],['concurrency'],true,cmd==='purge');
  add(S,`${cmd}-all`,`전체 학생 ${label}`,true,[],['concurrency'],false,true);
}
add(Y,'sync','기존 학생 명단 갱신',true,['roster'],['concurrency']);
add(F,'setup-status','Firebase 구축 상태');
add(F,'setup','Firebase 통합 설정',true,[],['domain']);
add(F,'db-create','Firestore DB 생성',true,['location']);
add(F,'auth-config','이메일 인증 및 승인 도메인',true,[],['domain']);
add(F,'web-apps','웹 앱 목록');
add(F,'web-app-create','웹 앱 생성',true,['name']);
add(F,'web-config','웹 배포용 환경변수 조회',false,[],['app-id']);
add(M,'rules-status','Rules 상태 및 해시 비교');
add(M,'rules-deploy','Rules 배포',true);
add(M,'rules-rollback','Rules 복원',true,['ruleset'],[],false,true);
add(M,'indexes-status','인덱스 상태');
add(M,'indexes-deploy','인덱스 배포',true);
add(M,'inventory-init','재고 정합성 검사 및 복구',true,[],[],false,true);
add(P,'products-list','물품 목록');
add(P,'products-add','물품 개별 등록',true,['category','name','number']);
add(P,'products-import','물품 일괄 등록',true,['file']);
add(P,'products-edit','물품 정보 수정',true,['id'],['category','name','number']);
add(P,'products-enable','물품 활성화',true,['id']);
add(P,'products-disable','물품 비활성화',true,['id']);
add(P,'rentals-summary','대여 상태별 건수');
add(A,'admins-list','웹 관리자 목록');
add(A,'admin-add','웹 관리자 생성',true,['email','name']);
add(A,'admin-grant','기존 계정에 웹 관리자 권한 부여',true,['email','name']);
add(A,'admin-revoke','웹 관리자 권한 회수',true,['email']);
function buildArgs({project,command,values={},apply=false}){
  if(typeof project!=='string'||!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)||project.startsWith('demo-'))throw Error('프로젝트 ID를 확인하세요.');
  if(typeof command!=='string'||!Object.hasOwn(catalog,command))throw Error('지원하지 않는 명령어입니다.');
  if(typeof apply!=='boolean')throw Error('잘못된 실행 모드');
  const c=catalog[command];
  if(apply&&!c.write)throw Error('조회 명령에는 적용 모드가 없습니다.');
  if(!values||typeof values!=='object'||Array.isArray(values))throw Error('잘못된 입력');
  const allowed=[...c.required,...c.optional,...(c.positional?['student']:[])];
  if(Object.keys(values).some(k=>!allowed.includes(k)))throw Error('지원하지 않는 옵션');
  const out=['--project',project,command];
  const present=k=>Object.hasOwn(values,k)&&values[k]!==undefined&&values[k]!==null&&values[k]!==''&&values[k]!==false;
  const checkValue=k=>{
    const v=values[k],f=fields[k];
    if(f.type==='boolean'){if(v!==true)throw Error('잘못된 선택');return;}
    if(typeof v!=='string'||v.length>4096||/[\x00-\x1f\x7f]/.test(v)||!v.trim())throw Error(`${f.label}: 입력 오류`);
    if(f.choices&&!f.choices.includes(v))throw Error(`${f.label}: 선택 오류`);
    if(f.pattern&&!new RegExp(f.pattern).test(v))throw Error(`${f.label}: 형식 오류`);
    if(k==='number'&&Number(v)<1)throw Error('물품 번호는 1 이상이어야 합니다.');
    if(k==='initial-password'&&(v.length<6||v.length>128))throw Error('비밀번호는 6~128자로 입력하세요.');
    if(f.type==='file'&&!(path.isAbsolute(v)||path.win32.isAbsolute(v)))throw Error(`${f.label}: 파일 선택을 사용하세요.`);
  };
  for(const k of [...c.required,...(c.positional?['student']:[])])if(!present(k))throw Error(`${fields[k].label}: 필수 입력`);
  if(c.positional){checkValue('student');out.push(values.student);}
  for(const k of [...c.required,...c.optional])if(present(k)){
    checkValue(k);if(fields[k].type==='boolean')out.push(`--${k}`);else out.push(`--${k}=${values[k]}`);
  }
  if(command==='edit'&&!['name','grade'].some(present))throw Error('수정할 항목을 선택하세요.');
  if(command==='products-edit'&&!['name','category','number'].some(present))throw Error('수정할 항목을 선택하세요.');
  if(present('activate')&&!present('initial-password'))throw Error('활성화하려면 초기 비밀번호가 필요합니다.');
  if(apply)out.push('--apply');
  return out;
}
module.exports={fields,catalog,commands:catalog,buildArgs};
