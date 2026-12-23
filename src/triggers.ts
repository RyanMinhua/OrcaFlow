import { z } from 'zod'

const timestamp = z.int().positive().max(8_640_000_000_000_000)
const clock = /^([01]\d|2[0-3]):[0-5]\d$/
export const triggerSpec = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), at: timestamp, clean: z.boolean() }),
  z.object({ kind: z.literal('daily'), time: z.string().regex(clock), clean: z.boolean() }),
  z.object({ kind: z.literal('head'), clean: z.boolean() }),
])
export type TriggerSpec = z.infer<typeof triggerSpec>

export function triggerError(spec: TriggerSpec, now = Date.now()) {
  if (spec.kind === 'once' && (!timestamp.safeParse(spec.at).success || spec.at <= now))
    return '请选择未来的执行时间'
  if (spec.kind === 'daily' && !clock.test(spec.time)) return '请选择每天的执行时间'
}

const id = z.string().min(1).max(64)
export const triggerInput = z.object({
  flowId: id,
  flowName: z.string().max(64).optional(),
  version: z.int().positive(),
  signature: z.string().min(1).max(4096),
  tree: z.object({
    id: z.string().min(1),
    path: z.string().min(1),
    branch: z.string(),
    name: z.string(),
    project: z.string(),
  }),
  requirement: z.string().trim().min(1).max(12000),
  commandsConfirmed: z.boolean().optional(),
  spec: triggerSpec,
})
export type TriggerInput = z.infer<typeof triggerInput>

export const triggerControl = z.object({
  id,
  revision: z.int().positive(),
  action: z.enum(['pause', 'resume', 'remove']),
})
export type TriggerControl = z.infer<typeof triggerControl>

export const triggerRecord = triggerInput
  .extend({
    id,
    revision: z.int().positive(),
    enabled: z.boolean(),
    nextAt: timestamp.optional(),
    head: z.string().min(1).max(128).optional(),
    last: z
      .object({
        at: timestamp,
        state: z.enum(['started', 'reserved', 'skipped', 'error']),
        message: z.string().max(240),
        runId: id.optional(),
      })
      .optional(),
  })
  .refine((record) => {
    if (!record.enabled) return true
    if (record.last?.state === 'reserved') return false
    if (record.spec.kind === 'head') return !!record.head && record.nextAt === undefined
    return !!record.nextAt && (record.spec.kind !== 'once' || record.spec.at === record.nextAt)
  })
// The in-flight flag is sent to open panels only. A stored reservation without
// this flag means the worker cannot prove whether the launch reached Orca.
export type TriggerRecord = z.infer<typeof triggerRecord> & { launching?: boolean }
