// Only preload inside the benchmark subprocess. This deterministic provider sees
// the real prompt and subsequent tool messages, never the fixture directory or answer key.
import { Socket } from 'node:net'
if (process.env.RIVET_OFFLINE_READING !== '1') throw new Error('This fixture requires an isolated read trial')
Socket.prototype.connect = () => { throw new Error('Offline read trial') }

let step = 0
globalThis.fetch = async (url, init) => {
  if (!String(url).endsWith('/chat/completions')) return new Response('', { status: 404 })
  const request = JSON.parse(init.body)
  if (!request.tools?.length) return new Response('', { status: 400 })
  const messages = request.messages
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n')
  const question = messages.find(m => m.role === 'user' && typeof m.content === 'string' && m.content.includes('value= entries of '))
  const paths = question?.content.match(/value= entries of (.+?)\. /)?.[1]?.split(', ')
  if (!paths?.length || step > 10) throw new Error('Unexpected offline prompt')
  const results = messages.filter(m => m.role === 'tool').map(m => String(m.content))
  const calls = messages.flatMap(m => m.tool_calls ?? []).map(c => JSON.parse(c.function.arguments))
  const previous = new Set(calls.flatMap(c => c.file_paths ?? [c.file_path]))
  const pointer = results.join('\n').match(/next=([\w-]+\.txt)/)?.[1]
  const available = paths.flatMap(p => p === 'index.txt' && pointer ? [pointer] : [p])
  const unseen = available.filter(p => !previous.has(p))
  const tail = question.content.includes('line 4001') && !previous.has('item-1.txt')
  const parallel = system.includes('已知独立文件同轮分读')
  const batch = system.includes('独立小文件按需批量读')
  const args = tail ? [{ file_path: 'item-1.txt', offset: 4001, limit: 1 }]
    : batch && unseen.length > 1 ? [{ file_paths: unseen.slice(0, 5) }]
      : unseen.slice(0, parallel ? 5 : 1).map(file_path => ({ file_path }))
  const values = results.flatMap(text => [...text.matchAll(/value=([a-f0-9]{10})/g)].map(x => x[1]))
  if (previous.has('optional.txt') && results.some(t => /optional\.txt/.test(t))) values.push('MISSING')
  const stream = (delta, finish_reason = null, usage) => 'data: ' + JSON.stringify({
    id: 'fixture' + step, object: 'chat.completion.chunk', created: 1, model: request.model,
    choices: [{ index: 0, delta, finish_reason }], usage,
  }) + '\n\n'
  const reply = args.length ? { tool_calls: args.map((input, i) => ({ index: i, id: 'call_' + step + '_' + i,
    type: 'function', function: { name: 'read_file', arguments: JSON.stringify(input) } })) } : { content: values.join(' ') || 'NO_VALUES' }
  step++
  const usage = { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 1000 }
  return new Response(stream({ role: 'assistant', ...reply }) + stream({}, args.length ? 'tool_calls' : 'stop', usage) + 'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } })
}
