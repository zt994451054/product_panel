// Tests for the panel state tool. Run: node --test tools/test/panel.test.mjs
// Every test builds a throwaway git repository, so nothing here touches the real panel state.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../panel.mjs'

const here = import.meta.dirname
const NOW = '2026-11-20T12:00:00+08:00'

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'panel-test-'))
  mkdirSync(join(root, 'state', 'defs'), { recursive: true })
  cpSync(join(here, '..', '..', 'state', 'defs', 'config-items.json'), join(root, 'state', 'defs', 'config-items.json'))
  const g = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 'tester'); g('config', 'user.email', 'tester@example.invalid')
  const p = (...argv) => run(argv, { root, env: { PANEL_NOW: NOW } })
  const ok = (...argv) => { const r = p(...argv); assert.equal(r.code, 0, r.out); return r.out }
  const no = (pattern, ...argv) => { const r = p(...argv); assert.equal(r.code, 1, 'expected a refusal, got: ' + r.out); assert.match(r.out, pattern); return r.out }
  const state = () => JSON.parse(ok('status', '--json'))
  const commit = (msg) => { g('add', '-A'); g('commit', '-q', '-m', msg) }
  return { root, g, p, ok, no, state, commit }
}

/** Initialized project: three members, every blocking config item confirmed. */
function ready() {
  const r = repo()
  r.ok('init', '--name', '约见', '--type', 'new', '--timezone', 'Asia/Shanghai', '--by', 'xiaolin', '--at', '2026-08-20T09:00')
  for (const [id, name, role, d] of [['xiaolin', '小林', '产品经理', 'product'], ['azhe', '阿哲', '研发', 'engineering'], ['zhouzhou', '周周', '测试', 'testing']])
    r.ok('member', 'add', '--id', id, '--name', name, '--role', role, '--domains', d, '--by', 'xiaolin', '--at', '2026-08-20T09:10')
  for (const item of ['product_info', 'design_system', 'repos', 'tech_arch', 'local_dev', 'environments', 'ops_profile'])
    r.ok('config', 'set', '--item', item, '--status', 'confirmed', '--quote', '确认', '--by', 'xiaolin', '--at', '2026-08-20T10:00')
  return r
}
const OWNERS = ['--product', 'xiaolin', '--engineering', 'azhe', '--testing', 'zhouzhou']
const rawVersion = (r, v, at, extra = []) => r.ok('version', 'new', '--version', v, '--goal', '目标', ...OWNERS, '--by', 'xiaolin', '--at', at, ...extra)
// Creating a version also settles the "version and owners" config item, which can only be confirmed once a version exists.
const newVersion = (r, v, at, extra = []) => { const out = rawVersion(r, v, at, extra); r.ok('config', 'set', '--item', 'version_owners', '--status', 'confirmed', '--quote', '确认', '--by', 'xiaolin', '--at', '2026-08-20T10:00'); return out }
/** Register one confirmed P0 requirement item, which the requirements gate asks for. */
// What the cockpit lists as waiting for someone, as "kind：title" lines.
const inbox = (r) => { r.ok('render'); return JSON.parse(readFileSync(join(r.root, 'cockpit.html'), 'utf8').match(/const DATA = (\{.*\});\n/)[1]).inbox.map((i) => `${i.kind}：${i.title}（${i.who.join('、')}）`).join('\n') }
function feat(r, v, at) {
  const id = r.ok('item', 'add', '--version', v, '--name', '预约时段', '--priority', 'P0', '--by', 'ai', '--at', at).match(/编号：(\S+?)（/)[1]
  r.ok('item', 'confirm', '--version', v, '--item', id, '--quote', '确认', '--by', 'xiaolin', '--at', at)
  return id
}
/** Enter a stage, pass its gate, sign it off. `d` is the day in 2026-10. */
function pass(r, v, stage, d, signer = 'xiaolin') {
  const at = (h) => `2026-10-${String(d).padStart(2, '0')}T${h}:00`
  r.ok('stage', 'enter', '--version', v, '--stage', stage, '--by', 'ai', '--at', at('09'))
  const ver = r.state().versions.find((x) => x.id === v)
  if (stage === 'requirements' && !ver.items.length) feat(r, v, at('10'))
  // The test-design gate wants a case for every item; the test gate wants every case passed.
  if (stage === 'test_design') {
    for (const it of ver.items.filter((x) => x.status !== 'dropped' && !ver.cases.some((t) => t.items.includes(x.id)))) r.ok('case', 'add', '--version', v, '--title', '正常预约', '--priority', 'P0', '--type', 'api', '--items', it.id, '--by', 'ai', '--at', at('10'))
    if (!ver.reviews.some((x) => x.stage === 'test_design' && x.at >= ver.current.since)) r.ok('review', 'add', '--version', v, '--stage', 'test_design', '--perspective', '测试', '--reviewer', 'agent:独立会话', '--verdict', 'pass', '--by', 'ai', '--at', at('11'))
    if (!ver.items.length && !ver.cases.length) r.ok('case', 'add', '--version', v, '--title', '修复点回归', '--priority', 'P0', '--type', 'api', '--note', '热修复的回归', '--by', 'ai', '--at', at('12'))
  }
  // The release gate wants every production acceptance case accepted by a person.
  if (stage === 'release') {
    if (!ver.cases.some((t) => t.type === 'acceptance')) r.ok('case', 'add', '--version', v, '--type', 'acceptance', '--title', '线上完成预约', '--priority', 'P0', '--source', ver.cases[0].id, '--by', 'ai', '--at', at('10'))
    for (const t of r.state().versions.find((x) => x.id === v).cases.filter((t) => t.type === 'acceptance' && !['accepted', 'waived'].includes(t.status))) {
      r.ok('case', 'result', '--version', v, '--case', t.id, '--result', 'pass', '--actual', '线上预约成功', '--by', 'ai', '--at', at('11'))
      r.ok('case', 'accept', '--version', v, '--case', t.id, '--quote', '这条过', '--by', signer, '--at', at('12'))
    }
  }
  const todo = ['dev', 'test'].includes(stage) ? ver.cases.filter((t) => t.type !== 'acceptance' && !['pass', 'waived'].includes(t.status)).map((t) => t.id) : []
  if (todo.length) r.ok('case', 'result', '--version', v, '--case', todo.join(','), '--result', 'pass', '--actual', '接口返回 200', '--by', 'ai', '--at', at('13'))
  r.ok('stage', 'check', '--version', v, '--stage', stage, '--check', '条件|ok|依据|manual', '--by', 'ai', '--at', at('15'))
  r.ok('stage', 'request', '--version', v, '--stage', stage, '--to', signer, '--summary', '摘要', '--by', 'ai', '--at', at('16'))
  // The summary went to one person; another owner signing has not been shown it.
  if (stage === 'requirements' && signer === 'xiaolin') r.no(/签收请求是发给 xiaolin 的，不是 azhe.*stage request --to azhe/, 'stage', 'complete', '--version', v, '--stage', stage, '--signer', 'azhe', '--quote', '可以', '--by', 'ai', '--at', at('17'))
  r.ok('stage', 'complete', '--version', v, '--stage', stage, '--signer', signer, '--quote', '可以', '--by', 'ai', '--at', at('17'))
}

test('factory state is uninitialized and refuses versions', () => {
  const r = repo()
  assert.match(r.ok('status'), /项目未初始化/)
  r.no(/还没有初始化/, 'version', 'new', '--version', 'v1.0.0', '--goal', 'x', ...OWNERS, '--by', 'xiaolin')
})

test('L0 and L1 config items gate versions and stages', () => {
  const r = repo()
  r.ok('init', '--name', 'P', '--type', 'new', '--timezone', 'Asia/Shanghai', '--by', 'xiaolin', '--at', '2026-08-20T09:00')
  for (const id of ['xiaolin', 'azhe', 'zhouzhou']) r.ok('member', 'add', '--id', id, '--name', id, '--role', 'r', '--domains', 'product', '--by', 'xiaolin', '--at', '2026-08-20T09:10')
  r.no(/产品基本信息/, 'version', 'new', '--version', 'v1.0.0', '--goal', 'x', ...OWNERS, '--by', 'xiaolin')
  r.ok('config', 'set', '--item', 'product_info', '--status', 'confirmed', '--quote', '对', '--by', 'xiaolin')
  r.no(/不能暂不填/, 'config', 'set', '--item', 'version_owners', '--status', 'skipped', '--note', 'x', '--by', 'xiaolin')
  r.no(/还没有任何版本/, 'config', 'set', '--item', 'version_owners', '--status', 'confirmed', '--quote', '对', '--by', 'xiaolin')
  rawVersion(r, 'v1.0.0', '2026-10-01T09:00')
  r.no(/不是在册成员/, 'config', 'set', '--item', 'version_owners', '--status', 'confirmed', '--quote', '对', '--by', 'ai')
  r.no(/版本与负责人/, 'stage', 'enter', '--version', 'v1.0.0', '--stage', 'requirements', '--by', 'ai')
  r.ok('config', 'set', '--item', 'version_owners', '--status', 'confirmed', '--quote', '对', '--by', 'xiaolin')
  pass(r, 'v1.0.0', 'requirements', 2)
  r.no(/设计系统/, 'stage', 'enter', '--version', 'v1.0.0', '--stage', 'design', '--by', 'ai')
})

test('standard flow: order, gate check and signer are enforced', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  r.no(/下一个阶段是「需求分析」/, 'stage', 'enter', '--version', 'v1.0.0', '--stage', 'design', '--by', 'ai')
  r.ok('stage', 'enter', '--version', 'v1.0.0', '--stage', 'requirements', '--by', 'ai', '--at', '2026-10-02T09:00')
  feat(r, 'v1.0.0', '2026-10-02T10:00')
  r.no(/门控核对/, 'stage', 'complete', '--version', 'v1.0.0', '--stage', 'requirements', '--signer', 'xiaolin', '--quote', '好', '--by', 'ai')
  assert.match(r.ok('stage', 'check', '--version', 'v1.0.0', '--stage', 'requirements', '--check', 'P0 已确认|no|还有 2 条草稿|script', '--by', 'ai', '--at', '2026-10-03T09:00'), /门控未通过/)
  r.no(/没有通过/, 'stage', 'complete', '--version', 'v1.0.0', '--stage', 'requirements', '--signer', 'xiaolin', '--quote', '好', '--by', 'ai')
  r.ok('stage', 'check', '--version', 'v1.0.0', '--stage', 'requirements', '--check', 'P0 已确认|ok|全部已确认|script', '--by', 'ai', '--at', '2026-10-04T09:00')
  r.no(/请求签收/, 'stage', 'complete', '--version', 'v1.0.0', '--stage', 'requirements', '--signer', 'xiaolin', '--quote', '好', '--by', 'ai')
  r.ok('stage', 'request', '--version', 'v1.0.0', '--stage', 'requirements', '--to', 'xiaolin', '--summary', '摘要', '--by', 'ai', '--at', '2026-10-04T10:00')
  r.no(/不是在册成员/, 'stage', 'complete', '--version', 'v1.0.0', '--stage', 'requirements', '--signer', 'nobody', '--quote', '好', '--by', 'ai')
  r.no(/缺少 --quote/, 'stage', 'complete', '--version', 'v1.0.0', '--stage', 'requirements', '--signer', 'xiaolin', '--by', 'ai')
  r.ok('stage', 'complete', '--version', 'v1.0.0', '--stage', 'requirements', '--signer', 'xiaolin', '--quote', '需求没问题', '--by', 'ai', '--at', '2026-10-05T10:00')
  const v = r.state().versions[0]
  assert.equal(v.stages[0].state, 'done'); assert.equal(v.stages[0].days, 3); assert.equal(v.current, null); assert.equal(v.next.stage, 'design')
  assert.match(r.ok('status'), /待进入产品设计/)
})

