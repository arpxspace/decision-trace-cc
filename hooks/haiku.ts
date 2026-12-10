import type { Item } from '../types'

export const MODEL = 'haiku'

export const TIMEOUT_MS = 90_000

export const LIST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'decisions', 'left_out'],
  properties: {
    title: { type: 'string' },
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'quote', 'context', 'kind', 'options'],
        properties: {
          title: { type: 'string' },
          quote: { type: 'string' },
          context: { type: 'array', items: { type: 'string' } },
          kind: { type: 'string', enum: ['choice', 'proposal', 'default'] },
          options: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    left_out: { type: 'array', items: { type: 'string' } },
  },
}

export const JUDGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdicts'],
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['number', 'verdict', 'picked'],
        properties: {
          number: { type: 'integer' },
          verdict: { type: 'string', enum: ['approved', 'rejected', 'not_answered'] },
          picked: { type: 'string' },
        },
      },
    },
  },
}

const LIST_RULES = `I am the user in a chat with Claude, an AI coding assistant. Below are my message and Claude's reply to it.

Part 1. Write a title for the whole reply: what the reply is about, in one short sentence. Start with a verb. Do not start with "I" or "Claude". Example: "Plan a pane that lists the rounds of a session."

Part 2. List the decisions in the reply. Follow these rules:

1. Count a decision only if the reply asks me to choose it, asks me to confirm it, or proposes it to me.
2. Under each decision, quote the exact words from the reply that ask for it or propose it. Copy them exactly, as one unbroken piece of the reply. If no words do, leave the decision out.
3. Give each decision a short title in your own words.
4. Give each decision a kind: "choice" when the reply names options for me to pick from, "default" when the reply says it will go ahead unless I say otherwise, and "proposal" for any other decision.
5. For a "choice", list its options in "options". For any other kind, leave "options" empty.
6. Under each decision, list in "context" every other part of the reply that I need to read to understand that decision: why it is proposed, what each option costs, the list or picture that belongs to it, and what would change the answer. Each part is a sentence, a paragraph, a list item or a picture. Copy each part exactly, as one unbroken piece of the reply. The parts do not need to be next to each other. Do not repeat the quote. Leave out parts that are about a different decision.
7. In "left_out", list things that look like decisions but that the reply only states, only tells me, or only puts in code. Give one line for each one and say why you left it out.
8. Do not add your own opinions, risks, or side findings.

Answer with JSON only, in this shape:
{"title": "...", "decisions": [{"title": "...", "quote": "...", "context": ["...", "..."], "kind": "choice", "options": ["...", "..."]}], "left_out": ["..."]}`

const JUDGE_RULES = `I am the user in a chat with Claude, an AI coding assistant. Claude's reply asked about or proposed the decisions below. Then I sent the message at the end.

For each decision, say what my message does with it:
- "approved": my message accepts it. For a choice, my message picks one of its options.
- "rejected": my message turns it down. For a choice, my message picks none of its options.
- "not_answered": my message does not answer it.

For a choice that I answered, put what I picked in "picked", in a few words, with any condition I added. Otherwise leave "picked" empty.
Judge only from my message. Do not guess.

Answer with JSON only, in this shape:
{"verdicts": [{"number": 1, "verdict": "approved", "picked": ""}]}`

export function listPrompt(message: string, reply: string): string {
  return `${LIST_RULES}\n\nMy message:\n<message>\n${message}\n</message>\n\nClaude's reply:\n<reply>\n${reply}\n</reply>`
}

function kindOf(it: Item): string {
  switch (it.kind) {
    case 'choice':
      return `a choice between: ${it.options.join(' | ')}`
    case 'default':
      return 'goes ahead unless I say otherwise'
    default:
      return 'a proposal'
  }
}

export function judgePrompt(items: Item[], message: string): string {
  const list = items.map((it, i) => `${i + 1}. ${it.title} (${kindOf(it)})\n   Claude's words: "${it.quote}"`).join('\n')
  return `${JUDGE_RULES}\n\nDecisions:\n${list}\n\nMy message:\n<message>\n${message}\n</message>`
}
