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

test('device login and OAuth renewal keep both tokens in IrnBru', async () => {
    const { runHog } = await import('@/testing')
    const { LOGIN_SCOPES } = await import('@/posthog/device-auth')
    const host = 'https://eu.posthog.com'
    const env = { CLAUDECODE: '1' }
    const start = await runHog(['auth', 'login', '--region', 'eu'], {
        env,
        respond: () => ({ status: 200, body: {
            device_code: 'synthetic-device', user_code: 'BCDF-GHJK',
            verification_uri: host + '/device', verification_uri_complete: host + '/device?code=BCDF-GHJK',
            expires_in: 1800, interval: 5,
        } }),
    })
    const granted = {
        access_token: 'pha_original', refresh_token: 'phr_original', expires_in: 1,
        token_type: 'Bearer', scope: LOGIN_SCOPES.join(' '), scoped_teams: [73], scoped_organizations: [],
    }
    const finish = () => runHog(['auth', 'login', '--wait'], {
        env, files: { ...start.files }, respond: () => ({ status: 200, body: granted }),
    })
    records.clear()
    deny = true
    const refused = await finish()
    expect(refused.exitCode).not.toBe(0)
    expect(JSON.stringify(refused.files)).not.toContain('phr_original')
    expect(records.size).toBe(0)
    deny = false
    const saved = await finish()
    expect(saved.exitCode).toBe(0)
    expect(records.get('eu.posthog.com.73')).toContain('phr_original')
    const renewed = await runHog(['auth', 'status'], {
        env, files: saved.files,
        respond: (url) => ({ status: 200, body: url.endsWith('/oauth/token/')
            ? { ...granted, access_token: 'pha_new', refresh_token: 'phr_new', expires_in: 86400 }
            : { scopes: LOGIN_SCOPES } }),
    })
    expect(records.get('eu.posthog.com.73')).toContain('phr_new')
    expect(JSON.stringify([renewed.files, renewed.stdout, renewed.stderr])).not.toMatch(/ph[ar]_(original|new)/)
})
