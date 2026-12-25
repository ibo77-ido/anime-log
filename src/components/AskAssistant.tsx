import { useContext } from 'react'
import { Sparkles } from 'lucide-react'
import { AskContext, type PageScope } from '@/lib/assistantContext'

export default function AskAssistant({scope,modal=false,primary=false}:{scope:PageScope;modal?:boolean;primary?:boolean}) {
  const ask = useContext(AskContext)
  return <button type="button" className="ask-here" onClick={() => ask(scope,modal)}><Sparkles size={14} aria-hidden="true"/>{primary ? 'AI 助手' : '问 AI'}</button>
}
