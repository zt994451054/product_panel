// Replays events into the current state. Pure: no file or git access.
// Nothing here is stored; every number is recomputed from the events on each run.

export const FLOWS = {
  standard: ['requirements', 'design', 'tech', 'test_design', 'dev', 'test', 'release'],
  hotfix: ['tech', 'test_design', 'dev', 'test', 'release'],
}
export const STAGES = FLOWS.standard
export const STAGE_NAME = { requirements: '需求分析', design: '产品设计', tech: '技术方案', test_design: '测试设计', dev: '开发中', test: '测试', release: '发布' }
// These two gates always belong to a human; hard-coded on purpose so no setting can open them.
export const FIXED_HUMAN = ['test', 'release']
export const ITEM_STATUS = { draft: '草稿', confirmed: '已确认', changed: '已变更', dropped: '已移出' }
export const DEFECT_STATUS = { open: '待修复', fixing: '修复中', fixed: '已修复待复测', verifying: '待验收', closed: '已关闭', waived: '已豁免' }
// Which status a defect may move to from each status. Reopening always goes back to "open".
export const DEFECT_NEXT = { open: ['fixing', 'fixed'], fixing: ['fixed', 'open'], fixed: ['verifying', 'open'], verifying: ['closed', 'open'], closed: ['open'], waived: ['open'] }
export const CASE_STATUS = { pending: '未执行', pass: '通过', fail: '失败', blocked: '阻塞', regress: '需回归', waived: '已豁免', accepted: '已验收' }
export const CASE_TYPE = { ui: 'UI交互', ui_restore: 'UI还原', backend: '后端', api: '接口', e2e: 'E2E', manual: '手工', acceptance: '生产验收' }
export const CHANGE_TYPE = { requirement: '需求变更', design: '设计调整', tech: '技术方案变更', testing: '测试调整', scope_cut: '范围裁剪' }
export const CHANGE_IMPACT = { none: '不变', expand: '扩大', shrink: '缩小' }
// The documents a change may touch. A change is finished only when every one it names has been handled.
export const CHANGE_TARGETS = {
  requirements: '需求文档', 'design-spec': '产品设计', prototype: '原型', 'tech-solution': '技术方案', 'api-design': '接口设计', 'db-design': '数据库设计',
  release: '发布流程', 'release-items': '发布关键项', 'test-plan': '测试计划', 'test-cases': '测试用例', 'product-arch': '产品架构基线', 'tech-arch': '技术架构基线',
}
export const PROD_STATUS = { undecided: '还没定怎么处理', planned: '待修复', fixing: '修复中', fixed: '已修复', closed: '不修，已关闭' }
export const REQ_STATUS = { pending: '待评审', confirmed: '已确认', planned: '已纳入版本', released: '已上线', deferred: '已推迟', rejected: '已拒绝' }
export const OPS_STATUS = { analyzing: '分析中', tested: '测试环境已验证', untested: '没在测试环境验证，使用者决定继续', executed: '生产已执行，等验证和确认', rolledback: '已回滚', done: '已完成', cancelled: '已取消' }
export const PROD_STRATEGY = { hotfix: '立即热修复', maintenance: '纳入维护版本', product: '纳入产品版本' }
export const DEFECT_FOUND = { self_test: '开发自测', test: '测试', prod_verify: '生产业务验证', acceptance: '生产验收' }
export const MODES = ['auto', 'review_human', 'human'] // loosest to strictest
export const DEFAULT_SETTINGS = { 'stall_days.standard': 14, 'stall_days.hotfix': 2 }
export const CONFIG_STATUS = ['todo', 'skipped', 'draft', 'confirmed', 'na']

const dayFmt = {}
/** Calendar day (YYYY-MM-DD) of an instant in the project time zone. */
export function dayIn(tz, iso) {
  const f = dayFmt[tz ?? ''] ??= new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
  return f.format(new Date(iso))
}

