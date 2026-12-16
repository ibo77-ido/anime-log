import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowUp, ArrowUpRight, CalendarDays, FileText, History, Paperclip, Pencil, Plus, Settings2, Sparkles, Trash2, X } from 'lucide-react'
import AssistantCollection from '@/components/AssistantCollection'
import { saveAssistantCollection, undoAssistantCollection } from '@/lib/assistantImport'
import { isOwned, libraryIndex, readLibrary } from '@/lib/libraryIdentity'
import { newAssistantCommand } from '@/lib/assistantReceipt'
import { assistantImageMaxBytes, assistantImageMaxCount, assistantImageTypes } from '../../shared/assistant-image-limits.mjs'
import { assistantDocumentAccept, assistantDocumentMaxBytes, assistantDocumentMaxCount, assistantDocumentMaxFileBytes, isAssistantDocument } from '../../shared/assistant-file-limits.mjs'
import { createAttachmentRedactor, readAssistantDocuments } from '@/lib/assistantAttachments'
import { appActions } from '../../shared/assistant-app-actions.mjs'
import type { ActionCandidate } from '../../shared/assistant-catalog.mjs'
import type { ImportPayload } from '@/lib/importer'
import AssistantAnswer from '@/components/AssistantAnswer'
import AssistantTurnMeta, { LookupActivityList } from '@/components/AssistantTurnMeta'
import AssistantFollowUp from '@/components/AssistantFollowUp'
import AssistantArrangement from '@/components/AssistantArrangement'
import { addModelUsage, emptyTurnUsage, getAssistantStatus, readModelSettings } from '@/lib/assistantModels'
import { assistantTitle, interpretRequest, watchBrief } from '@/lib/assistant'
import { assistantRegistry } from '@/lib/assistantActions'
import { requestDialogue, researchName, type DialogueReply, type LookupActivity } from '@/lib/assistantDialogue'
import { uid } from '@/db'
import { deleteAssistantConversation, listAssistantConversations, loadAssistantConversation, saveAssistantTurn, updateAssistantTurn,
  type AssistantConversationSummary, type AssistantTurn, type AssistantTurnDetails } from '@/lib/assistantHistory'
import { latestAssistantReceipt, type AssistantReceipt } from '@/lib/assistantReceipt'
import type { ActionReply, AssistantDestination, Confirmation } from '@/lib/assistantRegistry'
import { scheduleStatus } from '@/lib/updateCalendar'
import { scheduleLabel } from '@/lib/assistantSchedule'
import { undoLog, type ApplyResult, type ProgressCompletion } from '@/lib/progress'
import type { SeasonRow } from '@/types'
import './assistantPanel.css'

type Attachment = { id: string; file: File; kind: 'image' | 'document' }
const imagePrompt = (count: number) => count === 1 ? '识别这张截图中的动画，帮我匹配作品。' : '按截图顺序识别这些动画，合并重复作品后帮我匹配。'

