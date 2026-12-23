import { useState } from 'react'
import { Check, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import {
  defaultRule,
  fields,
  operators,
  validSkill,
  type AgentNode,
  type CommandNode,
  type FlowNode,
  type Rule,
  type Workflow,
} from '../flow'
import type { Catalog } from '../protocol'
import { Dialog } from './common'

type Settings<T> = { node: T; update: (node: T, key?: string) => void }
type ReviewNode = Extract<FlowNode, { kind: 'review' }>
type Reviewer = NonNullable<ReviewNode['reviewers']>[number]
type CatalogProps = { catalog?: Catalog; reload: () => void }

export function Reviewers({ node, update, catalog, reload }: Settings<ReviewNode> & CatalogProps) {
  const list = node.reviewers ?? []
  function edit(index: number, r: Reviewer, key?: string) {
    update(
      { ...node, reviewers: list.map((value, i) => (i === index ? r : value)) },
      key ? 'reviewer' + index + key : undefined,
    )
  }
  return (
    <section className="reviewers">
      <div className="row">
        <h4>并行审查 · {list.length + 1} 人</h4>
        <div className="spacer" />
        <button
          disabled={list.length >= 3}
          onClick={() => {
            const name = ['审查者 2', '审查者 3', '审查者 4'].find(
              (s) => !list.some((r) => r.name === s),
            )!
            update({ ...node, reviewers: [...list, { name, prompt: '' }] })
          }}
        >
          <Plus />
          添加审查者
        </button>
      </div>
      <small>
        上方设置用于主审。每位审查者使用独立会话，遵守共同的审查要求。所有结果汇总后判断是否返工。
      </small>
      {list.map((r, i) => (
        <details key={i} open className="reviewer">
          <summary>{r.name || '未命名审查者'}</summary>
          <label>
            审查者名称
            <input
              value={r.name}
              maxLength={64}
              onChange={(e) => edit(i, { ...r, name: e.target.value }, 'name')}
            />
          </label>
          <label>
            审查重点
            <textarea
              rows={3}
              value={r.prompt}
              maxLength={8000}
              placeholder="例如，只检查异常处理和回归风险"
              onChange={(e) => edit(i, { ...r, prompt: e.target.value }, 'prompt')}
            />
          </label>
          <AgentSettings
            node={r}
            update={(value, key) => edit(i, value, key)}
            catalog={catalog}
            reload={reload}
          />
          <button
            className="danger-text"
            onClick={() => update({ ...node, reviewers: list.filter((_, j) => j !== i) })}
          >
            <Trash2 />
            移除审查者
          </button>
        </details>
      ))}
    </section>
  )
}
export function AgentSettings<T extends AgentNode | Reviewer>({
  node,
  update,
  catalog,
  reload,
}: Settings<T> & CatalogProps) {
  const [open, show] = useState(false)
  const [query, search] = useState('')
  const model = catalog?.models.find((m) => m.id === node.model)
  const skills = node.skills ?? []
  const term = query.trim().replace(/^\$/, '')
  const matches = catalog?.skills.filter((s) =>
    (s.name + ' ' + s.description).toLowerCase().includes(term.toLowerCase()),
  )
  function toggle(name: string) {
    update({
      ...node,
      skills: skills.includes(name) ? skills.filter((s) => s !== name) : [...skills, name],
    })
  }
  return (
    <>
      {'kind' in node && node.kind === 'agent' && node.session === 'from' ? (
        <small>沿用来源会话的模型和思考强度。</small>
      ) : (
        <>
          <label>
            模型
            <select
              value={node.model ?? ''}
              onChange={(e) => update({ ...node, model: e.target.value, effort: '' })}
            >
              <option value="">使用 Orca 默认模型</option>
              {node.model && !model && <option value={node.model}>{node.model} · 目录外</option>}
              {catalog?.models.map((m) => (
                <option key={m.id}>{m.id}</option>
              ))}
            </select>
          </label>
          <label>
            思考强度
            <select
              value={node.effort ?? ''}
              disabled={!node.model}
              onChange={(e) => update({ ...node, effort: e.target.value })}
            >
              <option value="">{node.model ? '模型默认' : '选择模型后可配置'}</option>
              {node.effort && !model?.efforts.includes(node.effort) && (
                <option value={node.effort}>{node.effort} · 目录外</option>
              )}
              {model?.efforts.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
        </>
      )}
      <div>
        <div className="row">
          <h4>Skills</h4>
          <div className="spacer" />
          <button className="icon" title="刷新模型和 Skill" disabled={!catalog} onClick={reload}>
            <RefreshCw />
          </button>
          <button
            onClick={() => {
              search('')
              show(true)
            }}
          >
            <Plus />
            添加 Skill
          </button>
        </div>
        {skills.length > 0 && (
          <div className="skill-tags">
            {skills.map((name) => (
              <button key={name} title={'移除 ' + name} onClick={() => toggle(name)}>
                {name}
                <X />
              </button>
            ))}
          </div>
        )}
        <small>
          {catalog ? '每轮在提示词中用 $名称 请求 Codex 使用所选 Skill。' : '读取本机模型与 Skill…'}
        </small>
        {catalog?.warnings.map((s) => (
          <small className="attention" key={s}>
            {s}
          </small>
        ))}
      </div>
      {open && (
        <Dialog title="选择 Skill" onClose={() => show(false)}>
          <input
            placeholder="搜索或填写项目 Skill 名称"
            value={query}
            onChange={(e) => search(e.target.value)}
            maxLength={128}
          />
          <div className="skill-list scroll">
            {validSkill.test(term) && !catalog?.skills.some((s) => s.name === term) && (
              <button
                className="accent"
                onClick={() => toggle(term)}
                disabled={!skills.includes(term) && skills.length >= 20}
              >
                {skills.includes(term) ? '移除' : '添加项目 Skill'} · {term}
              </button>
            )}
            {matches?.map((s) => (
              <button
                key={s.name}
                className="quiet"
                aria-pressed={skills.includes(s.name)}
                onClick={() => toggle(s.name)}
                disabled={skills.length >= 20 && !skills.includes(s.name)}
              >
                <span>
                  <strong>{s.name}</strong>
                  <small>{s.description}</small>
                </span>
                {skills.includes(s.name) ? <Check /> : <Plus />}
              </button>
            ))}
            {!matches?.length && (
              <small>{catalog ? '未找到匹配项，可输入完整名称添加。' : '正在加载…'}</small>
            )}
          </div>
          <footer>
            <small>已选 {skills.length} / 20</small>
            <button className="primary" onClick={() => show(false)}>
              完成
            </button>
          </footer>
        </Dialog>
      )}
    </>
  )
}

export function CommandSettings({ node, update }: Settings<CommandNode>) {
  return (
    <>
      <label>
        {node.kind === 'test' ? '测试命令' : '执行命令'}
        <input
          className="mono"
          placeholder={node.kind === 'test' ? 'npm test' : 'git diff --check'}
          value={node.command}
          maxLength={8000}
          spellCheck={false}
          onChange={(e) => update({ ...node, command: e.target.value }, 'command')}
        />
      </label>
      <small>
        在所选 Worktree 根目录执行一行命令。Windows 使用 cmd.exe，其他平台使用
        /bin/sh。不会替换流程变量。
      </small>
      <label>
        超时秒数
        <input
          type="number"
          min={1}
          max={86400}
          value={node.timeout}
          onChange={(e) =>
            update(
              { ...node, timeout: Math.min(86400, Math.max(1, Math.trunc(Number(e.target.value)))) },
              'timeout',
            )
          }
        />
      </label>
      <label>
        非零退出时
        <select
          value={node.onFailure}
          onChange={(e) => update({ ...node, onFailure: e.target.value as CommandNode['onFailure'] })}
        >
          <option value="stop">停止调度，等待处理</option>
          <option value="branch">交给下一节点的条件分支</option>
        </select>
      </label>
      <small>正常退出码为 0。超时或中断会停止调度。</small>
    </>
  )
}

export function ConditionSettings({
  node,
  flow,
  update,
}: Settings<Extract<FlowNode, { kind: 'condition' }>> & { flow: Workflow }) {
  function patch(index: number, changes: Partial<Rule>, key?: string) {
    update(
      { ...node, rules: node.rules.map((r, i) => (i === index ? { ...r, ...changes } : r)) },
      key && key + index,
    )
  }
  return (
    <>
      <label>
        匹配方式
        <select
          value={node.mode}
          onChange={(e) => update({ ...node, mode: e.target.value as typeof node.mode })}
        >
          <option value="all">全部满足（AND）</option>
          <option value="any">任一满足（OR）</option>
        </select>
      </label>
      {node.rules.map((rule, i) => (
        <section className="rule" key={i}>
          <div className="row">
            <h4>条件 {i + 1}</h4>
            <div className="spacer" />
            <button
              className="icon danger-text"
              title="删除条件"
              disabled={node.rules.length === 1}
              onClick={() => update({ ...node, rules: node.rules.filter((_, j) => i !== j) })}
            >
              <Trash2 />
            </button>
          </div>
          <select
            aria-label="条件来源"
            value={rule.source}
            onChange={(e) => patch(i, { source: e.target.value })}
          >
            <option value="">上一节点</option>
            {rule.source && !flow.nodes.some((n) => n.id === rule.source) && (
              <option value={rule.source}>来源已删除</option>
            )}
            {flow.nodes
              .filter((n) => n.id !== node.id && n.kind !== 'end')
              .map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
                </option>
              ))}
          </select>
          <select
            aria-label="判断字段"
            value={rule.field}
            onChange={(e) => patch(i, { field: e.target.value as Rule['field'] })}
          >
            {Object.entries(fields).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          {rule.field === 'json' && (
            <input
              aria-label="JSON 路径"
              placeholder="例如 result.count"
              value={rule.path}
              maxLength={128}
              onChange={(e) => patch(i, { path: e.target.value }, 'path')}
            />
          )}
          <select
            aria-label="比较方式"
            value={rule.op}
            onChange={(e) => patch(i, { op: e.target.value as Rule['op'] })}
          >
            {Object.entries(operators).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          {!['empty', 'filled'].includes(rule.op) && (
            <input
              aria-label="比较值"
              placeholder="比较值"
              maxLength={512}
              value={rule.value}
              onChange={(e) => patch(i, { value: e.target.value }, 'value')}
            />
          )}
        </section>
      ))}
      <button
        disabled={node.rules.length >= 12}
        onClick={() => update({ ...node, rules: [...node.rules, defaultRule()] })}
      >
        <Plus />
        添加条件
      </button>
      <small>从必经节点读取最近一次结果。满足走下方，否则走右侧。字段不可用时停止并提示。</small>
    </>
  )
}