test('hotfix flow starts at tech and has five stages', () => {
  const r = ready()
  r.no(/还没有已发布的版本/, 'version', 'new', '--version', 'v1.0.1', '--flow', 'hotfix', '--fixes', 'PROD-003', '--goal', 'x', ...OWNERS, '--by', 'xiaolin')
  r.ok('deploy', '--env', 'production', '--action', 'baseline', '--versions', 'v1.0.0', '--by', 'ai', '--at', '2026-09-01T09:00')
  r.no(/热修复流程只用于/, 'version', 'new', '--version', 'v2.0.0', '--flow', 'hotfix', '--kind', 'major', '--goal', 'x', ...OWNERS, '--by', 'xiaolin')
  r.no(/补丁号/, 'version', 'new', '--version', 'v1.1.0', '--flow', 'hotfix', '--fixes', 'PROD-003', '--goal', 'x', ...OWNERS, '--by', 'xiaolin')
  r.no(/热修复流程只用于/, 'version', 'new', '--version', 'v1.0.1', '--flow', 'hotfix', '--goal', 'x', ...OWNERS, '--by', 'xiaolin')
  // What a hotfix fixes has to be registered, and how to handle it is a person's decision.
  r.no(/生产缺陷 PROD-003 没有登记/, 'version', 'new', '--version', 'v1.0.1', '--flow', 'hotfix', '--fixes', 'PROD-003', '--goal', 'x', ...OWNERS, '--by', 'xiaolin')
  const PO = ['prod', 'open', '--title', 'Safari 上取消按钮不显示', '--severity', 'P1', '--by', 'ai']
  r.no(/没有 v0\.9\.0 上过生产的记录/, ...PO, '--found-version', 'v0.9.0')
  assert.match(r.ok(...PO, '--found-version', 'v1.0.0', '--at', '2026-09-20T09:00'), /编号：PROD-\S+。严重程度 P1 现在只是建议/)
  const pid = r.state().prods[0].id, H = ['version', 'new', '--version', 'v1.0.1', '--flow', 'hotfix', '--fixes', pid, '--goal', 'x', ...OWNERS, '--by', 'xiaolin']
  assert.match(r.ok('status'), /生产缺陷：未修复 1 条（PROD-\S+ P1\? Safari 上取消按钮不显示：还没定怎么处理）。还没定怎么处理的/)
  assert.match(r.ok('prod', 'list'), /P1（AI 建议，待确认） \| 还没定怎么处理 \| 发现于 v1\.0\.0/)
  r.no(/还没有定怎么处理/, ...H)
  const PD = ['prod', 'decide', '--prod', pid]
  r.no(/不是在册成员/, ...PD, '--severity', 'P1', '--strategy', 'hotfix', '--quote', '马上修', '--by', 'ai')
  r.no(/只用于 P0、P1/, ...PD, '--severity', 'P2', '--strategy', 'hotfix', '--quote', '马上修', '--by', 'xiaolin')
  r.no(/要写明目标版本/, ...PD, '--severity', 'P2', '--strategy', 'product', '--quote', '下个版本带上', '--by', 'xiaolin')
  // A strategy without a severity leaves the severity a suggestion; an immediate hotfix needs the person to have said it.
  r.no(/他还没说严重程度/, ...PD, '--strategy', 'hotfix', '--quote', '马上修', '--by', 'xiaolin')
  r.ok(...PD, '--strategy', 'maintenance', '--quote', '先放维护版本', '--by', 'xiaolin', '--at', '2026-09-20T09:30')
  assert.equal(r.state().prods[0].confirmed, false); assert.match(r.ok('prod', 'list'), /P1（AI 建议，待确认） \| 待修复/)
  r.ok(...PD, '--severity', 'P2', '--strategy', 'maintenance', '--quote', '不急，攒一攒再修', '--by', 'xiaolin', '--at', '2026-09-20T10:00')
  assert.equal(r.state().prods[0].status, 'planned')
  r.no(/定的处理方式是「纳入维护版本」，不是立即热修复/, ...H)
  // A decision can be taken again; the later one counts.
  assert.match(r.ok(...PD, '--severity', 'P1', '--strategy', 'hotfix', '--quote', '用户投诉多了，现在就修', '--by', 'xiaolin', '--at', '2026-09-21T10:00'), /version new --flow hotfix --fixes/)
  newVersion(r, 'v1.0.1', '2026-10-01T09:00', ['--flow', 'hotfix', '--fixes', pid])
  assert.equal(r.state().prods[0].status, 'fixing'); assert.deepEqual(r.state().prods[0].fixVersions, ['v1.0.1'])
  assert.match(r.ok('prod', 'list'), /P1 \| 修复中 \| 发现于 v1\.0\.0，2026-09-20 \| 立即热修复，v1\.0\.1（xiaolin：「用户投诉多了，现在就修」）/)
  // Not fixing it at all is also a person's call; a closed one cannot be decided again.
  r.ok(...PO, '--found-version', 'v1.0.0', '--title', '导出按钮偶尔点两次才响应', '--at', '2026-10-01T09:30')
  const p2 = r.state().prods[1].id
  r.no(/不是在册成员/, 'prod', 'close', '--prod', p2, '--reason', '接受现状', '--quote', '这个不修了', '--by', 'ai')
  r.ok('prod', 'close', '--prod', p2, '--reason', '接受现状', '--quote', '这个不修了', '--by', 'xiaolin', '--at', '2026-10-01T09:40')
  r.no(/已经关闭/, 'prod', 'decide', '--prod', p2, '--severity', 'P3', '--strategy', 'maintenance', '--quote', '还是修吧', '--by', 'xiaolin', '--at', '2026-10-01T09:50')
  assert.doesNotMatch(r.ok('status'), /导出按钮/)
  r.no(/只用于存量产品/, 'version', 'onboard', '--version', 'v1.0.1', '--stage', 'release', '--quote', '直接发', '--by', 'xiaolin')
  r.no(/阶段（热修复流程）/, 'stage', 'enter', '--version', 'v1.0.1', '--stage', 'requirements', '--by', 'ai')
  r.ok('stage', 'enter', '--version', 'v1.0.1', '--stage', 'tech', '--by', 'ai', '--at', '2026-10-01T10:00')
  const v = r.state().versions[0]
  assert.deepEqual(v.stages.map((s) => s.key), ['tech', 'test_design', 'dev', 'test', 'release']); assert.equal(v.kind, 'patch')
  // The production defect is fixed the moment the version that fixes it is released: nobody sets that by hand.
  const T = ['--version', 'v1.0.1', '--stage', 'tech']
  r.ok('stage', 'check', ...T, '--check', '条件|ok|依据|manual', '--by', 'ai', '--at', '2026-10-01T15:00'); r.ok('stage', 'request', ...T, '--to', 'xiaolin', '--summary', '摘要', '--by', 'ai', '--at', '2026-10-01T16:00')
  r.ok('stage', 'complete', ...T, '--signer', 'xiaolin', '--quote', '可以', '--by', 'ai', '--at', '2026-10-01T17:00')
  ;['test_design', 'dev', 'test'].forEach((s, i) => pass(r, 'v1.0.1', s, 2 + i))
  r.ok('deploy', '--env', 'production', '--action', 'deploy', '--versions', 'v1.0.1', '--build', 'b9', '--checked', '版本接口返回 b9', '--approved-by', 'xiaolin', '--quote', '发吧', '--by', 'ai', '--at', '2026-10-05T08:00')
  pass(r, 'v1.0.1', 'release', 5)
  const fixed = r.state().prods[0]
  assert.equal(fixed.status, 'fixed'); assert.equal(fixed.fixedIn, 'v1.0.1')
  assert.doesNotMatch(r.ok('status'), /生产缺陷：未修复/)
  r.no(/不需要再开版本修它/, 'version', 'new', '--version', 'v1.0.2', '--flow', 'hotfix', '--fixes', fixed.id, '--goal', 'x', ...OWNERS, '--by', 'xiaolin')
})

test('rollback opens the target stage and invalidates signoffs in between', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  ;['requirements', 'design', 'tech', 'test_design', 'dev'].forEach((s, i) => pass(r, 'v1.0.0', s, 2 + i))
  r.ok('stage', 'enter', '--version', 'v1.0.0', '--stage', 'test', '--by', 'ai', '--at', '2026-10-07T09:00')
  r.no(/当前不在/, 'stage', 'rollback', '--version', 'v1.0.0', '--from', 'dev', '--to', 'tech', '--reason', 'x', '--quote', 'x', '--by', 'ai')
  r.ok('stage', 'rollback', '--version', 'v1.0.0', '--from', 'test', '--to', 'dev', '--reason', '阻断缺陷', '--ref', 'BUG-002', '--quote', '退回开发', '--by', 'ai', '--at', '2026-10-09T09:00')
  let v = r.state().versions[0]
  const st = Object.fromEntries(v.stages.map((s) => [s.key, s]))
  assert.equal(v.current.stage, 'dev'); assert.equal(st.dev.signoff, null); assert.equal(st.test.state, 'reopened'); assert.equal(st.test_design.state, 'done')
  assert.equal(st.dev.intervals.length, 2); assert.equal(st.test.rollbacks, 1)
  // The old gate check no longer counts: a new one is needed before signing dev again.
  r.no(/门控核对/, 'stage', 'complete', '--version', 'v1.0.0', '--stage', 'dev', '--signer', 'azhe', '--quote', '好', '--by', 'ai', '--at', '2026-10-10T09:00')
})

test('hold pauses the clock and blocks stage events; abandon is final', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  r.ok('stage', 'enter', '--version', 'v1.0.0', '--stage', 'requirements', '--by', 'ai', '--at', '2026-10-02T09:00')
  r.no(/不是在册成员/, 'version', 'hold', '--version', 'v1.0.0', '--reason', 'x', '--resume-when', 'y', '--quote', 'z', '--by', 'ai')
  r.ok('version', 'hold', '--version', 'v1.0.0', '--reason', '先做别的', '--resume-when', '下个月', '--quote', '放一放', '--by', 'xiaolin', '--at', '2026-10-05T09:00')
  r.no(/挂起中/, 'stage', 'check', '--version', 'v1.0.0', '--stage', 'requirements', '--check', 'a|ok|b', '--by', 'ai', '--at', '2026-10-06T09:00')
  let v = r.state().versions[0]
  assert.equal(v.status, 'paused'); assert.equal(v.current.days, 3); assert.equal(v.current.stalled, false)
  r.ok('version', 'resume', '--version', 'v1.0.0', '--quote', '继续', '--by', 'xiaolin', '--at', '2026-11-18T09:00')
  v = r.state().versions[0]
  assert.equal(v.status, 'active'); assert.equal(v.current.days, 5)
  r.ok('version', 'abandon', '--version', 'v1.0.0', '--reason', '不做了', '--quote', '砍掉', '--by', 'xiaolin', '--at', '2026-11-19T09:00')
  r.no(/已放弃/, 'stage', 'check', '--version', 'v1.0.0', '--stage', 'requirements', '--check', 'a|ok|b', '--by', 'ai')
})

test('gate settings: only members may change them, test and release stay human, looser modes are refused', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  r.no(/固定由人完成/, 'settings', 'set', '--key', 'gate.release', '--value', 'auto', '--quote', 'x', '--by', 'xiaolin')
  r.no(/固定由人完成/, 'settings', 'set', '--key', 'gate.test', '--value', 'auto', '--quote', 'x', '--by', 'xiaolin')
  r.no(/不是在册成员/, 'settings', 'set', '--key', 'gate.tech', '--value', 'auto', '--quote', 'x', '--by', 'ai')
  r.ok('settings', 'set', '--key', 'gate.requirements', '--value', 'review_human', '--quote', '先评审再给我看', '--by', 'xiaolin', '--at', '2026-10-01T10:00')
  r.ok('stage', 'enter', '--version', 'v1.0.0', '--stage', 'requirements', '--by', 'ai', '--at', '2026-10-02T09:00')
  feat(r, 'v1.0.0', '2026-10-02T09:30')
  r.ok('stage', 'check', '--version', 'v1.0.0', '--stage', 'requirements', '--check', 'a|ok|b', '--by', 'ai', '--at', '2026-10-02T10:00')
  r.ok('stage', 'request', '--version', 'v1.0.0', '--stage', 'requirements', '--to', 'xiaolin', '--summary', '摘要', '--by', 'ai', '--at', '2026-10-02T10:30')
  const V = ['--version', 'v1.0.0'], C = ['stage', 'complete', ...V, '--stage', 'requirements']
  // The setting is the loosest way through: no automatic release here, and no human sign-off that skips the review.
  r.no(/不能由评审团自动放行/, ...C, '--mode', 'auto', '--summary', 's', '--by', 'ai', '--at', '2026-10-02T11:00')
  r.no(/要先有通过的评审：进入本阶段后还没有评审记录/, ...C, '--signer', 'xiaolin', '--quote', '好', '--by', 'ai', '--at', '2026-10-02T11:00')
  r.no(/要先有通过的评审/, ...C, '--mode', 'human', '--signer', 'xiaolin', '--quote', '好', '--by', 'ai', '--at', '2026-10-02T11:00')
  r.ok('whoami', '--set', 'xiaolin')
  const RA = ['review', 'add', ...V, '--stage', 'requirements', '--perspective', '研发']
  r.no(/至少要有一条 --finding/, ...RA, '--reviewer', 'azhe', '--verdict', 'fail', '--by', 'ai')
  r.no(/不是在册成员/, ...RA, '--reviewer', 'nobody', '--verdict', 'pass', '--by', 'ai')
  r.no(/不在进行中/, 'review', 'add', ...V, '--stage', 'tech', '--perspective', '研发', '--reviewer', 'azhe', '--verdict', 'pass', '--by', 'ai')
  assert.match(r.ok(...RA, '--reviewer', 'azhe', '--verdict', 'fail', '--finding', '没写取消预约的截止时间', '--finding', '并发预约没有验收标准', '--by', 'ai', '--at', '2026-10-02T11:10'), /编号：RV-xiaolin-001（研发视角第 1 轮，不通过，2 条意见要逐条处理/)
  r.no(/评审结论是不通过：RV-xiaolin-001（研发）/, ...C, '--signer', 'xiaolin', '--quote', '好', '--by', 'ai', '--at', '2026-10-02T11:20')
  const RS = ['review', 'resolve', ...V, '--review', 'RV-xiaolin-001']
  r.no(/没有第 3 条意见/, ...RS, '--finding', '3', '--how', 'fixed', '--note', 'x', '--by', 'ai')
  r.ok(...RS, '--finding', '1', '--how', 'fixed', '--note', 'requirements.md 补了截止时间', '--by', 'ai', '--at', '2026-10-02T11:30')
  assert.match(inbox(r), /评审意见：v1\.0\.0 有 1 条评审意见还没处理（xiaolin）/)
  // Leaving a finding as it is belongs to a person, with their own words.
  r.no(/不是在册成员/, ...RS, '--finding', '2', '--how', 'wontfix', '--note', '下一版再定', '--quote', '并发这条这版先不写', '--by', 'ai')
  r.ok(...RS, '--finding', '2', '--how', 'wontfix', '--quote', '并发这条这版先不写', '--by', 'xiaolin', '--at', '2026-10-02T11:40')
  assert.doesNotMatch(inbox(r), /评审意见/)
  // A failed round stays failed until the same perspective reviews again.
  r.no(/改完要再评一轮/, ...C, '--signer', 'xiaolin', '--quote', '好', '--by', 'ai', '--at', '2026-10-02T11:50')
  r.no(/缺少 --quote/, ...RA, '--reviewer', 'azhe', '--verdict', 'pass', '--relayed-by', 'xiaolin', '--by', 'ai')
  assert.match(r.ok(...RA, '--reviewer', 'azhe', '--verdict', 'pass', '--relayed-by', 'xiaolin', '--quote', '阿哲又看了一遍说可以了', '--by', 'ai', '--at', '2026-10-02T12:00'), /研发视角第 2 轮，通过/)
  r.ok(...C, '--signer', 'xiaolin', '--quote', '好', '--by', 'ai', '--at', '2026-10-02T13:00')
  const so = r.state().versions[0].stages[0].signoff
  assert.equal(so.mode, 'review_human'); assert.deepEqual(so.review, ['RV-xiaolin-001', 'RV-xiaolin-002']); assert.equal(so.by, 'xiaolin')
  assert.match(r.ok('review', 'list', ...V), /RV-xiaolin-001 \| 需求分析 \| 研发 \| 不通过[^\n]*\n    1\. 没写取消预约的截止时间 → 已改：requirements.md 补了截止时间\n    2\. 并发预约没有验收标准 → 不改，小林「并发这条这版先不写」\nRV-xiaolin-002 \| 需求分析 \| 研发 \| 通过 \| [^|]*阿哲（小林 转述） 原话「阿哲又看了一遍说可以了」/)

  // Automatic release: only where a member opened the gate, on two independent agent reviews, with nothing taken on someone's word.
  r.ok('settings', 'set', '--key', 'gate.design', '--value', 'auto', '--quote', '设计这关交给评审团自动放行', '--by', 'xiaolin', '--at', '2026-10-03T08:00')
  r.ok('stage', 'enter', ...V, '--stage', 'design', '--by', 'ai', '--at', '2026-10-03T09:00')
  const D = ['stage', 'complete', ...V, '--stage', 'design', '--mode', 'auto', '--summary', '产品和研发两个视角评审通过'], RD = ['review', 'add', ...V, '--stage', 'design', '--verdict', 'pass', '--by', 'ai']
  r.ok('stage', 'check', ...V, '--stage', 'design', '--check', 'a|ok|b', '--check', '原型已评审|ok|未核实|told|xiaolin|原型我看过了这条按我说的算', '--by', 'ai', '--at', '2026-10-03T10:00')
  r.ok(...RD, '--perspective', '产品', '--reviewer', 'agent:产品视角独立会话', '--at', '2026-10-03T10:10')
  r.no(/至少要两个不同视角/, ...D, '--by', 'ai', '--at', '2026-10-03T10:20')
  r.ok(...RD, '--perspective', '研发', '--reviewer', 'azhe', '--at', '2026-10-03T10:30')
  r.no(/只认独立 agent 做的评审/, ...D, '--by', 'ai', '--at', '2026-10-03T10:40')
  r.ok(...RD, '--perspective', '研发', '--reviewer', 'agent:研发视角独立会话', '--at', '2026-10-03T10:50')
  r.no(/按口述记的、没有核实/, ...D, '--by', 'ai', '--at', '2026-10-03T11:00')
  r.ok('stage', 'check', ...V, '--stage', 'design', '--check', 'a|ok|b', '--by', 'ai', '--at', '2026-10-03T11:10')
  assert.match(r.ok(...D, '--by', 'ai', '--at', '2026-10-03T11:20'), /由评审团自动放行，没有人签收/)
  const sd = r.state().versions[0].stages[1].signoff
  assert.equal(sd.mode, 'auto'); assert.equal(sd.by, 'review-panel'); assert.equal(sd.review.length, 3); assert.equal(sd.quote, null)
  assert.match(r.ok('check'), /检查通过/)
})

