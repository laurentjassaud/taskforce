<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import HexMap from '../components/HexMap.vue'
import { stashPendingReplay } from '../lib/journalStorage.js'
import { fetchModule } from '../lib/moduleLoader.js'
import { moduleForScenario } from '../../shared/scenarioBoard.js'
import { resolveSettings, describeSettings, scenarioOptions } from '../lib/gameSettings.js'
import { registerModuleTexts } from '../i18n/index.js'
import { APP_RELEASE, APP_VERSION } from '../lib/bugReport.js'

// Partie solo : le module joué et ses réglages (scénario, mode Libre ou
// Assisté) viennent de la page d'accueil SoloHome.vue
// (query string) ; si absent (accès direct à /demo), on retombe sur Coral Sea.

const route = useRoute()
const router = useRouter()
const module = ref(null)
const moduleId = ref('')

// Réglages de la partie, lus dans l'URL. COMPUTED (et non figés au
// chargement) : reprendre une sauvegarde faite avec d'autres réglages
// change l'URL sans recréer cette page (cf. `restartWith`).
// Scénarios du module (cf. lib/gameSettings.js::scenarioOptions) : un
// scénario indisponible demandé par l'URL retombe sur le premier disponible.
const scenarios = computed(() => (module.value ? scenarioOptions(module.value) : null))
const settings = computed(() => resolveSettings(route.query, scenarios.value))
const settingsInfo = computed(() => describeSettings(settings.value, scenarios.value))
// Les modes de jeu (cf. lib/gameSettings.js::PARTY_OPTIONS) activent les
// garde-fous de la partie Assistée (grille, sélection au clic, restriction
// de tour — cf. lib/useAssisted.js) ; toute autre valeur reste "Libre", le
// comportement par défaut de HexMap.vue. Deux joueurs en double aveugle
// (`duel`) : sans IA, chacun ne voit que ses forces (cf. HexMap.vue, prop
// `duel`).
const isAssistedParty = computed(() => ['assiste', 'duel'].includes(settings.value.party))
const isDuelParty = computed(() => settings.value.party === 'duel')
// Le module tel que le joue le scénario choisi : sa carte à lui s'il en a
// une (ex. Midway, cf. shared/scenarioBoard.js).
const board = computed(() => (module.value ? moduleForScenario(module.value, settings.value.scenario) : null))

// Clé de la carte : change avec les réglages, ce qui la REMONTE à neuf —
// une partie ne change jamais de mode en cours de route (les règles du mode
// Assisté supposent une partie jouée avec elles depuis le début).
const mapKey = computed(() => JSON.stringify(settings.value))

/** Un journal à reprendre a été joué avec d'autres réglages (cf.
 *  JournalPanel.vue::startReplay) : on le met de côté, puis on relance la
 *  partie avec ces réglages ; la carte remontée le rejoue au montage (cf.
 *  HexMap.vue, `resumePending`). */
function restartWith({ settings: saved, entries, message }) {
  stashPendingReplay(entries, message)
  router.replace({ query: { ...route.query, ...saved, module: moduleId.value } })
}

onMounted(async () => {
  moduleId.value = route.query.module || 'coral-sea'
  const index = await fetch('/modules/index.json', { cache: 'no-store' }).then((response) => response.json())
  const entry = index.find((moduleEntry) => moduleEntry.id === moduleId.value) ?? index.find((moduleEntry) => moduleEntry.id === 'coral-sea')
  const data = await fetchModule(entry.path)
  registerModuleTexts(data)
  module.value = data
  document.title = board.value.name
  if (module.value.favicon) {
    let link = document.querySelector('link[rel="icon"]')
    if (!link) {
      link = document.createElement('link')
      link.rel = 'icon'
      document.head.appendChild(link)
    }
    link.href = module.value.favicon
  }
})
</script>

<template>
  <div class="app">
    <p v-if="module" class="setup-banner"><span class="version" :title="APP_VERSION">v. {{ APP_RELEASE }}</span>
      {{ $t('summary.scenario', { name: settingsInfo.scenario }) }} · {{ $t('summary.party', { name: settingsInfo.party }) }}
    </p>
    <HexMap v-if="module" :key="mapKey" :module="board" :module-id="moduleId" :assisted="isAssistedParty" :duel="isDuelParty"
      :settings="settings" @restart-with="restartWith" />
  </div>
</template>

<style scoped>
.app {
  max-width: none;
  display: block;
}
.setup-banner {
  margin: 0;
  padding: 6px 12px;
  font-size: var(--fs-sm);
  color: var(--c-ink);
  background: var(--c-paper);
  border-bottom: 1px solid var(--c-line);
}

/* Petit écran (téléphone, même requête que HexMap.vue) : la page tient dans
   l'écran — bandeau sur une ligne, le plateau prend le reste, sa carte
   défilant seule ; à l'horizontale, sans bandeau. */
@media (max-width: 760px), (max-height: 500px) {
  .app {
    display: flex;
    flex-direction: column;
    height: 100vh;
    height: 100dvh;
  }
  .setup-banner {
    flex: none;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .app > .hexmap {
    flex: 1;
    min-height: 0;
    height: auto;
  }
}
@media (max-height: 500px) {
  .setup-banner {
    display: none;
  }
}
</style>
