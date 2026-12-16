<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { MAX_NAME_LENGTH } from '@/utils/sanitize';

const props = defineProps({
  open: { type: Boolean, default: false },
});

const emit = defineEmits(['close', 'create']);

const roomName = ref('');
const roomNameInputRef = ref(null);

function onKeydown(e) {
  if (e.key === 'Escape') emit('close');
}

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      window.addEventListener('keydown', onKeydown);
      await nextTick();
      roomNameInputRef.value?.focus();
    } else {
      window.removeEventListener('keydown', onKeydown);
      roomName.value = '';
    }
  },
  { immediate: true }
);

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
});

function submit() {
  if (!roomName.value.trim()) return;
  emit('create', roomName.value);
  roomName.value = '';
}
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-backdrop">
      <div
          v-if="open"
          class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70"
          @click.self="emit('close')"
      >
        <Transition name="modal-panel" appear>
          <div
              v-if="open"
              v-motion
              :initial="{ opacity: 0, scale: 0.85, y: 30 }"
              :enter="{ opacity: 1, scale: 1, y: 0, transition: { type: 'spring', stiffness: 280, damping: 22 } }"
              role="dialog"
              aria-modal="true"
              aria-labelledby="create-room-title"
              class="tg-paper tg-paper-shadow p-8 max-w-md w-full flex flex-col gap-5 relative"
              @click.stop
          >
            <h2 id="create-room-title" class="m-0 text-[28px]">Nouvelle partie</h2>
            <label for="create-room-name" class="text-sm font-bold -mb-3">Nom du salon</label>

            <input
                id="create-room-name"
                ref="roomNameInputRef"
                v-model="roomName"
                type="text"
                placeholder="Ex. Soirée du vendredi"
                :maxlength="MAX_NAME_LENGTH"
                class="tg-field px-[18px] py-3.5 text-xl font-bold"
                @keyup.enter="submit"
            />

            <div class="flex gap-3 mt-2">
              <button
                  type="button"
                  class="flex-1 py-3.5 rounded-full border-2 border-[var(--tg-ink)] bg-transparent text-[var(--tg-ink)] font-bold cursor-pointer hover:bg-[var(--tg-paper-2)]"
                  @click="emit('close')"
              >
                Annuler
              </button>
              <button
                  type="button"
                  class="flex-1 py-3.5 btn-primary cursor-pointer"
                  @click="submit"
              >
                Créer
              </button>
            </div>
          </div>
        </Transition>
      </div>
    </Transition>
  </Teleport>
</template>