'use client'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/field'

export function ContactForm() {
  const [err, setErr] = useState('')
  return (
    <form className="mt-8 grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault()
      const fd = new FormData(e.currentTarget)
      const name = String(fd.get('name') ?? '').trim(), email = String(fd.get('email') ?? '').trim(), msg = String(fd.get('message') ?? '').trim()
      if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !msg) { setErr('Add your name, a valid email and a message.'); return }
      setErr('')
      window.location.href = `mailto:hello@anvil.example?subject=${encodeURIComponent(`Message from ${name}`)}&body=${encodeURIComponent(`${msg}\n\n${name} <${email}>`)}`
    }}>
      <Field label="Name" htmlFor="c-name"><Input id="c-name" name="name" autoComplete="name" /></Field>
      <Field label="Email" htmlFor="c-email"><Input id="c-email" name="email" type="email" autoComplete="email" /></Field>
      <Field label="Message" htmlFor="c-msg"><Textarea id="c-msg" name="message" rows={6} /></Field>
      {err && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{err}</p>}
      <div><Button type="submit">Open in my email app</Button></div>
    </form>
  )
}