test('release needs the product owner and a downstream check for every other open version', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00'); newVersion(r, 'v1.1.0', '2026-10-01T09:30')
  ;['requirements', 'design', 'tech', 'test_design', 'dev', 'test'].forEach((s, i) => pass(r, 'v1.0.0', s, 2 + i))
  r.ok('stage', 'enter', '--version', 'v1.0.0', '--stage', 'release', '--by', 'ai', '--at', '2026-10-08T09:00')
  const check = (at) => r.ok('stage', 'check', '--version', 'v1.0.0', '--stage', 'release', '--check', 'a|ok|b', '--by', 'ai', '--at', at)
  // The release gate looks at the deployment record itself: nothing deployed, or deployed but never looked at, does not pass.
  assert.match(check('2026-10-08T10:00'), /线上版本标识已核对（线上在跑的不是 v1\.0\.0 的部署）/)
  r.ok('deploy', '--env', 'production', '--action', 'deploy', '--versions', 'v1.0.0', '--build', 'b1', '--approved-by', 'xiaolin', '--quote', '上', '--by', 'azhe', '--at', '2026-10-08T21:00')
  assert.match(check('2026-10-08T22:00'), /线上版本标识已核对（还没核对/)
  r.ok('deploy', '--env', 'production', '--action', 'verify', '--versions', 'v1.0.0', '--checked', '页脚显示 b1', '--by', 'azhe', '--at', '2026-10-08T23:00')
  // Production acceptance: cases are registered with their sources, run in production, then accepted one by one by a person.
  const V = ['--version', 'v1.0.0'], AC = ['case', 'add', ...V, '--type', 'acceptance', '--priority', 'P0', '--by', 'ai']
  const tc = r.state().versions.find((v) => v.id === 'v1.0.0').cases[0].id
  assert.match(check('2026-10-08T23:05'), /还没有登记生产验收用例/)
  r.no(/缺少 --source/, ...AC, '--title', '线上完成预约')
  r.no(/没有登记 TC-nobody-009/, ...AC, '--title', '线上完成预约', '--source', 'TC-nobody-009')
  assert.match(r.ok(...AC, '--title', '线上完成预约', '--source', tc, '--at', '2026-10-08T23:10'), /编号：AC-\S+（未执行）/)
  r.ok(...AC, '--title', '线上取消预约', '--source', tc, '--at', '2026-10-08T23:11'); r.ok(...AC, '--title', '线上改期', '--source', tc, '--at', '2026-10-08T23:12')
  const [a1, a2, a3] = r.state().versions.find((v) => v.id === 'v1.0.0').cases.filter((x) => x.type === 'acceptance').map((x) => x.id)
  r.no(/没有通过的执行记录/, 'case', 'accept', ...V, '--case', a1, '--quote', '过', '--by', 'xiaolin')
  assert.match(r.ok('case', 'result', ...V, '--case', a1, '--result', 'pass', '--actual', '线上预约成功，截图已传', '--build', 'b1', '--by', 'ai', '--at', '2026-10-08T23:20'), /还要人验收/)
  // The cockpit tells the product owner that a case ran and is waiting for a person.
  assert.match(inbox(r), /等你验收：v1\.0\.0 有 1 条生产验收用例执行通过，等人验收（xiaolin）/)
  assert.equal(check('2026-10-08T23:30').includes(`还没验收：${a1}（执行通过，等人验收）、${a2}（未执行）、${a3}（未执行）`), true)
  r.no(/一次只记一条/, 'case', 'accept', ...V, '--case', `${a1},${a2}`, '--quote', '都过了', '--by', 'xiaolin')
  r.no(/不是在册成员/, 'case', 'accept', ...V, '--case', a1, '--quote', '过', '--by', 'ai')
  r.no(/不是生产验收用例/, 'case', 'accept', ...V, '--case', tc, '--quote', '过', '--by', 'xiaolin')
  r.ok('case', 'accept', ...V, '--case', a1, '--quote', '预约这条过', '--by', 'xiaolin', '--at', '2026-10-08T23:40')
  // A person who ran it in production himself: his own account is the run. Only the product owner may waive.
  r.ok('case', 'accept', ...V, '--case', a2, '--quote', '取消我自己点了，没问题', '--actual', '小林说他在线上取消了一单，列表刷新了', '--by', 'xiaolin', '--at', '2026-10-08T23:45')
  r.no(/只能由产品负责人豁免/, 'case', 'waive', ...V, '--case', a3, '--scope', '改期入口下版才开', '--quote', '改期先不验', '--by', 'azhe')
  r.ok('case', 'waive', ...V, '--case', a3, '--scope', '改期入口下版才开', '--quote', '改期先不验', '--by', 'xiaolin', '--at', '2026-10-08T23:50')
  assert.match(r.ok('status'), /生产验收用例：3 条（已豁免 1、已验收 2）/)
  assert.match(r.ok('case', 'list', ...V).split('\n').find((l) => l.startsWith(a1)), new RegExp(`P0 \\| 生产验收 \\| 已验收 \\| 来源 ${tc} \\|.*验收「预约这条过」`))
  assert.match(check('2026-10-09T09:00'), /门控通过/)
  // Going back to development and releasing again: what was accepted on the old build has to be accepted again.
  r.ok('stage', 'rollback', ...V, '--from', 'release', '--to', 'dev', '--reason', '验收后发现要补一处', '--quote', '退回去改', '--by', 'xiaolin', '--at', '2026-10-09T09:01')
  r.no(/进入「发布」阶段/, 'case', 'accept', ...V, '--case', a1, '--quote', '过', '--by', 'xiaolin')
  ;['dev', 'test'].forEach((st, n) => { const t = `2026-10-09T09:0${2 + n * 2}`; r.ok('case', 'result', ...V, '--case', tc, '--result', 'pass', '--actual', '重测通过', '--by', 'ai', '--at', t); r.ok('stage', 'check', ...V, '--stage', st, '--check', 'a|ok|b', '--by', 'ai', '--at', t); r.ok('stage', 'request', ...V, '--stage', st, '--to', 'xiaolin', '--summary', '摘要', '--by', 'ai', '--at', t); r.ok('stage', 'complete', ...V, '--stage', st, '--signer', 'xiaolin', '--quote', '好', '--by', 'ai', '--at', t); r.ok('stage', 'enter', ...V, '--stage', st === 'dev' ? 'test' : 'release', '--by', 'ai', '--at', `2026-10-09T09:0${3 + n * 2}`) })
  assert.match(r.ok('status'), /生产验收用例：3 条（需回归 2、已豁免 1）/)
  for (const id of [a1, a2]) r.ok('case', 'accept', ...V, '--case', id, '--quote', '新版本上看过了', '--actual', '小林在新版本上重做了一遍', '--by', 'xiaolin', '--at', '2026-10-09T09:06')
  assert.match(check('2026-10-09T09:07'), /门控通过/)
  r.ok('stage', 'request', '--version', 'v1.0.0', '--stage', 'release', '--to', 'xiaolin', '--summary', '摘要', '--by', 'ai', '--at', '2026-10-09T09:10')
  const done = ['stage', 'complete', '--version', 'v1.0.0', '--stage', 'release', '--quote', '确认', '--by', 'ai', '--at', '2026-10-09T10:00']
  r.no(/只能由产品负责人/, ...done, '--signer', 'azhe')
  r.no(/环境 --env/, 'deploy', '--env', 'prod', '--action', 'deploy', '--versions', 'v1.0.0', '--by', 'azhe')
  r.no(/v9\.9\.9 不存在/, 'deploy', '--env', 'production', '--action', 'deploy', '--versions', 'v9.9.9', '--approved-by', 'xiaolin', '--quote', '上', '--by', 'azhe')
  r.no(/v1\.1\.0/, ...done, '--signer', 'xiaolin')
  r.ok('downstream-check', '--version', 'v1.0.0', '--target', 'v1.1.0', '--result', 'deferred', '--evidence', '下周合入表结构变更', '--confirmed-by', 'azhe', '--quote', '不用合', '--by', 'ai', '--at', '2026-10-09T09:30')
  r.ok(...done, '--signer', 'xiaolin')
  const s = r.state()
  assert.equal(s.versions.find((v) => v.id === 'v1.0.0').status, 'released')
  assert.equal(s.online.lastReleased.version, 'v1.0.0'); assert.equal(s.online.running.version, 'v1.0.0')
  // A deferred merge stays visible on the version that still owes it.
  assert.equal(s.versions.find((v) => v.id === 'v1.1.0').pendingMerges[0].from, 'v1.0.0')
  assert.match(r.ok('status'), /还欠一次合入：v1\.0\.0/)
})

test('production: running version follows deploys and rollbacks, not release dates', () => {
  const r = ready()
  const dep = (at, ...a) => r.ok('deploy', '--env', 'production', '--approved-by', 'xiaolin', '--quote', '好', '--by', 'azhe', '--at', at, ...a)
  // What was already live when the product was onboarded needs no approver and no version in the panel.
  r.ok('deploy', '--env', 'production', '--action', 'baseline', '--versions', 'v0.9.0', '--build', 'b0', '--by', 'azhe', '--at', '2026-10-01T21:00')
  assert.match(r.ok('status'), /线上在跑：v0\.9\.0 b0（10-01 登记，接入面板前已在线上）/)
  assert.match(r.ok('version', 'new', '--version', 'v1.9.0', ...OWNERS, '--by', 'xiaolin', '--at', '2026-10-01T22:00'), /已记录/)
  newVersion(r, 'v1.0.0', '2026-10-02T09:00')
  r.no(/缺少 --approved-by/, 'deploy', '--env', 'production', '--action', 'deploy', '--versions', 'v1.0.0', '--by', 'azhe')
  dep('2026-10-05T21:00', '--action', 'deploy', '--versions', 'v1.0.0', '--build', 'b1')
  dep('2026-10-06T08:00', '--action', 'rollback', '--versions', 'v1.0.0', '--target-version', 'v0.9.0', '--target-build', 'b0', '--ref', 'BUG-7')
  const o = r.state().online
  assert.equal(o.running.version, 'v0.9.0'); assert.equal(o.running.how, 'rollback'); assert.equal(o.lastReleased, null)
  assert.match(r.ok('status'), /v0\.9\.0 b0（10-06 从 v1\.0\.0 回滚，⚠ 线上版本标识还没核对）/)
})

test('void removes an event from the replay; time order is protected', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  r.ok('stage', 'enter', '--version', 'v1.0.0', '--stage', 'requirements', '--by', 'ai', '--at', '2026-10-02T09:00')
  const id = r.state().versions[0].events.at(-1).id
  r.no(/补记历史/, 'note', '--version', 'v1.0.0', '--text', '早先的事', '--by', 'ai', '--at', '2026-10-01T12:00')
  r.ok('note', '--version', 'v1.0.0', '--text', '早先的事', '--by', 'ai', '--at', '2026-10-01T12:00', '--backfill', '漏记了')
  r.no(/不能晚于现在/, 'note', '--version', 'v1.0.0', '--text', 'x', '--by', 'ai', '--at', '2026-12-01T12:00')
  r.ok('event', 'void', '--target', id, '--reason', '记错版本了', '--by', 'xiaolin')
  r.no(/已经作废过/, 'event', 'void', '--target', id, '--reason', 'x', '--by', 'xiaolin')
  const v = r.state().versions[0]
  assert.equal(v.current, null); assert.equal(v.status, 'planned'); assert.equal(v.events.find((e) => e.id === id).voided, true)
})

test('a broken or hand-edited event file is isolated and reported', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00'); r.commit('state')
  writeFileSync(join(r.root, 'state', 'events', 'broken.json'), '{ not json')
  assert.match(r.ok('status'), /1 个事件文件损坏/)
  assert.equal(r.state().versions.length, 1)
  r.no(/数据损坏/, 'check')
  rmSync(join(r.root, 'state', 'events', 'broken.json'))
  r.ok('check')
  const dir = join(r.root, 'versions', 'v1.0.0', 'state', 'events'), f = join(dir, readdirSync(dir)[0])
  writeFileSync(f, readFileSync(f, 'utf8').replace('目标', '被改过的目标'))
  r.no(/写入后被改过/, 'check')
  assert.equal(r.state().versions.length, 0)
  r.g('checkout', '-q', '--', '.'); rmSync(f)
  r.no(/被删除了/, 'check')
})

test('state is the union of all branches; the same version number cannot be taken twice', () => {
  const r = ready(); r.commit('init')
  r.g('checkout', '-q', '-b', 'feat/a'); newVersion(r, 'v1.1.0', '2026-10-01T09:00'); r.commit('v1.1.0')
  r.g('checkout', '-q', 'main'); r.g('checkout', '-q', '-b', 'feat/b'); newVersion(r, 'v1.2.0', '2026-10-02T09:00')
  const s = r.state()
  assert.deepEqual(s.versions.map((v) => v.id).sort(), ['v1.1.0', 'v1.2.0'])
  assert.equal(s.versions.find((v) => v.id === 'v1.1.0').source.branch, 'feat/a')
  assert.equal(s.versions.find((v) => v.id === 'v1.2.0').source.uncommitted, 1)
  r.no(/已经被占用（已检查本机能看到的所有分支）/, 'version', 'new', '--version', 'v1.1.0', '--goal', '撞号', ...OWNERS, '--by', 'azhe')
  r.commit('v1.2.0')
  assert.match(r.ok('check', '--branch', 'feat/a'), /有 2 条事件只存在于分支 feat\/a/)
  r.g('checkout', '-q', 'main'); r.g('merge', '-q', '--no-edit', 'feat/a', 'feat/b')
  assert.match(r.ok('check', '--branch', 'feat/a'), /可以安全删除/)
  r.ok('check')
})

