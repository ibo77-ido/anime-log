const r8 = process.argv.includes('--r8-local')
if (!r8) process.argv.push('--resident')
process.parentPort?.on('message', event => {
  if (event.data?.type === 'shutdown') process.emit('SIGTERM')
})
void import(r8 || process.argv.includes('--r7-local') ? '../../server/index.mjs' : './server/index.mjs').catch(error => {
  process.stderr.write(String(error?.stack || error) + String.fromCharCode(10))
  process.exit(1)
})
