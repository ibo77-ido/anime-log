import { Converter } from 'opencc-js'

export const toTraditional = Converter({ from: 'cn', to: 'tw' })
export const toSimplified = Converter({ from: 'tw', to: 'cn' })
