import { useEffect, useMemo, useRef, useState } from 'react'
import type { Workflow } from '../flow'
import type { Baseline, Catalog } from '../protocol'
import { preflight } from '../preflight'
import './preflight.css'

export function Preflight({ flow, baseline }: { flow: Workflow; baseline?: Baseline }) {
  const [catalog, setCatalog] = useState<Catalog>()
  const request = useRef<Promise<Catalog> | null>(null)
  const { rows, needsCatalog } = useMemo(() => preflight(flow, catalog), [flow, catalog])
  const loadCatalog = needsCatalog && !!baseline && !catalog
  useEffect(() => {
    if (!loadCatalog) return
    // The catalog is local to Orca, independent of the selected flow and worktree.
    let active = true
    request.current ??= orca.plugin.request('catalog', undefined, { timeoutMs: 35000 })
    request.current.then(
      (result) => {
        if (active) setCatalog(result)
      },
      () => {
        if (active) setCatalog({ models: [], skills: [], warnings: ['未能读取本机模型和 Skill 目录。'] })
      },
    )
    return () => {
      active = false
    }
  }, [loadCatalog])
  if (!baseline) return null
  const warnings = needsCatalog ? (catalog?.warnings ?? []) : []
  const attention = !baseline.branch || warnings.length > 0 || rows.some((r) => r.warnings.length)
  return (
    <details className="preflight">
      <summary className={attention ? 'attention' : undefined}>
        启动前检查 ·{' '}
        {attention
          ? '有待核对项'
          : loadCatalog
            ? '正在读取目录…'
            : needsCatalog
              ? '已核对工作树和目录'
              : '已核对工作树'}
      </summary>
      <small className="clean">
        Orca CLI 已确认本地工作树 · Git{' '}
        {baseline.head === '(initial)' ? '尚无提交' : baseline.head.slice(0, 8)}
      </small>
      <small className={baseline.branch ? undefined : 'attention'}>
        分支 · {baseline.branch || '游离 HEAD，请核对工作树'}
      </small>
      {warnings.map((text) => (
        <small className="attention" key={text}>
          {text}
        </small>
      ))}
      {rows.map(({ name, settings, warnings }, index) => (
        <div key={index}>
          <strong>{name}</strong>
          <span>{settings}</span>
          {warnings.map((text) => (
            <small className="attention" key={text}>
              {text}
            </small>
          ))}
        </div>
      ))}
      {!!rows.length && <small>仅核对流程配置，未启动 Codex 或验证访问权限。目录提示不影响启动。</small>}
    </details>
  )
}
