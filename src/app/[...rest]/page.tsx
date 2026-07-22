import { notFound, redirect } from 'next/navigation'
import { getAuth, homeFor } from '@/lib/server/session'

/** Unknown top-level address: logged-in people go to their dashboard, logged-out people to log in. */
export default async function CatchAll({ params }: { params: Promise<{ rest: string[] }> }) {
  const { rest } = await params
  if (rest[0] === 'app' || rest[0] === 'api') notFound()
  const auth = await getAuth()
  if (auth && !auth.session.mfaPending) redirect(await homeFor(auth.user))
  redirect('/login')
}
