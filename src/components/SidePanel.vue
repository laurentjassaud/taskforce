<script setup>
// Panneau à onglets coulissants sur le bord droit de l'écran — repris tel
// quel de ambush-tactique/src/components/SidePanel.vue (même structure
// DOM/CSS/logique : l'onglet .dc-tab est imbriqué DANS .dc-content et
// translate avec lui, seul un sliver reste visible/cliquable au bord de
// l'écran quand le panneau est fermé). Piloté par la prop `tabs`.
import { ref, onMounted, onUnmounted } from 'vue'

const props = defineProps({
  // [{ key, label, wide?, tone?, lightTone? }] — `tone` : couleur CSS de
  // l'onglet (ex. couleur du camp), déclinée en camaïeu ; sans elle, onglet
  // blanc. `lightTone` : teinte claire, à texte foncé.
  tabs: { type: Array, required: true }
})

const openTab = defineModel('openTab', { default: null })

const HOVER_PEEK = 10

/** Onglet actuellement survolé (aperçu "peek" quand il n'est pas déjà ouvert). */
const hoverKey = ref(null)

/** Onglets en cours de fondu lors d'un changement direct (ouvert → un autre
 *  ouvert), le temps de la transition. */
const fadingKeys = ref(new Set())
let fadeTimer = null

// Teintes d'un onglet : fond, encre, texte doux, filets, survol, libellé.
// Onglet coloré : camaïeu de sa couleur — teinte foncée, encre et filets
// éclaircis vers le blanc, survol assombri ; teinte claire (`light`), encre
// et filets assombris vers l'encre, survol éclairci. Sinon, onglet blanc aux
// neutres du thème.
const shade = (tone, pct, toward) => `color-mix(in srgb, ${tone} ${pct}%, ${toward})`
function toneOf(tone, light = false) {
  if (!tone) {
    return { bg: 'var(--c-white)', ink: 'var(--c-ink)', soft: 'var(--c-ink-soft)', rule: 'var(--c-line)',
      hover: 'var(--c-paper)', label: 'var(--c-ink-soft)' }
  }
  const [text, back] = light ? ['var(--c-ink)', 'var(--c-white)'] : ['var(--c-white)', 'var(--c-ink)']
  const ink = shade(tone, light ? 25 : 10, text)
  return { bg: tone, ink, soft: shade(tone, light ? 50 : 40, text), rule: shade(tone, light ? 70 : 65, text),
    hover: shade(tone, light ? 70 : 85, back), label: ink }
}

const TAB_TOPS = [220, 346, 444, 560]
// Petit écran (téléphone, même requête que le CSS ci-dessous) : onglets
// régulièrement espacés de `COMPACT_STEP` à partir de `COMPACT_TOP` — leurs
// libellés ne se chevauchent plus.
const compactMedia = window.matchMedia('(max-width: 760px), (max-height: 500px)')
const compact = ref(compactMedia.matches)
const onCompactChange = (event) => { compact.value = event.matches }
const COMPACT_TOP = 200
const COMPACT_STEP = 150
/** Hauteur (px) de l'onglet `tabIndex`, à sa place habituelle. */
function deskTop(tabIndex) {
  if (compact.value) return COMPACT_TOP + COMPACT_STEP * tabIndex
  if (tabIndex < TAB_TOPS.length) return TAB_TOPS[tabIndex]
  return TAB_TOPS[TAB_TOPS.length - 1] + 110 * (tabIndex - TAB_TOPS.length + 1)
}
// Marge (px) entre le bas de l'écran et le milieu du dernier onglet ; sur un
// écran trop bas pour les poser à leur place (téléphone à l'horizontale),
// les onglets se répartissent de `TAB_MARGIN` du haut à `TAB_MARGIN` du bas,
// leur libellé abrégé à la place qu'ils y ont (cf. `tabRoom`).
const TAB_MARGIN = 60
const viewportHeight = ref(window.innerHeight)
const onResize = () => { viewportHeight.value = window.innerHeight }
onMounted(() => {
  window.addEventListener('resize', onResize)
  compactMedia.addEventListener('change', onCompactChange)
})
onUnmounted(() => {
  window.removeEventListener('resize', onResize)
  compactMedia.removeEventListener('change', onCompactChange)
})
/** Les onglets tiennent-ils à leur place habituelle ? */
const fitsDesk = () => deskTop(props.tabs.length - 1) + TAB_MARGIN <= viewportHeight.value
function tabTop(tabIndex) {
  const count = props.tabs.length
  if (fitsDesk()) return deskTop(tabIndex) + 'px'
  const span = Math.max(0, viewportHeight.value - 2 * TAB_MARGIN)
  return (TAB_MARGIN + (count > 1 ? span * tabIndex / (count - 1) : 0)) + 'px'
}
/** Hauteur (px) laissée au libellé d'un onglet resserré (cf. `tabTop`) : il
 *  s'abrège plutôt que de passer sous son voisin — `none` sinon. */
