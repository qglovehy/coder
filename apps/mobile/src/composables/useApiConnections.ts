import { storeToRefs } from 'pinia'
import { computed } from 'vue'
import { isImageModel } from '@coder/protocol/apiConnections'
import { useApiConnectionsStore } from '../store/apiConnections'

/** Adapt shared Pinia state to the existing view Ref contract. */
export function useApiConnections() {
  const store = useApiConnectionsStore()
  const {
    supported,
    visible,
    localVisible,
    loading,
    saving,
    error,
    connections,
  } = storeToRefs(store)

  return {
    supported,
    visible,
    localVisible,
    loading,
    saving,
    error,
    connections,
    apiConnections: computed(() =>
      connections.value.filter(({ kind }) => kind !== 'local'),
    ),
    localConnections: computed(() =>
      connections.value.filter(({ kind }) => kind === 'local'),
    ),
    openLocal: store.openLocal,
    closeLocal: store.closeLocal,
    chatConnections: computed(() =>
      connections.value.filter(({ model }) => !isImageModel(model)),
    ),
    refresh: store.refresh,
    open: store.open,
    close: store.close,
    clearError: store.clearError,
    save: store.save,
    remove: store.remove,
    readLocalModels: store.readLocalModels,
  }
}
