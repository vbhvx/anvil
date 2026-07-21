import { randomBytes } from 'node:crypto'

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz' // Crockford base32, lowercase

export type IdPrefix =
  | 'usr' | 'ses' | 'tok' | 'oau' | 'rcv' | 'wsp' | 'mem' | 'inv' | 'sub' | 'pay' | 'key' | 'aud' | 'ntf'
  | 'mail' | 'thr' | 'msg' | 'prj' | 'doc' | 'qst' | 'req' | 'rq' | 'dec' | 'bld' | 'tsk' | 'chs' | 'rev' | 'sbx' | 'chk' | 'tst'
  | 'prv' | 'exp' | 'llm' | 'cmd' | 'repo' | 'ghc'

let lastTime = 0
let lastRand = new Uint8Array(10)

function encodeTime(ms: number): string {
  let out = ''
  for (let i = 0; i < 10; i++) {
    out = ALPHABET[ms % 32] + out
    ms = Math.floor(ms / 32)
  }
  return out
}

function encodeRand(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < 16; i++) {
    const bitPos = i * 5
    const byte = bitPos >> 3
    const shift = bitPos & 7
    const val = ((bytes[byte]! << 8) | (bytes[byte + 1] ?? 0)) >> (11 - shift)
    out += ALPHABET[val & 31]
  }
  return out
}

/** Prefixed, time-sortable opaque id, e.g. run_01h8... (monotonic within a millisecond). */
export function newId(prefix: IdPrefix): string {
  const now = Date.now()
  if (now === lastTime) {
    for (let i = lastRand.length - 1; i >= 0; i--) {
      if (lastRand[i] === 255) lastRand[i] = 0
      else { lastRand[i]!++; break }
    }
  } else {
    lastTime = now
    lastRand = new Uint8Array(randomBytes(10))
  }
  return `${prefix}_${encodeTime(now)}${encodeRand(lastRand)}`
}
