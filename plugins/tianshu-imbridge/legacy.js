// The 3.x host loads a named tools export and passes flattened arguments.
import { startResident, logger } from './runtime.js'
export { tools } from './impl.js'

void startResident().catch(error => logger.error('通道启动失败', error?.message ?? error))
