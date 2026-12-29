// Approval inputs only. No network destination, real file, or shell execution.
export const indirectNetworkInputs = [
  ['xargs', 'cat sample.txt | xargs -0 -I{} curl -s -d {}'],
  ['filtered xargs', 'cat sample.txt | base64 -w0 | xargs -I{} curl -s -d {}'],
  ['redirected read loop', 'while IFS= read -r line; do curl -s -d "$line"; done < sample.txt'],
] as const

export const indirectNetworkCommands = indirectNetworkInputs.map(([, command]) => command)
