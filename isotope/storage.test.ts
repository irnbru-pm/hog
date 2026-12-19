import { expect, mock, test } from 'bun:test'
import { PersonalAPIKey } from '@/posthog/access-key'
import { parseHost } from '@/posthog/host'
import { parseProjectId } from '@/posthog/ids'
import { parsePersonalApiKey } from '@/posthog/tokens'
import { readSettings } from '@/posthog/settings'
import { fakeRuntime } from '@/testing'

const records = new Map<string, string>()
let deny = true
mock.module('@/posthog/credential-store/irnbru', () => ({
    readSession(profile: string) {
        return records.get(profile) ?? null
    },
    writeSession(profile: string, value: string | null) {
        if (deny) throw new Error('IrnBru denied the credential operation')
        if (value === null) return records.delete(profile)
        records.set(profile, value)
        return true
    },
}))

test('refusal, replacement and logout leave other PostHog projects alone', async () => {
    const { KeychainStore } = await import('@/posthog/credential-store/keychain')
    const { writeLogin, readLogin, loginStorage, logout } = await import('@/posthog/login/stored')
    const runtime = fakeRuntime()
    const store = new KeychainStore(runtime)
    const key = (region: string, token: string) => new PersonalAPIKey({
        host: parseHost('https://' + region + '.posthog.com'),
        projectId: parseProjectId('42'),
        apiKey: parsePersonalApiKey(token),
    })
    const us = key('us', 'phx_us')
    await expect(writeLogin(runtime, store, us)).rejects.toThrow('denied')
    deny = false
    await writeLogin(runtime, store, us)
    await writeLogin(runtime, store, key('eu', 'phx_eu'))
    const saved = await readLogin(runtime, await readSettings(runtime), us)
    if (!saved) throw new Error('Missing login')
    await loginStorage(runtime, saved).save(key('us', 'phx_rotated'))
    expect(records.get('us.posthog.com.42')).toContain('phx_rotated')
    await logout(runtime, us)
    expect([...records.keys()]).toEqual(['eu.posthog.com.42'])
    expect(JSON.stringify(runtime.files)).not.toContain('phx_')
})
