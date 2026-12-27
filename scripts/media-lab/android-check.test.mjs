import assert from 'node:assert/strict'
import test from 'node:test'
import { onlyDevice, attach } from './android-check.mjs'

test('未连、离线、未授权、多设备、网络地址和常见模拟器不能算 USB 真机',()=>{
  const header='List of devices attached\r\n'
  assert.equal(onlyDevice(header+'abc123\tdevice\r\n'),'abc123')
  for (const row of ['', 'a\toffline','a\tunauthorized','emulator-5554\tdevice','127.0.0.1:5555\tdevice','a\tdevice\nb\tdevice']) {
    assert.throws(()=>onlyDevice(header+row),/未测/)
  }
})
test('只映射单端口，不覆盖映射，不清除无关项或已变更项',()=>{
  for (const current of ['tcp:54321','tcp:55555']) {
    const calls=[]
    const detach=attach('usb',54321,(...args)=>{calls.push(args);return `usb tcp:54321 ${current}\nusb tcp:99 tcp:99`})
    detach();detach()
    assert.deepEqual(calls[0],['-s','usb','reverse','--no-rebind','tcp:54321','tcp:54321'])
    assert.deepEqual(calls[1],['-s','usb','reverse','--list'])
    assert.equal(calls.length,current==='tcp:54321'?3:2)
    if (calls[2]) assert.deepEqual(calls[2],['-s','usb','reverse','--remove','tcp:54321'])
  }
})
