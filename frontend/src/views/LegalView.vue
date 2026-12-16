<script setup>
import { computed, onMounted } from 'vue';
import { useSiteContent } from '@/composables/useSiteContent';
import ContentPageLayout from '@/components/ContentPageLayout.vue';

const { data, loading, error, load } = useSiteContent('legal');

onMounted(() => load());

const lastUpdated = computed(() => {
  const raw = data.value?.lastUpdated;
  if (!raw) return '';
  const d = new Date(`${raw}T00:00:00`);
  return Number.isNaN(d.getTime()) ? raw : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
});

// Détecte URLs et e-mails (sans ponctuation finale) pour les rendre cliquables sans v-html.
const URL_PART = String.raw`https?:\/\/[^\s)]*[^\s).,;:!?]`;
const EMAIL_PART = String.raw`[\w.+-]+@[\w-]+(?:\.[\w-]+)+`;
const LINK_RE = new RegExp(`(${URL_PART}|${EMAIL_PART})`, 'g');
const EMAIL_RE = new RegExp(`^${EMAIL_PART}$`);

function linkify(text) {
  return text
    .split(LINK_RE)
    .filter(Boolean)
    .map((part) => {
      if (/^https?:\/\//.test(part)) return { type: 'link', text: part, href: part, external: true };
      if (EMAIL_RE.test(part)) return { type: 'link', text: part, href: `mailto:${part}`, external: false };
      return { type: 'text', text: part };
    });
}
</script>

<template>
  <ContentPageLayout
    eyebrow="Légal"
    :title="data?.title ?? 'Mentions légales'"
    :subtitle="data?.subtitle"
    :loading="loading"
    :error="error"
  >
    <template #meta>
      <p v-if="lastUpdated" class="m-0 mt-1 self-start text-sm font-bold px-3 py-1.5 rounded-lg bg-[var(--tg-surface)] text-[var(--tg-text-soft)]">
        Mis à jour le {{ lastUpdated }}
      </p>
    </template>

    <div v-if="data" class="flex flex-wrap gap-8 items-start">
      <nav
        v-if="data.sections?.length > 1"
        class="flex-[1_1_260px] lg:max-w-[300px] lg:sticky lg:top-6 tg-paper p-6 flex flex-col gap-3"
        aria-labelledby="legal-toc"
      >
        <h2 id="legal-toc" class="m-0 text-lg">Sommaire</h2>
        <ol class="flex flex-col gap-0.5 list-none p-0 m-0">
          <li v-for="(s, i) in data.sections" :key="s.id">
            <a
              :href="`#${s.id}`"
              class="flex gap-3 px-3 py-2 -mx-3 rounded-xl text-[15px] font-bold leading-snug hover:bg-[var(--tg-paper-2)] transition-colors"
            >
              <span class="w-5 flex-none text-[var(--tg-paper-muted)] tabular-nums">{{ i + 1 }}</span>
              <span>{{ s.title }}</span>
            </a>
          </li>
        </ol>
      </nav>

      <div class="flex-[999_1_560px] min-w-0 flex flex-col gap-4">
        <article
          v-for="(section, si) in data.sections"
          :id="section.id"
          :key="section.id ?? section.title"
          class="p-6 sm:p-8 rounded-3xl bg-[var(--tg-surface)] flex flex-col gap-4 scroll-mt-6"
        >
          <h2 class="m-0 flex items-baseline gap-3 text-[22px] sm:text-2xl leading-tight">
            <span class="text-[var(--tg-blue)] tabular-nums">{{ si + 1 }}</span>
            {{ section.title }}
          </h2>
          <div class="flex flex-col gap-3 text-base leading-relaxed text-[var(--tg-text-soft)] max-w-[72ch]">
            <p v-for="(para, pi) in section.paragraphs" :key="pi" class="m-0">
              <template v-for="(chunk, ci) in linkify(para)" :key="ci">
                <a
                  v-if="chunk.type === 'link'"
                  :href="chunk.href"
                  :target="chunk.external ? '_blank' : undefined"
                  :rel="chunk.external ? 'noopener noreferrer' : undefined"
                  class="font-bold text-[var(--tg-blue-light)] underline underline-offset-2 [overflow-wrap:anywhere] hover:text-[var(--tg-text)]"
                >{{ chunk.text }}</a>
                <template v-else>{{ chunk.text }}</template>
              </template>
            </p>
          </div>
        </article>

        <p v-if="data.footer" class="m-0 mt-2 text-center text-sm text-[var(--tg-muted)]">{{ data.footer }}</p>
      </div>
    </div>
  </ContentPageLayout>
</template>
