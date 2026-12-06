import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import { log } from '../safe-logger'

/**
 * Obsidian-style local personality vault.
 *
 * Each note is a plain Markdown file with optional YAML frontmatter. The
 * folder can be opened directly in Obsidian, backed up, or synced by the user.
 * Credentials, passwords and government identifiers are deliberately not part
 * of this model; the agent is told never to fill those from the vault.
 */

export interface PersonalityNote {
  name: string
  content: string
  updatedAt: number
  size: number
}

const DEFAULT_NOTES: Record<string, string> = {
  'Profile.md': `---
name: ""
headline: ""
location: ""
email: ""
phone: ""
website: ""
linkedin: ""
github: ""
work_authorization: ""
notice_period: ""
summary: ""
---

# Profile

Write a short professional summary here. The agent reads this note when it
fills applications and when it composes documents.

## Experience

- Role — Company (start–end). One line on what you did.
- Role — Company (start–end).

## Education

- Degree, Institution, Year.

## Skills

- Add the skills you want the agent to use in forms and letters.
`,
  'Job preferences.md': `---
target_roles: ""
locations: ""
work_mode: "hybrid"
salary_expectation: ""
start_date: ""
---

# Job preferences

Describe the roles, teams and working arrangements you want. Include any
companies or industries you want the agent to avoid.

## Deal-breakers

- Nothing here yet.

## Nice to have

- Nothing here yet.
`,
  'Form answers.md': `---
---

# Form answers

Reusable answers for job applications and other repetitive forms. Keep one
answer per heading so the agent can match questions to answers.

## Why do you want to work here?

Write a template here that the agent can adapt to the company.

## Greatest strength

Write a concise answer here.

## Greatest weakness

Write an honest answer with how you manage it.

## Pronouns

Add your pronouns if you want them used in forms.

## Availability

Add your notice period and earliest start date.
`,
  'Writing style.md': `---
tone: "clear, warm, professional"
---

# Writing style

The agent should write in this voice for cover letters, summaries and research
papers.

- Prefer short, concrete sentences.
- Avoid buzzwords and filler.
- Lead with the result, then the evidence.
- Keep citations precise and readable.
`,
}

function uidSafe(name: string): string {
  return String(name || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/^\.+/, '')
    .trim()
}

export class PersonalityVault {
  private dir: string | null = null

  private getDir(): string {
    if (!this.dir) {
      this.dir = path.join(app.getPath('userData'), 'personality-vault')
      fs.mkdirSync(this.dir, { recursive: true })
      for (const [name, content] of Object.entries(DEFAULT_NOTES)) {
        const file = path.join(this.dir, name)
        if (!fs.existsSync(file)) {
          try {
            fs.writeFileSync(file, content, 'utf-8')
          } catch (error) {
            log.warn(`[Personality] Could not seed ${name}:`, error)
          }
        }
      }
    }
    return this.dir
  }

  getPath(): string {
    return this.getDir()
  }

  list(): PersonalityNote[] {
    const dir = this.getDir()
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name))
        .map((entry) => {
          const file = path.join(dir, entry.name)
          const stat = fs.statSync(file)
          return {
            name: entry.name,
            content: '',
            updatedAt: stat.mtimeMs,
            size: stat.size,
          }
        })
        .sort((a, b) => {
          if (a.name === 'Profile.md') return -1
          if (b.name === 'Profile.md') return 1
          return a.name.localeCompare(b.name)
        })
    } catch (error) {
      log.warn('[Personality] Could not list notes:', error)
      return []
    }
  }

  read(name: string): PersonalityNote | null {
    const safe = uidSafe(name)
    if (!safe || safe !== name) return null
    const file = path.join(this.getDir(), `${safe}`)
    if (!fs.existsSync(file)) return null
    try {
      const content = fs.readFileSync(file, 'utf-8')
      const stat = fs.statSync(file)
      return { name: safe, content, updatedAt: stat.mtimeMs, size: stat.size }
    } catch (error) {
      log.warn(`[Personality] Could not read ${name}:`, error)
      return null
    }
  }

  save(name: string, content: string): PersonalityNote | null {
    const base = uidSafe(name).replace(/\.md$/i, '')
    if (!base) return null
    const file = path.join(this.getDir(), `${base}.md`)
    try {
      fs.writeFileSync(file, String(content ?? ''), 'utf-8')
      return this.read(`${base}.md`)
    } catch (error) {
      log.warn(`[Personality] Could not save ${name}:`, error)
      return null
    }
  }

  create(name: string, content = `# ${name}\n\n`): PersonalityNote | null {
    const base = uidSafe(name).replace(/\.md$/i, '')
    if (!base) return null
    const file = path.join(this.getDir(), `${base}.md`)
    if (fs.existsSync(file)) return this.read(`${base}.md`)
    return this.save(base, content)
  }

  delete(name: string): boolean {
    const safe = uidSafe(name)
    if (!safe || safe !== name || safe === 'Profile.md') return false
    const file = path.join(this.getDir(), safe)
    try {
      if (!fs.existsSync(file)) return false
      fs.unlinkSync(file)
      return true
    } catch (error) {
      log.warn(`[Personality] Could not delete ${name}:`, error)
      return false
    }
  }

  /** Text injected into the agent's system prompt. */
  getContext(maxChars = 7000): string {
    const notes = this.list()
    if (notes.length === 0) return ''
    const parts: string[] = []
    for (const note of notes) {
      const full = this.read(note.name)
      if (!full || !full.content.trim()) continue
      parts.push(`## ${note.name}\n${full.content.trim()}`)
    }
    return parts.join('\n\n').slice(0, maxChars)
  }
}

export const personalityVault = new PersonalityVault()