test('two branches that clash anyway are flagged, not silently merged', () => {
  const r = ready(); r.commit('init')
  r.g('checkout', '-q', '-b', 'feat/a'); newVersion(r, 'v1.1.0', '2026-10-01T09:00'); r.commit('a')
  // Simulate a clone that could not see feat/a: copy the event under a new id with a different goal.
  const dir = join(r.root, 'versions', 'v1.1.0', 'state', 'events'), e = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8'))
  r.g('checkout', '-q', 'main'); r.g('checkout', '-q', '-b', 'feat/b'); mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '20261003T010000Z-zzzz.json'), JSON.stringify({ ...e, id: '20261003T010000Z-zzzz', at: '2026-10-03T09:00:00+08:00', goal: '另一个目标' }))
  r.commit('b')
  const v = r.state().versions[0]
  assert.equal(v.goal, '目标'); assert.equal(v.conflicts.length, 1); assert.match(v.conflicts[0].why, /已经被占用/)
  assert.match(r.ok('status'), /有一条记录没有生效/)
  r.no(/v1\.1\.0 有矛盾/, 'check')
})

test('a machine with a slow clock cannot reorder history silently', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  r.ok('stage', 'enter', '--version', 'v1.0.0', '--stage', 'requirements', '--by', 'ai', '--at', '2026-10-02T09:00')
  // Ten minutes "before" the stage was entered, as a lagging clock would stamp it.
  const late = ['stage', 'check', '--version', 'v1.0.0', '--stage', 'requirements', '--check', 'a|ok|b', '--by', 'ai', '--at', '2026-10-02T08:50']
  r.no(/补记历史/, ...late)
  r.no(/不在进行中/, ...late, '--backfill', '时钟慢了')
  assert.equal(r.state().versions[0].current.check, undefined)
})

test('render writes a self-contained cockpit, also for an empty project, and data cannot break out of the script tag', () => {
  const dataOf = (root) => {
    const html = readFileSync(join(root, 'cockpit.html'), 'utf8')
    assert.equal(html.includes('/*__DATA__*/'), false)
    assert.equal((html.match(/<\/script>/g) ?? []).length, 1)
    return JSON.parse(html.match(/const DATA = (\{.*\});\n/)[1])
  }
  const empty = repo(); empty.ok('render')
  assert.equal(dataOf(empty.root).initialized, false)

  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  r.ok('stage', 'enter', '--version', 'v1.0.0', '--stage', 'requirements', '--by', 'ai', '--at', '2026-10-02T09:00')
  r.ok('stage', 'check', '--version', 'v1.0.0', '--stage', 'requirements', '--check', 'a|ok|b', '--by', 'ai', '--at', '2026-10-03T09:00')
  r.ok('stage', 'request', '--version', 'v1.0.0', '--stage', 'requirements', '--to', 'xiaolin', '--summary', '看一下 </script><b>', '--by', 'ai', '--at', '2026-10-03T10:00')
  assert.match(r.ok('render'), /驾驶舱已生成/)
  const d = dataOf(r.root), v = d.versions[0]
  assert.equal(d.initialized, true); assert.equal(v.current.stage, 'requirements'); assert.equal(v.created.slice(0, 16), '2026-10-01T09:00')
  assert.equal(d.inbox.some((i) => i.kind === '等你签收' && i.who.includes('xiaolin')), true)
  assert.equal(d.inbox.some((i) => i.kind === '停滞'), true)
})

test('commands run back to back keep their order, and an older passing check cannot outvote a newer failing one', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  const V = ['--version', 'v1.0.0', '--stage', 'requirements', '--by', 'ai']
  // No --at: all four land in the same second, exactly as an agent following SOP-07 would run them.
  r.ok('stage', 'enter', ...V)
  const item = r.ok('item', 'add', '--version', 'v1.0.0', '--name', '预约时段', '--priority', 'P0', '--by', 'ai').match(/编号：(\S+?)（/)[1]
  r.ok('item', 'confirm', '--version', 'v1.0.0', '--item', item, '--quote', '确认', '--by', 'xiaolin')
  r.ok('stage', 'check', ...V, '--check', 'a|ok|b')
  r.ok('stage', 'check', ...V, '--check', 'a|no|缺一项')
  r.no(/没有通过/, 'stage', 'complete', ...V, '--signer', 'xiaolin', '--quote', '好')
  r.ok('stage', 'check', ...V, '--check', 'a|ok|补齐了')
  r.ok('stage', 'request', ...V, '--to', 'xiaolin', '--summary', '摘要')
  r.ok('stage', 'complete', ...V, '--signer', 'xiaolin', '--quote', '好')
  r.ok('stage', 'enter', '--version', 'v1.0.0', '--stage', 'design', '--by', 'ai')
  const v = r.state().versions[0]
  assert.equal(v.conflicts.length, 0); assert.equal(v.current.stage, 'design'); assert.equal(v.stages[0].state, 'done')
  r.ok('check')
})

test('after a version-number clash the losing side cannot write into the winning version', () => {
  const r = ready(); r.commit('init')
  r.g('checkout', '-q', '-b', 'feat/a'); newVersion(r, 'v1.1.0', '2026-10-01T09:00'); r.commit('a')
  const dir = join(r.root, 'versions', 'v1.1.0', 'state', 'events'), mine = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8'))
  // The other clone never saw feat/a: its own v1.1.0 and a stage event written against it.
  r.g('checkout', '-q', 'main'); r.g('checkout', '-q', '-b', 'feat/b'); mkdirSync(dir, { recursive: true })
  const theirs = { ...mine, id: '20261003T010000000Z-zzzz', at: '2026-10-03T09:00:00+08:00', goal: '另一个目标' }
  writeFileSync(join(dir, `${theirs.id}.json`), JSON.stringify(theirs))
  const enter = { id: '20261004T010000000Z-yyyy', type: 'stage_enter', version: 'v1.1.0', create: theirs.id, at: '2026-10-04T09:00:00+08:00', recorded_at: '2026-10-04T09:00:00+08:00', recorded_by: 'other', by: 'ai', stage: 'requirements' }
  writeFileSync(join(dir, `${enter.id}.json`), JSON.stringify(enter))
  r.commit('b')
  const v = r.state().versions[0]
  assert.equal(v.goal, '目标'); assert.equal(v.status, 'planned'); assert.equal(v.current, null)
  assert.equal(v.conflicts.length, 2); assert.match(v.conflicts[1].why, /撞了号/)
})

test('the operator comes from the personal profile; initialization order is guided and enforced', () => {
  const r = repo()
  r.no(/先运行 init/, 'member', 'add', '--id', 'xiaolin', '--name', '小林', '--role', '产品', '--domains', 'product', '--by', 'xiaolin')
  r.ok('init', '--name', 'P', '--type', 'new', '--timezone', 'Asia/Shanghai', '--by', 'xiaolin')
  assert.match(r.ok('status'), /下一步：登记成员/)
  for (const id of ['xiaolin', 'azhe', 'zhouzhou']) r.ok('member', 'add', '--id', id, '--name', id, '--role', 'r', '--domains', 'product', '--by', 'xiaolin')
  assert.match(r.ok('status'), /当前操作者：未识别[\s\S]*下一步：确认「产品基本信息」/)
  r.no(/不知道当前操作者/, 'config', 'set', '--item', 'product_info', '--status', 'confirmed', '--quote', '对', '--by', 'me')
  r.no(/不是在册成员/, 'whoami', '--set', 'nobody')
  assert.match(r.ok('whoami', '--set', 'xiaolin'), /当前操作者是 xiaolin/)
  const pf = join(r.root, 'profile.md')
  assert.equal(readFileSync(pf, 'utf8').startsWith('member: xiaolin\n'), true)
  // The profile's own notes reach the agent through status; the template's hints do not, and --set keeps what was written.
  assert.match(readFileSync(pf, 'utf8'), /## 怎么跟我说话\n<!--[^\n]*-->\n\n## 本机环境/)
  assert.doesNotMatch(r.ok('status'), /个人档案/)
  writeFileSync(pf, readFileSync(pf, 'utf8').replace('## 本机环境\n', '## 本机环境\n工程仓库在 ~/code 下\n').replace('## 我的额外要求\n', '## 我的额外要求\n提交前先给我看改动\n'))
  assert.match(r.ok('status'), /xiaolin 的个人档案（只在本机[^\n]*\n  【本机环境】\n  工程仓库在 ~\/code 下\n  【我的额外要求】\n  提交前先给我看改动\n/)
  r.ok('whoami', '--set', 'azhe'); assert.match(readFileSync(pf, 'utf8'), /^member: azhe\n[\s\S]*提交前先给我看改动/); r.ok('whoami', '--set', 'xiaolin')
  r.ok('config', 'set', '--item', 'product_info', '--status', 'confirmed', '--quote', '对', '--by', 'me')
  r.no(/还没有任何版本/, 'config', 'set', '--item', 'version_owners', '--status', 'confirmed', '--quote', '对', '--by', 'me')
  assert.match(r.ok('status'), /下一步：新建第一个版本/)
  newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  r.ok('config', 'set', '--item', 'version_owners', '--status', 'confirmed', '--quote', '对', '--by', 'me')
  assert.match(r.ok('status'), /当前操作者：xiaolin（xiaolin）[\s\S]*配置：必须项已就绪/)
  r.ok('module', 'set', '--module', 'smoke', '--status', 'on', '--quote', '启用', '--by', 'me')
  assert.match(r.ok('status'), /已启用的可选模块：冒烟测试/)
})

test('rolling back a first release leaves production without a version', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-02T09:00')
  const dep = (at, ...a) => r.ok('deploy', '--env', 'production', '--versions', 'v1.0.0', '--approved-by', 'xiaolin', '--quote', '好', '--by', 'azhe', '--at', at, ...a)
  dep('2026-10-05T21:00', '--action', 'deploy', '--build', 'b1')
  dep('2026-10-06T08:00', '--action', 'rollback', '--ref', 'BUG-005')
  assert.equal(r.state().online.running.version, null)
  // A release recorded after the fact needs no approver and is shown for what it is.
  assert.doesNotMatch(r.ok('deploy', '--env', 'production', '--action', 'exception', '--versions', 'v1.0.0', '--by', 'ai', '--at', '2026-10-07T08:00'), /发生时间记的是现在/)
  assert.match(r.ok('status'), /线上在跑：v1\.0\.0（10-07 例外上线，没走完门控，待补齐，⚠ 线上版本标识还没核对）/)
  r.ok('deploy', '--env', 'production', '--action', 'rollback', '--versions', 'v1.0.0', '--approved-by', 'xiaolin', '--quote', '好', '--by', 'azhe', '--at', '2026-10-08T08:00')
  assert.match(r.ok('status'), /线上在跑：没有版本（10-08 从 v1\.0\.0 回滚，⚠ 线上版本标识还没核对）/)
  // Without a time the record says "now", which is wrong for something done earlier outside the panel.
  assert.match(r.ok('deploy', '--env', 'production', '--action', 'exception', '--versions', 'v1.0.0', '--by', 'ai'), /发生时间记的是现在。这是事后补记的话/)
  r.ok('render')
})

/** Run `fn` as if this clone had never fetched `branch`: the ref is hidden while it runs. */
function offline(r, branch, fn) {
  const sha = r.g('rev-parse', branch).trim()
  r.g('update-ref', '-d', `refs/heads/${branch}`)
  try { fn() } finally { r.g('update-ref', `refs/heads/${branch}`, sha) }
}

test('the same step recorded twice from two branches is a duplicate, not a contradiction', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00'); r.commit('init')
  r.g('checkout', '-q', '-b', 'a'); pass(r, 'v1.0.0', 'requirements', 2); r.commit('a')
  r.g('checkout', '-q', 'main'); r.g('checkout', '-q', '-b', 'b'); offline(r, 'a', () => pass(r, 'v1.0.0', 'requirements', 3)); r.commit('b')
  const v = r.state().versions[0]
  assert.equal(v.conflicts.length, 0); assert.equal(v.duplicates.length, 4); assert.equal(v.stages[0].signoff.at.slice(0, 10), '2026-10-02')
  assert.match(r.ok('check'), /检查通过/)
  r.no(/已经签收/, 'stage', 'enter', '--version', 'v1.0.0', '--stage', 'requirements', '--by', 'ai')
})

test('the side that lost a number clash is stopped, and voiding its creation clears everything written against it', () => {
  const r = ready(); r.commit('init')
  r.g('checkout', '-q', '-b', 'a'); newVersion(r, 'v1.1.0', '2026-10-01T09:00'); r.commit('a')
  r.g('checkout', '-q', 'main'); r.g('checkout', '-q', '-b', 'b')
  offline(r, 'a', () => {
    r.ok('version', 'new', '--version', 'v1.1.0', '--goal', '另一个目标', ...OWNERS, '--by', 'xiaolin', '--at', '2026-10-02T09:00')
    r.ok('config', 'set', '--item', 'version_owners', '--status', 'confirmed', '--quote', '确认', '--by', 'xiaolin', '--at', '2026-10-02T10:00')
    r.ok('stage', 'enter', '--version', 'v1.1.0', '--stage', 'requirements', '--by', 'ai', '--at', '2026-10-03T09:00')
  })
  r.commit('b')
  const lost = r.state().versions[0].conflicts.find((x) => x.type === 'version_create')
  assert.ok(lost.here); assert.equal(r.state().versions[0].conflicts.length, 2)
  r.no(/撞号了/, 'note', '--version', 'v1.1.0', '--text', '进展', '--by', 'ai')
  r.ok('event', 'void', '--target', lost.id, '--reason', '换号为 v1.2.0', '--by', 'xiaolin')
  assert.equal(r.state().versions[0].conflicts.length, 0); assert.match(r.ok('check'), /检查通过/)
  r.ok('note', '--version', 'v1.1.0', '--text', '进展', '--by', 'ai')
})

