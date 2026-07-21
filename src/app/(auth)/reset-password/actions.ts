'use server'
import { redirect } from 'next/navigation'
import { run, str, raw, type ActionState } from '@/lib/server/actions'
import { resetPassword } from '@/modules/identity'

export async function resetAction(_: ActionState, fd: FormData) {
  return run(async () => {
    await resetPassword(str(fd, 'token'), raw(fd, 'password'))
    redirect('/login?reset=1')
  })
}
