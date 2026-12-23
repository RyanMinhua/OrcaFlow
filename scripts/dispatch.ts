// One JSON object on stdin keeps the work item out of arguments and command history.
import { sendDraft } from '../src/worker/dispatch'

try {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of process.stdin) {
    size += part.length
    if (size > 65536) throw Error('发派输入超过 64 KiB')
    parts.push(part)
  }
  const input: unknown = JSON.parse(
    Buffer.concat(parts)
      .toString('utf8')
      .replace(/^\uFEFF/, ''),
  )
  console.log(JSON.stringify(await sendDraft(input)))
} catch (error) {
  console.error(
    error instanceof SyntaxError
      ? '请用标准输入传入一个 JSON 工作项'
      : error instanceof Error
        ? error.message
        : '发派失败',
  )
  process.exitCode = 1
}