test('a released version cannot be put on hold, abandoned or replanned', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  for (const [i, s] of ['requirements', 'design', 'tech', 'test_design', 'dev', 'test'].entries()) pass(r, 'v1.0.0', s, i + 2)
  r.ok('deploy', '--env', 'production', '--action', 'deploy', '--versions', 'v1.0.0', '--checked', '页脚显示构建号', '--approved-by', 'xiaolin', '--quote', '上', '--by', 'ai', '--at', '2026-10-09T08:00')
  pass(r, 'v1.0.0', 'release', 9)
  r.no(/已经发布/, 'version', 'hold', '--version', 'v1.0.0', '--reason', 'x', '--resume-when', 'x', '--quote', 'x', '--by', 'xiaolin')
  r.no(/已经发布/, 'version', 'abandon', '--version', 'v1.0.0', '--reason', 'x', '--quote', 'x', '--by', 'xiaolin')
  r.no(/已经发布/, 'version', 'replan', '--version', 'v1.0.0', '--to', '2026-12-01', '--reason', 'x', '--by', 'xiaolin')
  assert.equal(r.state().versions[0].status, 'released')
  newVersion(r, 'v1.1.0', '2026-10-10T09:00')
  r.no(/不属于在途版本/, 'downstream-check', '--version', 'v1.1.0', '--target', 'v1.0.0', '--result', 'not_needed', '--evidence', 'x', '--confirmed-by', 'azhe', '--quote', 'x', '--by', 'ai')
})

test('requirement items: numbers are per member, the requirements gate counts them, changes need a reference', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  const V = ['--version', 'v1.0.0']
  r.ok('stage', 'enter', ...V, '--stage', 'requirements', '--by', 'ai', '--at', '2026-10-02T09:00')
  assert.match(r.ok('stage', 'check', ...V, '--stage', 'requirements', '--check', 'a|ok|b', '--by', 'ai', '--at', '2026-10-02T09:10'), /门控未通过：需求条目已登记/)
  // No operator known: a random code. With an operator: that member's own counter.
  const anon = r.ok('item', 'add', ...V, '--name', '匿名登记', '--priority', 'P2', '--by', 'ai', '--at', '2026-10-02T09:20').match(/编号：(\S+?)（/)[1]
  assert.match(anon, /^FEAT-[a-z0-9]{4}$/)
  r.ok('whoami', '--set', 'xiaolin')
  assert.match(r.ok('item', 'add', ...V, '--name', '预约时段', '--priority', 'P0', '--module', '预约', '--by', 'ai', '--at', '2026-10-02T10:00'), /FEAT-xiaolin-001/)
  assert.match(r.ok('item', 'add', ...V, '--name', '取消预约', '--priority', 'P0', '--by', 'ai', '--at', '2026-10-02T10:01'), /FEAT-xiaolin-002/)
  r.ok('whoami', '--set', 'azhe')
  assert.match(r.ok('item', 'add', ...V, '--name', '导出', '--priority', 'P1', '--by', 'ai', '--at', '2026-10-02T10:02'), /FEAT-azhe-001/)
  r.no(/不是在册成员/, 'item', 'confirm', ...V, '--item', 'FEAT-xiaolin-001', '--quote', '好', '--by', 'ai')
  assert.match(r.ok('item', 'list', ...V), /FEAT-xiaolin-001 \| P0（未确认） \| 草稿/)
  assert.match(r.ok('item', 'confirm', ...V, '--item', 'FEAT-xiaolin-001', '--quote', '时段没问题，不过排 P1 就行', '--priority', 'P1', '--by', 'xiaolin', '--at', '2026-10-02T11:00'), /优先级 P1/)
  assert.match(r.ok('item', 'list', ...V), /FEAT-xiaolin-001 \| P1 \| 已确认/)
  assert.match(r.ok('stage', 'check', ...V, '--stage', 'requirements', '--check', 'a|ok|b', '--by', 'ai', '--at', '2026-10-02T11:10'), /FEAT-xiaolin-002 取消预约/)
  r.ok('item', 'drop', ...V, '--item', 'FEAT-xiaolin-002', '--reason', '挪到下个版本', '--quote', '这版不做取消', '--by', 'xiaolin', '--at', '2026-10-02T11:20')
  r.no(/已经移出/, 'item', 'confirm', ...V, '--item', 'FEAT-xiaolin-002', '--quote', '好', '--by', 'xiaolin', '--at', '2026-10-02T11:30')
  assert.match(r.ok('stage', 'check', ...V, '--stage', 'requirements', '--check', 'a|ok|b', '--by', 'ai', '--at', '2026-10-02T11:40'), /门控通过/)
  r.no(/缺少 --ref/, 'item', 'change', ...V, '--item', 'FEAT-xiaolin-001', '--by', 'ai')
  r.no(/没有登记过变更 CHANGE-xiaolin-001/, 'item', 'change', ...V, '--item', 'FEAT-xiaolin-001', '--ref', 'CHANGE-xiaolin-001', '--by', 'ai')
  const chg = r.ok('change', 'open', ...V, '--type', 'requirement', '--summary', '时段改 15 分钟', '--reason', '门店反馈', '--scope-impact', 'none', '--affects', 'requirements', '--by', 'ai', '--at', '2026-10-02T11:50').match(/编号：(\S+?)。/)[1]
  r.ok('item', 'change', ...V, '--item', 'FEAT-xiaolin-001', '--ref', chg, '--by', 'ai', '--at', '2026-10-02T12:00')
  const v = r.state().versions[0]
  assert.deepEqual(v.items.map((x) => x.status), ['draft', 'changed', 'dropped', 'draft'])
  assert.match(r.ok('status'), /需求条目：3 条（已变更 1，草稿 2；另有 1 条已移出）/)
  // A voided number is not handed out again.
  const last = v.events.findLast((e) => e.type === 'item_add')
  r.ok('event', 'void', '--target', last.id, '--reason', '登记错了', '--by', 'ai')
  assert.match(r.ok('item', 'add', ...V, '--name', '导出', '--priority', 'P1', '--by', 'ai'), /FEAT-azhe-002/)
})

test('defects: status order, human close, waiver, and the test gate', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00'); r.ok('whoami', '--set', 'zhouzhou')
  for (const [i, s] of ['requirements', 'design', 'tech', 'test_design', 'dev'].entries()) pass(r, 'v1.0.0', s, i + 2)
  const V = ['--version', 'v1.0.0'], at = (h) => `2026-10-08T${h}:00`
  r.ok('stage', 'enter', ...V, '--stage', 'test', '--by', 'ai', '--at', at('09'))
  r.no(/发现阶段/, 'defect', 'open', ...V, '--title', 'x', '--severity', 'P1', '--found-in', 'prod', '--by', 'ai')
  r.no(/没有用例 TC-zhouzhou-009/, 'defect', 'open', ...V, '--title', 'x', '--severity', 'P1', '--found-in', 'test', '--case', 'TC-zhouzhou-009', '--by', 'ai')
  assert.match(r.ok('case', 'result', ...V, '--case', 'TC-zhouzhou-001', '--result', 'fail', '--actual', '关闭通知后仍收到邮件', '--build', 'b11', '--by', 'ai', '--at', at('09:30')), /defect open --case TC-zhouzhou-001/)
  assert.match(r.ok('defect', 'open', ...V, '--title', '关闭通知后仍收到邮件', '--severity', 'P1', '--found-in', 'test', '--case', 'TC-zhouzhou-001', '--by', 'ai', '--at', at('10')), /BUG-zhouzhou-001/)
  assert.match(r.ok('defect', 'open', ...V, '--title', '按钮错位', '--severity', 'P3', '--found-in', 'test', '--by', 'ai', '--at', at('10')), /BUG-zhouzhou-002/)
  const B1 = ['--defect', 'BUG-zhouzhou-001']
  r.no(/不能直接改为「待验收」/, 'defect', 'status', ...V, ...B1, '--to', 'verifying', '--by', 'ai')
  r.no(/才能由人验收关闭/, 'defect', 'close', ...V, ...B1, '--verifier', 'zhouzhou', '--quote', '好', '--by', 'ai')
  r.ok('defect', 'status', ...V, ...B1, '--to', 'fixing', '--assignee', 'azhe', '--by', 'ai', '--at', at('11'))
  r.ok('defect', 'status', ...V, ...B1, '--to', 'fixed', '--build', 'b12', '--by', 'ai', '--at', at('12'))
  r.no(/缺少 --note/, 'defect', 'status', ...V, ...B1, '--to', 'open', '--by', 'ai')
  r.ok('defect', 'status', ...V, ...B1, '--to', 'open', '--note', '复测仍收到邮件', '--by', 'ai', '--at', at('13'))
  r.ok('defect', 'status', ...V, ...B1, '--to', 'fixed', '--build', 'b13', '--by', 'ai', '--at', at('14'))
  // A fix sends the case that caught the defect back for another run; "verified" needs that run to pass.
  assert.equal(r.state().versions[0].cases[0].status, 'regress')
  r.no(/现在是「需回归」/, 'defect', 'status', ...V, ...B1, '--to', 'verifying', '--by', 'ai')
  r.ok('case', 'result', ...V, '--case', 'TC-zhouzhou-001', '--result', 'pass', '--actual', '关闭通知后 10 分钟内没有收到邮件', '--build', 'b13', '--by', 'ai', '--at', at('14:30'))
  r.ok('defect', 'status', ...V, ...B1, '--to', 'verifying', '--by', 'ai', '--at', at('15'))
  assert.match(r.ok('stage', 'check', ...V, '--stage', 'test', '--check', 'a|ok|b', '--by', 'ai', '--at', at('15')), /未关闭：BUG-zhouzhou-001（P1，待验收）、BUG-zhouzhou-002（P3，待修复）/)
  r.no(/不是在册成员/, 'defect', 'close', ...V, ...B1, '--verifier', 'ai', '--quote', '好', '--by', 'ai')
  r.ok('defect', 'close', ...V, ...B1, '--verifier', 'zhouzhou', '--quote', '验收通过', '--by', 'ai', '--at', at('16'))
  r.no(/不是在册成员/, 'defect', 'waive', ...V, '--defect', 'BUG-zhouzhou-002', '--scope', '仅 IE', '--quote', '先不修', '--by', 'ai')
  r.ok('defect', 'waive', ...V, '--defect', 'BUG-zhouzhou-002', '--scope', '只影响后台列表页', '--until', 'v1.1.0', '--quote', '这个先不修，下版处理', '--by', 'xiaolin', '--at', at('17'))
  assert.match(r.ok('stage', 'check', ...V, '--stage', 'test', '--check', 'a|ok|b', '--by', 'ai', '--at', at('18')), /门控通过/)
  const d = r.state().versions[0].defects
  assert.equal(d[0].status, 'closed'); assert.equal(d[0].reopened, 1); assert.equal(d[0].assignee, 'azhe'); assert.equal(d[0].build, 'b13'); assert.equal(d[1].waiver.until, 'v1.1.0'); assert.equal(d[1].waiver.scope, '只影响后台列表页')
  assert.match(r.ok('status'), /缺陷：未关闭 0 条 · 已关闭 1 · 豁免 1/)
  assert.match(r.ok('defect', 'list', ...V), /BUG-zhouzhou-001 \| P1 \| 已关闭（退回 1 次）/)
})

test('the same ledger number registered twice on two branches keeps both files and flags the later one', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00'); r.ok('whoami', '--set', 'azhe'); r.commit('init')
  const open = (title, at) => r.ok('defect', 'open', '--version', 'v1.0.0', '--title', title, '--severity', 'P2', '--found-in', 'self_test', '--by', 'ai', ...(at ? ['--at', at] : []))
  r.g('checkout', '-q', '-b', 'a'); open('台式机上登记的', '2026-10-02T09:00'); r.commit('a')
  r.g('checkout', '-q', 'main'); r.g('checkout', '-q', '-b', 'b'); offline(r, 'a', () => open('笔记本上登记的', '2026-10-02T10:00')); r.commit('b')
  const v = r.state().versions[0]
  assert.equal(v.defects.length, 1); assert.equal(v.defects[0].title, '台式机上登记的'); assert.match(v.conflicts[0].why, /编号 BUG-azhe-001 已经被占用/)
  r.ok('event', 'void', '--target', v.conflicts[0].id, '--reason', '撞号，重新登记', '--by', 'ai')
  assert.match(open('笔记本上登记的'), /BUG-azhe-002/)
  assert.match(r.ok('check'), /检查通过/)
})

test('a gate condition taken on someone\'s word needs that person\'s own sentence, one sentence per condition', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00'); pass(r, 'v1.0.0', 'requirements', 1); pass(r, 'v1.0.0', 'design', 2)
  const V = ['--version', 'v1.0.0', '--stage', 'tech'], at = (h) => `2026-10-03T${h}:00`
  r.ok('stage', 'enter', ...V, '--by', 'ai', '--at', at('09'))
  r.no(/按口述记通过的，要写明谁说的/, 'stage', 'check', ...V, '--check', '接口评审过了|ok|小林说评审过了|told', '--by', 'ai')
  r.no(/不是在册成员/, 'stage', 'check', ...V, '--check', '接口评审过了|ok|说评审过了|told|ai|评审过了', '--by', 'ai')
  r.no(/被用作不止一条门控条件的依据/, 'stage', 'check', ...V, '--check', '接口评审过了|ok|口述|told|azhe|都弄好了', '--check', '压测做过了|ok|口述|told|azhe|都弄好了', '--by', 'ai')
  // Not verified and nobody vouched for it: it can still be recorded, as not met.
  assert.match(r.ok('stage', 'check', ...V, '--check', '接口评审过了|no|只听说评审过，没有记录|told', '--by', 'ai', '--at', at('10')), /门控未通过/)
  const out = r.ok('stage', 'check', ...V, '--check', '方案文档已写完|ok|tech-solution.md 已读|manual', '--check', '接口评审过了|ok|没有评审记录|told|azhe|接口上周和前端一起评审过了', '--by', 'ai', '--at', at('11'))
  assert.match(out, /其中 1 条是按口述记的，没有核实：接口评审过了/)
  assert.match(r.ok('status'), /门控核对：10-03 通过（其中 1 条按口述，没有核实）/)
  assert.equal(r.state().versions[0].current.check.checks[1].told.by, 'azhe')
})

