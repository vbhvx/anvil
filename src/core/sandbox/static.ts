import { scanSecrets } from '../repo/validate'
import { GENERATED_BANNER } from '../agents/model'

/** Static checks that read the generated files as text. They never execute generated code. */

export interface StaticIssue { path: string; line: number | null; rule: string; severity: 'low' | 'medium' | 'high'; message: string }

const SOURCE = /\.(ts|js|py)$/

/** Lint: house rules every generated source file must follow. */
export function lintFiles(files: Map<string, string>): StaticIssue[] {
  const out: StaticIssue[] = []
  for (const [path, content] of files) {
    if (!SOURCE.test(path) || path.startsWith('public/') || content.trim() === '') continue
    if (!content.includes(GENERATED_BANNER)) out.push({ path, line: 1, rule: 'machine-generated-banner', severity: 'medium', message: 'Missing the machine-generated banner.' })
    content.split('\n').forEach((l, i) => {
      if (/console\.log\(['"]DEBUG|print\(['"]DEBUG/.test(l)) out.push({ path, line: i + 1, rule: 'no-debug-output', severity: 'medium', message: 'Leftover debug output.' })
      if (/\bdebugger\b/.test(l)) out.push({ path, line: i + 1, rule: 'no-debugger', severity: 'medium', message: 'debugger statement.' })
    })
  }
  return out
}

/** SAST-style rules, a small stand-in for a Semgrep ruleset. */
export function sastFiles(files: Map<string, string>): StaticIssue[] {
  const out: StaticIssue[] = []
  for (const [path, content] of files) {
    if (path === 'package-lock.json') continue
    for (const s of scanSecrets(content, path)) out.push({ path, line: null, rule: 'secret', severity: 'high', message: `Looks like a ${s}.` })
    if (!SOURCE.test(path)) continue
    content.split('\n').forEach((l, i) => {
      const hit = (rule: string, severity: StaticIssue['severity'], message: string) => out.push({ path, line: i + 1, rule, severity, message })
      if (/\beval\(|new Function\(/.test(l)) hit('no-eval', 'high', 'Dynamic code evaluation.')
      if (/child_process|\bexecSync\b|os\.system\(|subprocess\./.test(l)) hit('no-shell', 'high', 'Shell or process execution from the app.')
      if (/innerHTML\s*=|document\.write\(/.test(l)) hit('no-innerhtml', 'high', 'Writes untrusted text as markup.')
      if (/Access-Control-Allow-Origin['"]?\s*[:,]\s*['"]\*/.test(l)) hit('no-wildcard-cors', 'medium', 'Wildcard CORS.')
      if (/\bhttp:\/\/(?!127\.0\.0\.1|localhost|local\b)/.test(l) && !/xmlns|example\.test/.test(l)) hit('no-insecure-url', 'low', 'Plain http URL.')
    })
  }
  return out
}

export const summarizeIssues = (issues: StaticIssue[]) => issues.map((i) => `${i.severity.toUpperCase()} ${i.path}${i.line ? ':' + i.line : ''} [${i.rule}] ${i.message}`).join('\n')
