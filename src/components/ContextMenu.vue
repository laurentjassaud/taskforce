<script setup>
// Menu contextuel générique (clic droit) — inspiré de ambush-tactique
// (ActionRoundTrack.vue) : positionné en fixed aux coordonnées du clic,
// téléporté dans <body> pour échapper aux ancêtres transformés (le panneau
// latéral coulissant SidePanel.vue anime via `transform`, ce qui casserait
// un `position: fixed` resté à l'intérieur), fermé au clic extérieur ou sur
// Échap, ou après le choix d'une action. Ramené dans l'écran s'il en
// déborderait (pion près d'un bord, petit écran).
import { ref, watch, onMounted, onUnmounted, nextTick } from 'vue'

const props = defineProps({
  leftPx: { type: Number, required: true },
  topPx: { type: Number, required: true },
  // [{ label, action, disabled?, title? }] — une entrée `disabled` reste
  // AFFICHÉE mais inerte (la règle existe, elle n'est simplement pas
  // applicable ici : `title` dit pourquoi, en infobulle).
  items: { type: Array, required: true },
})

const emit = defineEmits(['choose', 'close'])

const MARGIN = 8
const menuRef = ref(null)
const position = ref({ left: props.leftPx, top: props.topPx })
/** Au point du clic, décalé vers l'intérieur s'il sortait de l'écran. */
function place() {
  const menu = menuRef.value
  if (!menu) return
  const { width, height } = menu.getBoundingClientRect()
  position.value = {
    left: Math.max(MARGIN, Math.min(props.leftPx, window.innerWidth - MARGIN - width)),
    top: Math.max(MARGIN, Math.min(props.topPx, window.innerHeight - MARGIN - height)),
  }
}
// Menu rouvert ailleurs sans avoir été fermé : nouvelle place.
watch(() => [props.leftPx, props.topPx, props.items], () => {
  position.value = { left: props.leftPx, top: props.topPx }
  nextTick(place)
})

function onWindowClick() { emit('close') }
function onKeydown(event) { if (event.key === 'Escape') emit('close') }

onMounted(() => {
  window.addEventListener('click', onWindowClick)
  window.addEventListener('keydown', onKeydown)
  nextTick(place)
})
onUnmounted(() => {
  window.removeEventListener('click', onWindowClick)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <Teleport to="body">
    <div ref="menuRef" class="ctx-menu" :style="{ left: position.left + 'px', top: position.top + 'px' }" @click.stop @contextmenu.prevent>
      <button v-for="item in items" :key="item.label" class="ctx-item" :disabled="!!item.disabled"
        :title="item.title ?? null" @click="emit('choose', item.action)">
        {{ item.label }}
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.ctx-menu {
  position: fixed;
  z-index: var(--z-overlay);
  background: var(--c-panel);
  color: var(--c-panel-text);
  border-radius: var(--radius-6);
  box-shadow: var(--shadow-menu);
  padding: 6px;
  min-width: 180px;
  font-size: var(--fs-sm);
}
.ctx-item {
  display: block;
  width: 100%;
  text-align: left;
  background: none;
  border: none;
  color: inherit;
  padding: 9px 12px;
  border-radius: var(--radius-4);
  cursor: pointer;
  font: inherit;
}
/* Survol à la souris ; au doigt, l'appui lui-même (un survol simulé resterait
   accroché). */
@media (hover: hover) and (pointer: fine) {
  .ctx-item:hover:not(:disabled) {
    background: var(--c-orange);
    color: var(--c-panel);
  }
}
.ctx-item:active:not(:disabled) {
  background: var(--c-orange);
  color: var(--c-panel);
}

.ctx-item:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
