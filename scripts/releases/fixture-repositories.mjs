// Offline release tests use separate source namespaces, including in CLI subprocesses.
import { configureReleaseRepositories } from './catalog.mjs'
configureReleaseRepositories({ github: 'former-owner/Tianshu-harness', atomgit: 'fixture-mirror/Tianshu-harness' })
