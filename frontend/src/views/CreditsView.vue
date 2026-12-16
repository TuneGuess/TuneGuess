<script setup>
import { onMounted } from 'vue';
import { useSiteContent } from '@/composables/useSiteContent';
import ContentPageLayout from '@/components/ContentPageLayout.vue';
import { colorAt, initialOf } from '@/utils/playerColors';

const { data, loading, error, load } = useSiteContent('credits');

// Couleur stable par personne, dans l'ordre d'apparition sur la page (comme les joueurs en partie).
function colorFor(si, ii) {
  const before = data.value.sections.slice(0, si).reduce((n, s) => n + s.items.length, 0);
  return colorAt(before + ii);
}

onMounted(() => load());
</script>

<template>
  <ContentPageLayout
    eyebrow="Merci"
    :title="data?.title ?? 'Crédits'"
    :subtitle="data?.subtitle"
    :loading="loading"
    :error="error"
  >
    <div v-if="data" class="flex flex-col gap-10">
      <section
        v-for="(section, si) in data.sections"
        :key="section.title"
        class="flex flex-col gap-4"
        :aria-labelledby="`credits-${si}`"
      >
        <h2 :id="`credits-${si}`" class="m-0 text-[22px]">{{ section.title }}</h2>
        <ul class="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3 list-none p-0 m-0">
          <li v-for="(item, ii) in section.items" :key="`${section.title}-${ii}`">
            <component
              :is="item.link ? 'a' : 'div'"
              :href="item.link ?? undefined"
              :target="item.link ? '_blank' : undefined"
              :rel="item.link ? 'noopener noreferrer' : undefined"
              class="group h-full flex items-center gap-4 p-4 sm:p-5 rounded-[20px] bg-[var(--tg-surface)] border-2 border-[var(--tg-line)] transition-colors"
              :class="item.link ? 'hover:border-[var(--tg-blue)]' : ''"
            >
              <span class="tg-avatar w-12 h-12 text-xl" :style="{ background: colorFor(si, ii) }" aria-hidden="true">{{ initialOf(item.name) }}</span>
              <span class="flex-1 min-w-0 flex flex-col gap-0.5">
                <span class="text-lg font-extrabold truncate">{{ item.name }}</span>
                <span class="text-sm text-[var(--tg-text-soft)] leading-snug">{{ item.role }}</span>
              </span>
              <svg
                v-if="item.link"
                width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"
                class="flex-none text-[var(--tg-muted)] group-hover:text-[var(--tg-blue)] transition-colors"
                role="img" aria-label="(nouvel onglet)"
              ><path d="M7 17L17 7M8 7h9v9" /></svg>
            </component>
          </li>
        </ul>
      </section>

      <p v-if="data.footer" class="m-0 self-start max-w-2xl px-5 py-4 rounded-2xl bg-[var(--tg-paper)] text-[var(--tg-ink)] text-[15px] font-semibold leading-snug -rotate-1">
        {{ data.footer }}
      </p>
    </div>
  </ContentPageLayout>
</template>
