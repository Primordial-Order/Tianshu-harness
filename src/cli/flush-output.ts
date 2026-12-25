/** process.exit() can discard queued pipe writes. Wait for the write callbacks,
 * even when write() returned true (that only describes the high-water mark). */
export async function flushCliOutput(): Promise<void> {
  await Promise.all([process.stdout, process.stderr].map(stream => {
    if (!stream.writable || stream.writableLength === 0) return
    return new Promise<void>(resolve => stream.write('', () => resolve()))
  }))
}
