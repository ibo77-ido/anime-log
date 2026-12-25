import { useLayoutEffect, useRef, useState } from 'react'
import { Download, X } from 'lucide-react'
import type { AssistantReviewReport } from '@/lib/assistantReview'
import { paintPoster, posterData, privatePoster } from '@/lib/assistantReviewPoster'

export default function AssistantReviewPreview({ report, onCancel }: { report: AssistantReviewReport; onCancel: () => void }) {
  const [options, setOptions] = useState(privatePoster)
  const [error, setError] = useState('')
  const canvas = useRef<HTMLCanvasElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { close.current?.focus() }, [])
  useLayoutEffect(() => {
    const image = canvas.current!
    try {
      paintPoster(image, posterData(report, options))
      setError('')
    } catch {
      image.width = 0 // 失败时也要清掉可能含有隐私的上一张图。
      setError('长图生成失败，请取消预览后重试。')
    }
  }, [report, options])
  function save() {
    try {
      const url = canvas.current!.toDataURL('image/png')
      if (!url.startsWith('data:image/png')) throw new Error('png')
      const link = document.createElement('a')
      link.href = url
      link.download = '番账-观看回顾.png'
      link.click()
    } catch {
      setError('此设备未能导出图片。可长按预览或右键另存。')
    }
  }
  return <div className="ar-preview" role="region" aria-label="分享长图预览" onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel() }
  }}>
    <div className="ar-row"><strong>分享长图预览</strong>
      <button type="button" ref={close} aria-label="关闭预览" onClick={onCancel}><X size={17} /></button>
    </div>
    <p>只在本机生成。取消不保存，确认后下载当前预览。</p>
    <fieldset>
      <legend>隐私选项</legend>
      {([['hideTitles', '隐藏作品名'], ['hideNotes', '隐藏个人备注'], ['hideDates', '隐藏精确日期']] as const).map(([key, label]) =>
        <label key={key}><input type="checkbox" checked={options[key]} onChange={event => setOptions({ ...options, [key]: event.target.checked })} />{label}</label>)}
    </fieldset>
    {!options.hideNotes && <label className="ar-note">本次分享的个人备注（请核对隐私）
      <textarea value={options.note} maxLength={60} rows={2} onChange={event => setOptions({ ...options, note: event.target.value })} placeholder="可选，最多 60 字，不写入番库" />
    </label>}
    <canvas aria-label="将要保存的观看回顾长图" role="img" ref={canvas} />
    {error && <p role="alert">{error}</p>}
    <div className="ar-actions">
      <button type="button" onClick={onCancel}>取消导出</button>
      <button type="button" className="ar-primary" onClick={save} disabled={!!error}><Download size={16} />确认保存 PNG</button>
    </div>
  </div>
}
