/** 同一套分类用于所有来源。原始标签保留给界面显示。 */
export function mediaTypeOf(label, title) {
  const type = typeof label === 'string' ? label.normalize('NFKC').trim().toUpperCase() : ''
  if (/^(电影|電影|动画电影|動畫電影|动画剧场版|動畫劇場版|剧场版|劇場版|院线电影|院線電影|映画|MOVIE)$/.test(type)) return 'movie'
  if (/^(OVA|OAD)$/.test(type)) return 'ova'
  if (/^(泡面番|泡麵番|短篇动画|短篇動畫)$/.test(type)) return 'short'
  if (/^(漫剧|漫劇|动态漫画|動態漫畫|动态漫|動態漫)$/.test(type)) return 'comic'
  if (/^(TV|TV动画|TV動畫|电视剧|電視劇|电视动画|電視動畫)$/.test(type)) return 'tv'
  if (type && !/^(番剧|番劇|国创|國創|动漫|動漫|动画|動畫|WEB|ONA|网络动画|網絡動畫|網路動畫)$/.test(type)) return 'other'
  return /剧场版|劇場版/.test(title) ? 'movie' : 'tv'
}
