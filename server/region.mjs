// 只认来源明确给出的地区，不拿原名文字、配音语言或播出平台推断产地。
const CN = /^(中国|中国大陆|中国内地|大陆|内地|国产|国漫|国产动画|国产动漫|大陆动画|中国动画|中国动漫|中国香港|香港|中国台湾|台湾|中国澳门|澳门|mainlandchina|china)$/i
const JP = /^(日本|日本动画|日本动漫|日漫|japan)$/i
const OTHER = /^(美国|韩国|法国|英国|加拿大|澳大利亚|德国|俄罗斯|印度|西班牙|意大利|新西兰|捷克|菲律宾|泰国|韩国动画|美国动画|france|korea|usa|unitedstates)$/i

function regionOfName(name) {
  const n = String(name ?? '').normalize('NFKC').replace(/\s/g, '')
    .replace(/[國陸產動畫灣韓臺]/g, (c) => ({ 國: '国', 陸: '陆', 產: '产', 動: '动', 畫: '画', 灣: '湾', 韓: '韩', 臺: '台' }[c] ?? c))
  return CN.test(n) ? 'cn' : JP.test(n) ? 'jp' : OTHER.test(n) ? 'other' : null
}

export function regionOfArea(areas) {
  if (!Array.isArray(areas)) return null
  const names = areas.map((area) => typeof area === 'string' ? area : area?.name)
  const regions = [...new Set(names.map(regionOfName).filter(Boolean))]
  return regions.length === 1 ? regions[0] : null
}

export function regionOfBangumi(subject) {
  const areas = Array.isArray(subject.infobox)
    ? subject.infobox.filter((f) => /^(制片国家.?地区|制作地区|製作地區|产地|產地|制片国家|国家|國家|国家.?地区|地区|地區)$/.test(f?.key?.trim()))
      .flatMap((f) => Array.isArray(f.value) ? f.value.map((v) => v?.v) : [f.value])
      .filter((name) => typeof name === 'string' && name.trim()).flatMap((name) => name.split(/[,，、／/]/)) : []
  if (areas.length) return regionOfArea(areas)
  const tags = subject.tags ?? []
  return regionOfArea([...(subject.meta_tags ?? []), ...tags])
}