test('one sentence cannot be recorded as the quote for two different decisions', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  const V = ['--version', 'v1.0.0'], said = '测试已经签收了，开始发布吧'
  r.ok('version', 'update', ...V, '--goal', '新目标', '--quote', said, '--by', 'xiaolin', '--at', '2026-10-02T09:00')
  r.no(/这句话已经记作另一件事的原话/, 'deploy', '--env', 'production', '--action', 'deploy', '--versions', 'v1.0.0', '--build', 'b1', '--approved-by', 'xiaolin', '--quote', said, '--by', 'ai')
  // The same kind of decision may share a sentence (confirming several named items at once), and short answers repeat.
  const a = r.ok('item', 'add', ...V, '--name', '甲', '--priority', 'P0', '--by', 'ai').match(/编号：(\S+?)（/)[1], b = r.ok('item', 'add', ...V, '--name', '乙', '--priority', 'P1', '--by', 'ai').match(/编号：(\S+?)（/)[1]
  for (const id of [a, b]) r.ok('item', 'confirm', ...V, '--item', id, '--quote', '甲和乙这两条都确认，照这样做', '--by', 'xiaolin')
  r.ok('deploy', '--env', 'production', '--action', 'deploy', '--versions', 'v1.0.0', '--build', 'b1', '--approved-by', 'xiaolin', '--quote', '可以', '--by', 'ai')
  // "Go with your suggestion" is the same sentence every time; a decision that names the suggestion it answers may carry it.
  const follow = '不清楚，你按推荐的来'
  r.ok('config', 'set', '--item', 'market_research', '--status', 'skipped', '--note', '先不做', '--quote', follow, '--by', 'xiaolin')
  r.no(/这句话已经记作另一件事的原话.*--refers-to/, 'version', 'update', ...V, '--goal', '又一个目标', '--quote', follow, '--by', 'xiaolin')
  r.ok('decision', 'add', ...V, '--question', '取消截止时间', '--decision', '开始前 2 小时', '--quote', follow, '--refers-to', '上一条消息第 1 条建议：开始前 2 小时', '--by', 'xiaolin')
  // The one-line positioning can be filled in later, in the person's words.
  r.no(/不是在册成员/, 'project', 'update', '--positioning', '让小店自助预约', '--quote', '面向小店，解决预约', '--by', 'ai')
  r.ok('project', 'update', '--positioning', '让小店的客户自助预约', '--quote', '面向小店，让客户自己约时段', '--by', 'xiaolin')
  assert.equal(r.state().project.positioning, '让小店的客户自助预约')
  // A voided record frees its sentence: the corrected record may quote it again.
  const id = r.state().versions[0].events.find((e) => e.type === 'version_update').id
  r.ok('event', 'void', '--target', id, '--reason', '记错了', '--by', 'ai')
  r.ok('version', 'hold', ...V, '--reason', '等资源', '--resume-when', '人到位', '--quote', said, '--by', 'xiaolin')
})

test('a production deployment stays flagged until what is actually running has been looked at', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  const D = ['deploy', '--env', 'production', '--versions', 'v1.0.0']
  r.no(/还没有生产部署记录/, ...D, '--action', 'verify', '--checked', '看了', '--by', 'ai')
  assert.match(r.ok(...D, '--action', 'deploy', '--build', 'b7', '--approved-by', 'xiaolin', '--quote', '上吧', '--by', 'ai', '--at', '2026-10-05T10:00'), /线上版本标识还没核对/)
  assert.match(r.ok('status'), /v1\.0\.0 b7（10-05 部署，⚠ 线上版本标识还没核对）/)
  r.no(/缺少 --checked/, ...D, '--action', 'verify', '--by', 'ai')
  r.ok(...D, '--action', 'verify', '--checked', '访问 /version 返回 b7', '--by', 'ai', '--at', '2026-10-05T11:00')
  assert.match(r.ok('status'), /v1\.0\.0 b7（10-05 部署）/)
  assert.equal(r.state().online.running.checked, '访问 /version 返回 b7')
  // Checked at the moment of deploying: nothing left open.
  assert.doesNotMatch(r.ok(...D, '--action', 'deploy', '--build', 'b8', '--checked', '页脚显示 b8', '--approved-by', 'xiaolin', '--quote', '再上', '--by', 'ai', '--at', '2026-10-06T10:00'), /还没核对/)
})

test('changing a requirement item that nobody has confirmed leaves it a draft', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  const V = ['--version', 'v1.0.0'], id = r.ok('item', 'add', ...V, '--name', '预约取消', '--priority', 'P0', '--by', 'ai').match(/编号：(\S+?)（/)[1]
  const change = () => r.ok('change', 'open', ...V, '--type', 'requirement', '--summary', '改截止时间', '--reason', '使用者要求', '--scope-impact', 'none', '--affects', 'requirements', '--by', 'ai').match(/编号：(\S+?)。/)[1]
  const c1 = change()
  r.ok('item', 'change', ...V, '--item', id, '--ref', c1, '--by', 'ai')
  let it = r.state().versions[0].items[0]
  assert.equal(it.status, 'draft'); assert.equal(it.ref, c1)
  r.ok('item', 'confirm', ...V, '--item', id, '--quote', '确认', '--by', 'xiaolin')
  r.ok('item', 'change', ...V, '--item', id, '--ref', change(), '--by', 'ai')
  assert.equal(r.state().versions[0].items[0].status, 'changed')
})

test('familiar fields are recorded per member and only produce a hint, never a refusal', () => {
  const r = ready()
  r.ok('whoami', '--set', 'xiaolin')
  assert.match(r.ok('status'), /当前操作者：小林（xiaolin）· 熟悉的领域：没记/)
  r.no(/熟悉的领域「design」不合法/, 'member', 'update', '--id', 'xiaolin', '--familiar', 'design', '--by', 'xiaolin')
  r.ok('member', 'update', '--id', 'xiaolin', '--familiar', 'product,owner', '--quote', '我做产品，也是这个产品的总负责人', '--by', 'xiaolin', '--at', '2026-08-20T11:00')
  r.ok('render')
  assert.deepEqual(JSON.parse(readFileSync(join(r.root, 'cockpit.html'), 'utf8').match(/const DATA = (\{.*\});\n/)[1]).members.find((m) => m.id === 'xiaolin').familiar, ['product', 'owner'])
  assert.match(r.ok('status'), /熟悉的领域：产品、总负责人\n(?!  提示)/)
  newVersion(r, 'v1.0.0', '2026-10-01T09:00')
  // Signing inside a familiar field stays quiet; signing outside it is allowed and surfaces a hint.
  pass(r, 'v1.0.0', 'requirements', 2); pass(r, 'v1.0.0', 'design', 3)
  assert.doesNotMatch(r.ok('status'), /提示：小林/)
  pass(r, 'v1.0.0', 'tech', 4); pass(r, 'v1.0.0', 'test_design', 5)
  assert.match(r.ok('status'), /提示：小林 记下熟悉的领域之后，又在 前端或后端（1 次）、测试（1 次） 做过决定/)
  // Recording the answer, even an unchanged list, clears the hint.
  r.ok('member', 'update', '--id', 'xiaolin', '--familiar', 'product,owner,testing', '--quote', '测试也算上，研发先不加', '--by', 'xiaolin', '--at', '2026-10-06T09:00')
  const out = r.ok('status')
  assert.match(out, /熟悉的领域：产品、总负责人、测试/); assert.doesNotMatch(out, /提示：小林/)
  assert.deepEqual(r.state().members.find((m) => m.id === 'xiaolin').familiar, ['product', 'owner', 'testing'])
  // Other recorded decisions count too: here a product person closes a defect as its verifier.
  r.ok('member', 'update', '--id', 'xiaolin', '--familiar', 'product', '--quote', '还是只记产品吧', '--by', 'xiaolin', '--at', '2026-10-06T10:00')
  const bug = r.ok('defect', 'open', '--version', 'v1.0.0', '--title', '时段重复', '--severity', 'P1', '--found-in', 'test', '--by', 'ai', '--at', '2026-10-06T11:00').match(/编号：(\S+?)（/)[1]
  r.ok('defect', 'status', '--version', 'v1.0.0', '--defect', bug, '--to', 'fixing', '--assignee', 'xiaolin', '--by', 'ai', '--at', '2026-10-06T12:00')
  assert.match(r.ok('status'), /又在 前端或后端（1 次） 做过决定/)
})

test('decisions: the quote holds only what the person said, handing the choice back is not a decision', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00'); r.ok('whoami', '--set', 'xiaolin')
  const V = ['--version', 'v1.0.0'], D = ['decision', 'add', ...V, '--question', '取消截止时间', '--decision', '开始前 2 小时']
  r.no(/不是在册成员/, ...D, '--quote', '取消就按开始前 2 小时吧', '--by', 'ai')
  for (const q of ['你决定', '你看着办吧。', '都行', '你直接替我定了吧', '按规范来']) r.no(/不算决定/, ...D, '--quote', q, '--by', 'xiaolin')
  r.no(/填到 --refers-to/, ...D, '--quote', '按建议（指：开始前 2 小时）', '--by', 'xiaolin')
  for (const q of ['按建议', '可以', '好的', '按你的建议来']) r.no(/加 --refers-to/, ...D, '--quote', q, '--by', 'xiaolin')
  assert.match(r.ok(...D, '--quote', '取消就按开始前 2 小时吧', '--docs', 'requirements.md', '--by', 'xiaolin', '--at', '2026-10-02T10:00'), /编号：D-xiaolin-001/)
  // One "按建议" may settle several listed suggestions: each is its own record pointing at its own suggestion.
  r.ok('decision', 'add', ...V, '--question', '预约上限', '--decision', '3 个', '--quote', '按建议', '--refers-to', '第 2 条：上限 3 个', '--by', 'xiaolin', '--at', '2026-10-02T10:05')
  r.ok('decision', 'add', ...V, '--question', '时段长度', '--decision', '30 分钟', '--quote', '按建议', '--refers-to', '第 1 条：30 分钟', '--by', 'xiaolin', '--at', '2026-10-02T10:06')
  // A sentence said about a decision is not also the confirmation of something else.
  const item = r.ok('item', 'add', ...V, '--name', '取消预约', '--priority', 'P0', '--by', 'ai', '--at', '2026-10-02T10:10').match(/编号：(\S+?)（/)[1]
  r.no(/已经记作另一件事的原话/, 'item', 'confirm', ...V, '--item', item, '--quote', '取消就按开始前 2 小时吧', '--by', 'xiaolin')
  r.no(/没有决定 D-xiaolin-009/, ...D, '--quote', '改成 1 小时', '--replaces', 'D-xiaolin-009', '--by', 'xiaolin')
  r.ok('decision', 'add', ...V, '--question', '取消截止时间', '--decision', '开始前 1 小时', '--quote', '还是改成 1 小时', '--replaces', 'D-xiaolin-001', '--by', 'xiaolin', '--at', '2026-10-03T10:00')
  r.no(/已经被 D-xiaolin-004 替代/, ...D, '--quote', '再改回 2 小时', '--replaces', 'D-xiaolin-001', '--by', 'xiaolin', '--at', '2026-10-03T11:00')
  const ds = r.state().versions[0].decisions
  assert.deepEqual(ds.map((d) => [d.id, d.replacedBy]), [['D-xiaolin-001', 'D-xiaolin-004'], ['D-xiaolin-002', null], ['D-xiaolin-003', null], ['D-xiaolin-004', null]])
  assert.equal(ds[1].refersTo, '第 2 条：上限 3 个'); assert.equal(ds[1].quote, '按建议')
  assert.match(r.ok('decision', 'list', ...V), /D-xiaolin-001 \| 被 D-xiaolin-004 替代/)
  assert.match(r.ok('status'), /决定：有效 3 条，被替代 1 条/)
})

test('changes: registered before the documents move, growing the scope needs a decision, closing needs every document and a person', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00'); r.ok('whoami', '--set', 'xiaolin')
  const V = ['--version', 'v1.0.0'], O = ['change', 'open', ...V, '--type', 'requirement', '--summary', '新增预约取消', '--reason', '门店要求']
  r.no(/受影响的文档「readme」不合法/, ...O, '--scope-impact', 'none', '--affects', 'readme', '--by', 'ai')
  r.no(/缺少 --affects/, ...O, '--scope-impact', 'none', '--by', 'ai')
  r.no(/范围扩大要先有负责人的决定/, ...O, '--scope-impact', 'expand', '--affects', 'requirements', '--by', 'ai')
  r.no(/没有决定 D-xiaolin-001/, ...O, '--scope-impact', 'expand', '--affects', 'requirements', '--decision', 'D-xiaolin-001', '--by', 'ai')
  r.ok('decision', 'add', ...V, '--question', '取消功能放哪个版本', '--decision', '纳入 v1.0.0', '--quote', '取消这版就做', '--by', 'xiaolin', '--at', '2026-10-02T10:00')
  assert.match(r.ok(...O, '--scope-impact', 'expand', '--affects', 'requirements,design-spec', '--decision', 'D-xiaolin-001', '--by', 'ai', '--at', '2026-10-02T10:10'), /编号：CHANGE-xiaolin-001/)
  assert.match(r.ok('status'), /未完结 1 条：CHANGE-xiaolin-001（新增预约取消）还差 需求文档、产品设计/)
  const C = ['--change', 'CHANGE-xiaolin-001']
  r.no(/还有没处理的：需求文档、产品设计/, 'change', 'close', ...V, ...C, '--quote', '改完了', '--by', 'xiaolin')
  r.no(/影响范围里没有 测试用例.*change affect --add test-cases/, 'change', 'handle', ...V, ...C, '--target', 'test-cases', '--by', 'ai')
  r.ok('change', 'affect', ...V, ...C, '--add', 'test-cases', '--by', 'ai', '--at', '2026-10-02T10:20')
  assert.match(r.ok('change', 'handle', ...V, ...C, '--target', 'requirements,design-spec', '--pending', '性能口径 96 个时段还没确认', '--by', 'ai', '--at', '2026-10-02T11:00'), /还差 测试用例；已改但还有待确认：需求文档（性能口径 96 个时段还没确认）、产品设计/)
  assert.match(r.ok('change', 'handle', ...V, ...C, '--target', 'test-cases', '--by', 'ai', '--at', '2026-10-02T12:00'), /已改但还有待确认/)
  // Edited but still carrying something unconfirmed: visible in status, and the change cannot be closed over it.
  assert.match(r.ok('status'), /已改但还有待确认：需求文档（性能口径 96 个时段还没确认）/)
  assert.match(inbox(r), /等你确认：v1\.0\.0 的变更「新增预约取消」里有内容等你确认（xiaolin）/)
  r.no(/还有待确认的内容：需求文档/, 'change', 'close', ...V, ...C, '--quote', '改完了，可以', '--by', 'xiaolin', '--at', '2026-10-02T12:10')
  assert.match(r.ok('change', 'handle', ...V, ...C, '--target', 'requirements,design-spec', '--by', 'ai', '--at', '2026-10-02T12:20'), /都处理完了/)
  assert.match(r.ok('change', 'list', ...V), /范围扩大（D-xiaolin-001） \| 文档都处理完了，等使用者确认完结 \| 2026-10-02 10:10 登记/)
  assert.match(inbox(r), /等你确认：v1\.0\.0 的变更「新增预约取消」文档都改完了，等你确认完结（xiaolin）/)
  // Finishing a change is the person's call, never the agent's.
  r.no(/不是在册成员/, 'change', 'close', ...V, ...C, '--quote', '改完了', '--by', 'ai')
  r.ok('change', 'close', ...V, ...C, '--quote', '这次变更我看过了，可以', '--by', 'xiaolin', '--at', '2026-10-02T13:00')
  r.no(/已经完结/, 'change', 'handle', ...V, ...C, '--target', 'requirements', '--by', 'ai', '--at', '2026-10-02T14:00')
  const ch = r.state().versions[0].changes[0]
  assert.equal(ch.closed.by, 'xiaolin'); assert.deepEqual(ch.targets.map((t) => t.key), ['requirements', 'design-spec', 'test-cases'])
  assert.match(r.ok('status'), /变更：1 条，全部已完结/)
  assert.doesNotMatch(inbox(r), /新增预约取消/)
  // A decision that has been overridden no longer backs a wider scope.
  r.ok('decision', 'add', ...V, '--question', '取消功能放哪个版本', '--decision', '挪到下个版本', '--quote', '取消还是下版再做', '--replaces', 'D-xiaolin-001', '--by', 'xiaolin', '--at', '2026-10-03T09:00')
  r.no(/已经被 D-xiaolin-002 替代/, ...O, '--scope-impact', 'expand', '--affects', 'requirements', '--decision', 'D-xiaolin-001', '--by', 'ai', '--at', '2026-10-03T09:10')
})