export function derive(events, defs = [], { now = new Date().toISOString() } = {}) {
  const voided = new Set(events.filter((e) => e.type === 'void').map((e) => e.target))
  const tz = events.find((e) => e.type === 'project_init' && !voided.has(e.id))?.timezone
  const day = (iso) => dayIn(tz, iso)
  const dayDiff = (a, b) => Math.round((Date.parse(day(b)) - Date.parse(day(a))) / 86400000)
  const hours = (a, b) => (Date.parse(b) - Date.parse(a)) / 3600000
  const later = (a, b) => (Date.parse(a) > Date.parse(b) ? a : b), earlier = (a, b) => (Date.parse(a) < Date.parse(b) ? a : b)

  const project = { info: null, members: new Map(), settings: { ...DEFAULT_SETTINGS }, settingHistory: [], config: new Map(), modules: new Map(), deploys: [], prods: new Map(), reqs: new Map(), ops: new Map(), conflicts: [] }
  const versions = new Map(), signoffs = []
  // Ledger numbers (requirement items, defects) are unique across the whole project, whatever version they sit in.
  const ledger = new Map()

  const newVersion = (e) => ({
    id: e.version, create: e, attrs: { ...e }, flow: e.flow,
    stages: Object.fromEntries(FLOWS[e.flow].map((s) => [s, { intervals: [], signoff: null, everDone: false, untracked: false, rollbacks: 0 }])),
    open: null, holds: [], abandoned: null, blocks: [], progress: null, replans: [], rollbacks: [], checks: [], requests: [], downstream: [], items: new Map(), defects: new Map(), decisions: new Map(), changes: new Map(), cases: new Map(), reviews: new Map(), conflicts: [], duplicates: [], log: [],
  })
  const paused = (v) => v.holds.length > 0 && !v.holds.at(-1).to
  const nextStage = (v) => FLOWS[v.flow].find((s) => !v.stages[s].signoff && !v.stages[s].untracked) ?? null

  for (const e of events) {
    if (e.type === 'void') { versions.get(e.scope)?.log.push({ e }); continue }
    // Voiding a version creation also retires everything that was written against it.
    if (voided.has(e.id) || (e.create && voided.has(e.create))) { versions.get(e.scope)?.log.push({ e, voided: true }); continue }

    if (e.scope === 'project') {
      const bad = (why) => project.conflicts.push({ e, why })
      switch (e.type) {
        case 'project_init': if (project.info) bad('项目已经初始化过，这条重复的初始化没有生效'); else project.info = { ...e }; break
        case 'project_update': if (project.info) Object.assign(project.info, e.set); else bad('项目还没有初始化'); break
        case 'member_add': if (project.members.has(e.member.id)) bad(`成员标识 ${e.member.id} 已存在，这条没有生效`); else project.members.set(e.member.id, { ...e.member, active: true, joined: day(e.at), familiarAt: e.member.familiar ? e.at : null }); break
        case 'member_update': { const m = project.members.get(e.member); if (m) Object.assign(m, e.set, e.set.familiar ? { familiarAt: e.at } : {}); else bad(`成员 ${e.member} 不存在`); break }
        case 'member_deactivate': { const m = project.members.get(e.member); if (m) m.active = false; else bad(`成员 ${e.member} 不存在`); break }
        case 'setting_set': {
          const stage = e.key.startsWith('gate.') ? e.key.slice(5) : null
          if (stage && FIXED_HUMAN.includes(stage)) bad(`「${STAGE_NAME[stage]}」的签收固定由人完成，这次修改没有生效`)
          else { project.settings[e.key] = e.value; project.settingHistory.push(e) }
          break
        }
        case 'config_set': project.config.set(e.item, e); break
        case 'module_set': project.modules.set(e.module, e); break
        case 'deploy': project.deploys.push(e); break
        // Production defects live at project level: they are found on a released version and fixed in another one.
        case 'prod_open': if (project.prods.has(e.prod)) bad(`生产缺陷编号 ${e.prod} 已经登记过，这条没有生效`); else project.prods.set(e.prod, { id: e.prod, title: e.title, severity: e.severity, confirmed: false, foundIn: e.found_version, how: e.how ?? null, at: e.at, by: e.by, decision: null, closed: null }); break
        case 'prod_decide': case 'prod_close': {
          const p = project.prods.get(e.prod)
          if (!p) bad(`生产缺陷 ${e.prod} 没有登记`)
          else if (p.closed) bad(`生产缺陷 ${e.prod} 已经关闭，这条没有生效`)
          else if (e.type === 'prod_close') p.closed = { by: e.by, quote: e.quote, reason: e.reason, at: e.at }
          else { if (e.severity) { p.severity = e.severity; p.confirmed = true } p.decision = { strategy: e.strategy, target: e.target ?? null, by: e.by, quote: e.quote, at: e.at } }
          break
        }
        // Changes to how the product runs (not what it does): tried in a test environment, approved, executed, verified, confirmed.
        case 'ops_open': if (project.ops.has(e.ops)) bad(`运维变更编号 ${e.ops} 已经登记过，这条没有生效`); else project.ops.set(e.ops, { id: e.ops, title: e.title, reason: e.reason ?? null, from: e.from ?? null, scope: e.scope ?? null, at: e.at, by: e.recorded_by, status: 'analyzing', test: null, exec: null, rollback: null, closed: null }); break
        case 'ops_test': case 'ops_execute': case 'ops_rollback': case 'ops_close': {
          const o = project.ops.get(e.ops)
          if (!o) bad(`运维变更 ${e.ops} 没有登记`)
          else if (o.closed) bad(`运维变更 ${e.ops} 已经关闭，这条没有生效`)
          else if (e.type === 'ops_test') { o.test = e.skipped ? { skipped: true, by: e.by, quote: e.quote, reason: e.reason ?? null, at: e.at } : { evidence: e.evidence, at: e.at }; if (!o.exec) o.status = e.skipped ? 'untested' : 'tested' }
          else if (e.type === 'ops_execute') { o.exec = { by: e.approved.by, quote: e.approved.quote, checked: e.checked ?? null, irreversible: !!e.irreversible, at: e.at }; o.rollback = null; o.status = 'executed' }
          else if (e.type === 'ops_rollback') { o.rollback = { reason: e.reason, by: e.approved?.by ?? null, quote: e.approved?.quote ?? null, at: e.at }; o.status = 'rolledback' }
          else { o.closed = { by: e.by, quote: e.quote, evidence: e.evidence ?? null, reason: e.reason ?? null, at: e.at }; o.status = o.status === 'executed' ? 'done' : o.status === 'rolledback' ? 'rolledback' : 'cancelled' }
          break
        }
        // The backlog: one line per idea, across versions. Whether to do it and which version takes it are a person's calls.
        case 'req_add': if (project.reqs.has(e.req)) bad(`需求池编号 ${e.req} 已经登记过，这条没有生效`); else project.reqs.set(e.req, { id: e.req, title: e.title, desc: e.desc ?? null, from: e.from ?? null, note: e.note ?? null, priority: null, at: e.at, by: e.recorded_by, decision: null, plan: null }); break
        case 'req_decide': case 'req_plan': {
          const q = project.reqs.get(e.req)
          if (!q) bad(`需求池里没有 ${e.req}`)
          else if (e.type === 'req_plan') q.plan = { version: e.version, by: e.by, quote: e.quote, at: e.at }
          else {
            q.decision = { to: e.to, reason: e.reason ?? null, by: e.by, quote: e.quote, at: e.at }
            if (e.priority) q.priority = e.priority
            // Saying "not now" or "no" takes it out of whatever version it was put in.
            if (e.to !== 'confirmed') q.plan = null
          }
          break
        }
      }
      continue
    }

    let v = versions.get(e.scope)
    const bad = (why) => { (v ?? project).conflicts.push({ e, why }); v?.log.push({ e, conflict: why }) }
    if (e.type === 'version_create') {
      if (v) { bad(`版本号 ${e.version} 已经被占用（${day(v.create.at)} 创建，目标「${v.create.goal}」）。这条在 ${e.src?.branch ?? '另一处'} 创建的「${e.goal}」没有生效，需要换一个版本号`); continue }
      if (!FLOWS[e.flow]) { project.conflicts.push({ e, why: `不认识的流程类型 ${e.flow}` }); continue }
      v = newVersion(e); versions.set(e.scope, v); v.log.push({ e }); continue
    }
    if (!v) { bad(`${e.scope} 还没有创建，这条没有生效`); continue }
    // Every version event names the creation it was written against. After a version-number clash, the events of the
    // losing side must not act on the winner's version.
    if (e.create && e.create !== v.create.id) { bad(`这条记录属于另一个撞了号的 ${e.scope}（在 ${e.src?.branch ?? '另一处'} 上），没有生效。那个版本换号后要重新记录`); continue }
    // Two people working offline can record the same step twice. The later copy changes nothing and is not a contradiction.
    const dup = (why) => { v.duplicates.push({ e, why }); v.log.push({ e, duplicate: why }) }
    if (e.type === 'stage_enter' && (v.open === e.stage || v.stages[e.stage]?.signoff)) { dup(`「${STAGE_NAME[e.stage]}」${v.open === e.stage ? '已经在进行中' : '已经签收'}，这条重复的进入阶段没有再算一次`); continue }
    if (['gate_check', 'signoff_request', 'stage_complete'].includes(e.type) && v.open !== e.stage && v.stages[e.stage]?.signoff) { dup(`「${STAGE_NAME[e.stage]}」已经签收，这条晚到的记录没有再算一次`); continue }
    const isStage = ['stage_enter', 'stage_complete', 'stage_rollback', 'gate_check', 'signoff_request', 'onboard'].includes(e.type)
    if (isStage && v.abandoned) { bad('版本已放弃，不能再推进阶段'); continue }
    if (isStage && paused(v)) { bad('版本挂起中，恢复后才能推进阶段'); continue }
    if (v.stages.release.signoff && ['hold', 'abandon', 'replan', 'onboard', 'stage_rollback', 'item_add', 'item_status', 'defect_open', 'defect_status', 'defect_waive', 'decision_add', 'change_open', 'change_affect', 'change_handle', 'change_close', 'case_add', 'case_result', 'case_regress', 'case_waive', 'case_accept', 'review_add', 'review_resolve'].includes(e.type)) { bad('版本已经发布，不能再挂起、放弃、改期、回退，也不能再改它的需求条目、用例和缺陷、再登记决定、变更和评审。线上有问题按生产缺陷处理，要修就开热修复版本'); continue }
    const flow = FLOWS[v.flow]

    switch (e.type) {
      case 'version_update': Object.assign(v.attrs, e.set); break
      case 'replan': v.replans.push(e); v.attrs.planned_release = e.to; break
      case 'onboard': {
        if (!flow.includes(e.stage)) { bad(`这个流程没有「${STAGE_NAME[e.stage] ?? e.stage}」阶段`); continue }
        if (flow.some((s) => v.stages[s].intervals.length || v.stages[s].untracked)) { bad('只能在版本刚创建、还没进入任何阶段时声明起点'); continue }
        for (const s of flow) { if (s === e.stage) break; v.stages[s].untracked = true }
        break
      }
      case 'stage_enter': {
        if (v.open) { bad(`「${STAGE_NAME[v.open]}」还在进行中，不能同时进入「${STAGE_NAME[e.stage] ?? e.stage}」`); continue }
        const next = nextStage(v)
        if (e.stage !== next) { bad(next ? `按流程下一个阶段是「${STAGE_NAME[next]}」，不能直接进入「${STAGE_NAME[e.stage] ?? e.stage}」` : '所有阶段都已签收，版本已发布'); continue }
        v.stages[e.stage].intervals.push({ from: e.at, to: null }); v.open = e.stage
        // A pass from before testing started (a developer's self-test, or a run before the version went back to
        // development) was not on the build under test.
        // What was accepted on the previous release was not this one: a version that comes back to release is accepted again.
        if (e.stage === 'release') for (const c of v.cases.values()) if (c.type === 'acceptance' && ['pass', 'accepted'].includes(c.status)) { c.status = 'regress'; c.why = '重新发布了，要在新的线上版本上重新验收'; c.accepted = null }
        if (e.stage === 'test') for (const c of v.cases.values()) if (c.status === 'pass' && c.type !== 'acceptance') { c.status = 'regress'; c.why = '进入测试阶段前的结果，要在被测构建上重新执行' }
        break
      }
      case 'gate_check': if (e.stage !== v.open) { bad(`「${STAGE_NAME[e.stage] ?? e.stage}」不在进行中，这次门控核对没有生效`); continue } v.checks.push(e); break
      case 'signoff_request': if (e.stage !== v.open) { bad(`「${STAGE_NAME[e.stage] ?? e.stage}」不在进行中，这次签收请求没有生效`); continue } v.requests.push(e); break
      case 'stage_complete': {
        if (e.stage !== v.open) { bad(`「${STAGE_NAME[e.stage] ?? e.stage}」不在进行中，这次签收没有生效`); continue }
        const st = v.stages[e.stage], iv = st.intervals.at(-1)
        const req = v.requests.findLast((r) => r.stage === e.stage && Date.parse(r.at) >= Date.parse(iv.from))
        iv.to = e.at; st.signoff = e; st.everDone = true; v.open = null
        signoffs.push({ e, version: v.id, waitHours: req ? hours(req.at, e.at) : null })
        break
      }
      case 'stage_rollback': {
        const fi = flow.indexOf(e.from), ti = flow.indexOf(e.to)
        const atFrom = v.open === e.from || (!v.open && !!v.stages[e.from]?.signoff && nextStage(v) === flow[fi + 1])
        if (!atFrom) { bad(`当前不在「${STAGE_NAME[e.from] ?? e.from}」，这次回退没有生效`); continue }
        if (ti < 0 || ti >= fi) { bad(`只能退回到「${STAGE_NAME[e.from]}」之前的阶段`); continue }
        if (v.stages[e.to].untracked) { bad(`「${STAGE_NAME[e.to]}」在接入面板前就完成了，没有跟踪，不能退回到它`); continue }
        if (v.open) v.stages[v.open].intervals.at(-1).to = e.at
        for (let i = ti; i <= fi; i++) v.stages[flow[i]].signoff = null
        // Going back to development (or earlier) means the code changes: a pass from before is not a self-test of what comes next.
        if (ti <= flow.indexOf('dev')) for (const c of v.cases.values()) if (c.status === 'pass' && c.type !== 'acceptance') { c.status = 'regress'; c.why = `版本从「${STAGE_NAME[e.from]}」退回，改动后要重新执行` }
        v.stages[e.from].rollbacks += 1
        v.stages[e.to].intervals.push({ from: e.at, to: null }); v.open = e.to; v.rollbacks.push(e); break
      }
      case 'progress': v.progress = e; break
      case 'block': v.blocks.push({ e, done: null }); break
      case 'unblock': { const b = v.blocks.find((x) => x.e.id === e.target && !x.done); if (!b) { bad('要解除的阻塞不存在或已解除'); continue } b.done = e; break }
      case 'hold': if (paused(v) || v.abandoned) { bad('版本已经挂起或放弃'); continue } v.holds.push({ from: e.at, to: null, e }); break
      case 'resume': if (!paused(v)) { bad('版本没有挂起，不需要恢复'); continue } v.holds.at(-1).to = e.at; break
      case 'abandon': if (v.abandoned) { bad('版本已经放弃'); continue } if (paused(v)) v.holds.at(-1).to = e.at; v.abandoned = e; break
      case 'downstream_check': v.downstream.push(e); break
      case 'item_add': case 'defect_open': case 'decision_add': case 'change_open': case 'case_add': case 'review_add': {
        const id = e.item ?? e.defect ?? e.dec ?? e.chg ?? e.tc ?? e.rv
        if (ledger.has(id)) { bad(`编号 ${id} 已经被占用（${ledger.get(id)} 里先登记的那条生效）。这条后登记的没有生效：作废它再重新登记，会拿到新编号`); continue }
        ledger.set(id, v.id)
        if (e.type === 'review_add') v.reviews.set(id, { id, stage: e.stage, perspective: e.perspective, reviewer: e.reviewer, verdict: e.verdict, summary: e.summary ?? null, findings: (e.findings ?? []).map((text, i) => ({ n: i + 1, text, resolved: null })), quote: e.quote ?? null, relayedBy: e.relayed_by ?? null, at: e.at, by: e.by })
        else if (e.type === 'case_add') v.cases.set(id, { id, title: e.title, priority: e.priority, type: e.case_type, module: e.module ?? null, items: e.items ?? [], sources: e.sources ?? [], status: 'pending', at: e.at, by: e.by, runs: [], defect: null, why: null, waiver: null, accepted: null })
        else if (e.type === 'decision_add') {
          // A decision that overrides an earlier one retires it; the old one stays in the record, marked as replaced.
          const old = e.replaces ? v.decisions.get(e.replaces) : null
          if (e.replaces && !old) { ledger.delete(id); bad(`要替代的决定 ${e.replaces} 不在 ${v.id} 里`); continue }
          if (old?.replacedBy) { ledger.delete(id); bad(`决定 ${e.replaces} 已经被 ${old.replacedBy} 替代，要推翻就替代现在有效的那条`); continue }
          if (old) old.replacedBy = id
          v.decisions.set(id, { id, question: e.question, text: e.text, quote: e.quote, refersTo: e.refers_to ?? null, docs: e.docs ?? null, by: e.by, at: e.at, replaces: e.replaces ?? null, replacedBy: null })
        } else if (e.type === 'change_open') {
          v.changes.set(id, { id, type: e.change_type, summary: e.summary, reason: e.reason, impact: e.impact, decision: e.decision ?? null, at: e.at, by: e.by, targets: e.affects.map((key) => ({ key, done: null })), closed: null })
        } else if (e.type === 'item_add') v.items.set(id, { id, module: e.module ?? null, name: e.name, priority: e.priority, source: e.source ?? null, req: e.req ?? null, status: 'draft', at: e.at, by: e.recorded_by, confirmed: null, ref: null })
        else v.defects.set(id, { id, title: e.title, severity: e.severity, foundIn: e.found_in, module: e.module ?? null, case: e.case ?? null, status: 'open', at: e.at, by: e.recorded_by, assignee: null, verifier: null, build: null, reopened: 0, closedAt: null, waiver: null })
        break
      }
      case 'item_status': {
        const it = v.items.get(e.item)
        if (!it) { bad(`需求条目 ${e.item} 不存在`); continue }
        if (it.status === 'dropped') { bad(`需求条目 ${e.item} 已经移出本版本，不能再改状态`); continue }
        // A draft that gets reworded is still a draft: nobody has confirmed it yet, and the change must not hide that.
        if (!(e.status === 'changed' && it.status === 'draft')) it.status = e.status
        it.ref = e.ref ?? it.ref
        // The requirement moved under the test: a pass recorded against the old wording proves nothing about the new one.
        if (e.status === 'changed') for (const c of v.cases.values()) if (c.items.includes(e.item) && c.status === 'pass') { c.status = 'regress'; c.why = `需求条目 ${e.item} 变更（${e.ref}）` }
        if (e.status === 'confirmed') { it.confirmed = { by: e.by, quote: e.quote, at: e.at }; it.priority = e.priority ?? it.priority }
        break
      }
      case 'defect_status': {
        const d = v.defects.get(e.defect)
        if (!d) { bad(`缺陷 ${e.defect} 不存在`); continue }
        if (!DEFECT_NEXT[d.status].includes(e.status)) { bad(`缺陷 ${e.defect} 现在是「${DEFECT_STATUS[d.status]}」，不能直接改为「${DEFECT_STATUS[e.status] ?? e.status}」`); continue }
        if (e.status === 'open') { d.reopened += 1; d.closedAt = null; d.waiver = null }
        if (e.status === 'closed') { d.closedAt = e.at; d.verifier = e.verifier ?? d.verifier; d.closeQuote = e.quote ?? null }
        // A fix changes the build: the case that caught the defect has to be run again before anyone accepts the fix.
        if (e.status === 'fixed') for (const c of v.cases.values()) if ((c.id === d.case || c.defect === d.id) && ['fail', 'pass'].includes(c.status)) { c.status = 'regress'; c.why = `缺陷 ${d.id} 已修复，要重新执行` }
        d.status = e.status; if (e.assignee) d.assignedAt = e.at; d.assignee = e.assignee ?? d.assignee; d.build = e.build ?? d.build
        break
      }
      case 'change_affect': case 'change_handle': case 'change_close': {
        const ch = v.changes.get(e.chg)
        if (!ch) { bad(`变更 ${e.chg} 不存在`); continue }
        if (ch.closed) { bad(`变更 ${e.chg} 已经完结，不能再改`); continue }
        if (e.type === 'change_affect') { for (const key of e.affects) if (!ch.targets.some((t) => t.key === key)) ch.targets.push({ key, done: null }) }
        else if (e.type === 'change_handle') {
          const miss = e.targets.filter((key) => !ch.targets.some((t) => t.key === key))
          if (miss.length) { bad(`变更 ${e.chg} 的影响范围里没有 ${miss.join('、')}`); continue }
          for (const t of ch.targets) if (e.targets.includes(t.key)) t.done = { at: e.at, by: e.by, note: e.note ?? null, pending: e.pending ?? null }
        } else {
          const left = ch.targets.filter((t) => !t.done)
          if (left.length) { bad(`变更 ${e.chg} 还有没处理的：${left.map((t) => CHANGE_TARGETS[t.key] ?? t.key).join('、')}`); continue }
          // A document that was edited but still carries something nobody has confirmed is not finished.
          const open = ch.targets.filter((t) => t.done.pending)
          if (open.length) { bad(`变更 ${e.chg} 还有待确认的内容：${open.map((t) => `${CHANGE_TARGETS[t.key] ?? t.key}（${t.done.pending}）`).join('、')}`); continue }
          ch.closed = { at: e.at, by: e.by, quote: e.quote }
        }
        break
      }
      case 'case_result': case 'case_regress': case 'case_waive': case 'case_accept': {
        const ids = e.cases ?? [e.tc], miss = ids.filter((id) => !v.cases.has(id))
        if (miss.length) { bad(`用例 ${miss.join('、')} 不存在`); continue }
        for (const id of ids) {
          const c = v.cases.get(id)
          if (e.type === 'case_result') { c.runs.push({ at: e.at, by: e.by, result: e.result, build: e.build ?? null, actual: e.actual, defect: e.defect ?? null, quote: e.quote ?? null }); c.status = e.result; c.defect = e.defect ?? (e.result === 'pass' ? null : c.defect); c.why = e.result === 'blocked' ? e.actual : null; c.waiver = null; c.accepted = null }
          else if (e.type === 'case_regress') { c.status = 'regress'; c.why = e.reason; c.waiver = null; c.accepted = null }
          else if (e.type === 'case_accept') {
            // Acceptance is a person's judgement on a case that ran in production: either a recorded pass, or what that person saw.
            if (c.type !== 'acceptance') { bad(`${id} 不是生产验收用例，不能记验收`); continue }
            if (c.status !== 'pass' && !e.actual) { bad(`${id} 还没有通过的执行记录，不能记验收`); continue }
            if (e.actual) c.runs.push({ at: e.at, by: e.by, result: 'pass', build: e.build ?? null, actual: e.actual, defect: null, quote: e.quote })
            c.status = 'accepted'; c.accepted = { by: e.by, quote: e.quote, at: e.at }; c.why = null; c.waiver = null; c.defect = null
          }
          else { c.status = 'waived'; c.waiver = { by: e.by, quote: e.quote, scope: e.waive_scope, until: e.until ?? null, at: e.at }; c.why = null }
        }
        break
      }
      case 'review_resolve': {
        const r = v.reviews.get(e.rv), x = r?.findings.find((y) => y.n === e.finding)
        if (!x) { bad(`评审 ${e.rv} 没有第 ${e.finding} 条意见`); continue }
        x.resolved = { how: e.how, note: e.note ?? null, quote: e.quote ?? null, by: e.by, at: e.at }
        break
      }
      case 'defect_waive': {
        const d = v.defects.get(e.defect)
        if (!d) { bad(`缺陷 ${e.defect} 不存在`); continue }
        if (['closed', 'waived'].includes(d.status)) { bad(`缺陷 ${e.defect} 已经${DEFECT_STATUS[d.status]}，不需要豁免`); continue }
        d.status = 'waived'; d.waiver = { by: e.by, quote: e.quote, scope: e.waive_scope, until: e.until ?? null, decision: e.decision ?? null, at: e.at }
        break
      }
    }
    v.log.push({ e })
  }

  /* ---------- per-version summary ---------- */
  const heldDays = (v, from, to) => v.holds.reduce((sum, h) => {
    const a = later(h.from, from), b = earlier(h.to ?? now, to)
    return sum + (Date.parse(b) > Date.parse(a) ? dayDiff(a, b) : 0)
  }, 0)
  const span = (v, iv) => Math.max(0, dayDiff(iv.from, iv.to ?? now) - heldDays(v, iv.from, iv.to ?? now))

  const out = [...versions.values()].map((v) => {
    const flow = FLOWS[v.flow], released = v.stages.release.signoff
    const started = flow.some((s) => v.stages[s].intervals.length || v.stages[s].untracked)
    const status = released ? 'released' : v.abandoned ? 'abandoned' : paused(v) ? 'paused' : started ? 'active' : 'planned'
    const stages = flow.map((s) => {
      const st = v.stages[s]
      const state = st.untracked ? 'untracked' : v.open === s ? 'open' : st.signoff ? 'done' : st.everDone || st.intervals.length ? 'reopened' : 'pending'
      const sg = st.signoff?.signoff
      return {
        key: s, name: STAGE_NAME[s], state, rollbacks: st.rollbacks,
        days: st.intervals.reduce((n, iv) => n + span(v, iv), 0),
        hours: Math.round(st.intervals.reduce((n, iv) => n + hours(iv.from, iv.to ?? now), 0)),
        intervals: st.intervals.map((iv) => ({ from: iv.from, to: iv.to ?? now, open: !iv.to })),
        signoff: sg ? { by: sg.by, mode: sg.mode, quote: sg.quote ?? null, summary: sg.summary ?? null, review: sg.review ?? null, at: st.signoff.at, event: st.signoff.id } : null,
      }
    })
    let current = null, waiting = null
    if (v.open) {
      const iv = v.stages[v.open].intervals.at(-1), d = span(v, iv), threshold = project.settings[`stall_days.${v.flow}`]
      current = { stage: v.open, name: STAGE_NAME[v.open], since: iv.from, days: d, hours: Math.round(hours(iv.from, now)), threshold, stalled: status === 'active' && d >= threshold }
      const req = v.requests.findLast((r) => r.stage === v.open && Date.parse(r.at) >= Date.parse(iv.from))
      if (req) waiting = { to: req.to, since: req.at, days: dayDiff(req.at, now), summary: req.summary }
      const check = v.checks.findLast((c) => c.stage === v.open && Date.parse(c.at) >= Date.parse(iv.from))
      if (check) current.check = { id: check.id, at: check.at, result: check.result, checks: check.checks }
    }
    const next = !v.open && status === 'active' ? nextStage(v) : null
    const firstPlan = v.replans[0]?.from ?? v.attrs.planned_release
    const effective = v.log.filter((x) => !x.conflict && !x.voided && !x.duplicate)
    const last = effective.at(-1)?.e ?? v.create
    return {
      id: v.id, flow: v.flow, kind: v.attrs.kind, goal: v.attrs.goal, branch: v.attrs.branch ?? null, base: v.attrs.base ?? null, fixes: v.attrs.fixes ?? [],
      owners: v.attrs.owners, status, created: v.create.at, planned: v.attrs.planned_release ?? null, releasedAt: released?.at ?? null,
      replans: v.replans.map((r) => ({ at: r.at, from: r.from, to: r.to, reason: r.reason, by: r.by })),
      slipDays: firstPlan && v.attrs.planned_release ? Math.round((Date.parse(v.attrs.planned_release) - Date.parse(firstPlan)) / 86400000) : 0,
      overdueDays: !released && status === 'active' && v.attrs.planned_release ? Math.max(0, Math.round((Date.parse(day(now)) - Date.parse(v.attrs.planned_release)) / 86400000)) : 0,
      stages, current, next: next && { stage: next, name: STAGE_NAME[next] }, waiting,
      blocks: v.blocks.filter((b) => !b.done).map((b) => ({ id: b.e.id, text: b.e.text, owner: b.e.owner, ref: b.e.ref ?? null, at: b.e.at, days: dayDiff(b.e.at, now) })),
      hold: paused(v) ? { since: v.holds.at(-1).from, days: dayDiff(v.holds.at(-1).from, now), reason: v.holds.at(-1).e.reason, resumeWhen: v.holds.at(-1).e.resume_when, quote: v.holds.at(-1).e.quote } : null,
      holds: v.holds.map((h) => ({ from: h.from, to: h.to ?? now })),
      abandoned: v.abandoned && { at: v.abandoned.at, reason: v.abandoned.reason },
      // A progress note belongs to the stage it was written in; once the version moves on it is no longer current.
      progress: v.progress && (!v.progress.stage || v.progress.stage === v.open) ? { text: v.progress.text, at: v.progress.at } : null,
      rollbacks: v.rollbacks.map((r) => ({ at: r.at, from: r.from, to: r.to, reason: r.reason, ref: r.ref ?? null })),
      downstream: v.downstream.map((d) => ({ target: d.target, result: d.result, evidence: d.evidence, by: d.confirmed?.by ?? null })),
      items: [...v.items.values()],
      decisions: [...v.decisions.values()], changes: [...v.changes.values()], cases: [...v.cases.values()], reviews: [...v.reviews.values()],
      defects: [...v.defects.values()].map((d) => ({ ...d, days: dayDiff(d.at, d.closedAt ?? now), hours: Math.round(hours(d.at, d.closedAt ?? now)) })),
      createId: v.create.id, deployedToProduction: project.deploys.some((d) => d.env === 'production' && !['rollback', 'verify'].includes(d.action) && d.versions.includes(v.id)),
      conflicts: v.conflicts.map((c) => ({ id: c.e.id, type: c.e.type, at: c.e.at, by: c.e.by, why: c.why, branch: c.e.src?.branch ?? null, here: !!c.e.src?.here })),
      duplicates: v.duplicates.map((d) => ({ id: d.e.id, type: d.e.type, at: d.e.at, why: d.why, branch: d.e.src?.branch ?? null })),
      source: { branch: last.src?.branch ?? null, at: last.at, unpushed: effective.filter((x) => x.e.src?.state === 'unpushed').length, uncommitted: effective.filter((x) => x.e.src?.state === 'uncommitted').length },
      lastEventAt: effective.reduce((m, x) => later(m, x.e.at), v.create.at),
      events: v.log.map((x) => ({ ...x.e, voided: !!x.voided, conflict: x.conflict ?? null, duplicate: x.duplicate ?? null })),
    }
  })

  // Changes another version decided to merge later (or only partly) stay visible on the version that still owes them.
  for (const v of out) v.pendingMerges = out.flatMap((o) => o.downstream.filter((d) => d.target === v.id && ['deferred', 'partial'].includes(d.result)).map((d) => ({ from: o.id, result: d.result, evidence: d.evidence })))

  /* ---------- production ---------- */
  let running = null
  for (const d of project.deploys.filter((d) => d.env === 'production')) {
    // A later look at what is actually running settles the open question on the deployment before it.
    if (d.action === 'verify') { if (running) { running.checked = d.checked; running.build ??= d.build ?? null } continue }
    running = d.action === 'rollback'
      ? { version: d.target?.version ?? null, build: d.target?.build ?? null, since: d.at, how: 'rollback', from: d.versions, ref: d.ref ?? null, note: d.note ?? null, checked: d.checked ?? null }
      : { version: d.versions.at(-1), build: d.build ?? null, since: d.at, how: d.action, checked: d.checked ?? null }
  }
  const rel = out.filter((v) => v.releasedAt).sort((a, b) => Date.parse(b.releasedAt) - Date.parse(a.releasedAt))[0]
  const deployedNotReleased = out.filter((v) => !v.releasedAt && project.deploys.some((d) => d.env === 'production' && !['rollback', 'verify'].includes(d.action) && d.versions.includes(v.id))).map((v) => v.id)

  /* ---------- production defects: the state follows the version that fixes them ---------- */
  const prods = [...project.prods.values()].map((p) => {
    const fixers = out.filter((v) => v.status !== 'abandoned' && (v.fixes.includes(p.id) || p.decision?.target === v.id)), done = fixers.find((v) => v.releasedAt)
    const status = p.closed ? 'closed' : done ? 'fixed' : !p.decision ? 'undecided' : fixers.length ? 'fixing' : 'planned'
    const end = p.closed?.at ?? done?.releasedAt ?? now
    return { ...p, status, fixVersions: fixers.map((v) => v.id), fixedIn: done?.id ?? null, fixedAt: done?.releasedAt ?? null, days: dayDiff(p.at, end) }
  })

  /* ---------- backlog: the state follows the version an item was put in ---------- */
  const reqs = [...project.reqs.values()].map((q) => {
    // The version may not exist yet ("put it in the next one"); an abandoned version gives the item back to the pool.
    const ver = q.plan && out.find((v) => v.id === q.plan.version), plan = q.plan && ver?.status !== 'abandoned' ? q.plan : null
    const status = plan ? (ver?.releasedAt ? 'released' : 'planned') : q.decision?.to ?? 'pending'
    return { ...q, plan, status, version: plan?.version ?? null, versionExists: !!(plan && ver), items: plan && ver ? ver.items.filter((x) => x.req === q.id).map((x) => x.id) : [], days: dayDiff(q.at, now) }
  })

  /* ---------- project-level lists ---------- */
  const type = project.info?.product_type ?? 'new'
  const config = defs.map((d) => {
    const s = project.config.get(d.id), level = d.level[type]
    return { id: d.id, no: d.no, name: d.name, level, before: d.before[type] ?? null, status: s?.status ?? (level === 'na' ? 'na' : 'todo'), by: s?.by ?? null, at: s?.at ?? null, quote: s?.quote ?? null, note: s?.note ?? null, owner: s?.owner ?? null, due: s?.due ?? null }
  })
  const gates = STAGES.map((s) => ({ stage: s, name: STAGE_NAME[s], mode: FIXED_HUMAN.includes(s) ? 'human' : project.settings[`gate.${s}`] ?? 'human', fixed: FIXED_HUMAN.includes(s) }))

  return {
    initialized: !!project.info, tz, now,
    project: project.info && { id: project.info.project, name: project.info.name, positioning: project.info.positioning, type: project.info.product_type, timezone: project.info.timezone, created: project.info.at },
    members: [...project.members.values()],
    settings: { gates, stall: { standard: project.settings['stall_days.standard'], hotfix: project.settings['stall_days.hotfix'] }, history: project.settingHistory.map((e) => ({ at: e.at, by: e.by, key: e.key, value: e.value, from: e.from ?? null, quote: e.quote })) },
    config, l0Ready: config.filter((c) => c.level === 'L0').every((c) => c.status === 'confirmed'),
    modules: [...project.modules.values()].map((m) => ({ id: m.module, status: m.status, by: m.by, at: m.at, quote: m.quote ?? null })),
    versions: out,
    online: { running, lastReleased: rel ? { version: rel.id, at: rel.releasedAt } : null, deployedNotReleased },
    deploys: project.deploys.map(({ scope, src, ...d }) => d), prods, reqs, ops: [...project.ops.values()].map((o) => ({ ...o, days: dayDiff(o.at, o.closed?.at ?? now) })),
    signoffs: signoffs.map((s) => ({ id: s.e.id, at: s.e.at, version: s.version, stage: s.e.stage, by: s.e.signoff.by, mode: s.e.signoff.mode, quote: s.e.signoff.quote ?? s.e.signoff.summary ?? null, recordedBy: s.e.recorded_by, waitHours: s.waitHours })),
    projectConflicts: project.conflicts.map((c) => ({ id: c.e.id, type: c.e.type, at: c.e.at, why: c.why })),
  }
}
