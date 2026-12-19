import type { Runtime } from '@/core/runtime'

import { FileStore } from './file'
import { KeychainStore } from './keychain'
import type { StoreChoice } from './types'

export function openStore(runtime: Runtime, kind: StoreChoice): KeychainStore | FileStore {
    if (kind !== 'keychain') {
        throw new Error('Run hog auth login to save this login in IrnBru.')
    }
    return new KeychainStore(runtime)
}
