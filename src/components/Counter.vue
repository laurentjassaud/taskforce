<script setup>
// ═══════════════════════════════════════════════════════════════════════════
// Counter.vue — un pion posé sur la carte hexagonale. Composant SVG (à
// utiliser DANS le <svg> de HexMap.vue, en tant que <g>) : image de fond +
// anneau vert de sélection. Ne connaît rien des règles de jeu — uniquement
// sa propre géométrie (position pixel déduite de col/row + calibration) et
// deux événements bruts (`select`, `dragstart`) que le parent interprète.
// ═══════════════════════════════════════════════════════════════════════════

import { computed, onUnmounted } from 'vue'

const props = defineProps({
  id: { type: [String, Number], required: true },
  src: { type: String, required: true },       // image du pion
  col: { type: Number, required: true },        // hex courant — 0-based
  row: { type: Number, required: true },        // hex courant — 1-based
  calibration: { type: Object, required: true }, // { x0,y0,colStep,a,rowStep } — cf. lib/calibration.js
  selected: { type: Boolean, default: false },
  // Vrai si ce pion a bougé pendant le tour en cours (cf. HexMap.vue,
  // `movedThisTurnIds`) — liseré orange 1px, effacé en fin de tour ou par
  // "Annuler le mouvement" (menu contextuel).
  moved: { type: Boolean, default: false },
  size: { type: Number, default: 0.8 },         // taille du pion, fraction du pas de ligne (rowStep)
  // Faux (marqueurs, cf. HexMap.vue) : pas de sélection ni de déplacement
  // par clic sur hex adjacent — reste librement déplaçable en drag & drop,
  // qui ne passe pas par `select`. Un clic sur un tel pion vaut clic sur son
  // HEX (`hex-click`) : son image recouvre le polygone de l'hex, qui sinon ne
  // recevrait jamais le clic.
  selectable: { type: Boolean, default: true },
  // Décalage visuel en cas d'empilement de plusieurs pions sur le même hex
  // (cf. `stackOffsets` dans HexMap.vue) — fraction de la taille du pion.
  offset: { type: Object, default: () => ({ dx: 0, dy: 0 }) },
  // Position pixel SVG live pendant un glisser "souris" en cours (cf.
  // dragCurrentPx dans HexMap.vue) — remplace le centre calculé depuis
  // col/row tant que ce pion est celui suivi par le glisser.
  dragPx: { type: Object, default: null },
  // Vrai si l'ennemi connaît exactement cette unité (cf. HexMap.vue,
  // `moduleRules.isKnownTarget` — task force déjà frappée par un raid) :
  // bordure verte 2px.
  known: { type: Boolean, default: false },
  // Vrai pour le clone d'un pion de recherche (cf. HexMap.vue::
  // performSearch — posé sur une autre unité de l'hex exploré, il ne compte
  // pas parmi les chits en jeu) : bordure jaune moutarde 2px.
  clone: { type: Boolean, default: false },
  // Vrai pour une task force survolée par la dernière reconnaissance
  // ennemie (deux joueurs, cf. HexMap.vue::isScouted), quel qu'en soit le
  // résultat : bordure jaune 3px.
  scouted: { type: Boolean, default: false },
  // Étiquette secrète sous le pion (cf. HexMap.vue::privateLabelOf — ex.
  // vraie identité d'un leurre à la mer de Corail), ou `null`.
  label: { type: String, default: null },
})

// `hover`/`unhover` : entrée/sortie de la souris sur l'image — cf.
// HexMap.vue::onCounterHover (fenêtre de survol d'une pile). Au doigt, pas
// de survol : un appui bref la montre (cf. `onPressUp`), et un appui long
// ouvre le menu du pion, comme le clic droit (cf. `openMenuByPress`).
const emit = defineEmits(['select', 'hex-click', 'dragstart', 'contextmenu', 'hover', 'unhover'])

/** Centre pixel du pion — même formule que HexMap.vue (grille flat-top, offset odd-q) — plus le décalage d'empilement. */
const center = computed(() => {
  if (props.dragPx) return props.dragPx
  const { x0, y0, colStep, rowStep } = props.calibration
  const yoff = props.col % 2 === 1 ? rowStep / 2 : 0
  const counterSizePx = rowStep * props.size
  return {
    x: x0 + props.col * colStep + props.offset.dx * counterSizePx,
    y: y0 + (props.row - 1) * rowStep + yoff + props.offset.dy * counterSizePx,
  }
})
const counterSizePx = computed(() => props.calibration.rowStep * props.size)

function onClick() {
  // Le clic qui suit un appui long (menu ouvert) ne sélectionne rien.
  if (pressOpenedMenu) {
    pressOpenedMenu = false
    return
  }
  emit(props.selectable ? 'select' : 'hex-click', props.id)
}

/** Démarre le glisser au bouton gauche ou au doigt — cf. HexMap.vue::
 *  onCounterDragStart : le DnD natif HTML5 (`draggable`/`dragstart`) ne se
 *  déclenche pas de façon fiable sur une <image> SVG, donc on suit le
 *  pointeur nous-mêmes plutôt que de compter sur l'événement natif. */
function onPointerDown(ev) {
  if (ev.button !== 0) return
  pressOpenedMenu = false
  // À la souris seulement : au doigt, annuler l'appui peut coûter le clic
  // (Safari iOS) — la sélection de texte y est coupée par le CSS.
  if (ev.pointerType === 'mouse') ev.preventDefault()
  emit('dragstart', props.id, ev)
  if (ev.pointerType !== 'mouse') startPress(ev)
}

