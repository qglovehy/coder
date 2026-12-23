import { computed, ref, watch, type Ref } from 'vue'

const pageSize = 15

/** 分页展示知识库列表，数据减少时将页码收回到有效范围。
 * @param items 筛选后的完整列表。
 */
export function useKnowledgePagination<T>(items: Readonly<Ref<T[]>>) {
  const page = ref(1)
  const pageCount = computed(() =>
    Math.max(1, Math.ceil(items.value.length / pageSize)),
  )
  const pageItems = computed(() =>
    items.value.slice((page.value - 1) * pageSize, page.value * pageSize),
  )

  watch(pageCount, (count) => {
    page.value = Math.min(page.value, count)
  })

  return { page, pageCount, pageItems }
}
