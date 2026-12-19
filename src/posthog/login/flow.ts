import {
    clearPendingFor,
    waitIdentity,
    type ApprovalFlow,
    type ApprovalIdentity,
    type ApprovalWait,
} from '@/core/approval'
import { HogError } from '@/core/errors'
import type { Runtime } from '@/core/runtime'
import type { AccessKey, AccessKeyStatus } from '@/posthog/access-key'
import { openStore } from '@/posthog/credential-store/open'
import type { StoreChoice } from '@/posthog/credential-store/types'
import { pollDeviceLogin, PendingLoginSchema, startDeviceLogin, type PendingLogin } from '@/posthog/device-auth'
import type { Host } from '@/posthog/host'
import type { ProjectId } from '@/posthog/ids'
import { withLoginLock, type OAuthLogin } from '@/posthog/oauth'
import { stepUpCommand } from '@/posthog/scope-challenge'
import { readSettings } from '@/posthog/settings'

import { readLogin, writeLogin } from './stored'

export const LOGIN_COMMAND = 'hog auth login'
export const ADD_COMMAND = 'hog auth add'

// A login approved later must not replace a newer login, or one removed by logout, through `--wait`.
// Another command that starts logins, such as `hog setup`, names its pending items after
// `hog auth login`, so this clears them too.
export async function clearPendingLogins(runtime: Runtime): Promise<void> {
    await Promise.all([LOGIN_COMMAND, ADD_COMMAND].map((command) => clearPendingFor(runtime, command)))
}

export interface LoggedIn {
    host: Host
    projectId: ProjectId
    store: StoreChoice
    // Set when the credentials are in a file.
    credentialsPath: string | null
    // Why hog couldn't use the keychain, when it stored the credentials in a file.
    keychainError: string | null
    status: AccessKeyStatus
    replacedRevoked: boolean | null
}

function sameScopes(a: readonly string[], b: readonly string[]): boolean {
    return [...a].sort().join(' ') === [...b].sort().join(' ')
}

// What resuming needs to finish the login a previous run of `identity.command` started.
export function loginWait(
    runtime: Runtime,
    identity: ApprovalIdentity = waitIdentity(LOGIN_COMMAND)
): ApprovalWait<PendingLogin, OAuthLogin> {
    const { command } = identity

    return {
        ...identity,
        noun: 'login',
        pending: PendingLoginSchema,
        // `hog auth add` with no scopes is a usage error, so starting over has to name them.
        restart: (pending) =>
            pending.requiredScopes.length > 0 ? stepUpCommand(pending.requiredScopes, pending.host) : command,
        poll: (pending, timeoutMs) => pollDeviceLogin(runtime, pending, timeoutMs, command),
    }
}

// An agent that retries the command for the same host and scopes gets the same code back, so the
// link it already shared keeps working.
export function loginFlow(
    runtime: Runtime,
    host: Host,
    scopes: readonly string[],
    {
        identity = waitIdentity(LOGIN_COMMAND),
        requiredScopes = [],
        projectId,
    }: { identity?: ApprovalIdentity; requiredScopes?: readonly string[]; projectId?: ProjectId } = {}
): ApprovalFlow<PendingLogin, OAuthLogin> {
    const { command } = identity

    return {
        ...loginWait(runtime, identity),
        // A step-up adds scopes to a login the person already has, so they have an account.
        signUp: requiredScopes.length === 0,
        start: () => startDeviceLogin(runtime, host, { scopes, requiredScopes, command, projectId }),
        reuse: (existing) =>
            existing.host === host &&
            existing.projectId === projectId &&
            sameScopes(existing.scopes, scopes) &&
            sameScopes(existing.requiredScopes, requiredScopes),
    }
}

export async function saveLogin(
    runtime: Runtime,
    unverified: AccessKey,
    { replace }: { replace?: (stored: AccessKey) => AccessKey } = {}
): Promise<LoggedIn> {
    let key = await unverified.verify(runtime)
    const store = openStore(runtime, 'keychain')
    const target = { host: key.host, projectId: key.projectId }

    // Under the renewal lock, so a renewal of the previous login that is still in flight can't
    // store that login over this one.
    const replaced = await withLoginLock(runtime, target, async () => {
        // Inside the lock, so the revoke below hits the current login.
        const stored =
            replace && (await readLogin(runtime, await readSettings(runtime), target))?.key
        if (stored) {
            key = replace(stored)
        }

        await writeLogin(runtime, store, key, { leftBehind: [] })
        return stored || undefined
    })

    // Outside the lock: no renewal can rotate the replaced login once the new one is stored.
    const [revoked] = await Promise.all([replaced?.logout(runtime), clearPendingLogins(runtime)])

    return {
        host: key.host,
        projectId: key.projectId,
        store: store.kind,
        credentialsPath: store.path,
        keychainError: null,
        status: key.status(),
        replacedRevoked: revoked?.revoked ?? null,
    }
}
