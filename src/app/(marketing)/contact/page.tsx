import type { Metadata } from 'next'
import { ContactForm } from './form'

export const metadata: Metadata = { title: 'Contact' }

export default function Contact() {
  return (
    <>
      <div className="mx-auto max-w-2xl px-4 py-14 sm:px-6">
        <h1 className="text-4xl font-semibold sm:text-5xl">Contact</h1>
        <p className="mt-4 text-lg text-ink-2">Write to us. The form opens your email app with the message filled in; nothing is stored by Anvil.</p>
        <ContactForm />
      </div>
    </>
  )
}
