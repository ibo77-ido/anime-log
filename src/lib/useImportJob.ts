import { useSyncExternalStore } from 'react'
import { getImportJob, subscribeImportJob } from '@/lib/importJob'

/** 后台导入的实时进度。和 toast 一样是模块级状态，面板关了也照常推。 */
export function useImportJob() {
  return useSyncExternalStore(subscribeImportJob, getImportJob, getImportJob)
}
