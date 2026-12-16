process.argv.push('--resident')
process.parentPort?.on('message', event => {
  if (event.data?.type === 'shutdown') process.emit('SIGTERM')
})
void import('./server/index.mjs').catch(error => {
  process.stderr.write(String(error?.stack || error) + String.fromCharCode(10))
  process.exit(1)
})