/** Survol à la souris seulement : au doigt, une fenêtre ouverte à l'entrée
 *  du pointeur ferait avaler le clic par Safari iOS. */
function onPointerEnter(ev) {
  if (ev.pointerType === 'mouse') emit('hover', props.id, ev)
}
function onPointerLeave(ev) {
  if (ev.pointerType === 'mouse') emit('unhover', props.id)
}

// --- Appui au doigt : bref, il montre la fenêtre de survol ; long
// (`LONG_PRESS_MS` sans bouger de plus de `PRESS_SLOP_PX`), il ouvre le menu
// du pion — Safari iOS n'émet pas `contextmenu`.
const LONG_PRESS_MS = 500
const PRESS_SLOP_PX = 8
let press = null // { x, y, target, timer, moved, menu } — appui en cours
let pressOpenedMenu = false

function startPress(ev) {
  endPress()
  press = { x: ev.clientX, y: ev.clientY, target: ev.currentTarget, moved: false, menu: false,
    timer: setTimeout(openMenuByPress, LONG_PRESS_MS) }
  window.addEventListener('pointermove', onPressMove)
  window.addEventListener('pointerup', onPressUp)
  window.addEventListener('pointercancel', endPress)
}
function onPressMove(ev) {
  if (!press || Math.hypot(ev.clientX - press.x, ev.clientY - press.y) <= PRESS_SLOP_PX) return
  press.moved = true
  clearTimeout(press.timer)
}
function onPressUp() {
  const tap = press && !press.moved && !press.menu ? press : null
  endPress()
  if (tap) emit('hover', props.id, { target: tap.target })
}
function endPress() {
  if (press) clearTimeout(press.timer)
  press = null
  window.removeEventListener('pointermove', onPressMove)
  window.removeEventListener('pointerup', onPressUp)
  window.removeEventListener('pointercancel', endPress)
}
function openMenuByPress() {
  if (!press || press.menu) return
  press.menu = true
  pressOpenedMenu = true
  emit('contextmenu', props.id, { clientX: press.x, clientY: press.y, preventDefault() {} })
}
/** Clic droit — ou appui long qu'Android signale lui-même : un seul menu
 *  par appui (cf. `openMenuByPress`). */
function onContextMenu(ev) {
  if (press?.menu) return
  if (press) {
    clearTimeout(press.timer)
    press.menu = true
    pressOpenedMenu = true
  }
  emit('contextmenu', props.id, ev)
}
onUnmounted(endPress)
</script>

<template>
  <g class="counter" :class="{ selected }">
    <image :href="src" :x="center.x - counterSizePx / 2" :y="center.y - counterSizePx / 2" :width="counterSizePx" :height="counterSizePx" class="counter-img"
      @pointerdown="onPointerDown" @click.stop="onClick"
      @contextmenu.prevent.stop="onContextMenu"
      @pointerenter="onPointerEnter" @pointerleave="onPointerLeave" />
    <rect v-if="scouted" class="counter-scouted-ring" :x="center.x - counterSizePx / 2 - 2" :y="center.y - counterSizePx / 2 - 2" :width="counterSizePx + 4"
      :height="counterSizePx + 4" rx="5" ry="5" />
    <rect v-if="selected" class="counter-ring" :x="center.x - counterSizePx / 2 - 3" :y="center.y - counterSizePx / 2 - 3" :width="counterSizePx + 6"
      :height="counterSizePx + 6" rx="5" ry="5" />
    <rect v-if="known" class="counter-known-ring" :x="center.x - counterSizePx / 2 - 1" :y="center.y - counterSizePx / 2 - 1" :width="counterSizePx + 2"
      :height="counterSizePx + 2" rx="4" ry="4" />
    <rect v-if="clone" class="counter-clone-ring" :x="center.x - counterSizePx / 2 - 1" :y="center.y - counterSizePx / 2 - 1" :width="counterSizePx + 2"
      :height="counterSizePx + 2" rx="4" ry="4" />
    <rect v-if="moved" class="counter-moved-ring" :x="center.x - counterSizePx / 2" :y="center.y - counterSizePx / 2" :width="counterSizePx" :height="counterSizePx"
      rx="3" ry="3" />
    <text v-if="label" class="counter-label" :x="center.x" :y="center.y + counterSizePx / 2 - 2" :font-size="counterSizePx * 0.2">{{ label }}</text>
  </g>
</template>

<style scoped>
.counter-img {
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  -webkit-user-drag: none;
  /* Appui long au doigt : le menu du pion, pas celui de l'image (iOS). */
  -webkit-touch-callout: none;
}

.counter-ring {
  fill: none;
  stroke: var(--c-green);
  stroke-width: 4;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}

.counter-label {
  fill: var(--c-white);
  stroke: var(--c-ink);
  stroke-width: 3;
  paint-order: stroke;
  font-weight: 700;
  text-anchor: middle;
  pointer-events: none;
  user-select: none;
}

.counter-known-ring {
  fill: none;
  stroke: var(--c-green);
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}

.counter-clone-ring {
  fill: none;
  stroke: var(--c-mustard);
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}

.counter-scouted-ring {
  fill: none;
  stroke: var(--c-yellow);
  stroke-width: 3;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}

.counter-moved-ring {
  fill: none;
  stroke: var(--c-orange);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}
</style>
