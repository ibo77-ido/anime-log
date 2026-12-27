import 'fake-indexeddb/auto'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import SettingsSheet, { type SettingsTab } from './SettingsSheet'

// 仅检查设置容器的挂载与转发，不在这里测试导入、联网和写库。
vi.mock('./DataSheet', () => ({ default: ({ embedded, section }: { embedded: boolean; section?: string }) =>
  embedded && <div>数据内容：{section}</div> }))
vi.mock('./ImportSheet', () => ({ default: ({ embedded }: { embedded: boolean }) => embedded && <div>导入内容</div> }))
vi.mock('./AssistantSubscriptions', () => ({ default: () => <div>订阅内容</div> }))
vi.mock('./AssistantModelSettings', () => ({ default: () => <div>模型设置</div> }))

function render(tab: SettingsTab) {
  const noop = () => undefined
  return renderToStaticMarkup(<SettingsSheet tab={tab} onTabChange={noop} onClose={noop} shortcuts={{}} onShortcutsChange={noop}
    mediaLab={false} onMediaLabChange={noop} dataSection="sync" onToast={noop} onOpenDoctor={noop} onOpenMove={noop}
    onOpenHistory={noop} onReviewRegion={noop} importKey={1} importWriting={{ current: false }} onSubmitImport={noop}
    onImportDone={noop} inLibrary={() => false} />)
}

describe('设置面板', () => {
  it('保留原对话框和四个分区，只有当前标签引用唯一的面板', () => {
    const html = render('shortcuts')
    expect(html).toContain('aria-labelledby="settings-title"')
    expect(html).toContain('aria-label="关闭设置"')
    expect(html).toContain('role="tablist" aria-label="设置分区"')
    expect([...html.matchAll(/role="tab"[^>]+>(.*?)<\/button>/g)].map(m => m[1].replace(/<[^>]*>/g, '')))
      .toEqual(['快捷键', '数据', '导入', 'AI 助手'])
    expect(html.match(/aria-controls="settings-panel"/g)).toHaveLength(1)
    expect(html.match(/role="tabpanel"/g)).toHaveLength(1)
    expect(html).toContain('aria-labelledby="settings-tab-shortcuts"')
    for (const label of ['备份搬家', '设备同步', '影视书架', '平台偏好']) expect(html).toContain(label)
    expect(html).not.toMatch(/数据内容|导入内容|试用影视书架|订阅内容|模型设置/)
  })

  it('仅挂载正在使用的分区，保留数据定位、原书架开关和两个助手设置入口', () => {
    const data = render('data')
    expect(data).toContain('数据内容：sync')
    expect(data).toContain('试用影视书架')
    expect(data).toContain('常用平台与私人链接')
    expect(data).not.toMatch(/导入内容|订阅内容|查找快捷键/)
    const importing = render('import')
    expect(importing).toContain('导入内容')
    expect(importing).not.toMatch(/数据内容|试用影视书架|订阅内容|查找快捷键/)
    const assistant = render('assistant')
    expect(assistant).toContain('订阅内容')
    expect(assistant).toContain('模型设置')
    expect(assistant).not.toMatch(/导入内容|数据内容|试用影视书架|查找快捷键/)
  })
})