test('cases: every item needs one before development, every case has to pass or be waived by a person before release', () => {
  const r = ready(); newVersion(r, 'v1.0.0', '2026-10-01T09:00'); r.ok('whoami', '--set', 'zhouzhou')
  const V = ['--version', 'v1.0.0'], at = (d, h) => `2026-10-${d}T${h}:00`
  pass(r, 'v1.0.0', 'requirements', 2); pass(r, 'v1.0.0', 'design', 3); pass(r, 'v1.0.0', 'tech', 4)
  const f1 = r.state().versions[0].items[0].id
  const f2 = r.ok('item', 'add', ...V, '--name', '取消预约', '--priority', 'P1', '--by', 'ai', '--at', at('05', '08')).match(/编号：(\S+?)（/)[1]
  r.ok('stage', 'enter', ...V, '--stage', 'test_design', '--by', 'ai', '--at', at('05', '09'))
  const C = ['case', 'add', ...V, '--priority', 'P0', '--type', 'api']
  r.no(/还是草稿/, ...C, '--title', '取消成功', '--items', f2, '--by', 'ai')
  r.no(/没有需求条目 FEAT-x/, ...C, '--title', 'x', '--items', 'FEAT-x', '--by', 'ai')
  r.no(/缺少 --note/, ...C, '--title', '弱网下预约', '--by', 'ai')
  r.no(/用例类型/, 'case', 'add', ...V, '--priority', 'P0', '--type', 'unit', '--title', 'x', '--items', f1, '--by', 'ai')
  assert.match(r.ok(...C, '--title', '正常预约', '--items', f1, '--by', 'ai', '--at', at('05', '10')), /编号：TC-zhouzhou-001（未执行）/)
  // The gate counts by itself: the second item has no case yet.
  assert.match(r.ok('stage', 'check', ...V, '--stage', 'test_design', '--check', 'a|ok|b', '--by', 'ai', '--at', at('05', '11')), /还没有用例的条目：FEAT-zhouzhou-002 取消预约/)
  r.ok('item', 'confirm', ...V, '--item', f2, '--quote', '取消预约这条确认', '--by', 'xiaolin', '--at', at('05', '12'))
  r.ok(...C, '--title', '开始前 2 小时内不能取消', '--items', f2, '--by', 'ai', '--at', at('05', '13'))
  r.ok(...C, '--title', '弱网下预约', '--note', '兼容性', '--by', 'ai', '--at', at('05', '13'))
  // Cases are reviewed by someone who did not write them before development may start.
  assert.match(r.ok('stage', 'check', ...V, '--stage', 'test_design', '--check', 'a|ok|b', '--by', 'ai', '--at', at('05', '13')), /进入本阶段后还没有评审记录/)
  r.ok('review', 'add', ...V, '--stage', 'test_design', '--perspective', '测试', '--reviewer', 'agent:独立会话', '--verdict', 'pass', '--by', 'ai', '--at', at('05', '14'))
  assert.match(r.ok('stage', 'check', ...V, '--stage', 'test_design', '--check', 'a|ok|b', '--by', 'ai', '--at', at('05', '15')), /门控通过/)
  r.ok('stage', 'request', ...V, '--stage', 'test_design', '--to', 'zhouzhou', '--summary', '摘要', '--by', 'ai', '--at', at('05', '16'))
  r.ok('stage', 'complete', ...V, '--stage', 'test_design', '--signer', 'zhouzhou', '--quote', '可以', '--by', 'ai', '--at', at('05', '17'))
  const R = ['case', 'result', ...V], T = (n) => `TC-zhouzhou-00${n}`, cs = () => r.state().versions[0].cases
  // Development cannot be signed off on a claim: every P0 case needs a recorded self-test pass.
  r.ok('stage', 'enter', ...V, '--stage', 'dev', '--by', 'ai', '--at', at('06', '09'))
  assert.match(r.ok('stage', 'check', ...V, '--stage', 'dev', '--check', 'a|ok|b', '--by', 'ai', '--at', at('06', '10')), /还没有自测通过记录：TC-zhouzhou-001（未执行）、TC-zhouzhou-002（未执行）、TC-zhouzhou-003（未执行）/)
  r.ok(...R, '--case', `${T(1)},${T(2)},${T(3)}`, '--result', 'pass', '--actual', '本地自测通过', '--by', 'ai', '--at', at('06', '11'))
  assert.match(r.ok('stage', 'check', ...V, '--stage', 'dev', '--check', 'a|ok|b', '--by', 'ai', '--at', at('06', '15')), /门控通过/)
  r.ok('stage', 'request', ...V, '--stage', 'dev', '--to', 'azhe', '--summary', '摘要', '--by', 'ai', '--at', at('06', '16'))
  r.ok('stage', 'complete', ...V, '--stage', 'dev', '--signer', 'azhe', '--quote', '可以', '--by', 'ai', '--at', at('06', '17'))
  // A developer's self-test pass does not survive into the test stage: it was not on the build under test.
  r.ok('stage', 'enter', ...V, '--stage', 'test', '--by', 'ai', '--at', at('07', '09'))
  assert.equal(cs()[0].status, 'regress'); assert.match(cs()[0].why, /进入测试阶段前/)
  r.no(/缺少 --actual/, ...R, '--case', T(1), '--result', 'pass', '--by', 'ai')
  r.no(/没有用例 TC-zhouzhou-007/, ...R, '--case', 'TC-zhouzhou-007', '--result', 'pass', '--actual', 'x', '--by', 'ai')
  r.no(/一条一条记/, ...R, '--case', `${T(1)},${T(2)}`, '--result', 'fail', '--actual', 'x', '--by', 'ai')
  // A result taken on someone's word: one case per sentence, and the speaker is a member.
  r.no(/一次只记一条/, ...R, '--case', `${T(1)},${T(2)}`, '--result', 'pass', '--actual', '口述', '--quote', '这两条我都测过了', '--by', 'zhouzhou')
  r.no(/不是在册成员/, ...R, '--case', T(1), '--result', 'pass', '--actual', '口述', '--quote', '正常预约我手工测过了没问题', '--by', 'ai')
  r.ok(...R, '--case', `${T(1)},${T(2)}`, '--result', 'pass', '--actual', '接口测试 12 条断言全过', '--build', 'b20', '--by', 'ai', '--at', at('07', '10'))
  r.ok(...R, '--case', T(3), '--result', 'blocked', '--actual', '没有弱网环境', '--by', 'ai', '--at', at('07', '11'))
  assert.match(r.ok('stage', 'check', ...V, '--stage', 'test', '--check', 'a|ok|b', '--by', 'ai', '--at', at('07', '12')), /还没通过：TC-zhouzhou-003（阻塞）/)
  assert.match(r.ok('status'), /用例：3 条（通过 2、阻塞 1）/)
  // Changing a requirement sends its passed cases back for another run.
  const chg = r.ok('change', 'open', ...V, '--type', 'requirement', '--summary', '取消截止改为 1 小时', '--reason', '用户反馈', '--scope-impact', 'none', '--affects', 'requirements,test-cases', '--by', 'ai', '--at', at('07', '13')).match(/编号：(\S+?)。/)[1]
  r.ok('item', 'change', ...V, '--item', f2, '--ref', chg, '--by', 'ai', '--at', at('07', '14'))
  assert.deepEqual(cs().map((x) => x.status), ['pass', 'regress', 'blocked']); assert.match(cs()[1].why, new RegExp(chg))
  r.ok(...R, '--case', T(2), '--result', 'pass', '--actual', '开始前 59 分钟取消被拒绝', '--build', 'b21', '--by', 'ai', '--at', at('07', '15'))
  r.ok('case', 'regress', ...V, '--case', T(1), '--reason', '预约接口重构', '--by', 'ai', '--at', at('07', '15'))
  r.ok(...R, '--case', T(1), '--result', 'pass', '--actual', '正常预约我手工测过了没问题', '--quote', '正常预约我手工测过了没问题', '--by', 'zhouzhou', '--at', at('07', '16'))
  // Only a person can let a case that did not pass through, one case at a time.
  r.no(/不是在册成员/, 'case', 'waive', ...V, '--case', T(3), '--scope', '弱网', '--quote', '先不测', '--by', 'ai')
  r.no(/逐条/, 'case', 'waive', ...V, '--case', `${T(2)},${T(3)}`, '--scope', '弱网', '--quote', '先不测', '--by', 'zhouzhou')
  r.ok('case', 'waive', ...V, '--case', T(3), '--scope', '没有弱网环境，本版只在办公网使用', '--until', 'v1.1.0', '--quote', '弱网这条这版先不测，下版补', '--by', 'zhouzhou', '--at', at('07', '17'))
  assert.match(r.ok('stage', 'check', ...V, '--stage', 'test', '--check', 'a|ok|b', '--by', 'ai', '--at', at('07', '18')), /门控通过/)
  // The gate says which passes rest on someone's word rather than on a run the agent saw.
  assert.match(r.state().versions[0].current.check.checks[0].evidence, /其中 1 条的通过是按人说的记的，没有执行记录：TC-zhouzhou-001/)
  assert.equal(cs()[0].runs.length, 3); assert.equal(cs()[2].waiver.until, 'v1.1.0')
  const out = r.ok('case', 'list', ...V)
  assert.match(out, /共 3 条：通过 2、已豁免 1/); assert.match(out, /TC-zhouzhou-003 \| P0 \| 接口 \| 已豁免（没有弱网环境，本版只在办公网使用）/)
  assert.equal(r.ok('case', 'list', ...V, '--status', 'waived').split('\n').length, 2)
  // A case whose only item left the version no longer holds the gate.
  r.ok('item', 'drop', ...V, '--item', f2, '--reason', '延后', '--quote', '取消预约挪到下一版', '--by', 'xiaolin', '--at', at('07', '19'))
  assert.match(r.ok('status'), /用例：2 条（通过 1、已豁免 1）/)
})

