export type FileChange = {
  path: string
  status: 'A' | 'M' | 'D'
  // Git XY at each end of the step. Empty means the path had no status entry.
  before: string
  after: string
  diff?: string
  note?: string
}

export type ChangeSet = { files: FileChange[]; warning?: string }
