export function typoTitleParts(text: string): { stem: string; suffix: string } | null
export function typoProbe(keyword: string, fromStart?: boolean): string | null
export function numberedTypoProbe(keyword: string): string | null
export function subtitleTypoProbe(keyword: string): string | null
export function subtitleTypoMatches(keyword: string, title: string): boolean
export function typoTitleMatches(keyword: string, title: string, requireSuffix?: boolean): boolean