function tabRoom() {
  const count = props.tabs.length
  if (count < 2 || fitsDesk()) return 'none'
  const spacing = Math.max(0, viewportHeight.value - 2 * TAB_MARGIN) / (count - 1)
  return Math.max(40, spacing - 24) + 'px'
}

/** Aperçu d'un onglet au survol, à la souris seulement : au doigt, le
 *  survol simulé resterait accroché après l'appui. */
function onEnter(key, event) {
  if (event.pointerType === 'mouse') hoverKey.value = key
}
function onLeave(event) {
  if (event.pointerType === 'mouse') hoverKey.value = null
}

function select(key) {
  const prevKey = openTab.value
  const nextKey = prevKey === key ? null : key
  const isSwitch = prevKey !== null && nextKey !== null && prevKey !== nextKey

  if (isSwitch) {
    fadingKeys.value = new Set([prevKey, nextKey])
    clearTimeout(fadeTimer)
    fadeTimer = setTimeout(() => { fadingKeys.value = new Set() }, 320)
  }
  openTab.value = nextKey
}

function close() {
  openTab.value = null
}

function rowVars(tab, tabIndex) {
  const tone = toneOf(tab.tone, tab.lightTone)
  const isOpen = openTab.value === tab.key
  const isPeeking = !isOpen && hoverKey.value === tab.key
  const isFading = fadingKeys.value.has(tab.key)

  return {
    '--tone': tone.bg,
    '--tone-ink': tone.ink,
    '--tone-soft': tone.soft,
    '--tone-rule': tone.rule,
    '--tone-hover': tone.hover,
    '--tone-label': tone.label,
    '--tab-top': tabTop(tabIndex),
    '--tab-room': tabRoom(),
    '--content-w': tab.wide ? '30vw' : '22vw',
    '--content-x': isOpen ? '0%' : isPeeking ? `calc(100% - ${HOVER_PEEK}px)` : '100%',
    '--content-slide': isOpen ? '0px' : '16px',
    '--content-opacity': isFading ? (isOpen ? '1' : '0') : '1',
    '--fade-duration': isFading ? '320ms' : '0ms',
    '--tab-shadow': isOpen ? 'none' : 'var(--shadow-side-tab)',
    '--content-z': isOpen ? '1' : isPeeking ? '4' : '3',
  }
}
</script>