test('backlog: numbers come from the command, review and version are a person\'s calls, the state follows the version', () => {
  const r = ready()
  r.ok('whoami', '--set', 'xiaolin')
  const add = (title, ...extra) => r.ok('req', 'add', '--title', title, '--by', 'ai', '--at', '2026-09-01T10:00', ...extra).match(/编号：(\S+?)（/)[1]
  const a = add('导出预约记录', '--desc', '门店每月要对账', '--from', '门店店长'), b = add('预约提醒短信'), c = add('积分商城')
  assert.deepEqual([a, b, c], ['REQ-xiaolin-001', 'REQ-xiaolin-002', 'REQ-xiaolin-003'])
  assert.match(r.ok('status'), /需求池：待评审 3 条/)
  assert.match(inbox(r), /等你评审：需求池有 3 条想法等评审（xiaolin）/)
  const req = (id) => r.state().reqs.find((x) => x.id === id)

  // Review: only a member decides, with their own words; "not now" and "no" need a reason.
  r.no(/不是在册成员/, 'req', 'decide', '--req', a, '--to', 'confirmed', '--quote', '做', '--by', 'ai', '--at', '2026-09-02T10:00')
  r.no(/原话/, 'req', 'decide', '--req', a, '--to', 'confirmed', '--by', 'xiaolin', '--at', '2026-09-02T10:00')
  r.no(/需求池里没有/, 'req', 'decide', '--req', 'REQ-xiaolin-009', '--to', 'confirmed', '--quote', '做', '--by', 'xiaolin')
  r.no(/原因/, 'req', 'decide', '--req', c, '--to', 'rejected', '--quote', '积分商城不做', '--by', 'xiaolin', '--at', '2026-09-02T10:00')
  r.ok('req', 'decide', '--req', a, '--to', 'confirmed', '--priority', 'P1', '--quote', '导出要做，排 P1', '--by', 'xiaolin', '--at', '2026-09-02T10:00')
  r.ok('req', 'decide', '--req', b, '--to', 'deferred', '--reason', '短信通道还没谈', '--quote', '短信先放放', '--by', 'xiaolin', '--at', '2026-09-02T10:10')
  r.ok('req', 'decide', '--req', c, '--to', 'rejected', '--reason', '和产品定位无关', '--quote', '积分商城不做', '--by', 'xiaolin', '--at', '2026-09-02T10:20')
  assert.deepEqual([a, b, c].map((id) => req(id).status), ['confirmed', 'deferred', 'rejected'])
  assert.equal(req(a).priority, 'P1')
  assert.match(r.ok('status'), /需求池：已确认还没排版本 1 条/)
  assert.doesNotMatch(inbox(r), /等你评审/)

  // Into a version: a person's call too. The version may not exist yet; a rejected item has to be re-decided first.
  r.no(/不是在册成员/, 'req', 'plan', '--req', a, '--version', 'v1.0.0', '--quote', '放 1.0', '--by', 'ai', '--at', '2026-09-03T10:00')
  r.no(/已拒绝/, 'req', 'plan', '--req', c, '--version', 'v1.0.0', '--quote', '积分放 1.0', '--by', 'xiaolin', '--at', '2026-09-03T10:00')
  assert.match(r.ok('req', 'plan', '--req', a, '--version', 'v1.0.0', '--quote', '导出放 1.0', '--by', 'xiaolin', '--at', '2026-09-03T10:00'), /还没建/)
  assert.equal(req(a).status, 'planned'); assert.equal(req(a).versionExists, false)
  newVersion(r, 'v1.0.0', '2026-09-30T10:00')
  assert.equal(req(a).versionExists, true)

  // A requirement item can say which backlog line it comes from, but only inside the version that line was put in.
  r.no(/还没有纳入任何版本/, 'item', 'add', '--version', 'v1.0.0', '--name', '短信提醒', '--priority', 'P1', '--req', b, '--by', 'ai', '--at', '2026-10-01T09:30')
  const feat1 = r.ok('item', 'add', '--version', 'v1.0.0', '--name', '导出 Excel', '--priority', 'P0', '--req', a, '--by', 'ai', '--at', '2026-10-01T09:30').match(/编号：(\S+?)（/)[1]
  assert.deepEqual(req(a).items, [feat1])
  // A name that repeats its module in front is stored once.
  const feat2 = r.ok('item', 'add', '--version', 'v1.0.0', '--module', '导出', '--name', '导出：按月筛选', '--priority', 'P1', '--by', 'ai', '--at', '2026-10-01T09:34').match(/编号：(\S+?)（/)[1]
  assert.equal(r.state().versions[0].items.find((x) => x.id === feat2).name, '按月筛选')
  r.ok('item', 'confirm', '--version', 'v1.0.0', '--item', feat2, '--quote', '按月筛选也要', '--by', 'xiaolin', '--at', '2026-10-01T09:36')
  r.ok('item', 'confirm', '--version', 'v1.0.0', '--item', feat1, '--quote', '确认', '--by', 'xiaolin', '--at', '2026-10-01T09:40')

  // Changing one's mind: deferring takes it out of the version, confirming again and planning puts it back.
  assert.match(r.ok('req', 'decide', '--req', a, '--to', 'deferred', '--reason', '人手不够', '--quote', '导出这版先不做了', '--by', 'xiaolin', '--at', '2026-10-01T11:00'), /已从 v1.0.0 里拿出来/)
  assert.equal(req(a).status, 'deferred'); assert.equal(req(a).version, null)
  r.ok('req', 'plan', '--req', a, '--version', 'v1.0.0', '--quote', '还是这版做导出', '--by', 'xiaolin', '--at', '2026-10-01T12:00')
  assert.equal(req(a).status, 'planned')
  assert.match(r.ok('req', 'list', '--status', 'planned'), new RegExp(`${a} \\| 已纳入版本 v1.0.0 \\| P1 .*展开为 ${feat1}`))
  r.no(/状态/, 'req', 'list', '--status', 'nope')

  // An abandoned version gives the item back to the pool; a released one settles it for good.
  rawVersion(r, 'v1.1.0', '2026-10-02T10:00')
  r.ok('req', 'decide', '--req', b, '--to', 'confirmed', '--quote', '短信通道谈好了，可以做', '--by', 'xiaolin', '--at', '2026-10-02T11:00')
  r.ok('req', 'plan', '--req', b, '--version', 'v1.1.0', '--quote', '短信放 1.1', '--by', 'xiaolin', '--at', '2026-10-02T11:10')
  r.ok('version', 'abandon', '--version', 'v1.1.0', '--reason', '方向调整', '--quote', '1.1 不做了', '--by', 'xiaolin', '--at', '2026-10-02T12:00')
  assert.equal(req(b).status, 'confirmed'); assert.equal(req(b).version, null)
  r.no(/已经放弃/, 'req', 'plan', '--req', b, '--version', 'v1.1.0', '--quote', '短信还是放 1.1 吧', '--by', 'xiaolin', '--at', '2026-10-02T13:00')

  // A version that is deployed but not signed off as delivered: calling its defect a production defect takes a person's word.
  r.ok('deploy', '--env', 'production', '--action', 'deploy', '--versions', 'v1.0.0', '--build', 'b0', '--checked', '页脚 b0', '--approved-by', 'xiaolin', '--quote', '先上', '--by', 'azhe', '--at', '2026-10-02T14:00')
  r.no(/还没有交付签收.*--confirmed-by/, 'prod', 'open', '--title', '页面打不开', '--severity', 'P1', '--found-version', 'v1.0.0', '--by', 'ai', '--at', '2026-10-02T15:00')
  r.ok('prod', 'open', '--title', '页面打不开', '--severity', 'P1', '--found-version', 'v1.0.0', '--confirmed-by', 'xiaolin', '--quote', '用户已经在用了，按线上问题处理', '--by', 'ai', '--at', '2026-10-02T15:00')

  // After the requirements stage, putting something into the version is a scope change, and the command says so.
  const d = add('候补排队')
  assert.match(r.ok('req', 'plan', '--req', d, '--version', 'v1.0.0', '--quote', '候补排队放 1.0', '--by', 'xiaolin', '--at', '2026-10-03T09:00'), /item add --req/)
  pass(r, 'v1.0.0', 'requirements', 5)
  const e = r.ok('req', 'add', '--title', '改期', '--by', 'ai', '--at', '2026-10-06T09:00').match(/编号：(\S+?)（/)[1]
  assert.match(r.ok('req', 'plan', '--req', e, '--version', 'v1.0.0', '--quote', '改期也放 1.0', '--by', 'xiaolin', '--at', '2026-10-06T10:00'), /范围变更.*change open/)

  // Once the version is out, the line is settled.
  for (const [st, day] of [['design', 7], ['tech', 8], ['test_design', 9], ['dev', 10], ['test', 11]]) pass(r, 'v1.0.0', st, day)
  r.ok('deploy', '--env', 'production', '--action', 'deploy', '--versions', 'v1.0.0', '--build', 'b1', '--checked', '页脚显示 b1', '--approved-by', 'xiaolin', '--quote', '上', '--by', 'azhe', '--at', '2026-10-12T21:00')
  pass(r, 'v1.0.0', 'release', 13)
  assert.equal(req(a).status, 'released')
  r.no(/已经随 v1.0.0 上线/, 'req', 'decide', '--req', a, '--to', 'deferred', '--reason', 'x', '--quote', '导出撤掉', '--by', 'xiaolin', '--at', '2026-10-20T10:00')
})

test('ops changes: tried in a test environment first, production needs an approval, closing needs evidence and a person', () => {
  const r = ready()
  r.ok('whoami', '--set', 'azhe')
  const at = (d, h = '10') => ['--at', `2026-10-${d}T${h}:00`]
  r.no(/为什么改/, 'ops', 'open', '--title', 'pm2 改 docker', '--by', 'ai', ...at('01'))
  const id = r.ok('ops', 'open', '--title', 'pm2 改 docker', '--reason', '统一部署方式', '--from', '运维', '--by', 'ai', ...at('01')).match(/编号：(\S+?)。/)[1]
  assert.equal(id, 'OPS-azhe-001')
  assert.match(r.ok('status'), /运维变更：没关闭的 1 条（OPS-azhe-001 pm2 改 docker：分析中）/)
  const st = () => r.state().ops[0].status

  // Production comes after a run in a test environment, or after a person decided to go on without one.
  r.no(/还没在测试环境做过/, 'ops', 'execute', '--ops', id, '--approved-by', 'xiaolin', '--quote', '切吧', '--by', 'azhe', ...at('02'))
  r.no(/不是在册成员/, 'ops', 'test', '--ops', id, '--skip', '--reason', '没有测试环境', '--quote', '直接上', '--by', 'ai', ...at('02'))
  r.ok('ops', 'test', '--ops', id, '--evidence', '测试环境用 docker 部署，预约、取消两条链路通过，记录在 ops-changes.md', '--by', 'ai', ...at('02'))
  assert.equal(st(), 'tested')
  r.no(/谁批准的/, 'ops', 'execute', '--ops', id, '--by', 'azhe', ...at('03'))
  r.no(/不是在册成员/, 'ops', 'execute', '--ops', id, '--approved-by', 'ai', '--quote', '切吧', '--by', 'azhe', ...at('03'))
  assert.match(r.ok('ops', 'execute', '--ops', id, '--approved-by', 'xiaolin', '--quote', '今晚切', '--by', 'azhe', ...at('03')), /读回核对还没记/)
  assert.match(inbox(r), /等你确认：运维变更「pm2 改 docker」已在生产执行，等验证和确认（xiaolin）/)

  // Rolled back, fixed, executed again; closing an executed change needs evidence and a member's own words.
  r.ok('ops', 'rollback', '--ops', id, '--reason', '上传目录没挂载', '--approved-by', 'xiaolin', '--quote', '先切回去', '--by', 'azhe', ...at('03', '12'))
  assert.equal(st(), 'rolledback')
  r.no(/没有在生产执行的变更可回滚/, 'ops', 'rollback', '--ops', id, '--reason', 'x', '--by', 'azhe', ...at('03', '13'))
  r.ok('ops', 'execute', '--ops', id, '--approved-by', 'xiaolin', '--quote', '挂载补上了，再切', '--checked', '容器在跑，环境变量已核对', '--by', 'azhe', ...at('04'))
  r.no(/生产业务验证的证据/, 'ops', 'close', '--ops', id, '--quote', '没问题', '--by', 'xiaolin', ...at('05'))
  r.no(/不是在册成员/, 'ops', 'close', '--ops', id, '--evidence', '三条链路通过', '--quote', '没问题', '--by', 'ai', ...at('05'))
  r.ok('ops', 'close', '--ops', id, '--evidence', '生产上预约、取消、建时段三条链路通过，观察 30 分钟', '--quote', '没问题，关了吧', '--by', 'xiaolin', ...at('05'))
  assert.equal(st(), 'done')
  r.no(/已经关闭/, 'ops', 'execute', '--ops', id, '--approved-by', 'xiaolin', '--quote', '再来', '--by', 'azhe', ...at('06'))
  assert.doesNotMatch(r.ok('status'), /运维变更：/)
  assert.doesNotMatch(inbox(r), /运维变更/)

  // No test environment: a person takes the risk in their own words. An irreversible change cannot be recorded as rolled back.
  const b = r.ok('ops', 'open', '--title', '数据库大版本升级', '--reason', '旧版本停止维护', '--by', 'ai', ...at('07')).match(/编号：(\S+?)。/)[1]
  r.ok('ops', 'test', '--ops', b, '--skip', '--reason', '测试环境没有同规格的库', '--quote', '风险我知道，继续', '--by', 'xiaolin', ...at('07', '11'))
  r.ok('ops', 'execute', '--ops', b, '--approved-by', 'xiaolin', '--quote', '升吧', '--irreversible', '--by', 'azhe', ...at('08'))
  r.no(/不可逆/, 'ops', 'rollback', '--ops', b, '--reason', '慢查询', '--by', 'azhe', ...at('09'))
  // Dropped before production: a reason and a person.
  const c = r.ok('ops', 'open', '--title', '换 CDN', '--reason', '降成本', '--by', 'ai', ...at('10')).match(/编号：(\S+?)。/)[1]
  r.no(/原因/, 'ops', 'close', '--ops', c, '--quote', '不换了', '--by', 'xiaolin', ...at('11'))
  r.ok('ops', 'close', '--ops', c, '--reason', '报价没谈下来', '--quote', '不换了', '--by', 'xiaolin', ...at('11'))
  assert.deepEqual(r.state().ops.map((o) => o.status), ['done', 'executed', 'cancelled'])
  assert.match(r.ok('ops', 'list'), /OPS-azhe-002 \| 生产已执行/)
})

test('a defect caught by a production acceptance case can be verified after the version was sent back', () => {
  const r = ready(), V = ['--version', 'v1.0.0']
  r.ok('whoami', '--set', 'xiaolin')
  newVersion(r, 'v1.0.0', '2026-09-30T10:00')
  for (const [st, day] of [['requirements', 1], ['design', 2], ['tech', 3], ['test_design', 4], ['dev', 5], ['test', 6]]) pass(r, 'v1.0.0', st, day)
  r.ok('stage', 'enter', ...V, '--stage', 'release', '--by', 'ai', '--at', '2026-10-07T09:00')
  r.ok('deploy', '--env', 'production', '--action', 'deploy', '--versions', 'v1.0.0', '--build', 'b1', '--checked', '页脚显示 b1', '--approved-by', 'xiaolin', '--quote', '上', '--by', 'azhe', '--at', '2026-10-07T10:00')
  const tc = r.state().versions[0].cases[0].id
  const ac = r.ok('case', 'add', ...V, '--type', 'acceptance', '--title', '线上完成预约', '--priority', 'P0', '--source', tc, '--by', 'ai', '--at', '2026-10-07T11:00').match(/编号：(\S+?)（/)[1]
  r.ok('case', 'result', ...V, '--case', ac, '--result', 'fail', '--actual', '提交预约返回 500', '--by', 'ai', '--at', '2026-10-07T12:00')
  const bug = r.ok('defect', 'open', ...V, '--title', '线上提交预约 500', '--severity', 'P0', '--found-in', 'acceptance', '--case', ac, '--by', 'ai', '--at', '2026-10-07T12:10').match(/编号：(\S+?)[（。]/)[1]
  r.ok('stage', 'rollback', ...V, '--from', 'release', '--to', 'dev', '--reason', '线上 500', '--ref', bug, '--quote', '退回去修', '--by', 'xiaolin', '--at', '2026-10-07T13:00')
  // Going back to development: the old passes no longer count as a self-test of the fix.
  assert.equal(r.state().versions[0].cases.find((x) => x.id === tc).status, 'regress')
  r.ok('defect', 'status', ...V, '--defect', bug, '--to', 'fixing', '--by', 'ai', '--at', '2026-10-08T10:00')
  r.ok('defect', 'status', ...V, '--defect', bug, '--to', 'fixed', '--by', 'ai', '--at', '2026-10-08T11:00')
  // The acceptance case cannot run outside the release stage, so the fix is verified in the test environment, in words.
  r.no(/发布/, 'case', 'result', ...V, '--case', ac, '--result', 'pass', '--actual', 'x', '--by', 'ai', '--at', '2026-10-08T12:00')
  r.no(/在测试环境是怎么验证修复的/, 'defect', 'status', ...V, '--defect', bug, '--to', 'verifying', '--by', 'ai', '--at', '2026-10-08T12:00')
  assert.match(r.ok('defect', 'status', ...V, '--defect', bug, '--to', 'verifying', '--note', '测试环境重跑预约回归用例，返回 200', '--by', 'ai', '--at', '2026-10-08T12:00'), /重新部署到生产后要重新执行/)
  r.ok('defect', 'close', ...V, '--defect', bug, '--verifier', 'zhouzhou', '--quote', '修复我验过了', '--by', 'ai', '--at', '2026-10-08T13:00')
  // The release gate still asks for the acceptance case on the redeployed version.
  assert.equal(r.state().versions[0].cases.find((x) => x.id === ac).status, 'regress')
})