function AttachmentChip({ item, index, disabled, remove }: { item: Attachment; index: number; disabled: boolean; remove: () => void }) {
  const [preview, setPreview] = useState('')
  useEffect(() => {
    if (item.kind !== 'image') return
    const url = URL.createObjectURL(item.file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [item.file, item.kind])
  const name = item.file.name || `剪贴板截图 ${index + 1}`
  return <li className="assistant-image-chip">
    {preview ? <img src={preview} alt="" /> : <span className="assistant-file-icon" aria-hidden="true"><FileText size={16} /></span>}
    <span title={name}>{index + 1}. {name}</span>
    <button type="button" className="assistant-icon" aria-label={`移除附件 ${name}`} title={`移除 ${name}`} disabled={disabled} onClick={remove}><X size={14} /></button>
  </li>
}

function readImage(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}


const RULE_EXAMPLES = [
  ['今晚看什么', '推荐点番', '有啥可看'],
  ['今天我的排期', '明天我的排期', '本周我追的番有哪些排期'],
  ['今晚只有 40 分钟，优先补月计划，帮我安排', '明天只有 25 分钟，帮我安排补番', '周五想追更新，给我排 60 分钟'],
]
const EXAMPLES = [
  ['今天有点累，想看一部轻松又不吵的动画', '心情不错，推荐一部热闹有趣的番', '想看一部能一口气看下去的悬疑番', '只有一顿饭的时间，挑部适合下饭的番'],
  ['今天我的追更里，哪些已经更新了？', '今晚有三刻钟，先补本月计划，帮我排一下', '这周末有什么值得留意的新番？', '这周想把月计划里的短篇补掉，怎么排？'],
  ['把《摇曳露营△》和《迷宫饭》放进想看', '帮我找一部动画：几个人在地下城里边冒险边做饭', '《葬送的芙莉莲》第一次回王都赴约是哪集？', '看看最近观看记录里我在追什么'],
]
function sampleExamples(rule: boolean, previous: string[] = []) {
  return (rule ? RULE_EXAMPLES : EXAMPLES).map((group, i) => {
    const candidates = group.filter(example => example !== previous[i])
    return candidates[Math.floor(Math.random() * candidates.length)]
  })
}
const readActions = new Set(appActions.filter(action => action.effect === 'read').map(action => action.id))
const STAGES = { reading: '读取请求', connecting: '等待模型', receiving: '接收模型响应', validating: '校验返回结果', lookup: '查询资料或准备预览' }
type Stage = keyof typeof STAGES
const EMPTY_DETAILS: AssistantTurnDetails = { activity: [], usage: emptyTurnUsage, reportUsage: false, usageSupported: null }
const historyDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

type Reply = ActionReply | DialogueReply | { kind: 'saved'; message: string; receipt: AssistantReceipt }

interface Props {
  onProgressSaved: (progress: ApplyResult, onComplete: (completion: ProgressCompletion) => void, receipt: AssistantReceipt) => void
  rows: SeasonRow[]
  onClose: () => void
  onOpenSettings: () => void
  onOpenWork: (row: SeasonRow) => void
  onSearch: (title: string) => void
  onOpenCalendar: (date?: string) => void
  onOpenDestination: (destination: AssistantDestination) => void
}

export default function AssistantPanel({ rows, onClose, onOpenSettings, onOpenWork, onSearch, onOpenCalendar, onOpenDestination, onProgressSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [imageMaxCount, setImageMaxCount] = useState<number | null>(null)
  const [appActionsSupported, setAppActionsSupported] = useState<boolean | null>(null)
  const [currentTurnId, setCurrentTurnId] = useState<string | null>(null)
  const [questionImageCount, setQuestionImageCount] = useState(0)
  const [questionDocumentCount, setQuestionDocumentCount] = useState(0)
  const [editAttachmentWarning, setEditAttachmentWarning] = useState(false)
  const composer = useRef<HTMLTextAreaElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const controller = useRef<AbortController | null>(null)
  const attachmentRedactor = useRef<ReturnType<typeof createAttachmentRedactor> | null>(null)
  const processing = useRef(false)
  const [history, setHistory] = useState<AssistantTurn[]>([])
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const [conversations, setConversations] = useState<AssistantConversationSummary[] | null>(null)
  const [historyError, setHistoryError] = useState('')
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const historyRequest = useRef(0)
  const editOf = useRef<string | undefined>(undefined)
  const [text, setText] = useState('')
  const [question, setQuestion] = useState('')
  const [reply, setReply] = useState<Reply | null>(null)
  const [details, setDetails] = useState(EMPTY_DETAILS)
  const [receipt, setReceipt] = useState<AssistantReceipt>()
  const [ruleOnly] = useState(() => readModelSettings().mode === 'off')
  const [examples, setExamples] = useState(() => sampleExamples(ruleOnly))
  const [sequence, setSequence] = useState<AssistantTurn['sequence']>()
  const collectionCommand = useRef<ReturnType<typeof newAssistantCommand> | undefined>(undefined)
  const [model, setModel] = useState(ruleOnly ? '本地规则' : '检查模型配置…')
  const modelUsageSupported = useRef<boolean | null>(null)
  const [activeStage, setActiveStage] = useState<Stage>('reading')
  const [activity, setActivity] = useState<LookupActivity[]>([])
  const [stopped, setStopped] = useState(false)
  const [busy, setBusy] = useState(false)
  const [writing, setWriting] = useState(false)
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    const el = dialog.current!
    const target = document.activeElement as HTMLElement | null
    el.showModal()
    return () => { historyRequest.current++; controller.current?.abort(); el.close(); target?.focus({ preventScroll: true }) }
  }, [])

  useEffect(() => {
    const request = new AbortController()
    const settings = readModelSettings()
    if (settings.mode === 'cloud') setModel('云端模型')
    if (settings.mode === 'custom') setModel(settings.connection.model || '自选本机模型')
    if (settings.mode !== 'off') void getAssistantStatus(request.signal)
      .then(data => {
        if (request.signal.aborted) return
        modelUsageSupported.current = data.modelUsage
        setAppActionsSupported(data.appActions)
        setImageMaxCount(data.imageMaxCount)
        if (settings.mode === 'default') setModel(data.model ?? '尚未配置本机模型')
        if (settings.mode === 'cloud') setModel(data.cloudModel ? `云端 · ${data.cloudModel}` : '云端模型未配置')
      }).catch(() => { if (!request.signal.aborted && settings.mode === 'default') setModel('模型服务暂不可用') })
    void latestAssistantReceipt().then(value => { if (!request.signal.aborted) setReceipt(value) }).catch(() => {})
    return () => request.abort()
  }, [])

  function selectItem(select: () => ActionReply | void) {
    setError('')
    try {
      const result = select()
      if (result) setReply(result)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  function attachFiles(files: File[]) {
    if (processing.current || files.length === 0) return
    const incoming = files.map(file => ({ file, kind: assistantImageTypes.includes(file.type) ? 'image' as const
      : isAssistantDocument(file.name, file.type) ? 'document' as const : null }))
    if (incoming.some(item => !item.kind)) {
      setError('支持 PNG、JPEG、WebP、GIF 图片，以及 TXT、MD、CSV、JSON、LOG、XML、HTML、YAML、TOML、INI 等文本文件。')
      return
    }
    const emptyFile = incoming.find(item => !item.file.size)
    if (emptyFile) { setError(emptyFile.kind === 'document' ? `「${emptyFile.file.name}」是空文件。` : `「${emptyFile.file.name}」是无效图片。`); return }
    const longName = incoming.find(item => item.file.name.length > 160)?.file
    if (longName) { setError(`「${longName.name}」文件名过长，请缩短文件名后再添加。`); return }
    const images = incoming.filter(item => item.kind === 'image').map(item => item.file)
    const documents = incoming.filter(item => item.kind === 'document').map(item => item.file)
    const currentImages = attachments.filter(item => item.kind === 'image').map(item => item.file)
    const currentDocuments = attachments.filter(item => item.kind === 'document').map(item => item.file)
    const imageLimit = imageMaxCount ?? assistantImageMaxCount
    if (imageMaxCount === 0 && images.length) { setError('当前服务不接收图片。请确认番账服务已更新并重启。'); return }
    if (currentImages.length + images.length > imageLimit) {
      setError(imageLimit === 1 ? '当前服务仅支持单张图片。要一次添加多张，请更新并重启番账服务。' : `每轮最多 ${imageLimit} 张图片，请移除图片后再添加。`)
      return
    }
    if ([...currentImages, ...images].reduce((sum, file) => sum + file.size, 0) > assistantImageMaxBytes) {
      setError('本轮图片合计不能超过 6 MB。请移除部分图片，或缩小后再添加。')
      return
    }
    if (currentDocuments.length + documents.length > assistantDocumentMaxCount) {
      setError(`每轮最多添加 ${assistantDocumentMaxCount} 个文本文件。`)
      return
    }
    if (documents.some(file => file.size > assistantDocumentMaxFileBytes)) {
      setError('单个文本文件不能超过 16 KB。请先精简文件内容后再添加。')
      return
    }
    if ([...currentDocuments, ...documents].reduce((sum, file) => sum + file.size, 0) > assistantDocumentMaxBytes) {
      setError('本轮文本文件合计不能超过 40 KB。请移除部分文件后再添加。')
      return
    }
    setError('')
    setEditAttachmentWarning(false)
    setAttachments(current => [...current, ...incoming.map(({ file, kind }) => ({ id: uid('attachment_'), file, kind: kind! }))])
  }

  async function ask(input: string) {
    const files = attachments.filter(item => item.kind === 'image').map(item => item.file)
    const documentFiles = attachments.filter(item => item.kind === 'document').map(item => item.file)
    const prompt = input.trim() || (files.length && documentFiles.length ? '请分析我附上的图片和文件。' : files.length ? imagePrompt(files.length) : documentFiles.length ? '请阅读我附上的文件并根据内容回答。' : '')
    if (!prompt || processing.current) return
    processing.current = true
    attachmentRedactor.current = null
    const request = new AbortController()
    controller.current = request
    setBusy(true)
    setStopped(false)
    setActiveStage('reading')
    setActivity([])
    content.current?.scrollTo(0, 0)
    setReply(null)
    setError('')
    setDetails(EMPTY_DETAILS)
    setQuestion(prompt)
    setQuestionImageCount(files.length)
    setQuestionDocumentCount(documentFiles.length)
    setCurrentTurnId(null)
    setSequence(undefined); collectionCommand.current = undefined
    setText('')
    const settings = readModelSettings()
    let total = emptyTurnUsage
    let currentActivity: LookupActivity[] = []
    const turnDetails = () => ({ activity: currentActivity, usage: total, reportUsage: settings.mode === 'cloud', usageSupported: modelUsageSupported.current })
    try {
      if (settings.mode === 'off') {
        const { raw, origin } = await interpretRequest(prompt, request.signal, assistantRegistry.ids)
        setActiveStage('lookup')
        setReply(await assistantRegistry.dispatch(raw, { rows, text: prompt, origin, signal: request.signal, openWork: onOpenWork, searchWork: onSearch, openDestination: onOpenDestination }))
      } else {
        const replaces = editOf.current
        const turns = replaces && replaces === history.at(-1)?.id ? history.slice(0, -1) : history
        const context = turns.slice(-4).map(turn => ({ question: turn.question, answer: turn.reply.message.slice(0, 600), private: turn.private, userTitles: turn.userTitles }))
        if (files.length > (imageMaxCount ?? assistantImageMaxCount)) throw new Error('当前番账服务不支持此次图片数量，请减少图片或更新并重启服务。')
        const images = files.length ? await Promise.all(files.map(readImage)) : undefined
        const documents = documentFiles.length ? await readAssistantDocuments(documentFiles) : undefined
        const redactor = documents ? createAttachmentRedactor(documents) : null
        attachmentRedactor.current = redactor
        request.signal.throwIfAborted()
        const result = await requestDialogue({ text: prompt, images, documents, rows, history: context, settings, signal: request.signal,
          appAction: (action, signal) => assistantRegistry.dispatch(action, { rows, text: prompt, origin: 'dialogue', signal, openWork: onOpenWork, searchWork: onSearch, openDestination: onOpenDestination }),
          onUsage: value => { total = addModelUsage(total, value) },
          onProgress: update => { if (!request.signal.aborted) setActiveStage(update.stage) },
          onLookup: step => {
            currentActivity = step.status === 'running' ? [...currentActivity, step]
              : currentActivity.map(item => item.id === step.id ? step : item)
            setActivity(currentActivity)
            if (step.status === 'running') setActiveStage('lookup')
          },
        })
        request.signal.throwIfAborted()
        const id = conversationId ?? uid('chat_')
        const sequencePlan = result.action?.kind === 'sequence' ? { steps: result.action.steps, index: 0 } : undefined
        setSequence(sequencePlan)
        const storedReply = { ...result.reply, sources: result.reply.sources.map(({ receipt: _receipt, ...source }) => source) }
        const continuation = { pending: result.pending, sequence: sequencePlan, collection: result.action?.kind === 'collection' ? result.action : undefined }
        const storedContinuation = redactor?.continuation(continuation) ?? { value: continuation, removed: false }
        const turn: AssistantTurn = {
          id: uid('turn_'), question: redactor?.text(prompt) ?? prompt, hadImage: files.length > 0, imageCount: files.length,
          documentCount: documentFiles.length, private: result.usedPrivate || !!redactor,
          details: redactor?.data(turnDetails()) ?? turnDetails(),
          ...storedContinuation.value,
          ...(!redactor && result.userTitles && { userTitles: result.userTitles }),
          ...(storedContinuation.removed && { attachmentContinuationUnavailable: true }),
          reply: redactor?.data(storedReply) ?? storedReply,
        }
        editOf.current = undefined
        setConversationId(id)
        setDetails(turn.details)
        try { setHistory(await saveAssistantTurn(id, turn, replaces)) }
        catch {
          setHistory([...turns, turn])
          setError('本轮未能保存到历史对话。')
        }
        setAttachments([])
        setCurrentTurnId(turn.id)
        setReply(result.action ?? result.reply)
        setEditAttachmentWarning(false)
      }
    } catch (e) {
      setDetails(turnDetails())
      if (!request.signal.aborted) setError(e instanceof Error ? e.message : String(e))
      else setStopped(true)
      setText(current => current || prompt)
    } finally {
      controller.current = null
      setBusy(false)
      processing.current = false
    }
  }

  async function updateTurn(patch: Partial<AssistantTurn>) {
    if (!conversationId || !currentTurnId) return
    let safePatch = patch
    const redactor = attachmentRedactor.current
    if (redactor) {
      const { pending, sequence, collection, ...rest } = patch
      const continuation = redactor.continuation({ pending, sequence, collection })
      safePatch = continuation.removed
        ? { ...redactor.data(rest), pending: undefined, sequence: undefined, collection: undefined, attachmentContinuationUnavailable: true }
        : redactor.data(patch)
    }
    try {
      const turns = await updateAssistantTurn(conversationId, currentTurnId, safePatch)
      if (turns) setHistory(turns)
    } catch { setError('操作结果保留在界面，但未能更新对话历史。') }
  }

  async function dispatchFresh(action: ActionCandidate, prompt: string, signal: AbortSignal, sequenceStep = false) {
    const snapshot = await readLibrary()
    const active = new Map(snapshot.works.filter(work => !work.deletedAt).map(work => [work.id, work]))
    const counts = new Map<string, number>()
    for (const season of snapshot.seasons) counts.set(season.workId, (counts.get(season.workId) ?? 0) + 1)
    const currentRows = snapshot.seasons.flatMap(season => {
      const work = active.get(season.workId)
      return work ? [{ work, season, multi: (counts.get(work.id) ?? 0) > 1 }] : []
    })
    return assistantRegistry.dispatch(action, { rows: currentRows, text: prompt, origin: 'dialogue', signal, sequenceStep,
      openWork: onOpenWork, searchWork: onSearch, openDestination: onOpenDestination })
  }

  async function nextStep() {
    const action = sequence?.steps[sequence.index]
    if (!action || processing.current) return
    processing.current = true
    const request = new AbortController()
    controller.current = request
    collectionCommand.current = undefined
    setBusy(true); setError(''); setActiveStage('lookup')
    try {
      const preview = await dispatchFresh(action, question, request.signal, true)
      request.signal.throwIfAborted()
      setReply(preview)
      await updateTurn({ pending: action, handedOff: false, collection: preview.kind === 'collection' ? preview : undefined })
    } catch (error) { if (!request.signal.aborted) setError(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false); processing.current = false; controller.current = null }
  }

  async function completeStep(message: string) {
    const next = sequence && { ...sequence, index: sequence.index + 1 }
    setSequence(next)
    await updateTurn({ pending: undefined, handedOff: false, collection: undefined, sequence: next, private: true,
      reply: { kind: 'dialogue', message, notes: [], sources: [] } })
  }

  async function saveCollection(items: ImportPayload[]) {
    if (processing.current || !items.length) return
    processing.current = true
    setWriting(true)
    setError('')
    try {
      const saved = await saveAssistantCollection(items, collectionCommand.current ??= newAssistantCommand())
      setReceipt(saved)
      setReply({ kind: 'saved', message: saved.result.message, receipt: saved })
      await completeStep(saved.result.message)
    } catch (error) { setError(error instanceof Error ? error.message : String(error)) }
    finally { setWriting(false); processing.current = false }
  }

  async function confirm(confirmation: Confirmation) {
    if (processing.current) return
    processing.current = true
    setWriting(true)
    setError('')
    try {
      const saved = await confirmation.commit()
      setReceipt(saved)
      setReply({ kind: 'saved', message: saved.result.message, receipt: saved })
      if (saved.result.progress) onProgressSaved(saved.result.progress, completion => {
        setReceipt(current => current?.id === saved.id ? { ...current, completion } : current)
        setReply(current => current?.kind === 'saved' && current.receipt.id === saved.id
          ? { ...current, receipt: { ...current.receipt, completion } } : current)
      }, saved)
      await completeStep(saved.result.message)
    } catch (e) {
      if (!confirmation.back) { setReply(null); setText(question) }
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setWriting(false)
      processing.current = false
    }
  }

  async function undo(saved: AssistantReceipt) {
    if ((!saved.result.progress && !saved.result.collection) || processing.current) return
    processing.current = true
    setWriting(true)
    setError('')
    try {
      const undone = saved.result.collection ? await undoAssistantCollection(saved) : await undoLog(saved.result.progress!.logId, undefined, saved.id)
      if (undone) {
        setReceipt(current => current?.id === saved.id ? { ...current, undoneAt: Date.now() } : current)
        const message = saved.result.collection ? '已撤销本次收录，条目已移入回收站。' : '已撤销本次记集'
        setReply({ kind: 'text', message })
        if (reply?.kind === 'saved' && reply.receipt.id === saved.id) await updateTurn({ reply: { kind: 'dialogue', message, notes: [], sources: [] } })
      } else setError('该条目已改变，请打开番库核对后再更正')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      processing.current = false
      setWriting(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void ask(text) }
  const close = () => { if (!writing) onClose() }
  const initial = watchBrief(rows).slice(0, 2)
  const returned = reply?.kind === 'confirm' ? reply.confirmation.back?.() : null
  const arrangement = reply?.kind === 'arrangement' ? reply : returned?.kind === 'arrangement' ? returned : null
  const running = activity.find(step => step.status === 'running')
  const statusText = running ? `正在查询 ${researchName[running.tool] ?? '资料'}${running.query ? ` · ${running.query}` : ''}` : `正在${STAGES[activeStage]}…`
  const earlierTurns = history.filter(turn => turn.id !== currentTurnId)
  function editQuestion() {
    if (currentTurnId === history.at(-1)?.id && currentTurnId) editOf.current = currentTurnId
    setEditAttachmentWarning(questionImageCount > 0 || questionDocumentCount > 0)
    setText(question)
    composer.current?.focus()
  }
  function focusComposer() {
    requestAnimationFrame(() => {
      content.current?.scrollTo(0, 0)
      composer.current?.focus({ preventScroll: true })
    })
  }
  function detachConversation() {
    editOf.current = undefined
    setConversationId(null)
    setSequence(undefined); collectionCommand.current = undefined
    attachmentRedactor.current = null
    setHistory([]); setQuestion(''); setText(''); setReply(null); setStopped(false); setError('')
    setDetails(EMPTY_DETAILS); setActivity([]); setAttachments([]); setCurrentTurnId(null); setQuestionImageCount(0); setQuestionDocumentCount(0); setEditAttachmentWarning(false)
  }
  function clearConversation() {
    historyRequest.current++
    detachConversation()
    setShowHistory(false)
    setDeleteConfirmId(null)
    focusComposer()
  }
  async function toggleHistory() {
    const ticket = ++historyRequest.current
    setShowHistory(!showHistory)
    setDeleteConfirmId(null)
    if (showHistory) return
    setConversations(null)
    setHistoryError('')
    try {
      const list = await listAssistantConversations()
      if (ticket === historyRequest.current) setConversations(list)
    } catch {
      if (ticket === historyRequest.current) setHistoryError('读取历史对话失败，请重新打开历史对话。')
    }
  }
  async function removeConversation(item: AssistantConversationSummary) {
    if (deletingId || busy || writing) return
    setDeletingId(item.id)
    setHistoryError('')
    try {
      await deleteAssistantConversation(item.id)
      // 删的是当前正在看的对话：留在历史页，把当前会话状态一起清掉，避免下一条消息又写回已删的 id。
      if (item.id === conversationId) detachConversation()
      setDeleteConfirmId(null)
      setConversations(await listAssistantConversations())
    } catch {
      setHistoryError('删除历史对话失败，请重试。')
    } finally {
      setDeletingId(null)
    }
  }
  async function openConversation(id: string) {
    const ticket = ++historyRequest.current
    setHistoryError('')
    try {
      const record = await loadAssistantConversation(id)
      if (ticket !== historyRequest.current) return
      const last = record?.turns.at(-1)
      if (!record || !last) { setHistoryError('这条对话已找不到。'); return }
      editOf.current = undefined
      setConversationId(record.id)
      setHistory(record.turns); showTurn(last)
    } catch {
      if (ticket === historyRequest.current) setHistoryError('打开对话失败，请重试。')
    }
  }
  function showTurn(turn: AssistantTurn) {
    attachmentRedactor.current = null
    editOf.current = undefined
    setQuestion(turn.question); setReply(turn.collection ?? turn.reply); setDetails(turn.details)
    setCurrentTurnId(turn.id); setQuestionImageCount(turn.imageCount ?? (turn.hadImage ? 1 : 0)); setQuestionDocumentCount(turn.documentCount ?? 0); setAttachments([]); setEditAttachmentWarning(false)
    setText(''); setStopped(false); setError(''); setActivity([]); setShowHistory(false)
    setSequence(turn.sequence); collectionCommand.current = undefined
    focusComposer()
  }
  async function resumePending(action: ActionCandidate) {
    if (processing.current) return
    processing.current = true
    const request = new AbortController()
    controller.current = request
    setError(''); setBusy(true); setActiveStage('lookup')
    try { setReply(await dispatchFresh(action, question, request.signal, !!sequence)) }
    catch (error) { if (!request.signal.aborted) setError(error instanceof Error ? error.message : String(error)) }
    finally { processing.current = false; setBusy(false); controller.current = null }
  }
  const current = history.find(turn => turn.id === currentTurnId)
  const currentPending = current?.pending
  async function openHandoff(open: () => void) {
    if (processing.current) return
    processing.current = true
    setWriting(true)
    try {
      if (sequence && currentPending) await updateTurn({ handedOff: true })
      open()
    } catch (error) { setError(error instanceof Error ? error.message : String(error)) }
    finally { processing.current = false; setWriting(false) }
  }
  return <dialog ref={dialog} className="assistant-dialog" aria-labelledby="assistant-title" onCancel={event => { event.preventDefault(); close() }}>
    <header className="assistant-header">
      <div className="assistant-brand"><Sparkles size={20} aria-hidden="true" /><div><h2 id="assistant-title">番账 AI 助手</h2><small title={model}>{model}</small></div></div>
      <div className="assistant-tools">
        <button type="button" className="assistant-icon" aria-label="历史对话" aria-pressed={showHistory} aria-controls="assistant-conversations" title="历史对话" disabled={busy || writing} onClick={() => void toggleHistory()}><History size={19} /></button>
        {(question || showHistory) && (!ruleOnly || conversationId || showHistory) && <button type="button" className="assistant-icon" aria-label="新对话" title="新对话" disabled={busy || writing} onClick={clearConversation}><Plus size={20} /></button>}
        <button type="button" className="assistant-icon" aria-label="AI 模型设置" onClick={onOpenSettings} disabled={writing}><Settings2 size={19} /></button>
        <button type="button" className="assistant-icon" aria-label="关闭 AI 助手" onClick={close} disabled={writing}><X size={21} /></button>
      </div>
    </header>
    <section id="assistant-conversations" className="assistant-content assistant-conversations" hidden={!showHistory} aria-labelledby="assistant-history-title">
      <div className="assistant-conversations-head">
        <h3 id="assistant-history-title">历史对话</h3>
        <span title="有新消息或修改后会自动排到最前">按最近排序</span>
      </div>
      {historyError && <p role="alert" className="assistant-error">{historyError}</p>}
      {!conversations && !historyError && <p role="status" className="assistant-muted">正在读取历史对话…</p>}
      {conversations?.length === 0 && <p className="assistant-muted">此浏览器还没有保存的 AI 对话。</p>}
      {conversations && conversations.length > 0 && <ul className="assistant-rows">{conversations.map(item => {
        const confirming = deleteConfirmId === item.id
        const removing = deletingId === item.id
        return <li key={item.id} className="assistant-conversation-item">
          <button type="button" className="assistant-row" onClick={() => void openConversation(item.id)}>
            <span>{item.title}</span><small>{historyDate.format(item.updatedAt)} · {item.count} 轮{item.id === conversationId && ' · 当前'}</small>
          </button>
          <button
            type="button"
            className={`assistant-icon assistant-conversation-delete${confirming ? ' confirming' : ''}`}
            aria-label={removing ? '正在删除历史对话' : confirming ? `确认删除历史对话：${item.title}` : `删除历史对话：${item.title}`}
            title={removing ? '正在删除…' : confirming ? '再点一次永久删除；不影响番库和其他对话' : '删除这条历史对话'}
            disabled={busy || writing || deletingId !== null}
            onClick={() => confirming ? void removeConversation(item) : setDeleteConfirmId(item.id)}
            onBlur={() => { if (confirming) setDeleteConfirmId(null) }}
          >{removing ? '删除中…' : confirming ? '确认删除' : <Trash2 size={16} aria-hidden="true" />}</button>
        </li>
      })}</ul>}
    </section>
    <div className="assistant-content" ref={content} hidden={showHistory}>
      {!question && <>
        <div className="assistant-intro">
          <div className="assistant-starter-head"><h3>今天想看什么？</h3><button type="button" className="assistant-subtle" onClick={() => setExamples(current => sampleExamples(ruleOnly, current))}>换一组</button></div>
          {appActionsSupported === false && <p className="assistant-muted">当前服务需要重启才能使用 AI 收录和截图。</p>}
          <div className="assistant-examples">{examples.map(example => <button key={example} type="button"
            onClick={() => { setText(example); composer.current?.focus() }}>{example}<ArrowUpRight size={15} aria-hidden="true" /></button>)}</div>
        </div>
        <details className="assistant-extra assistant-brief">
          <summary><h3>追番简报</h3></summary>
          <div className="assistant-brief-grid">
          <section className="assistant-brief-group"><h4>最近操作</h4>
            <p>{receipt ? receipt.result.message.split('\n')[0] : '暂无助手操作'}{receipt?.undoneAt && ' · 已撤销'}</p>
            {receipt && (receipt.result.progress || receipt.result.collection) && !receipt.undoneAt && <button type="button" className="assistant-subtle" disabled={writing} onClick={() => void undo(receipt)}>撤销这次{receipt.result.collection ? '收录' : '记集'}</button>}
          </section>
          <section className="assistant-brief-group"><h4>可以接着追</h4>
          {initial.length > 0 ? <ul className="assistant-rows">{initial.map(({ row, pending }) => <li key={row.season.id}>
            <button type="button" className="assistant-row" onClick={() => onOpenWork(row)}><span>{assistantTitle(row)}</span><small>待看 {pending} 集</small></button>
          </li>)}</ul> : <p>暂无已确认可看的新集</p>}
          </section>
          <section className="assistant-brief-group"><h4>追更提醒</h4><AssistantFollowUp rows={rows} onOpenCalendar={onOpenCalendar} /></section>
          </div>
        </details>
      </>}
      {earlierTurns.length > 0 && <details className="assistant-extra assistant-history"><summary>此前的对话（{earlierTurns.length} 轮）</summary>
        {earlierTurns.map(turn => <div key={turn.id}><strong>{turn.question}</strong>{turn.attachmentContinuationUnavailable && <small className="assistant-attachment-warning">历史中已省略引用附件原文的待办操作；如需继续，请重新添加附件。</small>}<AssistantAnswer message={turn.reply.message} />
          <AssistantTurnMeta reply={turn.reply} details={turn.details} />
          {(turn.pending || turn.collection || turn.sequence && turn.sequence.index < turn.sequence.steps.length) && <button className="data-btn" type="button" disabled={busy || writing} onClick={() => showTurn(turn)}>继续核对这轮</button>}
        </div>)}
      </details>}
      {question && <div className="assistant-request"><p className="assistant-question" title={question}>{question}{(questionImageCount > 0 || questionDocumentCount > 0) && <small>附带{questionImageCount ? `图片 ${questionImageCount} 张` : ''}{questionImageCount && questionDocumentCount ? '、' : ''}{questionDocumentCount ? `文件 ${questionDocumentCount} 个` : ''}</small>}</p>
        {!busy && <button type="button" className="assistant-icon" aria-label="改一下" title="编辑本条问题" disabled={writing} onClick={editQuestion}><Pencil size={15} /></button>}</div>}
      {current?.attachmentContinuationUnavailable && !attachmentRedactor.current && <p className="assistant-attachment-warning">历史中已省略引用附件原文的待办操作。请重新添加附件后发送。</p>}
      {busy && <div className="assistant-working">
        <div className="assistant-working-status"><span role="status"><i aria-hidden="true" />{statusText}</span><button type="button" onClick={() => controller.current?.abort()}>停止</button></div>
        {activity.some(step => step.status !== 'running') && <LookupActivityList activity={activity.filter(step => step.status !== 'running')} />}
      </div>}
      {stopped && <p role="status" className="assistant-muted">已停止。没有提交任何修改，你可以编辑原请求再发送。</p>}
      {error && <p className="assistant-error" role="alert">{error}</p>}
      {reply && <section className={`assistant-reply assistant-reply-${reply.kind}`}>
        {reply.kind === 'dialogue' || reply.kind === 'saved' ? <AssistantAnswer message={reply.message} />
          : <div className="assistant-answer-head">{reply.kind === 'confirm' && <span>待确认 · 尚未修改</span>}<h3>{reply.message}</h3></div>}
        {arrangement && <div hidden={reply.kind !== 'arrangement'}><AssistantArrangement arrangement={arrangement} onOpenWork={onOpenWork}
          onOpenCalendar={onOpenCalendar} onPreview={next => { setReply(next); content.current?.scrollTo(0, 0) }} /></div>}
        {reply.kind === 'collection' && <AssistantCollection key={currentTurnId ?? question} rows={reply.rows} collect={reply.collect} selection={reply.selection} writing={writing}
          onSelection={selection => { collectionCommand.current = undefined; const next = { ...reply, selection }; setReply(next); void updateTurn({ collection: next }) }}
          onAlreadyOwned={row => {
            const item = row.inLibraryItem
            const match = item && libraryIndex(rows.map(row => row.work), rows.map(row => row.season)).match(item)
            const target = match && isOwned(match) && rows.find(({ season }) => season.id === match.entry.season.id)
            if (target) onOpenWork(target); else onSearch(row.input)
          }} onSave={items => void saveCollection(items)} onSearch={onSearch} />}
        {reply.kind === 'handoff' && <button className="data-btn primary" type="button" disabled={writing || busy} onClick={() => void openHandoff(reply.open)}>{reply.label} <ArrowUpRight size={14} /></button>}
        {reply.kind === 'dialogue' && currentPending && currentPending.kind !== 'app_sequence' && <button className="data-btn" type="button" disabled={busy || writing} onClick={() => void resumePending(currentPending)}>重新核对操作</button>}
        {sequence && sequence.index < sequence.steps.length && <div className="assistant-sequence">
          <p>已完成 {sequence.index} / {sequence.steps.length} 步 · 下一步：{researchName[sequence.steps[sequence.index].kind] ?? '应用操作'}</p>
          {(reply.kind === 'sequence' || reply.kind === 'saved' || reply.kind === 'dialogue' && (!currentPending || currentPending.kind === 'app_sequence')) &&
            <button type="button" className="data-btn primary" disabled={busy || writing} onClick={() => void nextStep()}>{sequence.index ? '继续下一步' : '核对第一步'}</button>}
          {((reply.kind === 'list' && !reply.requiresSelection || reply.kind === 'collection' && !reply.collect || reply.kind === 'arrangement' || reply.kind === 'schedule') && readActions.has(sequence.steps[sequence.index].kind) ||
            reply.kind === 'collection' && reply.collect && reply.rows.length > 0 && reply.rows.every(row => row.status === 'library')) &&
            <button type="button" className="data-btn" disabled={busy || writing} onClick={() => {
              const message = reply.kind === 'collection' && reply.collect ? '所选条目已在番库中，没有重复收录。' : reply.message
              setReply({ kind: 'dialogue', message, notes: [], sources: [] }); void completeStep(message)
            }}>已核对，继续</button>}
          {reply.kind === 'dialogue' && current?.handedOff && currentPending?.kind && sequence.steps[sequence.index]?.kind === currentPending.kind &&
            <button type="button" className="data-btn" disabled={busy || writing} onClick={() => { const message = '你已核对原界面，此步骤不计为助手写入。'; setReply({ kind: 'dialogue', message, notes: [], sources: [] }); void completeStep(message) }}>已在原界面核对</button>}
          <button type="button" className="assistant-subtle" disabled={busy || writing} onClick={() => { setSequence(undefined); setReply({ kind: 'text', message: '剩余步骤已取消。此前完成的操作保留。' }); void updateTurn({ sequence: undefined, collection: undefined, pending: undefined }) }}>取消剩余步骤</button>
        </div>}
        {reply.kind === 'list' && <>
          {reply.items.length ? <ul className="assistant-rows">{reply.items.map(item => <li key={item.key}>
            {item.select ? <button type="button" className="assistant-row" onClick={() => selectItem(item.select!)}>
              <span>{item.title}</span><small>{item.detail}</small>
            </button> : <div className="assistant-row"><span>{item.title}</span><small>{item.detail}</small></div>}
          </li>)}</ul> : reply.empty && <p className="assistant-muted">{reply.empty}</p>}
          {reply.link && <button type="button" className="data-btn" onClick={reply.link.open}>{reply.link.label} <ArrowUpRight size={14} aria-hidden="true" /></button>}
        </>}
        {reply.kind === 'confirm' && <>
          {reply.confirmation.details.map(detail => <p key={detail}>{detail}</p>)}
          <div className="assistant-actions">
            <button className="data-btn" type="button" disabled={writing} onClick={() => { setError(''); const back = reply.confirmation.back?.(); setReply(back ?? { kind: 'text', message: '已取消修改' }); if (!back) void updateTurn({ pending: undefined, collection: undefined }) }}>取消</button>
            <button className="data-btn primary" type="button" disabled={writing} onClick={() => void confirm(reply.confirmation)}>{writing ? '正在保存…' : '确认修改'}</button>
          </div>
        </>}
        {reply.kind === 'saved' && (reply.receipt.result.progress || reply.receipt.result.collection) && !reply.receipt.undoneAt && <div className="assistant-actions">
          {reply.receipt.completion && <p>{reply.receipt.completion.next?.startedVersion != null
            ? `已转为看完 · 「${reply.receipt.completion.next.label}」已转到在追` : '已转为看完'}</p>}
          <button type="button" className="data-btn" disabled={writing} onClick={() => void undo(reply.receipt)}>{reply.receipt.result.collection ? '撤销收录' : '撤销记集'}</button>
        </div>}
        {reply.kind === 'schedule' && <>
          <ScheduleSummary result={reply.result} />
          {reply.result.entries.map(({ date, entries }) => <section key={date} className="assistant-day">
            <h4>{date} <small>北京时间</small></h4>
            {entries.length ? <ul className="assistant-rows">{entries.slice(0, 12).map(entry => <li key={entry.key}>
              {entry.row ? <button className="assistant-row" type="button" onClick={() => onOpenWork(entry.row!)}><span>{entry.title}</span><small>{scheduleLabel(entry, date, reply.result.now)}</small></button>
                : <div className="assistant-row"><span>{entry.title}</span><small>{scheduleLabel(entry, date, reply.result.now)}</small></div>}
            </li>)}</ul> : <p className="assistant-muted">{reply.result.sources.some(source => !source.available || source.partial || source.stale) ? '排期数据覆盖有限，已获取的资料里没有匹配。' : '这一天没有找到匹配的排期。'}</p>}
          </section>)}
          <details className="assistant-sources"><summary>来源状态和数据时间</summary><ul>{reply.result.sources.map(source => <li key={source.name}>
            {source.name} · {!source.available ? '暂时读不到' : source.stale ? '上次缓存' : source.partial ? '覆盖不完整' : 'reference' in source ? '周期参考' : '可用'}{source.fetchedAt ? ` · ${new Date(source.fetchedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}` : ''}
          </li>)}</ul></details>
          <button type="button" className="data-btn" onClick={() => onOpenCalendar()}><CalendarDays size={14} aria-hidden="true" /> 打开我的周历</button>
        </>}
      </section>}
      {!busy && <AssistantTurnMeta reply={reply?.kind === 'dialogue' ? reply : undefined} details={details} />}
    </div>
    <form hidden={showHistory} className="assistant-form" onSubmit={submit}>
      {editAttachmentWarning && attachments.length === 0 && <small className="assistant-attachment-warning">原附件未保留；如需重新分析，请再次添加。</small>}
      {attachments.length > 0 && <section className="assistant-attachment" aria-label="待发送附件">
        <header><span>{attachments.length} 个附件（图片 {attachments.filter(item => item.kind === 'image').length}/{imageMaxCount ?? assistantImageMaxCount}，文本文件 {attachments.filter(item => item.kind === 'document').length}/{assistantDocumentMaxCount}）</span>
          <button className="assistant-subtle" type="button" disabled={busy || writing} onClick={() => { setAttachments([]); setError('') }}>全部移除</button>
        </header>
        <ol>{attachments.map((item, index) => <AttachmentChip key={item.id} item={item} index={index} disabled={busy || writing}
          remove={() => { setAttachments(current => current.filter(entry => entry.id !== item.id)); setError('') }} />)}</ol>
        {readModelSettings().mode === 'cloud' && <small>发送后会把图片和文件内容交给所选云端模型。</small>}
      </section>}
      <div className="assistant-composer" onPaste={event => {
        if (ruleOnly || busy || writing) return
        const items = Array.from(event.clipboardData.items).flatMap(item => {
          const file = item.kind === 'file' && item.type.startsWith('image/') ? item.getAsFile() : null
          return file ? [file] : []
        })
        const files = items.length ? items : Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
        if (files.length) { event.preventDefault(); attachFiles(files) }
      }}>
        {!ruleOnly && <>
          <input ref={fileInput} type="file" hidden multiple accept={[...assistantImageTypes, assistantDocumentAccept].join(',')} onChange={event => {
            attachFiles(Array.from(event.target.files ?? []))
            event.target.value = ''
          }} />
          <button type="button" className="assistant-icon assistant-image-tool" aria-label="添加附件" title="添加图片或文本文件" disabled={busy || writing}
            onClick={() => fileInput.current?.click()}><Paperclip size={18} /></button>
        </>}
        <textarea ref={composer} id="assistant-input" aria-label="发给番账 AI 助手" rows={2} maxLength={600} value={text} disabled={writing} onChange={event => setText(event.target.value)} placeholder="发消息给番账助手…"
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void ask(text) } }} />
        <button type="submit" className="assistant-send" aria-label="发送" title="发送" disabled={busy || writing || (!text.trim() && attachments.length === 0)}><ArrowUp size={19} aria-hidden="true" /></button>
      </div>
    </form>
  </dialog>
}

function ScheduleSummary({ result }: { result: Extract<ActionReply, { kind: 'schedule' }>['result'] }) {
  const rows = result.entries.flatMap(({ date, entries }) => entries.map(entry => scheduleStatus(entry, date, result.now)))
  const published = rows.filter(status => status === '已更新').length
  const limited = result.sources.some(source => !source.available || source.partial || source.stale)
  return <p className="assistant-lead">{rows.length ? `查到 ${rows.length} 条排期 · ${published} 条已更新`
    : limited ? '当前资料没有匹配，部分来源覆盖有限' : '没有查到匹配的排期'}</p>
}