<template>
  <div class="dc-root">
    <div v-for="(tab, tabIndex) in tabs" :key="tab.key" class="dc-row" :style="rowVars(tab, tabIndex)">
      <div class="dc-tab-shadow" aria-hidden="true">
        <span class="dc-tab-label">{{ tab.label }}</span>
      </div>

      <div class="dc-content" @pointerenter="onEnter(tab.key, $event)" @pointerleave="onLeave">
        <button class="dc-tab" @click.stop="select(tab.key)">
          <span class="dc-tab-cap dc-tab-cap-top" aria-hidden="true">
            <svg viewBox="0 0 36 36" preserveAspectRatio="none" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M36 36V0C36 24 -2.95641e-05 12 0 36H36Z" fill="currentColor" />
            </svg>
          </span>
          <span class="dc-tab-label">{{ tab.label }}</span>
          <span class="dc-tab-cap dc-tab-cap-bottom" aria-hidden="true">
            <svg viewBox="0 0 36 36" preserveAspectRatio="none" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M36 0V36C36 12 -2.95641e-05 24 0 0H36Z" fill="currentColor" />
            </svg>
          </span>
        </button>

        <div class="dc-content-inner">
          <div class="dc-content-head">
            <h2 class="dc-title">{{ tab.label }}</h2>
          </div>
          <div class="dc-rule"></div>
          <div class="dc-content-slot">
            <slot :name="tab.key" />
          </div>
          <button class="dc-close-btn" @click.stop="close">{{ $t('common.close') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dc-root {
  font-family: var(--font-ui);
}

.dc-row {
  position: relative;
}

.dc-tab-shadow {
  position: fixed;
  top: 0;
  left: calc(100vw - var(--content-w, 22vw) - 35px);
  width: 36px;
  padding: 8px 0;
  box-sizing: border-box;
  transform: translateY(calc(var(--tab-top, 200px) - 50%)) translateX(var(--content-x, 100%));
  transition: transform 620ms cubic-bezier(0.22, 0.61, 0.36, 1);
  box-shadow: var(--tab-shadow, var(--shadow-side-tab));
  pointer-events: none;
  z-index: var(--z-side-tab-shadow);
  display: none;
}

.dc-tab-shadow .dc-tab-label {
  visibility: hidden;
}

.dc-content {
  position: fixed;
  top: 0;
  right: 0;
  width: var(--content-w, 22vw);
  height: 100vh;
  height: 100dvh;
  overflow: visible;
  background: var(--tone);
  transform: translateX(var(--content-x, 100%));
  transition: transform 620ms cubic-bezier(0.22, 0.61, 0.36, 1);
  display: flex;
  z-index: calc(var(--z-side-content) + var(--content-z, 0));
}

.dc-tab {
  position: absolute;
  left: -35px;
  top: var(--tab-top, 200px);
  width: 36px;
  height: auto;
  padding: 8px 0;
  box-sizing: border-box;
  border: none;
  background: var(--tone);
  color: var(--tone);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transform: translateY(-50%);
  z-index: var(--z-raised);
}

.dc-tab-cap {
  position: absolute;
  left: 0;
  width: 100%;
  height: 28px;
  pointer-events: none;
}

.dc-tab-cap-top { top: -27px; }
.dc-tab-cap-bottom { bottom: -27px; }

.dc-tab-cap svg {
  display: block;
  width: 100%;
  height: 100%;
}

.dc-tab-label {
  writing-mode: vertical-rl;
  transform: rotate(180deg);
  font-size: var(--fs-sm);
  letter-spacing: 0.9px;
  white-space: nowrap;
  color: var(--tone-label);
}

.dc-content-inner {
  flex: 1;
  padding: 32px 56px 32px 28px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
  opacity: var(--content-opacity, 1);
  transform: translateX(var(--content-slide, 16px));
  transition: opacity var(--fade-duration, 0ms) ease, transform 620ms cubic-bezier(0.22, 0.61, 0.36, 1);
}

.dc-content-head {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dc-title {
  margin: 0;
  font-size: var(--fs-2xl);
  font-weight: 600;
  letter-spacing: -0.2px;
  color: var(--tone-ink);
}

.dc-rule {
  height: 1px;
  background: var(--tone-rule);
  flex: none;
}

.dc-content-slot {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  color: var(--tone-ink);
  /* Scrollbar fine et arrondie façon perfect-scrollbar/vue-custom-scrollbar
     (rail discret, pouce semi-transparent qui s'éclaircit au survol) —
     couleurs alignées sur le ton de l'onglet ouvert. */
  scrollbar-width: thin;
  scrollbar-color: var(--tone-rule) transparent;
}
.dc-content-slot::-webkit-scrollbar {
  width: 8px;
}
.dc-content-slot::-webkit-scrollbar-track {
  background: transparent;
}
.dc-content-slot::-webkit-scrollbar-thumb {
  background: var(--tone-rule);
  border-radius: var(--radius-4);
}
.dc-content-slot::-webkit-scrollbar-thumb:hover {
  background: var(--tone-soft);
}

.dc-close-btn {
  align-self: flex-start;
  flex: none;
  padding: 8px 16px;
  background: transparent;
  border: 1px solid var(--tone-rule);
  border-radius: var(--radius-4);
  font-size: var(--fs-xs);
  letter-spacing: 0.5px;
  text-transform: uppercase;
  color: var(--tone-ink);
  cursor: pointer;
  transition: background 200ms ease;
}

.dc-close-btn:hover {
  background: var(--tone-hover);
}

/* Petit écran (téléphone, même requête que HexMap.vue) : 22vw ne laisseraient
   rien au contenu — le panneau s'élargit, en laissant voir la carte à sa
   gauche pour y glisser les pions (même largeur que la marge de la carte,
   cf. HexMap.vue, `.map-canvas`) ; marges resserrées. */
@media (max-width: 760px), (max-height: 500px) {
  .dc-content {
    width: clamp(200px, 60vw, 300px);
  }
  .dc-content-inner {
    padding: 16px 14px 16px 20px;
    gap: 10px;
  }
  .dc-title {
    font-size: var(--fs-lg);
  }
  .dc-tab-label {
    font-size: var(--fs-xs);
    letter-spacing: 0.4px;
    /* Onglets resserrés (cf. `tabRoom`) : libellé abrégé. */
    max-height: var(--tab-room, none);
    overflow: hidden;
    text-overflow: ellipsis;
  }
}
</style>
