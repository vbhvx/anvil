/**
 * Offline check against well-known breached passwords. A real deployment would query the Have I Been Pwned range API
 * (k-anonymity); this build calls nothing external, so it ships a short list of the most reused passwords plus
 * pattern rules that catch their usual variants (case, trailing digits, keyboard walks, repeats).
 */
const COMMON = new Set(
  `password passw0rd p@ssw0rd p@ssword password1 password12 password123 password1234 password12345 passwordpassword
  123456 1234567 12345678 123456789 1234567890 12345678910 123456789012 1234567890123 111111111111 000000000000 123123123123
  qwerty qwertyuiop qwerty123 qwertyuiop123 qwertyuiopasdf qwerty123456 qwertyqwerty asdfghjkl asdfghjkl123 asdfasdfasdf zxcvbnm
  1q2w3e4r 1q2w3e4r5t 1qaz2wsx 1qaz2wsx3edc zaq12wsx q1w2e3r4t5y6 abc123456789 abcdefghijkl abcd12345678 letmein letmein123
  welcome welcome1 welcome123 welcome12345 admin admin123 administrator administrator1 adminadmin1 iloveyou iloveyou123 iloveyou1234
  monkey monkey123 dragon dragon123 master master123 sunshine sunshine123 princess princess123 football football123 baseball baseball123
  superman batman trustno1 trustno1trustno1 changeme changeme123 changemechangeme default123 testtest1234 test12345678 testpassword
  passwordqwerty mypassword mypassword1 mypassword123 secretpassword secret123 secret123456 login123456 login1234 loginlogin1
  letmeinletmein welcome2024 welcome2025 welcome2026 password2024 password2025 password2026 summer2024 winter2025 spring2026
  qazwsxedcrfv qazwsxedc123 1234qwer1234 qwer1234qwer asdf1234asdf zxcv1234zxcv computer123 computer1234 internet123 samsung123
  michael123 jordan2345 hunter2hunter2 hello12345678 helloworld123 helloworld1234 whatever123 whatever1234 freedom123 freedom1234
  starwars123 pokemon1234 liverpool123 chelsea12345 arsenal12345 ranger12345 cheese123456 chocolate123 chocolate1234 shadow123456
  killer123456 pass1234pass1 pass12345678 pass123456789 anvilanvil12 anvil123456`
    .split(/\s+/)
    .filter(Boolean),
)

const WALKS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1234567890', 'abcdefghijklmnopqrstuvwxyz', '0987654321']

/** Returns a user-facing reason when the password is known to be weak or breached, otherwise null. */
export function checkBreached(pw: string): string | null {
  const lower = pw.toLowerCase()
  const stripped = lower.replace(/[^a-z0-9]/g, '')
  const base = lower.replace(/[0-9!@#$%^&*._-]+$/g, '')
  if (COMMON.has(lower) || COMMON.has(stripped) || (base.length >= 6 && COMMON.has(base))) return 'That password appears in lists of breached passwords. Pick something else.'
  if (/^(.)\1+$/.test(pw)) return 'Use more than one repeated character.'
  if (new Set(pw).size <= 3) return 'That password is too repetitive.'
  for (const w of WALKS) {
    const rev = [...w].reverse().join('')
    if (stripped.length >= 8 && (w.includes(stripped) || rev.includes(stripped))) return 'Keyboard and number sequences are easy to guess.'
  }
  return null
}
