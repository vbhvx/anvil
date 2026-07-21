import { q } from '@/lib/db'
import { env } from '@/lib/env'
import { newId } from '@/lib/ids'

export interface OutgoingMail { to: string; subject: string; text: string; /** primary action link, surfaced in the dev outbox */ link?: string }

/** Port for outbound email. The only implementation writes to the dev outbox (/dev/mail); no real mail is ever sent. */
export interface EmailPort { send(mail: OutgoingMail): Promise<void> }

class DevOutbox implements EmailPort {
  async send(mail: OutgoingMail) {
    await q.exec('INSERT INTO dev_mail (id, to_email, subject, body_text, link) VALUES ($1,$2,$3,$4,$5)', [newId('mail'), mail.to, mail.subject, mail.text, mail.link ?? null])
  }
}

const port: EmailPort = new DevOutbox()
export const sendMail = (m: OutgoingMail) => port.send(m)

export const appUrl = (path: string) => `${env().APP_URL.replace(/\/$/, '')}${path}`

export async function listDevMail(limit = 50, to?: string) {
  return q.rows(`SELECT id, to_email, subject, body_text, link, created_at FROM dev_mail ${to ? 'WHERE lower(to_email)=lower($2)' : ''} ORDER BY created_at DESC LIMIT $1`, to ? [limit, to] : [limit])
}

/** The outbox is a development tool: in production it stays closed unless DEV_MAIL=1. */
export const devMailEnabled = () => process.env.NODE_ENV !== 'production' || process.env.DEV_MAIL === '1'
