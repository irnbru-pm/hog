import type { Runtime } from '@/core/runtime'

import { StoredSecretSchema } from './helpers'
import { readSession, writeSession } from './irnbru'
import type { ItemName } from './item-name'
import type { CredentialStore, StoredSecret } from './types'

function profile(name: ItemName): string {
    const match = /^https:\/\/((?:us|eu)\.posthog\.com)#(0|[1-9][0-9]{0,19})$/.exec(name)
    if (!match) {
        throw new Error('IrnBru saves logins for PostHog Cloud projects only.')
    }
    return match[1] + '.' + match[2]
}

export class KeychainStore implements CredentialStore {
    readonly kind = 'keychain'
    readonly path = null

    constructor(_runtime: Runtime) {}

    async read(name: ItemName): Promise<StoredSecret | undefined> {
        const value = readSession(profile(name))
        return value === null ? undefined : StoredSecretSchema.parse(JSON.parse(value))
    }

    async write(name: ItemName, secret: StoredSecret, _options?: { removeIfLate?: boolean }): Promise<void> {
        writeSession(profile(name), JSON.stringify(secret))
    }

    async remove(name: ItemName): Promise<boolean> {
        return writeSession(profile(name), null)
    }
}
