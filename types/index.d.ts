export type Mark = 'open' | 'approved' | 'rejected'

export type Kind = 'choice' | 'proposal' | 'default'

export type CallState = 'idle' | 'running' | 'done' | 'failed'

export type CallKind = 'list' | 'judge'

export type Call = {
  state: CallState
  attempt: number
  at?: string
  error?: string
}

export type Item = {
  title: string
  quote: string
  context?: string[]
  kind: Kind
  options: string[]
  mark: Mark
  picked?: string
}

export type Checkpoint = {
  cut?: string
  prompt?: string
  prompt_number?: number
  repo?: string
  commit?: string
  ref?: string
  memory?: string
  at?: string
  missing?: string
}

export type Round = {
  n: number
  prompt: string
  reply: string
  turn?: string
  ended: boolean
  at: string
  title: string
  items: Item[]
  list: Call
  judge: Call
  next?: string
  checkpoint?: Checkpoint
}

export type BranchOrigin = {
  name: string
  from_session: string
  from_round: number
  inherited: number
  statement: string
  cut_message: string
  commit?: string
  repo?: string
  worktree?: string
  at: string
  missing?: string
}

export type Trace = {
  version: number
  session_id: string
  folder?: string
  rounds: Round[]
  branch?: BranchOrigin
}

export type Stub = { session: string; name: string; rounds: number }

export type Data = {
  session: string
  path: string
  trace: Trace | null
  branches: Record<string, Stub[]>
}

export type Overlay = {
  kind: 'source' | 'confirm' | 'working' | 'notice'
  title: string
  body: string[]
  hint: string
  round?: number
  plan?: { session: string; round: number; focus: boolean }
}

export type Shown = { session: string; goTo?: { round: number; n: number } } | null

export type Highlight = { session: string; round: number; item: number; quote: string; context: string[]; reply: string } | null

export type PaneState = {
  session: string
  folds: Record<string, boolean>
  cur: string
  idx: number
  atEnd: boolean
  top: number
  offset: number
  goToN: number
  used: boolean
}

export type ViewProps = {
  data: Data | null
  isOwn: boolean
  error: string
  overlay: Overlay | null
  goTo: { round: number; n: number } | null
  columns: number
  rows: number
}

declare module 'claude-code' {
  interface PluginComponents {
    'wordwise-cc': {
      reply: {
        text: string
        isFirstOfReply: boolean
        onScreen?: { first: number; last: number; of: number } | null
        bright: string[]
      }
    }
  }
  interface PluginState {
    'wordwise-cc': {
      drawsReplies: boolean
    }
    'decision-trace': {
      shown: Shown
      data: Shaped<Data | null>
      error: string
      overlay: Overlay | null
      highlight: Highlight
      pane: PaneState | null
    }
  }
}
