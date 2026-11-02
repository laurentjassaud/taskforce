<script setup>
// ═══════════════════════════════════════════════════════════════════════════
// HexMap.vue — carte hexagonale complète : toolbar, image + grille SVG
// cliquable, et panneau de calibration. Composant autonome : reçoit un
// `module` (la boîte de jeu — cf. public/modules/*.json) pour l'image et la
// géométrie de grille (cols/rows) et la calibration pixel de la grille
// (`map.calibration` — x0/y0/colStep/a/rowStep, complétée par
// DEFAULT_CALIBRATION de lib/calibration.js), ajustable en direct via
// CalibrationPanel.vue.
//
// SYSTÈME DE COORDONNÉES :
//  - "hex" (col, row) : coordonnées logiques de la grille, col 0-based,
//    row 1-based (cohérent avec le format imprimé sur la carte, ex. "0101").
//  - "pixel SVG" (x, y) : coordonnées dans le viewBox de l'image, calculées
//    via `calibration` (x0/y0 = centre du premier hex, colStep/rowStep = pas
//    entre hex, a = rayon horizontal). Colonnes IMPAIRES décalées de
//    +rowStep/2 vers le bas (grille flat-top, offset odd-q).
//  - Le zoom redimensionne le SVG en CSS ; le viewBox reste fixe en pixels
//    "image" — la mise à l'échelle est faite par le navigateur.
// ═══════════════════════════════════════════════════════════════════════════

import { reactive, ref, computed, toRef, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { t, mt, currentLocale } from '../i18n/index.js'
import { hexId, DEFAULT_CALIBRATION } from '../lib/calibration.js'
import { neighborsOf, hexDistance } from '../lib/hex.js'
import { pathToward } from '../lib/autoMove.js'
import { hexExists, removedHexSet } from '../lib/mapShape.js'
import { useAssisted } from '../lib/useAssisted.js'
import { useDebug, hexCenters, trailColor, trailShape } from '../lib/useDebug.js'
import { useModuleRules } from '../lib/moduleRules.js'
import { isUnit } from '../lib/units.js'
import { parseSetup, rangeCells, zoneCells } from '../lib/setup.js'
import { resolveRules, resolveTurnStructure, stackingLimitOf } from '../lib/rules.js'
import { sideOfStep, resolveTrack, sidesOfTurn, turnOfStep, legacyStepMapper, slotOfStep, duelTrackOptions, turnInfoOf, setupSteps } from '../lib/turnTrack.js'
import { reconZones, reconFits, resolveRecon, nightTurnsOf, nightSince as nightFellSince, pausesAfter, raidsAllowed, endsMovements } from '../../shared/duelRules.js'
import { connectedGroups } from '../lib/navalCombat.js'
import CalibrationPanel from './CalibrationPanel.vue'
import Counter from './Counter.vue'
import TurnTracker from './TurnTracker.vue'
import JournalPanel from './JournalPanel.vue'
import SidePanel from './SidePanel.vue'
import ReinforcementsPanel from './ReinforcementsPanel.vue'
import EliminatedPanel from './EliminatedPanel.vue'
import SearchBagPanel from './SearchBagPanel.vue'
import ContextMenu from './ContextMenu.vue'
import Toast from './Toast.vue'
import StackPopup from './StackPopup.vue'
import FleetDisplayModal from './FleetDisplayModal.vue'
import TaskForceComposer from './TaskForceComposer.vue'
import RaidOddsModal from './RaidOddsModal.vue'
import NavalCombatModal from './NavalCombatModal.vue'
import RollModal from './RollModal.vue'
import GameEndModal from './GameEndModal.vue'
import PhaseBlockedModal from './PhaseBlockedModal.vue'
import BugReportModal from './BugReportModal.vue'
import InterfaceGuide, { guideSeen, markGuideSeen } from './InterfaceGuide.vue'
import { APP_VERSION, REPORT_ENTRIES } from '../lib/bugReport.js'
import LanguageSwitcher from './LanguageSwitcher.vue'

const props = defineProps({
  module: { type: Object, required: true }, // cf. src/modules/*.json — { boardGame, name, map: {...} }
  // Positions déjà déplacées depuis le setup du module (partie multijoueur en
  // cours) — { [counterId]: { col, row } }. Absent en solo/démo.
  initialPositions: { type: Object, default: () => ({}) },
  // Pas courant du suivi de tour déjà en cours (partie multijoueur reprise
  // en route) — cf. `turnTrack` ci-dessous. Absent (0) en solo/démo.
  initialTurnStep: { type: Number, default: 0 },
  // Phase déjà en cours (partie multijoueur reprise en route, cf.
  // server/src/rooms.js::recordPhase), ou `null` : phase de départ du camp
  // actif recalculée localement. Absent en solo/démo.
  initialPhase: { type: Number, default: null },
  // Camp qui a déjà concédé la partie (partie en ligne terminée, cf.
  // server/src/rooms.js::recordConcession), ou `null`.
  initialLoser: { type: String, default: null },
  // Camp du joueur sur ce navigateur (multijoueur, cf. RoomLobby.vue) : le
  // seul qu'il joue (cf. `isLocalTurn`). Vide en solo/démo (un seul
  // navigateur pour tous les camps).
  localSide: { type: String, default: '' },
  // Partie EN LIGNE (cf. RoomLobby.vue) : le journal est PARTAGÉ entre les
  // joueurs et conservé par le serveur (cf. `log`, applyRemoteEntry). Faux
  // en solo/démo : journal local, sauvegarde auto et reprise inchangés.
  online: { type: Boolean, default: false },
  // En ligne : journal partagé déjà enregistré par le serveur (ordre
  // chronologique), rejoué au montage pour reconstituer la partie.
  initialJournal: { type: Array, default: () => [] },
  // En ligne à deux joueurs : pions adverses que ce joueur voit encore, à
  // leur position actuelle (`{ id: { col, row } }`, cf. server/src/duel.js
  // ::revealedFor) — le journal ne donne que celle du contact.
  initialRevealed: { type: Object, default: () => ({}) },
  // Identifiant court du module (ex. "coral-sea", cf. public/modules/index.json)
  // — sert uniquement à nommer les sauvegardes du journal (cf.
  // JournalPanel.vue::saveLabel). À défaut (non fourni par l'appelant), on
  // retombe sur `module.name`.
  moduleId: { type: String, default: '' },
  // Partie "Assistée" (cf. SoloHome.vue, param `party`) : variante
  // opt-in avec garde-fous (grille, sélection au clic, restriction de tour
  // — cf. lib/useAssisted.js). Comportement PAR DÉFAUT (`false`) : "Libre",
  // bac à sable sans garde-fous.
  assisted: { type: Boolean, default: false },
  // Deux joueurs en DOUBLE AVEUGLE sur ce même écran (mode 'duel', cf.
  // lib/gameSettings.js), en partie Assistée : sans IA, mise en place camp
  // par camp, et chaque joueur ne voit que ses forces (cf. "Double
  // aveugle", `viewSide`).
  duel: { type: Boolean, default: false },
  // Réglages de la partie (mode, scénario — cf.
  // lib/journalStorage.js), enregistrés avec le journal pour qu'une reprise
  // se rejoue dans les mêmes conditions. `null` si inconnus (multijoueur).
  settings: { type: Object, default: null },
})

// `phase` : `{ phase, step }` — changement de phase LOCAL sans changement de
// pas (cf. onPhaseNext), à répercuter aux autres joueurs (multijoueur).
// `game-over` : `{ loser, text, t }` — un camp a concédé la partie (cf.
// declareLoss), à répercuter aux autres joueurs (multijoueur).
// En ligne uniquement (journal partagé, cf. `log`) :
//  - `log` : `{ uid, t, kind, text, data }` — entrée ajoutée localement ;
//  - `unlog` : uid d'une entrée retirée (retour arrière) ;
//  - `deploy` : `{ setup, turn }` — entrées `setup` et `turn` de départ
//    proposées au lancement (cf. startSharedJournal).
// `restart-with` : `{ settings, entries, message }` — un journal à reprendre
// a été joué avec d'autres réglages : la page doit relancer la partie avec
// eux (cf. DemoPlay.vue, JournalPanel.vue::startReplay).
// `recon` : `{ step, centers }` — en ligne à deux joueurs, hex de reco à
// soumettre au serveur, qui arbitre la reconnaissance (cf. `launchDuelRecon`).
// `ready` : `{ step, kind }` — en ligne à deux joueurs, « Continuer » sur une
// pause de fin de Mouvement (cf. `continueDuelHalt`).
// `show` : `{ counterId }` — en ligne à deux joueurs, task force à mettre sur
// la carte de l'adversaire (cf. `showDuelPiece`).
const emit = defineEmits(['move', 'turn', 'phase', 'game-over', 'log', 'unlog', 'deploy', 'restart-with', 'recon', 'ready', 'show'])

const map = computed(() => props.module.map)

// --- Journal de partie : historique de tout ce qui se passe (cf.
// JournalPanel.vue, onglet du panneau latéral — toute la logique y vit).
// HexMap.vue se contente d'appeler `log(kind, text)` à chaque évènement de
// jeu (tour, déplacement, entrée en jeu, élimination...).
const journalRef = ref(null)
function log(kind, text, data) {
  logDeploymentOnce()
  const journal = journalRef.value
  if (!journal) return undefined
  if (!props.online) return journal.log(kind, text, data)
  // En ligne : chaque entrée porte un identifiant unique (`uid`, commun à
  // tous les navigateurs) et part au serveur, qui la conserve et la
  // transmet aux autres joueurs (cf. applyRemoteEntry).
  const id = journal.log(kind, text, data, newUid())
  const { uid, t } = journal.getEntry(id)
  emit('log', { uid, t, kind, text, data })
  return id
}
function newUid() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

// --- Déploiement initial dans le journal : le placement de départ tire au
// hasard l'hex des unités à plage d'entrée (cf. `buildInitialCounters`). Sans
// trace de ce tirage, le rejeu en refaisait un autre et les unités jamais
// déplacées depuis changeaient de place. On l'enregistre donc, en PREMIÈRE
// entrée du journal (entrée `setup`, cf. applyReplayEntry) — au moment du
// premier évènement de la partie, et pas dès le chargement : écrire au
// chargement déclencherait l'auto-save et écraserait la sauvegarde qu'on
// propose justement de reprendre.
// En ligne, le déploiement est au contraire partagé DÈS le lancement (cf.
// onMounted, évènement `deploy`) : ce mécanisme-ci est alors désactivé.
let deploymentLogged = props.online
function logDeploymentOnce() {
  if (deploymentLogged || isReplaying.value || !journalRef.value) return
  deploymentLogged = true
  journalRef.value.log('setup', t('log.deployment'), deploymentData())
  // Puis le tour de départ (cf. `initialTurnEntry`) : TurnTracker.vue
  // l'annonce (évènement `change`) pendant son propre montage, AVANT que le
  // journal ne soit monté — onTurnChange ne peut donc pas l'inscrire, on le
  // rattrape ici, juste après le déploiement et avant le premier évènement.
  if (initialTurnEntry) journalRef.value.log(initialTurnEntry.kind, initialTurnEntry.text, initialTurnEntry.data)
}

/** Entrée de journal d'un changement de tour (cf. onTurnChange) — factorisée
 *  pour l'entrée du tour de DÉPART de la partie (cf. `initialTurnEntry`). */
function turnEntryOf(info) {
  // Piste à phases entremêlées (cf. lib/turnTrack.js) : chaque pas est une
  // phase d'un camp — dont le camp n'est pas encore connu si son ordre se
  // tire au dé (cf. `rollPhaseOrder`, qui l'inscrit juste après).
  const slot = turnTrackerRef.value?.currentSlot
  if (slot) {
    const phaseLabel = phaseNameOf(turnStructure.phases?.find((entry) => entry.id === slot.phase)?.step)
    const text = info.activeSideKey
      ? t('log.turnPhase', { turn: info.turn, phase: phaseLabel, side: sideLabel(info.activeSideKey) })
      : t('log.turnPhaseRoll', { turn: info.turn, phase: phaseLabel })
    return { kind: 'turn', text, data: { step: info.step, track: TRACK_VERSION } }
  }
  return { kind: 'turn', text: t('log.turn', { turn: info.turn, side: sideLabel(info.activeSideKey) }), data: { step: info.step, track: TRACK_VERSION } }
}
// Tour en cours au lancement de la partie, figé au montage (cf. onMounted —
// `turnInfo` est alors déjà renseigné par TurnTracker.vue), pour être inscrit
// au journal avec le déploiement (en local, cf. logDeploymentOnce) ou
// partagé avec lui (en ligne, cf. startSharedJournal). `null` sans piste de
// tour.
let initialTurnEntry = null

// --- Retour arrière : annule le dernier déplacement d'un pion déjà posé sur
// la carte (onHex / onCounterDragEnd ci-dessous) et efface son entrée de
// journal correspondante. Ne couvre volontairement que les déplacements —
// pas les entrées en jeu, éliminations, etc., qui ont leurs propres
// mécanismes de retour (menu contextuel "Replacer le pion").
// L'historique ne vaut que pour la phase de Mouvement EN COURS : il est vidé
// à chaque changement de phase (cf. watcher de `phase`) et de tour (cf.
// `clearAllMoved`) — sans quoi, au tour suivant, l'adversaire pouvait
// annuler le dernier mouvement du joueur précédent.
const moveHistory = ref([])
function pushMoveHistory(counterId, from, to, journalId, enteredFrom = null) {
  if (journalId == null) return
  moveHistory.value.push({ counterId, from, to, journalId, enteredFrom })
}

// --- Côté d'entrée dans l'hex : `counter.enteredFrom` = id ("CCRR") de l'hex
// d'où le pion est entré dans son hex actuel, ou `null` (posé là, ou présent
// depuis le début). Gardé d'un tour sur l'autre jusqu'au mouvement suivant :
// dans un hex coupé par une île, il décide des côtés par lesquels le pion
// peut ressortir (cf. lib/passages.js, lib/useAssisted.js::canEnterTerrain).
// Tenu à jour au déplacement (cf. onHex), à son annulation (cf.
// undoLastMove/cancelMovement) et au rejeu (cf. applyRemoteMove).
function entryFromMove(from, to) {
  return from && hexDistance(from, to) === 1 ? hexId(from.col + 1, from.row) : null
}

// --- Liseré orange "a bougé ce tour" : un pion déplacé (clic ou glisser,
// cf. onHex / onCounterDragEnd / applyRemoteMove) rejoint `movedThisTurnIds`
// et sa position de départ (avant son PREMIER mouvement du tour) est gardée
// dans `turnStartPositions`, pour que "Annuler le mouvement" (menu
// contextuel, cf. onCounterContextMenu) puisse le ramener d'un coup à cette
// position quel que soit le nombre de déplacements intermédiaires. Les deux
// sont vidés à chaque changement de tour (cf. onTurnChange) : "à la fin du
// tour du joueur, tous les liserés sont enlevés".
const movedThisTurnIds = ref(new Set())
const turnStartPositions = new Map()
function markMoved(counterId, from, enteredFrom = null) {
  const key = String(counterId)
  noteAutoMoveTrail(counterId, from)
  // Le côté d'entrée d'avant le premier mouvement est gardé avec la position
  // de départ : "Annuler le mouvement" le rétablit (cf. cancelMovement).
  if (!turnStartPositions.has(key)) turnStartPositions.set(key, { ...from, enteredFrom })
  movedThisTurnIds.value.add(key)
  movedThisTurnIds.value = new Set(movedThisTurnIds.value)
}
// --- Traces des pions à hex-objectif (cf. `runAutoMoves`) — et, à deux
// joueurs, des task forces à partir du tour 1 : id (chaîne) -> liste de
// segments `{ step, points: [{ col, row }] }`, un segment par pas de la
// piste de tour où le pion a bougé. Gardées toute la partie, affichées en
// mode debug (cf. lib/useDebug.js::autoMoveTrailLines) ; à deux joueurs,
// toujours (cf. `duelTrailLines`). Une position déjà présente dans le
// segment en cours (retour arrière, "Annuler le mouvement") le tronque
// jusqu'à elle.
const autoMoveTrails = ref(new Map())
function noteAutoMoveTrail(counterId, from) {
  const counter = counters.value.find((candidate) => String(candidate.id) === String(counterId))
  if (!counter) return
  const traced = moduleRules.autoMoveTarget(counter)
    || (props.duel && isDuelPiece(counter) && !turnTrackerRef.value?.isSetupStep)
  if (!traced) return
  const key = String(counterId)
  const step = turnTrackerRef.value?.currentStep ?? 0
  const position = { col: counter.col, row: counter.row }
  const same = (a, b) => a.col === b.col && a.row === b.row
  const trail = [...(autoMoveTrails.value.get(key) ?? [])]
  let segment = trail[trail.length - 1]
  if (!segment || segment.step !== step) {
    const start = segment ? segment.points[segment.points.length - 1] : (from ?? position)
    segment = { step, points: [start] }
    trail.push(segment)
  } else {
    segment = { step, points: [...segment.points] }
    trail[trail.length - 1] = segment
  }
  const seen = segment.points.findIndex((point) => same(point, position))
  if (seen >= 0) segment.points.splice(seen + 1)
  else segment.points.push(position)
  if (segment.points.length < 2) trail.pop()
  autoMoveTrails.value = new Map(autoMoveTrails.value).set(key, trail)
}

function clearMoved(counterId) {
  const key = String(counterId)
  turnStartPositions.delete(key)
  if (movedThisTurnIds.value.delete(key)) movedThisTurnIds.value = new Set(movedThisTurnIds.value)
  // Un pion dont le mouvement est entièrement annulé (cf. cancelMovement/
  // undoLastMove, seuls appelants) n'a, de fait, plus bougé ce tour-ci : le
  // verrou de sélection ci-dessous (cf. `lockedFromSelectionIds`, qui ne se
  // justifie QUE par un mouvement réellement effectué) ne tient plus non plus.
  if (lockedFromSelectionIds.value.delete(key)) lockedFromSelectionIds.value = new Set(lockedFromSelectionIds.value)
}
// Liseré AFFICHÉ seulement pendant la phase Mouvement (ou en partie Libre,
// sans phases : `phase` vaut `null`) : dès la phase suivante, il disparaît
// de la carte. `movedThisTurnIds` reste, lui, intact jusqu'au changement de
// tour (verrou de sélection, rejeu).
const showMovedRings = computed(() => phase.value === null || phase.value === 0)
function clearAllMoved() {
  turnStartPositions.clear()
  movedThisTurnIds.value = new Set()
  lockedFromSelectionIds.value = new Set()
  // Nouveau tour/camp : plus rien à annuler du tour écoulé (cf. `moveHistory`).
  moveHistory.value = []
}

// --- Verrouillage d'une unité après désélection (mouvement normal) --------
// Une unité qui a bougé ce tour-ci (cf. `movedThisTurnIds`) et qui est
// ENSUITE désélectionnée — qu'on la reclique pour la désélectionner, ou
// qu'on sélectionne autre chose à sa place — ne peut PLUS être resélectionnée
// ce même tour : son mouvement est alors considéré comme définitivement
// terminé (cf. onCounterSelect). Remis à zéro en même temps que
// `movedThisTurnIds` (cf. `clearAllMoved` ci-dessus) : une unité verrouillée
// un tour redevient sélectionnable normalement au tour suivant.
const lockedFromSelectionIds = ref(new Set())

// Avertissement "mouvement non terminé" (cf. setSelectedCounter ci-dessous) :
// `{ key, hex, units }` de l'hex en overstack, ou `null` (modale fermée).
const unitStackBlock = ref(null)

/** SEUL point d'entrée pour changer `selectedCounterId` — verrouille au
 *  passage l'ANCIEN pion sélectionné (cf. `lockedFromSelectionIds` ci-dessus)
 *  s'il avait bougé ce tour-ci, avant de basculer la sélection sur `id` (ou
 *  `null`, pour une simple désélection sans rien sélectionner à la place).
 *
 *  REFUSE le changement (renvoie `false`, sélection inchangée, modale
 *  d'avertissement ouverte) si l'ancien pion est en OVERSTACK — il partage
 *  son hex avec une unité amie (cf. lib/useAssisted.js::isOverstacked) : on
 *  ne peut pas terminer son mouvement là, ni passer à une autre unité avant
 *  de l'avoir déplacé (ou d'avoir annulé son mouvement). Renvoie `true`
 *  sinon. */
function setSelectedCounter(id) {
  const previous = selectedCounterId.value
  if (previous != null && previous !== id) {
    const prev = counters.value.find((counter) => String(counter.id) === String(previous))
    if (isOverstacked(prev)) {
      const units = counters.value.filter((counter) => counter.col === prev.col && counter.row === prev.row && isUnit(counter))
      unitStackBlock.value = { key: prev.col + ',' + prev.row, hex: hexId(prev.col + 1, prev.row), units: units.map((unit) => unit.name) }
      return false
    }
  }
  if (previous != null && previous !== id && movedThisTurnIds.value.has(String(previous))) {
    lockedFromSelectionIds.value = new Set(lockedFromSelectionIds.value).add(String(previous))
  }
  selectedCounterId.value = id
  return true
}
/** Menu contextuel "Annuler le mouvement" (cf. onCounterContextMenu) : remet
 *  le pion à sa position de début de tour, en une seule fois. */
function cancelMovement(id) {
  const key = String(id)
  const start = turnStartPositions.get(key)
  if (!start) return
  const counter = counters.value.find((counter) => String(counter.id) === String(id))
  if (counter) {
    // cf. lib/useAssisted.js::resetMp — annule d'un coup TOUS les
    // déplacements du tour de `c` (pas hex par hex comme `undoLastMove`
    // ci-dessous), donc on lui redonne la TOTALITÉ de ses MP plutôt que de
    // recréditer un seul hex. Ne fait rien hors mode Assisté.
    resetMp(counter)
    counter.col = start.col; counter.row = start.row
    counter.enteredFrom = start.enteredFrom ?? null
    noteAutoMoveTrail(counter.id)
    emit('move', { counterId: counter.id, col: counter.col, row: counter.row })
    log('move', t('log.moveCancelled', { unit: counter.name, hex: hexId(counter.col + 1, counter.row) }) + mpText(counter),
      { counterId: counter.id, col: counter.col, row: counter.row, mp: spentMpOf(counter), enteredFrom: counter.enteredFrom })
  }
  clearMoved(id)
}

// --- Retour arrière (bouton de la barre d'outils) : disponible UNIQUEMENT
// en mode Assisté (cf. `v-if="assisted"` sur le bouton plus bas) — en mode
// Libre, aucun garde-fou de tour/MP n'existe, "annuler" un glisser-déposer
// libre n'aurait pas vraiment de sens dans un bac à sable — et seulement en
// phase Mouvement (cf. `moveHistory`) : passé cette phase, les déplacements
// sont acquis.
function undoLastMove() {
  if (!props.assisted || inputLocked.value || phase.value !== 0) return
  const last = moveHistory.value.pop()
  if (!last) return
  const counter = counters.value.find((counter) => String(counter.id) === String(last.counterId))
  if (counter) {
    // cf. lib/useAssisted.js::refundMp — recrédite le coût de l'hex QUITTÉ
    // par cette annulation (`last.to`, celui que `c` avait payé pour y
    // entrer EN VENANT de `last.from`), avant même de replacer `c` : l'ordre
    // n'a pas d'importance ici (refundMp ne regarde que les hex passés en
    // paramètre, pas la position courante de `c`). `last.to`/`last.from`
    // sont au format `{ col, row }` (comme tout `moveHistory`/position de
    // pion) — `terrainCost` attend `{ c, r }` (comme les hex de clic, cf.
    // onHex/hexes). Passer `last.from` ici (le MÊME "from" qu'au `spendMp`
    // d'origine, cf. onHex) garantit un remboursement exact, même si `c` a
    // depuis quitté cette position.
    refundMp(counter, { c: last.to.col, r: last.to.row }, { c: last.from.col, r: last.from.row })
    counter.col = last.from.col; counter.row = last.from.row
    counter.enteredFrom = last.enteredFrom ?? null
    noteAutoMoveTrail(counter.id)
    emit('move', { counterId: counter.id, col: counter.col, row: counter.row })
    // Si l'annulation ramène le pion à sa position de tout début de tour,
    // il n'a plus "bougé ce tour" au sens du liseré orange.
    const start = turnStartPositions.get(String(counter.id))
    if (start && start.col === counter.col && start.row === counter.row) clearMoved(counter.id)
  }
  if (props.online) {
    const uid = journalRef.value?.getEntry(last.journalId)?.uid
    if (uid) emit('unlog', uid)
  }
  journalRef.value?.remove(last.journalId)
}

// --- Dé : widget flottant non-bloquant (cf. RollModal.vue), toujours monté
// (v-show, pas v-if, pour conserver sa position glissée et son état pendant
// qu'il est caché) — résultat journalisé à chaque lancer. Mode Libre
// UNIQUEMENT (widget et bouton "Cacher/Afficher le dé" absents en mode
// Assisté, cf. template) : en mode Assisté, les jets sont faits par l'appli
// elle-même là où la règle en demande un (cf. `rollPhaseOrder`).
const showRollModal = ref(true)
function onDiceRoll(value) { log('dice', t('log.dice', { value })) }

// --- Lecteur de rejeu : rejoue sur la carte les actions d'un journal
// chargé (cf. JournalPanel.vue::onFileChosen, évènement `loaded`) — un
// bouton lecture façon lecteur audio avance d'une ligne à chaque clic,
// un bouton avance rapide saute directement à la fin. `isReplaying` coupe
// le ré-enregistrement le temps d'appliquer un pas (cf. onTurnChange plus
// haut) : les entrées rejouées existent déjà dans le fichier chargé, les
// rejouer ne doit faire bouger que la carte, pas dupliquer le journal. Le
// détail de l'application de chaque type d'entrée (`applyReplayEntry`) vit
// plus bas, une fois `applyRemoteMove`/`applyRemoteTurn` déclarées.
const replayEntries = ref([])   // [{ kind, text, data }] — ordre chronologique
const replayIndex = ref(0)      // nombre d'entrées déjà appliquées à la carte
const isReplaying = ref(false)  // vrai le temps d'appliquer un pas

// --- Suivi de tour : piste de `turns` tours, chacun joué par les camps de
// `order` dans cet ordre (ex. ["ijn","usn"] -> Tour 1 Japonais, Tour 1
// Américains, Tour 2 Japonais, ...). Toute la logique (pas courant, camp actif,
// restriction de contrôle) vit dans TurnTracker.vue, autonome — HexMap.vue ne
// garde qu'un miroir léger (`turnInfo`, mis à jour via `change`) pour ses
// propres besoins ailleurs et délègue `canControl`/`applyRemoteTurn` au composant enfant (cf. ref
// `turnTrackerRef`).
const turnTrackerRef = ref(null)
const turnInfo = ref({ step: props.initialTurnStep, turn: 1, activeSideKey: null, activeFactions: null })
// Est-ce au joueur de CE navigateur de jouer ? Toujours vrai en solo/démo
// (`localSide` vide : un seul navigateur pour tous les camps). En ligne, les
// autres joueurs ne peuvent ni changer de phase ni passer au tour suivant
// (bouton de TurnTracker.vue désactivé, cf. template).
const isLocalTurn = computed(() => !props.localSide || props.localSide === turnInfo.value.activeSideKey)
function onTurnChange(info) {
  turnInfo.value = info
  // Fin du tour du joueur précédent : tous les liserés "a bougé ce tour"
  // sont enlevés (cf. `movedThisTurnIds`). Pas pendant un rejeu : c'est
  // alors applyReplayEntry (entrée `turn`) qui s'en charge, de façon
  // SYNCHRONE — cet évènement-ci arrive en différé (watcher de
  // TurnTracker.vue), et, lors d'une avance rapide, il effacerait après coup
  // les mouvements du tour en cours que le rejeu vient de rétablir.
  if (!isReplaying.value) clearAllMoved()
  // Ne pas ré-écrire dans le journal un changement de tour provoqué par le
  // lecteur de rejeu (cf. plus bas) — l'entrée existe déjà dans le fichier
  // chargé, la rejouer ne doit que faire bouger la carte, pas dupliquer le
  // journal.
  if (isReplaying.value) return
  // Le tour de DÉPART n'est jamais inscrit ici mais avec le déploiement (cf.
  // `initialTurnEntry`) : au montage, le journal n'existe pas encore, et
  // l'inscrire plus tard déclencherait l'auto-save qui écraserait la
  // sauvegarde proposée en reprise (cf. logDeploymentOnce).
  if (info.step === props.initialTurnStep) return
  // En ligne, seul le navigateur qui a fait avancer le tour l'inscrit au
  // journal partagé ; les autres le reçoivent (cf. applyRemoteEntry).
  if (props.online && info.step !== localTurnStep) return
  if (info.step === lastLoggedTurnStep) return
  lastLoggedTurnStep = info.step
  const entry = turnEntryOf(info)
  log(entry.kind, entry.text, entry.data)
  // Deux joueurs sur cet écran : fin des Mouvements, les pauses s'ouvrent
  // (cf. `openDuelHalt` — en ligne, c'est le serveur qui les ouvre).
  if (props.duel && !props.online) openDuelHalt(info.step)
}
// Dernier pas inscrit au journal par onTurnChange : `change` repart aussi
// quand seul le camp actif change sur le même pas (ordre tiré au dé, cf.
// `rollPhaseOrder`), qui ne doit pas réinscrire le tour.
let lastLoggedTurnStep = null
// Dernier pas atteint par une avance LOCALE (cf. onTurnChange, en ligne).
let localTurnStep = null
function onTurnAdvance(step) {
  localTurnStep = step
  emit('turn', step)
}
function applyRemoteTurn(step) { turnTrackerRef.value?.applyRemoteTurn(step) }
// Un renfort ne peut entrer en jeu qu'à partir de son tour d'arrivée déclaré
// (`c.turn`, cf. module JSON) — jamais en avance. Par défaut (pas de `turn`
// déclaré), l'unité arrive dès le tour 1.
// À deux joueurs (prop `duel`), les task forces du panneau entrent toutes à
// la mise en place, quel que soit leur tour d'arrivée — et seulement là.
const canEnterThisTurn = (counter) => (props.duel ? phase.value === PHASE_SETUP : (counter?.turn ?? 1) <= turnInfo.value.turn)
/** Pion que pose un joueur à la mise en place à deux : une de ses task
 *  forces — ni leurre ni marqueur. */
const isDuelPiece = (counter) => counter?.type === 'task force' && counter.code !== 'Dummy'

// Calibration déclarée par le module (`map.calibration`), complétée par le
// repli du moteur — et base du bouton "réinitialiser défauts".
const moduleCalibration = { ...DEFAULT_CALIBRATION, ...(map.value.calibration ?? {}) }
const calibration = reactive({ ...moduleCalibration })
const gridStyle = reactive({ stroke: '#d11a1a', width: 1.5, opacity: 0 })
const mapConfig = reactive({ cols: map.value.cols, rows: map.value.rows })

const zoom = ref(0.5)
// `showGrid` vient de useAssisted() plus bas (verrouillé à false hors mode
// assisté).
const showLabels = ref(false)
const showCalib = ref(false)
const showCounters = ref(true)

// Forme réelle de la grille (colonnes décalées amputées d'une ligne, hexs
// ponctuels absents) — cf. lib/mapShape.js — recalculée seulement quand le
// module ou le nombre de cols/rows édité via CalibrationPanel change.
const mapShapeCfg = computed(() => ({
  cols: mapConfig.cols, rows: mapConfig.rows, evenColMinus: map.value.evenColMinus,
}))
const removed = computed(() => removedHexSet(map.value))
const hexOnMap = (col, row) => hexExists(col, row, mapShapeCfg.value, removed.value)

/** Liste des hex de la grille avec leur polygone SVG déjà calculé. */
const hexes = computed(() => {
  const { x0, y0, colStep, a: hexRadius, rowStep } = calibration
  const halfRowStep = rowStep / 2
  const out = []
  for (let col = 0; col < mapConfig.cols; col++) {
    const cx = x0 + col * colStep
    const yoff = col % 2 === 1 ? rowStep / 2 : 0
    for (let row = 1; row <= mapConfig.rows; row++) {
      if (!hexOnMap(col, row)) continue
      const cy = y0 + (row - 1) * rowStep + yoff
      const pts = [
        [cx - hexRadius, cy], [cx - hexRadius / 2, cy - halfRowStep], [cx + hexRadius / 2, cy - halfRowStep],
        [cx + hexRadius, cy], [cx + hexRadius / 2, cy + halfRowStep], [cx - hexRadius / 2, cy + halfRowStep],
      ].map((point) => point[0].toFixed(1) + ',' + point[1].toFixed(1)).join(' ')
      out.push({ id: hexId(col + 1, row), c: col, r: row, cx, cy, pts })
    }
  }
  return out
})

// Tous les pions déclarés par le module, toutes factions confondues (cf.
// public/modules/coral-sea/coral-sea.json -> counters.*) — sert à la fois au
// placement initial ci-dessous et à la liste des renforts pas encore posés
// (cf. `reinforcements`).
const allCounters = computed(() => Object.values(props.module.counters || {}).flat())

// --- Pions en nombre illimité (`multiple: true`, ex. leurres américains de
// la mer de Corail) : le pion du module n'est qu'un MODÈLE, qui reste dans le
// panneau ; chaque pose crée un exemplaire d'id "<id du modèle>#<n>". Le
// journal ne garde que cet id : `counterDefinition` retrouve le modèle pour
// recréer l'exemplaire au rejeu ou en ligne.
const INSTANCE_SEP = '#'
function counterDefinition(id) {
  const key = String(id)
  const declared = allCounters.value.find((counter) => String(counter.id) === key)
  if (declared) return declared
  const cut = key.lastIndexOf(INSTANCE_SEP)
  if (cut === -1) return null
  const template = allCounters.value.find((counter) => String(counter.id) === key.slice(0, cut))
  return template?.multiple ? { ...template, id: key, templateId: template.id } : null
}
/** Le pion à poser pour le renfort `reinforcement` : lui-même, ou un nouvel
 *  exemplaire s'il est en nombre illimité. */
function instanceOf(reinforcement) {
  if (!reinforcement?.multiple) return reinforcement
  const prefix = String(reinforcement.id) + INSTANCE_SEP
  const used = [...counters.value.map((counter) => String(counter.id)), ...eliminatedIds.value]
    .filter((id) => id.startsWith(prefix))
    .map((id) => Number(id.slice(prefix.length)) || 0)
  return { ...reinforcement, id: prefix + (Math.max(0, ...used) + 1), templateId: reinforcement.id }
}

/** Un hex cible tiré au hasard parmi ceux du `setup` du pion (cf.
 *  lib/setup.js::rangeCells — toute la plage pour un "CCRR-CCRR", l'hex de
 *  référence sinon) — utilisé uniquement pour le placement initial
 *  automatique au chargement (cf. `counters` ci-dessous), pas pour l'arrivée
 *  interactive d'un renfort (cf. plus bas : glisser-déposer libre ou choix
 *  explicite d'un hex surligné). Si `occupied` (Set "col,row" des hex déjà
 *  PLEINS, cf. `buildInitialCounters`) est fourni, le tirage se fait d'abord
 *  parmi les autres hex de la plage — sans quoi, avec une limite
 *  d'empilement de 1, plusieurs pions d'une même plage se percutaient et
 *  débordaient hors de la bande via `pickArrivalHex`. */
function resolveEntryTarget(setup, occupied = null) {
  const cells = rangeCells(parseSetup(setup), hexOnMap)
  const free = occupied ? cells.filter((cell) => !occupied.has(cell.col + ',' + cell.row)) : []
  const candidates = free.length ? free : cells
  return candidates[Math.floor(Math.random() * candidates.length)]
}

/** Jamais de stacking : un pion qui arrive prend son hex d'entrée s'il est
 *  libre, sinon un des 6 hex adjacents libres tiré au hasard. `occupied` est
 *  le Set (clés "col,row") des hex déjà réservés dans le lot de placement en
 *  cours — mis à jour par l'appelant après chaque choix. Si les 7 emplacements
 *  sont pleins (cas limite), on stack quand même plutôt que de perdre le pion. */
function pickArrivalHex(col, row, occupied) {
  const key = (keyCol, keyRow) => keyCol + ',' + keyRow
  if (hexOnMap(col, row) && !occupied.has(key(col, row))) return { col, row }
  const free = neighborsOf(col, row).filter((neighbor) => hexOnMap(neighbor.col, neighbor.row) && !occupied.has(key(neighbor.col, neighbor.row)))
  if (free.length) return free[Math.floor(Math.random() * free.length)]
  return { col, row }
}

// Scénario joué (cf. lib/gameSettings.js), à défaut le premier du module.
const scenario = (props.module.scenarios ?? []).find((entry) => entry.id === props.settings?.scenario)
  ?? props.module.scenarios?.[0] ?? null
// Paramètres des règles génériques déclarés par le module (`module.rules`,
// cf. lib/rules.js) : empilement, ZOC, congestion d'entrée. À deux joueurs,
// aucune contrainte de mouvement : pas de ZOC — qui trahirait d'ailleurs les
// pions adverses cachés.
const rules = props.duel
  ? { ...resolveRules(props.module.rules), zoc: { lockIfStarting: false, stopOnEntry: false } }
  : resolveRules(props.module.rules)
// Structure du tour : phases déclarées par le module (`module.turnStructure`,
// cf. lib/rules.js et lib/useAssisted.js, "Phases") — à deux joueurs, celles
// que garde le scénario (`duel.phases`, ids), sur la piste aussi (cf.
// `trackOptions`).
const duelPhaseIds = props.duel ? scenario?.duel?.phases ?? null : null
const turnStructure = resolveTurnStructure(duelPhaseIds
  ? { ...props.module.turnStructure, phases: (props.module.turnStructure?.phases ?? []).filter((phase) => duelPhaseIds.includes(phase.id)) }
  : props.module.turnStructure)
// Phase de Mouvement : la première du tour (cf. lib/useAssisted.js, phase 0).
const MOVEMENT_PHASE = turnStructure.phases?.[0]?.id ?? null

// Règles PARTICULIÈRES au module joué (cf. lib/moduleRules.js, registre par
// module — ex. lib/useCoralSea.js) : tout ce qui ne vaut QUE pour une boîte de
// jeu précise et qu'aucun champ du JSON ne sait exprimer. Pour un module qui
// n'en déclare pas, chaque règle renvoie `null` et le moteur générique
// ci-dessous s'applique tel quel.
const moduleRules = useModuleRules(toRef(props, 'moduleId'), {
  terrain: props.module.terrain,
  // Tous les pions du module (cf. lib/useCoralSea.js, tirage des leurres).
  allCounters: () => allCounters.value,
  // Scénario joué et catalogues de navires (cf. lib/moduleLoader.js) : de
  // quoi composer les task forces (cf. lib/useCoralSea.js, formations).
  scenario,
  fleets: props.module.fleetCatalog ?? {},
  // Catalogues d'avions : groupes aériens des porte-avions (cf. lib/airGroups.js).
  air: props.module.airCatalog ?? {},
  // Tableaux de la frappe aéronavale (cf. lib/airStrike.js).
  airStrike: props.module.airStrike ?? null,
  // Tableau du combat de surface (cf. lib/navalCombat.js).
  navalCombat: props.module.navalCombat ?? null,
  // Piste de tour : ses nuits (cf. lib/useCoralSea.js, task forces connues).
  turnTrack: props.module.turnTrack ?? null,
  // Deux joueurs : pas de moteur (cf. lib/useCoralSea.js).
  duel: props.duel,
})

// Étiquette secrète d'un pion (cf. `moduleRules.privateLabel` — ex. vraie
// identité d'un leurre japonais, lib/useCoralSea.js) : en mode debug
// seulement, et au seul camp qui la connaît — en ligne, à ce joueur-là ; en
// local (un seul écran), le temps de son tour seulement.
const privateLabelVisible = computed(() => {
  const side = moduleRules.privateLabelSide
  if (!side || !debug.value) return false
  return props.online ? props.localSide === side : turnInfo.value.activeSideKey === side
})
function privateLabelOf(counter) {
  return privateLabelVisible.value ? moduleRules.privateLabel(counter) : null
}

// Marqueurs / unités : cf. lib/units.js (`isUnit`, importé plus haut) —
// seule définition de ce qu'est une "vraie unité" pour tout le moteur.

// Un pion est posé sur la carte au chargement s'il a un `setup` (hex de
// départ) ET arrive au tour 1 (ou sans `turn` — rétrocompatible avec les
// pions sans ce champ, ex. une garnison fixe). C'est la règle GÉNÉRIQUE,
// valable pour tout module.
// Un module peut la restreindre via ses règles particulières (cf.
// lib/useCoralSea.js::autoPlacesAtLoad — la mer de Corail ne pose au coup
// d'envoi que les 12 leurres japonais). La règle du module
// renvoie `null` quand elle ne se prononce pas — y compris, toujours, sur
// les autres modules — et on retombe alors sur la règle générique.
// Les renforts restants (tous tours/factions confondus) restent hors carte,
// glissables depuis le panneau "Renfort ..." (cf. `reinforcements`).
// Plusieurs pions peuvent partager la même plage d'entrée (ex. les 12
// leurres japonais) : pickArrivalHex les répartit pour éviter le stacking
// (les marqueurs, eux, ignorent complètement cette logique — cf. isUnit).
function autoPlacesAtLoad(counter) {
  const special = moduleRules.autoPlacesAtLoad(counter)
  if (special !== null) return special
  return (counter.turn ?? 1) === 1
}
/** Placement initial du module — extrait en fonction pour être rejouable
 *  (cf. `resetBoardForReplay` plus bas), pas seulement au montage. Utilise
 *  `resolveEntryTarget`/`pickArrivalHex`, qui tirent au hasard un hex parmi
 *  la plage `setup` : rejouer ne reproduit donc pas exactement le tirage
 *  aléatoire d'origine pour les pions jamais déplacés depuis (non
 *  journalisé) — sans conséquence pour ceux qui bougent, puisque chaque
 *  `move`/`place` rejoué fixe une position absolue. */
function buildInitialCounters() {
  // Hex PLEINS au regard de la limite d'empilement du module, camp par camp
  // (cf. lib/rules.js::stackingLimitOf) — seuls ceux-là sont évités.
  const unitsPerHex = new Map()
  const occupiedBySide = new Map()
  const placed = []
  // Un pion à poser "n'importe où" (`setup` "*") ne l'est jamais d'office.
  for (const counter of allCounters.value.filter((counter) => parseSetup(counter.setup) && parseSetup(counter.setup).kind !== 'anywhere' && autoPlacesAtLoad(counter))) {
    const side = sideOfCounter(counter)
    if (!occupiedBySide.has(side)) occupiedBySide.set(side, new Set())
    const occupied = occupiedBySide.get(side)
    const override = props.initialPositions[counter.id]
    const target = resolveEntryTarget(counter.setup, isUnit(counter) ? occupied : null)
    const pos = override ?? (isUnit(counter) ? pickArrivalHex(target.col, target.row, occupied) : target)
    if (isUnit(counter)) {
      const key = side + '|' + pos.col + ',' + pos.row
      const count = (unitsPerHex.get(key) ?? 0) + 1
      unitsPerHex.set(key, count)
      if (count >= stackingLimitOf(rules, side)) occupied.add(pos.col + ',' + pos.row)
    }
    placed.push({ ...counter, ...pos })
  }
  // Groupes du module (escortes collées à leur task force, cf.
  // lib/useCoralSea.js) : sauf positions imposées (partie en ligne).
  if (!Object.keys(props.initialPositions).length) moduleRules.arrangeInitialPositions(placed, setupAdjacentHexes)
  return placed
}

/** Hex adjacents à (`col`, `row`) où poser `counter` au déploiement : sur la
 *  carte, et dans sa plage `setup` s'il y en a. */
function setupAdjacentHexes(counter, col, row) {
  const around = neighborsOf(col, row).filter((hex) => hexOnMap(hex.col, hex.row))
  const zone = counter.setup ? rangeCells(parseSetup(counter.setup), hexOnMap) : []
  const inZone = around.filter((hex) => zone.some((cell) => cell.col === hex.col && cell.row === hex.row))
  return inZone.length ? inZone : around
}

/** Hex adjacents à (`col`, `row`) où `counter` peut aller en cours de
 *  partie : sur la carte et praticables (terrain, cf. `canEnterTerrain`). */
function playAdjacentHexes(counter, col, row) {
  return neighborsOf(col, row).filter((hex) => hexOnMap(hex.col, hex.row)
    && canEnterTerrain({ ...counter, col, row, enteredFrom: null }, { c: hex.col, r: hex.row }, { c: col, r: row }))
}
const counters = ref(buildInitialCounters())
// Positions de départ de CETTE partie (cf. `logDeploymentOnce`), capturées
// avant tout mouvement.
const initialDeployment = counters.value.map((counter) => ({ id: counter.id, col: counter.col, row: counter.row }))
/** Données de l'entrée `setup` du journal : positions de départ et, le cas
 *  échéant, tirage secret du module (cf. lib/useCoralSea.js, identité des
 *  leurres). */
function deploymentData() {
  const secrets = moduleRules.setupSecrets()
  return secrets ? { positions: initialDeployment, secrets } : { positions: initialDeployment }
}
// Version de la piste des pas inscrits au journal (entrées `turn` et
// `search`, `track`) : 2, les phases partagées (`"shared": true`) n'ont
// qu'un créneau par tour. Une entrée sans `track` a été inscrite avant :
// ses pas, comptés avec un créneau par camp pour chaque phase, sont
// convertis à la piste actuelle (cf. lib/turnTrack.js::legacyStepMapper —
// `null` si la piste n'a pas de phase partagée).
const TRACK_VERSION = 2
// Mise en place de la partie : à deux joueurs, une étape par camp, dans
// l'ordre de la piste (`turnTrack.order` — le Japonais d'abord à la mer de
// Corail) ; sinon celle du module (cf. lib/turnTrack.js::resolveTrack).
// Avec, à deux joueurs, les seules phases du scénario (cf. `duelPhaseIds`).
const trackOptions = props.duel ? duelTrackOptions(props.module, scenario, t('phases.setup')) : {}
const legacyStepOf = legacyStepMapper(props.module, trackOptions)
/** Pas `step` de l'entrée de journal `data`, à la piste actuelle. */
const journalStep = (step, data) => (legacyStepOf && step != null && data?.track == null ? legacyStepOf(step) : step)

// cf. lib/useAssisted.js — toute la logique propre au mode "Assisté"
// (grille, sélection au clic, restriction de tour, phases, MP/arêtes/ZOC,
// empilement) y vit. Appelé ICI (et pas plus haut dans le fichier) parce
// qu'il a besoin de `counters` (cf. `enemyZocSet`, qui doit savoir où sont
// les pions ennemis) — lequel doit donc déjà être déclaré.
const { showGrid, selectable, draggable, canControl, phase, phaseLabels, phaseIndex, phaseNameOf, nextLabel, advance, nextPhaseOf, movementAllowance,
  PHASE_SETUP, initPhase, canPlaceReinforcementNow, canEnterHex, canEnterTerrain, spendMp, refundMp, resetMp, terrainCost, remainingMp, enemyZocSet, isEnemyOf, entrySurcharge, spendEntryCost, unspendEntryCost, wouldOverstack, canLeaveAfterEntering, canLeaveAfterReinforcementEntry, isOverstacked, stackedHexes, noteEntered, isZocFrozen, setPhase, setSpentMp, resetTurnState } = useAssisted(toRef(props, 'assisted'), turnTrackerRef, props.module.terrain, counters, props.module.sides, hexOnMap, rules, turnStructure, moduleRules)

/** Camp (clé de `module.sides`) de l'unité `counter` — sa faction à défaut
 *  de `sides`. */
function sideOfCounter(counter) {
  const sides = props.module.sides
  if (!counter) return null
  if (!sides) return counter.faction ?? null
  return Object.keys(sides).find((side) => sides[side]?.includes(counter.faction)) ?? null
}

/** Total de MP déjà dépensés par `c` pendant ce tour-ci (cf.
 *  lib/useAssisted.js::remainingMp), ou `null` pour un pion sans potentiel
 *  de mouvement (ou hors mode Assisté). Enregistré dans le journal (champ
 *  `mp` des entrées `move`/`place`) pour qu'une partie sauvegardée en pleine
 *  phase de Mouvement retrouve ses MP au rejeu (cf. applyReplayEntry). */
function spentMpOf(counter) {
  const left = remainingMp(counter)
  return left == null ? null : movementAllowance(counter) - left
}

/** Suffixe "(MP 3/6)" ajouté au texte d'un déplacement dans le journal —
 *  vide pour un pion sans potentiel de mouvement. */
function mpText(counter) {
  const spent = spentMpOf(counter)
  return spent == null ? '' : ` (MP ${spent}/${movementAllowance(counter)})`
}

// Nom d'une phase dans la langue courante (cf. src/i18n, `phases`, ou les
// phases propres au module — useAssisted.js::phaseNameOf).
const phaseName = (step) => phaseNameOf(step)

// --- Signaler un bug (cf. BugReportModal.vue, lib/bugReport.js) : état du
// jeu capturé au clic sur le bouton — `{ snapshot, game, context }` — ou `null`
// (modale fermée). Toujours accessible, même pendant un rejeu ou le tour
// adverse : un bug peut se signaler à tout moment.
const bugReport = ref(null)

/** Export joint au rapport : de quoi comprendre, et si possible rejouer, la
 *  situation — pas, phase, position de chaque pion ("id@CCRR"), unités
 *  éliminées, et les `REPORT_ENTRIES` derniers coups du
 *  journal avec leurs données (cf. applyReplayEntry). */
function bugReportSnapshot() {
  const entries = journalRef.value?.toChronological() ?? []
  return {
    app: APP_VERSION,
    module: props.moduleId || props.module.name,
    settings: props.settings,
    online: props.online,
    localSide: props.localSide || null,
    step: turnInfo.value.step,
    turn: turnInfo.value.turn,
    side: turnInfo.value.activeSideKey,
    phase: phase.value,
    positions: counters.value.map((counter) => `${counter.id}@${hexId(counter.col + 1, counter.row)}`),
    eliminated: [...eliminatedIds.value],
    entries: entries.slice(-REPORT_ENTRIES),
  }
}

/** Bouton "Signaler un bug" : capture l'état du jeu et ouvre la modale. */
function openBugReport() {
  const settings = Object.entries(props.settings ?? {})
    .filter(([, value]) => value !== '' && value != null)
    .map(([key, value]) => `${key} ${value}`).join(' · ')
  const currentPhaseName = phaseName(phase.value)
  const side = turnInfo.value.activeSideKey
  bugReport.value = {
    snapshot: bugReportSnapshot(),
    game: journalRef.value?.gameFile() ?? null,
    context: [
      ['Module', `${props.module.name} (${props.moduleId || '?'})`],
      ['Réglages', settings || 'inconnus'],
      ['Situation', `tour ${turnInfo.value.turn}${side ? ` — ${sideLabel(side)}` : ''}, phase ${currentPhaseName}`],
      ['Partie', props.online ? `en ligne${props.localSide ? `, camp ${sideLabel(props.localSide)}` : ''}` : 'locale'],
      ['Page', `${location.pathname}${location.search}`],
    ],
  }
}
// --- Guide de l'interface (cf. InterfaceGuide.vue) : ouvert d'office la
// première fois qu'on arrive sur une partie sur ce navigateur, puis par le
// bouton "?" de la barre d'outils. Marqué comme vu dès sa fermeture.
const showGuide = ref(!guideSeen())

function closeGuide() {
  showGuide.value = false
  markGuideSeen()
}
// Avertissement "changement de phase refusé" (cf. PhaseBlockedModal.vue) —
// ouvert par onPhaseNext ci-dessous, qui refuse de quitter la phase
// Mouvement avec des unités empilées.
const showPhaseBlocked = ref(false)
// Fin de la mise en place (cf. `moduleRules.setupCount`, onPhaseNext) :
// trop de pions posés, la partie ne peut pas commencer — `{ count, total }`,
// ou `null` (modale fermée).
const setupExcess = ref(null)

// Confirmation demandée à CHAQUE changement de phase ou de tour (bouton
// "suivant", cf. onPhaseNext), contre un clic trop rapide : `{ title,
// message, warnings }` — `warnings`, ce que le joueur laisse derrière lui
// (mise en place incomplète, aucun mouvement, reconnaissances japonaises
// restantes) —, ou `null` (modale fermée).
const phaseConfirm = ref(null)
let phaseConfirmed = false
/** "Confirmer" : la phase (ou le tour) change. */
function confirmPhaseNext() {
  phaseConfirm.value = null
  phaseConfirmed = true
  onPhaseNext()
}

/** Reconnaissances que le moteur peut encore faire dans sa phase en cours
 *  (cf. `continueEngineRecon`) — 0 hors de cette phase. */
function pendingEngineRecons() {
  if (!reconPhaseOf(moduleRules.autoMoveSide) || !searchBagLeft()) return 0
  return openReconChecks(moduleRules.autoMoveSide).length
}

/** Le camp joueur (celui que le moteur ne joue pas, cf.
 *  `moduleRules.autoMoveSide`) termine-t-il sa phase Mouvement sans avoir
 *  rien bougé ? */
function endsMovementUnmoved() {
  const side = turnInfo.value.activeSideKey
  if (phase.value !== 0 || !moduleRules.autoMoveSide || !side || side === moduleRules.autoMoveSide) return false
  return !counters.value.some((counter) => movedThisTurnIds.value.has(String(counter.id)) && sideOfCounter(counter) === side)
}

/** Confirmation du changement de phase en cours (cf. `phaseConfirm`). */
function phaseChangeConfirmation() {
  const warnings = []
  if (phase.value === PHASE_SETUP) {
    const setup = moduleRules.setupCount(counters.value)
    if (setup && setup.count < setup.total) warnings.push(t('phaseConfirm.setupShort', { count: setup.count, total: setup.total }))
  }
  if (endsMovementUnmoved()) warnings.push(t('phaseConfirm.noMove'))
  // Pions que la fin des Mouvements va retirer (cf. `removeAtMovementEnd`),
  // camp par camp — ceux du moteur compris.
  if (endsAllMovements()) {
    const lostBySide = new Map()
    for (const id of moduleRules.movementEndRemovals(counters.value)) {
      const side = sideOfCounter(counterDefinition(id))
      lostBySide.set(side, (lostBySide.get(side) ?? 0) + 1)
    }
    for (const [side, lost] of lostBySide) warnings.push(t('phaseConfirm.movementEndRemovals', { side: sideLabel(side), n: lost }, lost))
  }
  const recons = pendingEngineRecons()
  if (recons > 0) warnings.push(t('phaseConfirm.recons', { n: recons }, recons))
  // Hex de reco désignés à deux joueurs, sans décollage (cf. `launchDuelRecon`).
  const grounded = duelReconActive.value && !duelReconDone.value ? duelReconCenters.value.length : 0
  if (grounded > 0) warnings.push(t('phaseConfirm.duelRecon', { n: grounded }, grounded))
  // … ou aucun, sans y avoir renoncé ("Annuler les vols", cf. `askCancelFlights`).
  else if (duelReconActive.value && !duelReconDone.value && duelReconCarriers.value.length) warnings.push(t('phaseConfirm.duelReconNone'))
  return { title: nextLabel.value ?? t('turnTracker.nextTurn'), message: nextPhaseMessage(), warnings }
}

/** Question de la confirmation : la phase où mène le bouton "suivant" (cf.
 *  `nextPhaseOf`) et le camp qui la jouera — « Passer à la phase X du joueur
 *  Y ? » —, précédée du nouveau tour s'il change. Camp encore inconnu (ordre
 *  tiré au dé au début du créneau) : la phase seule. Hors mode Assisté (pas
 *  de phases) : le camp seul. */
function nextPhaseMessage() {
  const step = turnTrackerRef.value?.currentStep ?? 0
  const next = phase.value != null ? nextPhaseOf() : { phaseStep: null, nextStep: true }
  const side = next.nextStep ? sideOfStep(trackConfig, step + 1, turnTrackerRef.value?.rollOrders) : turnInfo.value.activeSideKey
  const turn = next.nextStep ? turnOfStep(trackConfig, step + 1) : null
  const params = { phase: phaseName(next.phaseStep), side: side ? sideLabel(side) : '' }
  const question = next.phaseStep == null
    ? t(side ? 'phaseConfirm.nextSide' : 'phaseConfirm.endTurn', params)
    : t(side ? 'phaseConfirm.next' : 'phaseConfirm.nextRolled', params)
  return turn != null && turn !== turnInfo.value.turn ? `${t('phaseConfirm.turn', { turn })} — ${question}` : question
}

/** Le "suivant" en cours laisse-t-il la main au même camp ? À deux joueurs,
 *  l'initiative change à chaque tour : le camp qui finit un tour commence
 *  souvent le suivant (cf. lib/turnTrack.js, ordre des créneaux). */
function keepsHand() {
  const next = phase.value != null ? nextPhaseOf() : { nextStep: true }
  if (!next.nextStep) return true
  const step = turnTrackerRef.value?.currentStep ?? 0
  const side = sideOfStep(trackConfig, step + 1, turnTrackerRef.value?.rollOrders)
  return !!side && side === turnInfo.value.activeSideKey
}
/** À deux joueurs, pas joué par le même camp que le précédent — à un
 *  nouveau tour, celui qui finissait l'autre a l'initiative et joue en
 *  premier (cf. `keepsHand`) : `{ newTurn }`, ou `null`. Un bandeau le dit
 *  au joueur toute la phase : sinon, rien ne change à l'écran et il croit
 *  son clic perdu — à moins qu'il ne le ferme (cf. `handKeptClosed`). */
const handKept = computed(() => {
  const step = turnInfo.value.step
  if (!props.duel || !(step > 0) || !isLocalTurn.value || handoverSide.value || isReplaying.value || replayLocked.value || gameEnd.value) return null
  if (handKeptClosed.value === step || duelHaltOpen.value) return null
  if (sideOfStep(trackConfig, step - 1, turnTrackerRef.value?.rollOrders) !== turnInfo.value.activeSideKey) return null
  return { newTurn: turnOfStep(trackConfig, step) !== turnOfStep(trackConfig, step - 1) }
})
// Pas de la piste où le joueur a fermé ce bandeau (sa croix) : il ne revient
// qu'au pas suivant où il garde la main.
const handKeptClosed = ref(null)

/** Clic sur le bouton "suivant" de la ligne des phases (cf. TurnTracker.vue,
 *  évènement `phase-next`). Le changement de phase est refusé, et la modale
 *  d'avertissement ouverte, en phase Mouvement s'il reste des unités amies
 *  en surplus d'empilement sur un même hex (cf. lib/useAssisted.js::
 *  stackedHexes). Sinon, la décision de ce que fait réellement le clic reste
 *  à lib/useAssisted.js::advance. */
function onPhaseNext() {
  // Rejeu, partie terminée ou, en ligne, pas le tour de ce joueur (le
  // bouton est déjà désactivé dans ces cas, cf. `inputLocked`).
  if (inputLocked.value) return
  // Combat naval du tour pas encore joué (cf. `startNavalCombat`) : il se
  // lance (ou reprend), la phase attend — en ligne, chez l'autre joueur
  // aussi, le temps que ses batailles arrivent (cf. `navalCombatPending`).
  if (startNavalCombat()) { phaseConfirmed = false; return }
  if (navalCombatPending()) {
    phaseConfirmed = false
    reconToast.value = { id: newUid(), text: t('naval.waitingOther') }
    return
  }
  const confirmed = phaseConfirmed
  phaseConfirmed = false
  // Fin de la mise en place : plus de pions que n'en permet le module (cf.
  // `moduleRules.setupCount`), refusé (trop peu : averti à la confirmation).
  if (phase.value === PHASE_SETUP) {
    const setup = moduleRules.setupCount(counters.value)
    if (setup && setup.count > setup.total) {
      setupExcess.value = setup
      return
    }
  }
  if (phase.value === 0 && stackedHexes.value.length > 0) {
    showPhaseBlocked.value = true
    return
  }
  // Tout changement de phase ou de tour se confirme (cf. `phaseConfirm`) — à
  // deux joueurs, sauf quand le joueur garde la main (cf. `keepsHand`) sans
  // rien laisser derrière lui : un bandeau le lui dit (cf. `handKept`).
  if (!confirmed) {
    const confirmation = phaseChangeConfirmation()
    if (!props.duel || !keepsHand() || confirmation.warnings.length) {
      phaseConfirm.value = confirmation
      return
    }
  }
  // Fin des Mouvements de tous les camps : la règle du module retire
  // certains pions du jeu (cf. `removeAtMovementEnd`), avant que la piste
  // n'avance.
  if (endsAllMovements()) removeAtMovementEnd()
  const before = phase.value
  const stepBefore = turnTrackerRef.value?.currentStep
  advance()
  // Piste à phases entremêlées (cf. lib/turnTrack.js) : "suivant" change de
  // PAS, et la nouvelle phase vient avec lui — déjà journalisée par
  // l'entrée `turn` (cf. onTurnChange).
  if (turnTrackerRef.value?.currentStep !== stepBefore) return
  // Journal : on enregistre le passage à une nouvelle phase du même pas
  // (entrée `phase`, rejouée par applyReplayEntry -> useAssisted.js::
  // setPhase). Le retour à la première phase après un changement de camp n'a
  // pas besoin d'entrée propre : il accompagne toujours un changement de
  // tour, déjà journalisé (cf. onTurnChange), et la phase de départ y est
  // recalculée d'office (cf. useAssisted.js::startSidePhase, watcher de
  // `currentStep`, synchrone — d'où `phase` déjà à jour ici).
  if (phase.value != null && phase.value !== before) {
    log('phase', t('log.phase', { name: phaseName(phase.value) }), { phase: phase.value, step: turnInfo.value.step })
    // Multijoueur : les autres joueurs suivent la phase (cf. applyRemotePhase).
    emit('phase', { phase: phase.value, step: turnInfo.value.step })
  }
}

/** Le "suivant" en cours clôt-il les Mouvements de TOUS les camps du tour ?
 *  Piste à phases entremêlées : on quitte le dernier créneau de Mouvement
 *  du tour (celui du camp qui bouge en second, selon l'initiative). Sinon,
 *  chaque camp jouant toutes ses phases : la phase de Mouvement du dernier
 *  camp du tour. */
function endsAllMovements() {
  if (phase.value !== 0) return false
  const tracker = turnTrackerRef.value
  const slot = tracker?.currentSlot
  if (!slot) return !!tracker?.isLastSideOfTurn
  const next = tracker.nextSlot
  return !next || next.turn !== slot.turn || next.phase !== slot.phase
}

/** Fin des Mouvements du tour (cf. onPhaseNext, `endsAllMovements`) : les
 *  pions que la règle du module retire alors du jeu (cf.
 *  `moduleRules.movementEndRemovals` — les leurres au contact d'une task
 *  force ennemie, à la mer de Corail), chacun inscrit au journal (entrée
 *  `eliminate`), d'où le rejeu et les autres joueurs le reprennent. */
function removeAtMovementEnd() {
  for (const id of moduleRules.movementEndRemovals(counters.value)) eliminateCounter(id, t('log.dummyContact'))
}

/** Multijoueur : un autre joueur a changé de phase (cf. RoomLobby.vue,
 *  évènement `game:phase`). Ignoré s'il vise un autre pas que le pas
 *  courant (message arrivé en retard). Pas de journalisation ici : l'entrée
 *  `phase` arrive par le journal partagé (cf. applyRemoteEntry). */
function applyRemotePhase(newPhase, step) {
  if (step !== turnTrackerRef.value?.currentStep || newPhase === phase.value) return
  setPhase(newPhase)
}

const selectedCounterId = ref(null)

// Changement de pas de la piste (piste à phases entremêlées : on passe du
// Mouvement d'un camp à celui de l'autre SANS changer de phase) : un pion
// que le nouveau camp actif ne contrôle pas est désélectionné.
watch(() => turnInfo.value.step, () => {
  const selected = counters.value.find((counter) => counter.id === selectedCounterId.value)
  if (selected && !canControl(selected)) selectedCounterId.value = null
})

// Sortie de la phase de Mouvement : un pion resté sélectionné est
// désélectionné — plus aucun pion ne bouge.
watch(phase, (newPhase) => {
  if (newPhase != null && newPhase > 0) selectedCounterId.value = null
  // Les déplacements de la phase qui s'achève sont acquis : plus rien à
  // annuler (cf. `moveHistory`).
  moveHistory.value = []
  // Tout changement de phase désélectionne un renfort choisi dans le
  // panneau : il n'est peut-être plus plaçable dans la nouvelle phase (cf.
  // lib/useAssisted.js::canPlaceReinforcementNow).
  selectedReinforcementId.value = null
})

// Lancement de la partie : phase de départ du camp actif (cf.
// lib/useAssisted.js::startSidePhase). Au montage, et pas plus tôt :
// TurnTracker.vue (camp actif, tour courant) doit déjà être monté.
onMounted(() => {
  initPhase()
  if (props.module.turnTrack) initialTurnEntry = turnEntryOf(turnInfo.value)
  if (props.online) startSharedJournal(props.initialJournal)
  // État de la partie côté serveur — pas, phase, fin de partie (cf.
  // applyServerState). En solo/démo, les props valent leurs défauts : sans
  // effet.
  applyServerState({
    turnStep: props.initialTurnStep, phase: props.initialPhase, loser: props.initialLoser, revealed: props.initialRevealed,
  })
  // En ligne à deux joueurs, pendant la mise en place : le panneau s'ouvre
  // sur les task forces du joueur (cf. `startOwnTurn`).
  if (props.online && props.duel && phase.value === PHASE_SETUP) openTab.value = props.localSide || null
  // Partie relancée avec les réglages d'une sauvegarde (cf. DemoPlay.vue) :
  // on rejoue maintenant le journal mis de côté — APRÈS `initPhase`, que le
  // rejeu doit pouvoir corriger. Jamais en ligne (la reprise en attente
  // appartient à une partie locale).
  if (!props.online) journalRef.value?.resumePending()
})

/** En ligne : rejoue d'un coup le journal partagé `list` déjà enregistré par
 *  le serveur (rechargement de la page, reconnexion) pour reconstituer la
 *  partie — positions, éliminations, phase, MP... Le plateau est
 *  d'abord remis au déploiement (cf. onJournalLoaded), donc tout ce que ce
 *  navigateur aurait de plus que le serveur est abandonné. Partie qui
 *  démarre (journal vide) : propose son déploiement au serveur ; seul le
 *  PREMIER proposé est retenu et appliqué chez tous les joueurs (cf.
 *  RoomLobby.vue::onDeploy), pour que les unités tirées au hasard dans leur
 *  zone de départ soient au même endroit pour tout le monde. */
function startSharedJournal(list) {
  if (list.length) {
    journalRef.value?.loadShared(list.map(withText))
    fastForwardReplay()
  } else {
    // Déploiement ET tour de départ (cf. `initialTurnEntry`), retenus ou
    // rejetés ensemble par le serveur (premier arrivé).
    const time = new Date().toLocaleTimeString('fr-FR')
    emit('deploy', {
      setup: { uid: newUid(), t: time, kind: 'setup', text: t('log.deployment'), data: deploymentData() },
      turn: initialTurnEntry ? { uid: newUid(), t: time, ...initialTurnEntry } : null,
    })
  }
}

// Pions retirés de la carte via "Éliminé" (menu contextuel, cf.
// onCounterContextMenu plus bas) — id -> true. Un pion éliminé n'est ni sur
// la carte (counters) ni dans les renforts tant qu'il n'est pas explicitement
// "replacé" depuis le panneau "Unités éliminées" (EliminatedPanel.vue).
const eliminatedIds = ref(new Set())
const eliminatedCounters = computed(() =>
  [...eliminatedIds.value].map(counterDefinition).filter(Boolean)
)
// Pions retirés du jeu, un par retrait, dans l'ordre : `{ key, id, turn,
// time, hex, reason }` — tour (et heure de la piste), hex qu'il occupait,
// raison (ex. leurre démasqué). Montrés sous les unités éliminées (cf.
// EliminatedPanel.vue), en mode debug comme en mode normal ; refaits au
// rejeu par les entrées `eliminate`.
const removals = ref([])
const removalList = computed(() => removals.value.map((removal) => ({ ...removal, counter: counterDefinition(removal.id) }))
  .filter((removal) => removal.counter))

// --- Renforts : pions du module avec un hex d'entrée mais pas encore posés
// ni éliminés (typiquement arrivée tour 2+) — cf. ReinforcementsPanel.vue.
// Entrée en jeu SELON LE MODE (cf. lib/useAssisted.js::draggable) : en mode
// Libre, glissés sur la carte comme le déplacement d'un pion existant
// (onCounterDragStart / onMapDrop plus bas) ; en mode Assisté, uniquement
// par clic (onReinforcementSelect puis onHex, cf. plus bas — le glisser est
// désactivé pour laisser le clic comme seul chemin). Toujours possible, dans
// les deux modes, via le menu contextuel "Replacer le pion" (ils y
// retournent alors).
const placedIds = computed(() => new Set(counters.value.map((counter) => String(counter.id))))

/** Retire `id` de la carte et le range dans les "Unités éliminées". Commun
 *  au jeu (cf. `eliminateCounter`) et au rejeu du journal. `info` (`{
 *  turn, time, hex, reason }`, cf. `removalInfo`) : ce que le journal en a
 *  gardé — à défaut (journal plus ancien), le tour et l'hex du moment. */
function noteElimination(id, info = {}) {
  const key = String(id)
  const here = removalInfo(id)
  const counterIndex = counters.value.findIndex((counter) => String(counter.id) === key)
  if (counterIndex !== -1) counters.value.splice(counterIndex, 1)
  eliminatedIds.value = new Set(eliminatedIds.value).add(key)
  removals.value = [...removals.value, { key: newUid(), id: key, turn: info.turn ?? here.turn, time: info.time ?? here.time,
    hex: info.hex ?? here.hex, reason: info.reason ?? null }]
}
/** Tour (et heure de la piste) en cours, et hex qu'occupe le pion `id`
 *  (`null` hors carte). Le tour se lit sur la piste elle-même : à jour même
 *  au rejeu. */
function removalInfo(id) {
  const counter = counters.value.find((other) => String(other.id) === String(id))
  return {
    turn: turnTrackerRef.value?.currentTurn ?? turnInfo.value.turn,
    time: turnTrackerRef.value?.currentTurnInfo?.time ?? null,
    hex: counter && counter.col != null ? hexId(counter.col + 1, counter.row) : null,
  }
}

const reinforcements = computed(() =>
  allCounters.value
    .filter((counter) => counter.setup && !placedIds.value.has(String(counter.id)) && !eliminatedIds.value.has(String(counter.id)))
)

// --- Double aveugle (deux joueurs sur cet écran, prop `duel`) : seul le
// camp du joueur devant l'écran (`viewSide`) se voit — ses pions, son
// onglet de renforts, ses entrées du journal, ses unités éliminées — ;
// ceux de l'adversaire sont cachés (cf. `hiddenSide`). À chaque changement
// du camp actif, un écran de passage couvre tout jusqu'à ce que le joueur
// suivant le confirme (cf. `handoverSide`). Le mode debug montre tout.
// En ligne (un navigateur par joueur, cf. RoomLobby.vue), chacun voit son
// camp (`localSide`) d'un bout à l'autre : ni écran de passage, ni mode debug
// (case absente de la barre d'outils) qui dévoilerait l'adversaire.
const viewSide = ref(props.online && props.duel ? props.localSide || null : null)
const blindView = computed(() => props.duel && !debug.value)
/** Camp qui doit prendre l'écran (écran de passage), ou `null` — jamais
 *  pendant un rejeu (cf. `replayLocked`) : seul compte le camp actif à sa
 *  fin. Pendant une pause de fin de Mouvement, le camp qui doit encore
 *  cliquer « Continuer » (cf. `haltSide`). */
const handoverSide = computed(() => {
  const side = haltSide.value ?? turnInfo.value.activeSideKey
  if (!props.duel || props.online || !side || side === viewSide.value || isReplaying.value
    || (replayEntries.value.length > 0 && replayIndex.value < replayEntries.value.length)) return null
  return side
})
/** Le joueur suivant a pris l'écran : ses forces s'affichent — et, à la
 *  mise en place, son panneau de renforts s'ouvre. */
function takeOverScreen() {
  viewSide.value = handoverSide.value
  startOwnTurn(viewSide.value)
}
/** Début du tour du camp `side` devant l'écran : à la mise en place, son
 *  panneau de renforts s'ouvre ; une modale résume ce qu'il a subi pendant
 *  le tour adverse — contacts pris par l'adversaire (cf. `checkDuelContact`)
 *  et task forces que ses reconnaissances ont survolées (cf. `isScouted`) —,
 *  une fois par pas (cf. `recapStep`), et, sur cet écran, les task forces que
 *  l'adversaire a mises sur la carte depuis (cf. `showsAnnouncedTo`).
 *  `modal: false` : ce résumé est seulement renvoyé, une autre modale le
 *  montre (cf. `yourTurn`). */
function startOwnTurn(side, { modal = true } = {}) {
  if (phase.value === PHASE_SETUP) openTab.value = side
  const step = turnInfo.value.step
  const fresh = recapStep[side] !== step
  recapStep[side] = step
  const contacts = fresh ? contactsSufferedBy(side) : []
  const scouted = fresh ? reconsSufferedBy(side) : []
  const shows = props.online ? [] : showsAnnouncedTo(side)
  const lines = [...contacts, ...scouted, ...shows]
  if (modal && lines.length) {
    const title = contacts.length ? 'duel.contactTitle' : scouted.length ? 'duel.scoutedTitle' : 'duel.shownTitle'
    duelContactModal.value = { title: t(title), lines }
  }
  return lines
}
// Camp -> pas de la piste où son joueur a eu le résumé du tour adverse (cf.
// `startOwnTurn`) : une pause de fin de Mouvement le fait passer devant
// l'écran deux fois au même pas.
let recapStep = {}
// En ligne, la main revient au joueur de ce navigateur quand l'adversaire a
// fini (cf. RoomLobby.vue, `game:turn`) : une modale « À vous de jouer » le
// lui annonce (`yourTurn`), avec, en double aveugle, le même début de tour
// qu'après l'écran de passage — sauf en reconstituant la partie au
// chargement (rejeu du journal partagé, cf. `startSharedJournal`), ni au
// premier camp de la partie (aucun camp avant lui). Quand il rend la main,
// son panneau de renforts, ouvert pour la mise en place, se referme : plus
// rien n'en sort ensuite. Une pause de fin de Mouvement en cours (cf.
// `duelHalt`) la fait attendre jusqu'à ce qu'elle soit levée (cf.
// `yourTurnHeld`).
const yourTurn = ref(null) // { lines } — ce qu'il a subi pendant le tour adverse
const yourTurnButton = ref(null)
const yourTurnHeld = ref(null) // { lines } — en attente de la fin de la pause
watch(() => [turnInfo.value.step, turnInfo.value.activeSideKey], ([, side], [, previousSide]) => {
  if (!props.online || !props.localSide || isReplaying.value || replayLocked.value) return
  const mine = side === props.localSide
  if (mine && previousSide && previousSide !== props.localSide) {
    const lines = props.duel ? startOwnTurn(side, { modal: false }) : []
    if (duelHaltOpen.value) yourTurnHeld.value = { lines }
    else showYourTurn({ lines })
  } else if (props.duel && mine) startOwnTurn(side)
  else if (props.duel && openTab.value === props.localSide) openTab.value = null
})
/** Modale « À vous de jouer » (cf. `yourTurn`), bouton prêt au clavier. */
function showYourTurn(value) {
  yourTurn.value = value
  nextTick(() => yourTurnButton.value?.focus())
}
// Onglet en arrière-plan : son titre annonce aussi que la main est revenue,
// jusqu'à la fermeture de la modale.
let titleBeforeTurn = null
watch(yourTurn, (value) => {
  if (value && document.hidden && titleBeforeTurn == null) {
    titleBeforeTurn = document.title
    document.title = `● ${t('online.yourTurnTitle')} — ${titleBeforeTurn}`
  } else if (!value && titleBeforeTurn != null) {
    document.title = titleBeforeTurn
    titleBeforeTurn = null
  }
})

// --- Contacts à deux joueurs : une task force qui arrive au contact d'une
// task force ennemie (même hex, ou adjacente sans barrière entre elles, cf.
// `moduleRules.inContact`) la découvre — une modale le signale, et le pion
// ennemi apparaît sur la carte de son joueur (cf. `isShownCounter`)
// jusqu'au premier tour de nuit qui suit (cf. `seenBy`) ; le joueur peut
// poursuivre son mouvement. Le contact est réciproque : l'adversaire voit
// lui aussi la task force venue à son contact, et une modale le lui
// signale au début de son tour suivant (cf. `takeOverScreen`). Inscrit au
// journal (entrée `contact`), d'où le rejeu le reprend.
// Camp -> { id de task force ennemie : tour du contact }.
const duelSeen = ref({})
// Contacts de la partie, dans l'ordre : `{ step, turn, side, unitId, ids,
// hex }` — la task force `unitId`, du camp `side`, est venue au contact des
// task forces ennemies `ids`, au pas `step` de la piste.
const duelContacts = ref([])
// Modale d'un contact, ou de ce qu'a subi le joueur pendant le tour adverse
// (cf. `takeOverScreen`) : { title, lines } | null.
const duelContactModal = ref(null)
// Tours de nuit de la piste (`turnTrack.periods` de style "night").
const nightTurns = nightTurnsOf(props.module.turnTrack)
/** Une nuit a-t-elle commencé depuis le tour `turn`, jusqu'au tour en
 *  cours (cf. shared/duelRules.js::nightSince) ? */
const nightSince = (turn) => nightFellSince(turn, turnInfo.value.turn, nightTurns)
/** Le camp `side` voit-il encore la task force ennemie `id`, découverte au
 *  contact (cf. `nightSince`) ? */
function seenBy(side, id) {
  const since = duelSeen.value[side]?.[String(id)]
  return since != null && !nightSince(since)
}
/** Le contact `contact` (cf. `duelContacts`) : chaque camp voit désormais
 *  l'autre — en jeu comme au rejeu. Arbitré par le serveur (en ligne), il
 *  porte la position de ce qu'il dévoile (`positions`, id -> `{ col, row }`)
 *  : les task forces adverses découvertes apparaissent là. */
function applyDuelContact(contact) {
  const other = sideOfCounter(counterDefinition(contact.ids[0]))
  duelSeen.value = {
    ...duelSeen.value,
    [contact.side]: { ...duelSeen.value[contact.side], ...Object.fromEntries(contact.ids.map((id) => [id, contact.turn])) },
    [other]: { ...duelSeen.value[other], [contact.unitId]: contact.turn },
  }
  duelContacts.value = [...duelContacts.value, contact]
  for (const [id, at] of Object.entries(contact.positions ?? {})) {
    if (sideOfCounter(counterDefinition(id)) !== props.localSide) revealCounter(id, at)
  }
}
/** En ligne, pion adverse que le serveur dévoile en `{ col, row }` (contact,
 *  cf. `applyDuelContact` ; reconnexion, cf. `applyServerState`) : ce
 *  navigateur ne connaît des forces adverses que ce qu'on lui en montre. */
function revealCounter(id, { col, row }) {
  const counter = counters.value.find((other) => String(other.id) === String(id))
  if (counter) {
    counter.col = col; counter.row = row
    return
  }
  const definition = counterDefinition(id)
  if (definition) counters.value.push({ ...definition, col, row })
}
/** Une task force et son camp : "TF 3 (Japonais)". */
function fleetLabel(id) {
  const counter = counterDefinition(id)
  return `${counter?.name ?? id} (${sideLabel(sideOfCounter(counter))})`
}
/** Textes du contact `contact` : sa ligne de journal (`log`), et la modale
 *  du joueur qui l'a pris (`found`). */
function contactTexts(contact) {
  const enemies = contact.ids.map(fleetLabel).join(', ')
  return {
    log: t('log.duelContact', { unit: fleetLabel(contact.unitId), enemies, hex: contact.hex }),
    found: t('duel.contactFound', { unit: counterDefinition(contact.unitId)?.name ?? contact.unitId, enemies, hex: contact.hex }),
  }
}
/** La task force `counter` vient de bouger (cf. `stepCounter`) : au
 *  contact de task forces ennemies qu'elle ne voyait pas encore — ou qui ne
 *  la voyaient pas, mise sur la carte (cf. `showDuelPiece`) ? En ligne,
 *  c'est le serveur qui le dit (cf. server/src/duel.js, `applyRemoteEntry`) :
 *  ce navigateur ignore où sont les task forces adverses. */
function checkDuelContact(counter) {
  if (!props.duel || props.online || !isDuelPiece(counter)) return
  const side = sideOfCounter(counter)
  const ids = counters.value.filter((other) => isDuelPiece(other) && sideOfCounter(other) !== side
    && (!seenBy(side, other.id) || !seenBy(sideOfCounter(other), counter.id)) && moduleRules.inContact(counter, other))
    .map((other) => String(other.id))
  if (!ids.length) return
  const hex = hexId(counter.col + 1, counter.row)
  const contact = { step: turnTrackerRef.value?.currentStep ?? 0, turn: turnInfo.value.turn, side, unitId: String(counter.id), ids, hex }
  applyDuelContact(contact)
  const texts = contactTexts(contact)
  log('contact', texts.log, contact)
  duelContactModal.value = { title: t('duel.contactTitle'), lines: [texts.found] }
}
/** Pas de la piste joués par l'adversaire depuis le dernier pas du camp
 *  `side` : `(pas) => vrai` pour ceux-là. */
function enemyStepsSince(side) {
  const step = turnTrackerRef.value?.currentStep ?? 0
  let last = step - 1
  while (last >= 0 && sideOfStep(trackConfig, last, turnTrackerRef.value?.rollOrders) !== side) last--
  return (at) => at > last && at < step
}
/** Contacts que l'adversaire a pris avec le camp `side` depuis le dernier
 *  pas de ce camp (cf. `takeOverScreen`) : une ligne par contact. */
function contactsSufferedBy(side) {
  const during = enemyStepsSince(side)
  return duelContacts.value.filter((contact) => contact.side !== side && during(contact.step))
    .map((contact) => t('duel.contactSuffered', { enemy: fleetLabel(contact.unitId),
      units: contact.ids.map((id) => counterDefinition(id)?.name ?? id).join(', '), hex: contact.hex }))
}
/** Task forces du camp `side` survolées par les reconnaissances adverses
 *  depuis le dernier pas de ce camp (cf. `takeOverScreen`, `duelRecons`),
 *  sans rien du résultat : une ligne, ou aucune. */
function reconsSufferedBy(side) {
  const during = enemyStepsSince(side)
  const recons = duelRecons.value.filter((recon) => recon.side !== side && during(recon.step))
  const ids = [...new Set(recons.flatMap(scoutedFleetsOf))]
  if (!ids.length) return []
  const hexes = Object.assign({}, ...recons.map((recon) => recon.hexes ?? {}))
  return [t('duel.scoutedSuffered', { units: unitsWithHexes(ids, hexes) }, ids.length)]
}
/** Camp adverse de `side`. */
const enemySideOf = (side) => Object.keys(props.module.sides ?? {}).find((key) => key !== side) ?? null
/** Task forces survolées par la reconnaissance `recon`. */
const scoutedFleetsOf = (recon) => [...new Set((recon.zones ?? []).flatMap((zone) => zone.fleets ?? []))]
/** « TF 1 (1001), TF 3 (1203) » : les task forces `ids`, avec l'hex où une
 *  reconnaissance ennemie les a survolées (`hexes`) quand il est connu. */
const unitsWithHexes = (ids, hexes) => ids.map((id) => {
  const name = counterDefinition(id)?.name ?? id
  return hexes?.[id] ? `${name} (${hexes[id]})` : name
}).join(', ')
/** Reconnaissance vue de sa cible (en ligne, cf. server/src/duel.js::recon) :
 *  ses task forces survolées, sans les hex de reco du chercheur. */
const isScoutedEntry = (entry) => entry.kind === 'duelRecon' && !entry.data?.zones?.some((zone) => zone.col != null)
/** Texte du journal de la cible d'une reconnaissance (`by`) : ses task
 *  forces survolées (`fleets`), et où (`hexes`). */
const scoutedText = ({ by, fleets, hexes }) => t('log.duelScouted', { side: sideLabel(by), units: unitsWithHexes(fleets, hexes) }, fleets.length)

// --- Pauses de fin de Mouvement à deux joueurs (`duel.pauses` du scénario,
// cf. shared/duelRules.js, « Pauses de fin de Mouvement ») : une fois les
// Mouvements des deux camps finis, le pas suivant s'ouvre sur le combat
// naval (task forces au contact), puis sur les raids (pions "Sighted" de la
// reconnaissance du tour précédent). Chacune dans un panneau qui laisse la
// carte au joueur — survol, « Mettre sur la carte » (cf. `duelShowItem`) —
// mais fige la partie (cf. `inputLocked`) jusqu'à ce que les DEUX joueurs
// aient cliqué « Continuer ». En ligne, le serveur les ouvre et les lève
// (cf. server/src/duel.js::pauseAfter, rooms.js::recordReady) ; sur cet
// écran, ce navigateur (cf. `openDuelHalt`), et chaque joueur clique devant
// l'écran — celui qui y est d'abord, l'autre après l'écran de passage (cf.
// `haltSide`). Inscrites au journal (entrées `duelHalt`, `duelReady`), d'où
// le rejeu les reprend.
const duelPauses = props.duel ? scenario?.duel?.pauses ?? null : null
const duelSides = Object.keys(props.module.sides ?? {})
// Dernière pause ouverte, gardée une fois levée (cf. `sightingGone`) : `{
// step, turn, items: [{ kind: 'combat' | 'raids', battles?, ready: [camp] }]
// }`, ou `null`.
const duelHalt = ref(null)
/** Pause en cours — la première qui attend encore un joueur —, ou `null`. */
const haltItem = computed(() => {
  const halt = duelHalt.value
  if (!halt || halt.step !== turnInfo.value.step) return null
  return halt.items.find((item) => duelSides.some((side) => !item.ready.includes(side))) ?? null
})
const duelHaltOpen = computed(() => !!haltItem.value)
const haltTitle = computed(() => (haltItem.value ? t(haltItem.value.kind === 'combat' ? 'duelHalt.combatTitle' : 'duelHalt.raidsTitle') : ''))
/** Sur cet écran : le camp qui doit cliquer « Continuer » — celui qui est
 *  devant l'écran d'abord, puis l'autre (cf. `handoverSide`). */
const haltSide = computed(() => {
  const item = haltItem.value
  if (!item || props.online) return null
  const waiting = duelSides.filter((side) => !item.ready.includes(side))
  return waiting.includes(viewSide.value) ? viewSide.value : waiting[0] ?? null
})
/** En ligne : le joueur de ce navigateur a-t-il déjà cliqué « Continuer » ? */
const haltDone = computed(() => !!props.online && !!haltItem.value?.ready.includes(props.localSide))
// La main revient au joueur une fois la pause levée (cf. `yourTurnHeld`).
watch(duelHaltOpen, (open) => {
  if (open || !yourTurnHeld.value) return
  showYourTurn(yourTurnHeld.value)
  yourTurnHeld.value = null
})

/** Pauses de l'arrivée au pas `step` (cf. shared/duelRules.js::pausesAfter)
 *  — données de l'entrée `duelHalt` du journal, ou `null`. Les task forces
 *  des deux camps sont sur cet écran ; les pions "Sighted", dans les
 *  reconnaissances (cf. `duelRecons`). */
function duelHaltAt(step) {
  if (!duelPauses) return null
  const pieces = counters.value.filter((counter) => isDuelPiece(counter) && !eliminatedIds.value.has(String(counter.id)))
    .map((counter) => ({ id: String(counter.id), side: sideOfCounter(counter), col: counter.col, row: counter.row }))
  const items = pausesAfter(trackConfig, step - 1, {
    pauses: duelPauses,
    movementPhase: MOVEMENT_PHASE,
    pieces,
    touching: (a, b) => moduleRules.inContact(a, b),
    sighted: (turn) => duelRecons.value.some((recon) => recon.turn === turn && recon.zones.some((zone) => zone.markers?.length)),
  })
  return items.length ? { step, turn: turnOfStep(trackConfig, step), items, track: TRACK_VERSION } : null
}
/** Sur cet écran, arrivée au pas `step` : ses pauses s'ouvrent, s'il y en a. */
function openDuelHalt(step) {
  const halt = duelHaltAt(step)
  if (!halt) return
  applyDuelHalt(halt)
  log('duelHalt', duelHaltText(halt), halt)
}
/** Les pauses `halt` s'ouvrent — en jeu comme au rejeu. */
function applyDuelHalt(halt) {
  duelHalt.value = { ...halt, items: halt.items.map((item) => ({ ...item, ready: [] })) }
}
/** Le camp `side` a cliqué « Continuer » sur la pause `kind` du pas `step`. */
function applyDuelReady({ step, kind, side }) {
  const halt = duelHalt.value
  if (halt?.step !== step) return
  duelHalt.value = { ...halt, items: halt.items.map((item) => (item.kind === kind && !item.ready.includes(side)
    ? { ...item, ready: [...item.ready, side] } : item)) }
}
/** « Continuer » : le joueur devant l'écran lève la pause en cours de son
 *  côté — en ligne, le serveur le dit aux deux camps (entrée `duelReady`). */
function continueDuelHalt() {
  const item = haltItem.value
  const side = props.online ? props.localSide : haltSide.value
  if (!item || !side || item.ready.includes(side) || actionsLocked.value) return
  const ready = { step: duelHalt.value.step, kind: item.kind, side, track: TRACK_VERSION }
  if (props.online) {
    emit('ready', ready)
    return
  }
  applyDuelReady(ready)
  log('duelReady', t('log.duelReady', { side: sideLabel(side) }), ready)
}
/** Ligne de journal des pauses `halt`. */
function duelHaltText(halt) {
  return halt.items.map((item) => (item.kind === 'combat'
    ? t('log.duelCombat', { hexes: item.battles.map((battle) => battle.join(', ')).join(' ; ') })
    : t('log.duelRaids'))).join(' — ')
}
/** Pas de la piste qui suit les Mouvements du tour `turn` — celui de ses
 *  pauses (cf. shared/duelRules.js::endsMovements) —, ou `null`. */
function pauseStepOf(turn) {
  const offset = setupSteps(trackConfig)
  const rank = (trackConfig?.slots ?? []).findIndex((slot, index) => slot.turn === turn
    && endsMovements(trackConfig, index + offset, MOVEMENT_PHASE))
  return rank === -1 ? null : rank + offset + 1
}

// --- « Mettre sur la carte » (deux joueurs, clic droit sur une de ses task
// forces, cf. `duelShowItem`) : son joueur la montre à l'adversaire, qui la
// voit — et la voit bouger — jusqu'à la nuit suivante, comme au contact (cf.
// `seenBy`) ; à tout moment après la mise en place, même hors de son tour ou
// pendant une pause. En ligne, le serveur la transmet à l'adversaire,
// position comprise (cf. server/src/duel.js::show), et un message l'en
// avertit ; sur cet écran, le résumé de son tour suivant (cf.
// `startOwnTurn`). Inscrit au journal (entrée `duelShown`), d'où le rejeu le
// reprend.
// Task forces mises sur la carte, dans l'ordre : `{ step, turn, side,
// unitId, hex }`.
const duelShows = ref([])
// Camp -> nombre de `duelShows` déjà annoncés à son joueur (sur cet écran).
let showsAnnounced = {}
/** Entrée « Mettre sur la carte » du menu du pion `id` : une task force du
 *  joueur devant l'écran, que l'adversaire ne voit pas déjà — ou `null`. */
function duelShowItem(id) {
  if (!props.duel || actionsLocked.value || phase.value === PHASE_SETUP || handoverSide.value) return null
  const counter = counters.value.find((other) => String(other.id) === String(id))
  const side = sideOfCounter(counter)
  if (!isDuelPiece(counter) || !side || hiddenSide(side) || seenBy(enemySideOf(side), counter.id)) return null
  return { label: t('menu.showOnMap'), action: () => showDuelPiece(counter) }
}
/** « Mettre sur la carte » la task force `counter` (cf. `duelShowItem`). */
function showDuelPiece(counter) {
  if (props.online) {
    emit('show', { counterId: String(counter.id) })
    return
  }
  const shown = { step: turnTrackerRef.value?.currentStep ?? 0, turn: turnInfo.value.turn, side: sideOfCounter(counter),
    unitId: String(counter.id), hex: hexId(counter.col + 1, counter.row), track: TRACK_VERSION }
  applyDuelShown(shown)
  log('duelShown', shownText(shown), shown)
}
/** La task force `shown.unitId` est montrée à l'adversaire — en jeu comme
 *  au rejeu. En ligne, l'entrée porte sa position (`positions`) : elle
 *  apparaît là chez l'adversaire. */
function applyDuelShown(shown) {
  const other = enemySideOf(shown.side)
  duelSeen.value = { ...duelSeen.value, [other]: { ...duelSeen.value[other], [shown.unitId]: shown.turn } }
  duelShows.value = [...duelShows.value, shown]
  for (const [id, at] of Object.entries(shown.positions ?? {})) {
    if (sideOfCounter(counterDefinition(id)) !== props.localSide) revealCounter(id, at)
  }
  // Rejeu : rien de neuf à annoncer (cf. `showsAnnouncedTo`).
  if (isReplaying.value) for (const side of duelSides) showsAnnounced[side] = duelShows.value.length
}
/** Ligne de journal d'une task force mise sur la carte. */
const shownText = (shown) => t('log.duelShown', { unit: counterDefinition(shown.unitId)?.name ?? shown.unitId,
  side: sideLabel(shown.side), hex: shown.hex })
/** Task forces que l'adversaire du camp `side` a mises sur la carte depuis
 *  la dernière fois qu'on le lui a dit (cf. `startOwnTurn`) : une ligne
 *  chacune. */
function showsAnnouncedTo(side) {
  const fresh = duelShows.value.slice(showsAnnounced[side] ?? 0).filter((shown) => shown.side !== side)
  showsAnnounced[side] = duelShows.value.length
  return fresh.map((shown) => t('duel.shownSuffered', { side: sideLabel(shown.side),
    unit: counterDefinition(shown.unitId)?.name ?? shown.unitId, hex: shown.hex }))
}
/** Task force du joueur devant l'écran que l'adversaire voit — contact, ou
 *  mise sur la carte : bordure verte (cf. Counter.vue, `known`). */
const knownToEnemy = (counter) => props.duel && isDuelPiece(counter)
  && (!blindView.value || sideOfCounter(counter) === viewSide.value) && seenBy(enemySideOf(sideOfCounter(counter)), counter.id)

/** Ce camp est-il caché au joueur devant l'écran ? Tous, le temps de
 *  l'écran de passage. */
const hiddenSide = (side) => blindView.value && (!!handoverSide.value || side !== viewSide.value)
/** Pion visible du joueur devant l'écran : de son camp — un pion de
 *  repérage, du camp de l'unité qu'il suit. */
function isShownCounter(counter) {
  // Pion "Sighted" d'une reconnaissance à deux (cf. `launchDuelRecon`) :
  // sur la carte du camp qui l'a posé.
  if (counter.reconSide) return !hiddenSide(counter.reconSide)
  const owner = counter.attachedTo ? counters.value.find((other) => String(other.id) === counter.attachedTo) : counter
  // Task force ennemie découverte au contact (cf. `seenBy`) : sur la carte
  // du joueur qui l'a vue.
  return !hiddenSide(sideOfCounter(owner)) || (!handoverSide.value && !!owner && seenBy(viewSide.value, owner.id))
}
// Pions affichés sur la carte, dans les piles et leur fenêtre de survol —
// sans les pions "Sighted" d'une reconnaissance à deux qui ont fait leur
// temps (cf. `sightingGone`, mode debug compris).
const shownCounters = computed(() => {
  const current = counters.value.some((counter) => counter.reconSide)
    ? counters.value.filter((counter) => !counter.reconSide || !sightingGone(counter)) : counters.value
  return blindView.value ? current.filter(isShownCounter) : current
})
/** Le pion "Sighted" `marker` a-t-il fait son temps ? Si le tour qui suit
 *  sa pose a des raids (cf. `duelPauses`), il reste jusqu'à ce que les
 *  pauses de fin de Mouvement de ce tour-là soient levées — les raids le
 *  visent — ; sinon, jusqu'à la phase de Mouvement suivante (cf.
 *  `movedSince`). */
function sightingGone(marker) {
  const next = marker.placedTurn + 1
  if (marker.placedStep == null || !raidsAllowed(trackConfig, next, duelPauses?.raids)) return movedSince(marker)
  const pauseStep = pauseStepOf(next)
  const current = turnTrackerRef.value?.currentStep ?? 0
  if (pauseStep == null || current < pauseStep) return false
  // Au pas des pauses, une fois qu'elles sont levées — en ligne, une fois
  // aussi que le serveur les a annoncées.
  return current > pauseStep || (duelHalt.value?.step === pauseStep && !duelHaltOpen.value)
}
/** Une phase de Mouvement a-t-elle commencé depuis la pose du pion
 *  `marker` (son pas `placedStep` ; à défaut, son tour `placedTurn`) ? Ce
 *  qu'a vu une reconnaissance tombe ainsi d'une phase de Mouvement à
 *  l'autre — reste son triangle (cf. `duelSightingMarks`). */
function movedSince(marker) {
  if (marker.placedStep == null) return turnInfo.value.turn > marker.placedTurn
  const current = turnTrackerRef.value?.currentStep ?? 0
  for (let step = marker.placedStep + 1; step <= current; step++) {
    if (slotOfStep(trackConfig, step)?.phase === MOVEMENT_PHASE) return true
  }
  return false
}
/** Entrée du journal visible du joueur devant l'écran : celles d'un pion ou
 *  d'une composition de l'adversaire sont cachées ; la reconnaissance
 *  ennemie, vue de sa cible, ne se montre qu'à elle — et seulement si elle
 *  a survolé quelque chose. Les « Continuer » des pauses (cf.
 *  `continueDuelHalt`) ne se montrent jamais. */
function journalEntryVisible(entry) {
  if (entry.kind === 'duelReady') return false
  if (isScoutedEntry(entry) && !scoutedFleetsOf(entry.data).length) return false
  if (!blindView.value) return true
  const data = entry.data ?? {}
  const side = data.counterId != null ? sideOfCounter(counterDefinition(data.counterId))
    : entry.kind === 'alliedFleet' ? moduleRules.alliedFleetSide
    : isScoutedEntry(entry) ? enemySideOf(data.side)
    : entry.kind === 'duelRecon' || entry.kind === 'duelScouted' ? data.side : null
  return !side || !hiddenSide(side)
}
/** Couleur du camp d'une entrée du journal (cf. JournalPanel.vue,
 *  `entryColor`) : celui de son pion, de la reconnaissance ou du contact
 *  qu'elle rapporte, à défaut du pas où elle a été écrite (tour, phase) ;
 *  `null` sans camp (déploiement…). */
function journalEntryColor(entry) {
  const data = entry.data ?? {}
  const side = data.counterId != null ? sideOfCounter(counterDefinition(data.counterId))
    : entry.kind === 'alliedFleet' ? moduleRules.alliedFleetSide
    : entry.kind === 'duelScouted' ? data.by
    : entry.kind === 'duelRecon' || entry.kind === 'contact' || entry.kind === 'duelShown' ? data.side
    : entry.kind === 'duelHalt' ? null
    : entry.kind === 'gameover' ? data.loser
    : Number.isInteger(data.step) ? sideOfStep(trackConfig, data.step, turnTrackerRef.value?.rollOrders) : null
  return side && props.module.sides?.[side] ? sideColor(side) : null
}
const shownEliminated = computed(() => eliminatedCounters.value.filter((counter) => !hiddenSide(sideOfCounter(counter))))
// Trace de chaque task force affichée depuis le tour 1 (cf.
// `noteAutoMoveTrail`), toujours visible à deux joueurs : une couleur par
// task force — son rang parmi celles de son camp —, un rond entre deux
// tours (cf. lib/useDebug.js::trailShape).
const duelTrailLines = computed(() => {
  if (!props.duel) return []
  const centerOf = hexCenters(hexes.value)
  const ranks = new Map()
  for (const side of Object.keys(props.module.sides ?? {})) {
    const pieces = allCounters.value.filter((counter) => isDuelPiece(counter) && sideOfCounter(counter) === side)
    pieces.forEach((counter, index) => ranks.set(String(counter.id), { index, count: pieces.length }))
  }
  // Les siennes seulement : une task force ennemie découverte au contact ne
  // trahit pas son trajet.
  return shownCounters.value.filter((counter) => isDuelPiece(counter) && !hiddenSide(sideOfCounter(counter))).flatMap((counter) => {
    const trail = autoMoveTrails.value.get(String(counter.id))
    const rank = ranks.get(String(counter.id))
    return trail?.length && rank ? [{ id: counter.id, color: trailColor(rank.index, rank.count), ...trailShape(trail, centerOf) }] : []
  })
})
const shownRemovals = computed(() => removalList.value.filter((removal) => !hiddenSide(sideOfCounter(removal.counter))))
// Tour que voit le panneau des renforts (pions de tours à venir grisés) : à
// deux joueurs, aucun — toutes les task forces se posent à la mise en place
// (cf. `canEnterThisTurn`).
const panelTurn = computed(() => (props.duel ? Infinity : turnInfo.value.turn))
/** Couleur d'un camp (cf. `turnTrack.sides`). */
const sideColor = (side) => props.module.turnTrack?.sides?.[side]?.color ?? 'var(--c-brand)'

// Un onglet de renforts par camp déclaré dans module.sides (ex. {"ijn":
// ["ijn"], "usn": ["usn"]}) — chacun ne liste que les renforts des factions
// de son camp. Repli sur un onglet unique si le module n'a pas encore ce
// champ. Plus un onglet fixe "Unités éliminées", commun à tous les camps
// (regroupé par nationalité à l'intérieur) — sauf à deux joueurs (`duel`),
// qui n'ont ni combat ni tasse de recherche à suivre : ni lui ni celui de la
// tasse.
// Libellé de l'onglet d'un camp : "Renfort " + le nom du camp tel que la
// piste de tour l'affiche (`turnTrack.sides[side].label`, ex. "Renfort
// américains") — la clé brute du camp à défaut.
// Le module peut traduire l'intitulé complet (cf. son dictionnaire `i18n`) ;
// sinon, il est composé à partir du nom du camp traduit.
const sideTabLabel = (side) => {
  const frLabel = props.module.turnTrack?.sides?.[side]?.label
  const frTab = frLabel ? `Renfort ${frLabel.toLowerCase()}` : null
  const translated = mt(frTab)
  if (frTab && translated !== frTab) return translated
  const label = mt(frLabel) ?? side
  return t('tabs.sideReinforcements', { side: label.toLowerCase(), Side: label })
}
const sidePanelTabs = computed(() => {
  const sides = props.module.sides
  // Camp joué par le moteur (partie Assistée, cf. `runAutoMoves`) : personne
  // ne pose ses pions à la main, pas d'onglet de renforts pour lui.
  const engineSide = props.assisted ? moduleRules.autoMoveSide : null
  const base = !sides
    ? [{ key: 'reinforcements', label: t('tabs.reinforcements') }]
    // Onglet d'un camp : à sa couleur (cf. `turnTrack.sides`, SidePanel.vue).
    // Double aveugle : celui de l'adversaire est caché (cf. `hiddenSide`).
    : Object.keys(sides).filter((side) => side !== engineSide && !hiddenSide(side))
      .map((side) => ({ key: side, label: sideTabLabel(side), tone: props.module.turnTrack?.sides?.[side]?.color ?? null }))
  // Tasse de recherche du module (cf. SearchBagPanel.vue), s'il en a une :
  // toujours là, avec les chits retirés du jeu ; ce qui reste dans la
  // tasse est caché aux joueurs, montré en mode debug seulement.
  const searchBag = moduleRules.searchBag && !props.duel ? [{ key: 'searchBag', label: t('tabs.searchBag') }] : []
  // Unités éliminées : #e3e0db, tiré du papier et de l'encre du thème. À deux
  // joueurs, sans lui, le journal en prend la teinte : un fond neutre pour
  // les couleurs des camps de ses entrées (cf. `journalEntryColor`).
  const grey = 'color-mix(in srgb, var(--c-paper) 92%, var(--c-ink))'
  const eliminated = props.duel ? [] : [{ key: 'eliminated', label: t('tabs.eliminated'), tone: grey, lightTone: true }]
  return [...base, ...searchBag, ...eliminated,
    { key: 'journal', label: t('tabs.journal'), tone: props.duel ? grey : 'var(--c-gold)', lightTone: true }]
})
function reinforcementsForTab(key) {
  const sides = props.module.sides
  // Partie Assistée d'un module qui pose lui-même ses résultats de recherche
  // (`moduleRules.searchResults`, cf. `searchMarker`) : les marqueurs du
  // panneau (Detected!, Contact Lost...) ne servent qu'en partie Libre.
  // À deux joueurs : rien que les task forces de chaque camp.
  const shown = props.duel ? reinforcements.value.filter(isDuelPiece)
    : props.assisted && moduleRules.searchResults ? reinforcements.value.filter((counter) => counter.type !== 'marker')
    : reinforcements.value
  if (!sides) return shown
  const factions = sides[key] ?? []
  return shown.filter((counter) => factions.includes(counter.faction))
}
const openTab = ref(null)
const draggedCounterId = ref(null)

// --- Menu contextuel (clic droit) : "Replacer le pion" / "Éliminé" sur un
// pion posé sur la carte ; seulement "Replacer le pion" sur un pion déjà
// éliminé (panneau "Unités éliminées") ; aucun menu depuis le panneau de
// renforts (pas encore sur la carte, rien à replacer ou éliminer). Ni l'un
// ni l'autre, ni "Annuler le mouvement", sur un pion du camp que joue le
// moteur (cf. `isEngineCounter`).
const contextMenu = ref(null) // { x, y, items: [{label, action}] } | null

function openContextMenu(ev, items) {
  ev.preventDefault()
  hoveredCounter.value = null
  contextMenu.value = { x: ev.clientX, y: ev.clientY, items }
}
function closeContextMenu() {
  contextMenu.value = null
}
/** Retire un pion de la carte et le renvoie dans les renforts (sans l'éliminer). */
function returnCounterToReinforcements(id) {
  const counterIndex = counters.value.findIndex((counter) => String(counter.id) === String(id))
  if (counterIndex !== -1) counters.value.splice(counterIndex, 1)
  forgetRemoval(id)
  eliminatedIds.value.delete(String(id))
  eliminatedIds.value = new Set(eliminatedIds.value)
  const counter = counterDefinition(id)
  // cf. lib/useAssisted.js::resetMp — un pion replacé aux renforts doit
  // repartir avec un plein potentiel de MP la prochaine fois qu'il entrera
  // en jeu, pas avec ce qu'il lui restait au moment où il a quitté la carte.
  // cf. lib/useAssisted.js::unspendEntryCost — et s'il avait fait grimper la
  // congestion du hex par lequel il était entré ce tour-ci, cette place est
  // maintenant libre : le prochain à entrer par ce même hex ne doit pas
  // payer pour une entrée qui n'a plus lieu.
  if (counter) {
    resetMp(counter)
    unspendEntryCost(counter)
  }
  log('return', t('log.returned', { unit: counter?.name ?? id }), { counterId: id })
}
/** Élimine un pion (menu contextuel, ou leurre démasqué par une recherche —
 *  cf. `performSearch`, qui précise alors pourquoi dans `reason`). */
function eliminateCounter(id, reason) {
  const info = { ...removalInfo(id), reason: reason ?? null }
  noteElimination(id, info)
  const counter = counterDefinition(id)
  log('eliminate', t('log.eliminated', { unit: counter?.name ?? id }) + (reason ? ` (${reason})` : ''), { counterId: id, ...info })
}
/** Un pion éliminé "replacé" dans les renforts (correction du joueur) : son
 *  dernier retrait sort de la liste. */
function forgetRemoval(id) {
  if (!eliminatedIds.value.has(String(id))) return
  const index = removals.value.findLastIndex((removal) => removal.id === String(id))
  if (index >= 0) removals.value = removals.value.filter((_, at) => at !== index)
}
/** Pion du camp que joue le moteur (`moduleRules.autoMoveSide`, le Japonais
 *  en mer de Corail) : le joueur ne le replace ni ne l'élimine à la main. */
const isEngineCounter = (id) => !!moduleRules.autoMoveSide && sideOfCounter(counterDefinition(id)) === moduleRules.autoMoveSide

function onCounterContextMenu(id, ev) {
  // « Mettre sur la carte » (deux joueurs, cf. `duelShowItem`) : à tout
  // moment, même quand le reste du menu est fermé — hors de son tour,
  // pendant une pause de fin de Mouvement.
  const showItem = duelShowItem(id)
  // Mise en place à deux : aucun menu — un pion se retire en le remettant
  // dans le panneau (cf. `dropDuelCounter`). En ligne à deux, aucun sur un
  // pion adverse découvert : son camp seul en dispose.
  if (inputLocked.value || (props.duel && phase.value === PHASE_SETUP)) {
    if (showItem) openContextMenu(ev, [showItem])
    return
  }
  if (props.online && props.duel && sideOfCounter(counterDefinition(id)) !== props.localSide) return
  const items = isEngineCounter(id) ? [] : [
    { label: t('menu.putBack'), action: () => returnCounterToReinforcements(id) },
    { label: t('menu.eliminate'), action: () => eliminateCounter(id) },
  ]
  if (showItem) items.unshift(showItem)
  // Reconnaissance du moteur (cf. `reportRecon`) : sur une unité de l'hex
  // qu'il a désigné, en tête du menu.
  const clicked = counters.value.find((counter) => String(counter.id) === String(id))
  if (clicked && isReconTargetHex({ c: clicked.col, r: clicked.row })) {
    items.unshift({ label: t('menu.reconReport'), action: () => reportRecon(id) })
  }
  // Opérations aériennes du joueur (cf. `openFleetDisplay`) : sur une task
  // force ennemie repérée, en tête du menu — inerte hors de portée de ses
  // porte-avions, l'infobulle dit pourquoi.
  if (clicked && isFleetDisplayCandidate(clicked) && moduleRules.fleetDisplay(clicked)) {
    const inRange = moduleRules.airStrikeReach(clicked, counters.value)
    items.unshift({ label: t('menu.airStrike'), action: () => openFleetDisplay(clicked), disabled: !inRange,
      title: inRange ? null : t('fleetDisplay.outOfRange', { radius: moduleRules.airStrikeRadius }) })
  }
  // Phase Mouvement uniquement (ou partie Libre, sans phases : `phase` vaut
  // `null`) — même raison que "Retour arrière" (cf. `moveHistory`).
  // Jamais sur un pion du moteur : c'est lui qui le déplace.
  if (!isEngineCounter(id) && movedThisTurnIds.value.has(String(id)) && (phase.value === null || phase.value === 0)) {
    items.push({ label: t('menu.cancelMove'), action: () => cancelMovement(id) })
  }
  // Pile d'unités (2 ou plus sur l'hex) : faire passer une autre unité
  // au-dessus, pour pouvoir la sélectionner (cf. `cycleStack`).
  if (clicked && stackUnitsAt(clicked).length > 1) {
    items.push({ label: t('menu.restack'), action: () => cycleStack(clicked) })
  }
  // Task force du joueur : sa composition, modifiable ou non selon le moment.
  if (clicked && canSeeAlliedFleet(clicked)) {
    const editable = alliedFleetEditable.value
    const label = editable ? 'menu.alliedFleetEdit' : alliedAirEditable.value ? 'menu.alliedAirEdit'
      : debugCompositionVisible.value ? 'menu.viewComposition' : 'menu.alliedFleetView'
    items.push({ label: t(label), action: () => openAlliedFleet(clicked, editable) })
  } else if (clicked?.type === 'task force' && debugCompositionVisible.value) {
    // Mode debug : la vraie composition d'une task force du moteur (cf.
    // `openComposition`) — inerte pour un leurre, qui n'en a pas.
    const layout = moduleRules.fleetDisplay(clicked)
    items.push({ label: t('menu.viewComposition'), action: () => openComposition(clicked), disabled: !layout,
      title: layout ? null : t('menu.noComposition') })
  } else if (clicked && moduleRules.isRevealed(clicked) && moduleRules.fleetDisplay(clicked)) {
    // Task force ennemie connue (contact d'un combat naval) : sa
    // composition, à tout moment (cf. `openKnownComposition`).
    items.push({ label: t('menu.viewComposition'), action: () => openKnownComposition(clicked) })
  }
  // Rien à proposer (pion du moteur) : pas de menu, ni celui du navigateur.
  if (!items.length) { ev.preventDefault(); return }
  openContextMenu(ev, items)
}
/** Unités (pas les marqueurs, cf. `isUnit`) de l'hex de `counter`, dans
 *  l'ordre de `counters` — du bas de la pile vers le haut (cf.
 *  `stackOffsets` et l'ordre de peinture du template). */
function stackUnitsAt(counter) {
  return counters.value.filter((other) => isUnit(other) && other.col === counter.col && other.row === counter.row)
}
/** Menu contextuel "Changer l'ordre de l'empilement" : l'unité du BAS de la
 *  pile passe tout en HAUT — c'est elle qui se sélectionne désormais au
 *  clic. Répété, le menu fait tourner toute la pile. Simple affichage local :
 *  `counters` n'est pas synchronisé entre clients, et aucune règle ne dépend
 *  de cet ordre. */
function cycleStack(counter) {
  const [bottom] = stackUnitsAt(counter)
  if (!bottom) return
  counters.value = [...counters.value.filter((other) => other !== bottom), bottom]
}
function onEliminatedContextMenu(id, ev) {
  if (inputLocked.value) return
  if (isEngineCounter(id)) { ev.preventDefault(); return }
  openContextMenu(ev, [
    { label: t('menu.putBack'), action: () => returnCounterToReinforcements(id) },
  ])
}
function chooseContextMenuItem(action) {
  action()
  closeContextMenu()
}

/** Le pion actuellement sélectionné (objet complet, pas que son id) — `null`
 *  si aucun. Factorisé ici car réutilisé par `adjacentSet`, `reachableSet`
 *  ci-dessous ET par lib/useDebug.js (portée de déplacement en mode debug). */
const selectedCounter = computed(() => counters.value.find((counter) => counter.id === selectedCounterId.value) ?? null)

/** Hex voisins (0-based col / 1-based row) du pion actuellement sélectionné,
 *  sous forme de clés "col,row" pour un lookup O(1) depuis isAdjacent(). */
const adjacentSet = computed(() => {
  const counter = selectedCounter.value
  if (!counter) return new Set()
  return new Set(
    neighborsOf(counter.col, counter.row).filter((neighbor) => hexOnMap(neighbor.col, neighbor.row)).map((neighbor) => neighbor.col + ',' + neighbor.row)
  )
})
const isAdjacent = (hex) => adjacentSet.value.has(hex.c + ',' + hex.r)

// Sous-ensemble de `adjacentSet` : uniquement les hex adjacents que le pion
// sélectionné peut RÉELLEMENT rejoindre, MP suffisants pour en payer le coût
// de terrain (cf. lib/useAssisted.js::canEnterHex) — sert au surlignage vert
// (mode Assisté), pour ne pas laisser croire qu'un hex adjacent trop coûteux
// est une destination valide. Vide dès qu'aucun pion n'est sélectionné, donc
// aussi hors mode Assisté (où `selectedCounterId` ne prend jamais de valeur,
// cf. lib/useAssisted.js::selectable) — pas besoin d'un garde-fou de mode ici.
// Hors mode debug uniquement (cf. template) : le mode debug affiche à la
// place la portée COMPLÈTE de déplacement (cf. lib/useDebug.js::isInRange),
// pas que le premier pas.
const reachableSet = computed(() => {
  const counter = selectedCounter.value
  if (!counter) return new Set()
  const from = { c: counter.col, r: counter.row }
  const set = new Set()
  for (const key of adjacentSet.value) {
    const [col, row] = key.split(',').map(Number)
    const hexCell = { c: col, r: row }
    if (!canEnterHex(counter, hexCell, from)) continue
    // Règle d'empilement (mouvement normal, cf. lib/useAssisted.js) : un hex
    // déjà occupé par un pion AMI n'est atteignable que si le pion sélectionné
    // pourrait ensuite continuer sa route (MP restants après y être entré) —
    // sinon il resterait "coincé" dessus, ce qui est interdit. On l'exclut
    // donc du surlignage vert pour ne pas laisser croire que ce clic ferait
    // quelque chose.
    if (wouldOverstack(counter, hexCell) && !canLeaveAfterEntering(counter, hexCell, from)) continue
    set.add(key)
  }
  return set
})
const isReachable = (hex) => reachableSet.value.has(hex.c + ',' + hex.r)

// --- Entrée en jeu d'un renfort : deux systèmes cf. demande utilisateur —
// 1) glisser-déposer libre (n'importe quel hex, cf. onMapDrop) ;
// 2) clic sur le pion dans le panneau (bordure orange, cf.
//    ReinforcementsPanel.vue) puis clic sur un des hex d'entrée valides,
//    surlignés en orange sur la carte — cf. `entryHexSet` ci-dessous pour le
//    détail des formes de `setup` (cf. lib/setup.js) et de leurs hex
//    valides respectifs. Déclaré ICI (avant le `useDebug()` plus bas, pas
//    juste avant `onHex` comme le reste de la logique de renfort) parce que
//    `entryHexSet` lui est transmis, pour l'affichage debug du surcoût
//    d'entrée (cf. lib/useAssisted.js::entrySurcharge).
const selectedReinforcement = computed(() =>
  reinforcements.value.find((counter) => String(counter.id) === String(selectedReinforcementId.value))
)

// `hex` empêche-t-il `r` (le renfort qu'on cherche à poser) d'y entrer ?
// Vrai si `hex` est occupé par au moins une unité qui est :
//  - ennemie de `r` (cf. lib/useAssisted.js::isEnemyOf) — on ne débarque
//    évidemment pas sur une case tenue par l'adversaire ;
//  - OU amie de `r`, mais elle-même actuellement figée dans une ZOC ennemie
//    (cf. lib/useAssisted.js::isZocFrozen) ;
//  - OU amie de `r`, alors que `r` ne pourrait pas en repartir ensuite (cf.
//    `entryWouldStack` ci-dessous) — il y resterait coincé avec elle.
//    Une amie "normale" (pas figée), avec un renfort qui garde de quoi
//    repartir, ne bloque PAS l'entrée : le renfort peut traverser son hex.
// Les marqueurs ne comptent jamais comme occupants ici.
function isEntryHexBlocked(reinforcement, hex) {
  // Double aveugle : les pions adverses, cachés, ne bloquent rien — on ne
  // trahit pas leur position (cf. `hiddenSide`).
  if (props.duel) return entryWouldStack(reinforcement, hex)
  return counters.value.some((counter) => counter.col === hex.col && counter.row === hex.row && isUnit(counter)
    && (isEnemyOf(reinforcement, counter) || isZocFrozen(counter)))
    || entryWouldStack(reinforcement, hex)
}

// Règle d'empilement appliquée à l'ENTRÉE EN JEU (cf.
// lib/useAssisted.js::canLeaveAfterReinforcementEntry) : `hex` est plein
// d'amis de `r`, et `r`, une fois entré (coût d'entrée payé), n'aurait plus
// de quoi en repartir. Toujours faux hors mode Assisté.
function entryWouldStack(reinforcement, hex) {
  const entryCell = { c: hex.col, r: hex.row }
  return wouldOverstack(reinforcement, entryCell) && !canLeaveAfterReinforcementEntry(reinforcement, entryCell)
}

// Hex d'entrée valides pour le renfort actuellement sélectionné, selon la
// forme de son `setup` (cf. lib/setup.js) :
//  1. "*" : tout hex de la carte (mise en place libre) ;
//  2. "CCRR" seule, ou "CCRR-CCRR" (plage de bord de carte, ex. les task
//     forces japonaises) : CHAQUE hex prévu qui n'est pas bloqué (cf.
//     `isEntryHexBlocked`).
// Un leurre du renfort de leurres du joueur ne se pose que sur ses task
// forces (cf. `playerDummyHexes`).
const entryHexSet = computed(() => entryHexesOf(selectedReinforcement.value))
/** Hex ("col,row") où le renfort `reinforcement` peut entrer en jeu — à
 *  deux joueurs, la zone de mise en place de son camp (cf. `duelZones`). */
function entryHexesOf(reinforcement) {
  const zone = props.duel ? duelZones.value[sideOfCounter(reinforcement)] : null
  if (zone) return zone.keys
  const parsed = parseSetup(reinforcement?.setup)
  if (!parsed) return new Set()
  const dummyHexes = playerDummyHexes(reinforcement)
  if (dummyHexes) return dummyHexes
  const keys = (cells) => new Set(cells.map((hex) => hex.col + ',' + hex.row))
  if (parsed.kind === 'anywhere') return keys(hexes.value.map((hex) => ({ col: hex.c, row: hex.r })))
  return keys(rangeCells(parsed, hexOnMap).filter((hex) => !isEntryHexBlocked(reinforcement, hex)))
}
const isEntryHex = (hex) => entryHexSet.value.has(hex.c + ',' + hex.r)

// Mise en place à deux (prop `duel`) : zone de chaque camp déclarée par le
// scénario (`duel.setup[camp]` : `{ hexes, color }`, cf. coral-sea.json), à
// la place du `setup` de ses pions — camp -> `{ cells, keys, color }`
// (`keys` : "col,row"). Un camp sans zone garde le `setup` de ses pions.
const duelZones = computed(() => Object.fromEntries(Object.entries(props.duel ? scenario?.duel?.setup ?? {} : {})
  .map(([side, zone]) => {
    const cells = zoneCells(zone.hexes, hexOnMap)
    return [side, { cells, keys: new Set(cells.map((cell) => cell.col + ',' + cell.row)), color: zone.color ?? 'var(--c-orange)' }]
  })))
// Zone du camp devant l'écran, pendant son étape de mise en place : sur
// chaque hex, un dégradé de `ZONE_GLOW_PX` pixels d'écran, du bord vers le
// centre — autant de contours de 1 px, rentrés de 1 px chacun et de plus en
// plus transparents. Le zoom redimensionne le SVG en CSS : 1 px d'écran
// vaut 1 / `zoom` unité de la carte.
const ZONE_GLOW_PX = 5
const setupZoneGlow = computed(() => {
  const zone = props.duel && phase.value === PHASE_SETUP && !handoverSide.value && isLocalTurn.value ? duelZones.value[viewSide.value] : null
  if (!zone?.cells.length) return null
  const { x0, y0, colStep, a: hexRadius, rowStep } = calibration
  const half = rowStep / 2
  const corners = [[-hexRadius, 0], [-hexRadius / 2, -half], [hexRadius / 2, -half], [hexRadius, 0], [hexRadius / 2, half], [-hexRadius / 2, half]]
  const rings = Array.from({ length: ZONE_GLOW_PX }, (_, ring) => {
    const scale = 1 - (ring + 0.5) / zoom.value / half
    const d = zone.cells.map(({ col, row }) => {
      const cx = x0 + col * colStep
      const cy = y0 + (row - 1) * rowStep + (col % 2 === 1 ? half : 0)
      return 'M' + corners.map(([dx, dy]) => `${(cx + dx * scale).toFixed(1)},${(cy + dy * scale).toFixed(1)}`).join('L') + 'Z'
    }).join('')
    return { d, opacity: 0.9 * (1 - ring / ZONE_GLOW_PX) }
  })
  return { color: zone.color, rings }
})

// cf. lib/useAssisted.js::enemyZocSet — hex sous ZOC ennemie relativement au
// pion sélectionné (vide si aucun pion sélectionné, ou si l'appli n'est pas
// en mode Assisté puisqu'aucun pion n'y est alors jamais "sélectionné" — cf.
// lib/useAssisted.js::selectable). La RÈGLE elle-même (cf.
// lib/useAssisted.js::canEnterHex) s'applique TOUJOURS en mode Assisté,
// avec ou sans debug — seul cet AFFICHAGE (surlignage rouge, classe CSS
// `hex-zoc`, cf. template) est réservé au mode debug (cf. `v-if="debug"`),
// pour ne pas surcharger l'écran par défaut. `zocSet` est aussi transmis à
// useDebug() ci-dessous pour que le calcul de portée en tienne compte.
const zocSet = computed(() => enemyZocSet(selectedCounter.value))
const isZocHex = (hex) => zocSet.value.has(hex.c + ',' + hex.r)

// cf. lib/useDebug.js — case à cocher "debug" (ci-dessous dans le template)
// et tous les affichages qu'elle déclenche : le coût de terrain (COT) des
// hex adjacents au pion sélectionné (`adjacentCotLabels`), la portée
// COMPLÈTE de déplacement de ce pion, au-delà du simple premier pas adjacent
// (`isInRange`, cf. surlignage vert dans le template, en mode debug
// seulement — le clic, lui, reste toujours limité aux hex adjacents), et le
// surcoût de congestion déjà accumulé sur les hex d'entrée de renfort
// actuellement surlignés (`entrySurchargeLabels`, cf.
// lib/useAssisted.js::entrySurcharge). Le calcul de portée reçoit `zocSet`
// ci-dessus pour respecter la ZOC : un pion ne peut pas continuer son
// chemin au-delà d'un hex sous ZOC ennemie.
// Pions à hex-objectif sur la carte (cf. `runAutoMoves`), pour leurs traces
// en mode debug.
const autoMovers = computed(() => counters.value
  .map((counter) => ({ id: counter.id, target: moduleRules.autoMoveTarget(counter) }))
  .filter((mover) => mover.target))
// La portée tient compte aussi des hex que la règle du module interdit au
// pion (cf. `moduleRules.barredHexes`), comme le clic (cf. canEnterHex) —
// calculés une fois par pion choisi, pas à chaque hex du parcours.
const selectedBarred = computed(() => (selectedCounter.value ? moduleRules.barredHexes(selectedCounter.value, counters.value) : null))
const canEnterInRange = (unit, hex, from) => canEnterTerrain(unit, hex, from)
  && !(unit === selectedCounter.value ? selectedBarred.value : moduleRules.barredHexes(unit, counters.value))?.has(hex.c + ',' + hex.r)
const { debug, adjacentCotLabels, isInRange, entrySurchargeLabels, autoMoveTrailLines } = useDebug(
  hexes, isAdjacent, terrainCost, selectedCounter, remainingMp, neighborsOf, hexOnMap, canEnterInRange, zocSet,
  entryHexSet, entrySurcharge, wouldOverstack, isZocFrozen, rules.zoc.stopOnEntry, autoMoveTrails, autoMovers,
)

// Onglet ouvert qui disparaît : le panneau se referme.
watch(sidePanelTabs, (tabs) => { if (openTab.value && !tabs.some((tab) => tab.key === openTab.value)) openTab.value = null })

// Décalage visuel des pions empilés sur un même hex — même principe
// qu'ambush-tactique (HexMap.vue, `placedPositions`) : chaque pion suivant
// sur une case glisse en diagonale de 10% de sa taille par rapport au
// précédent, cumulatif. Les marqueurs posés seuls restent toujours au
// centre, sans décalage — les unités qui partagent leur hex commencent leur
// pile à l'indice 1 (comme les "eventMarkers" d'ambush-tactique), le
// marqueur servant de socle visuel sous la pile (cf. z-order dans le
// template : ces marqueurs sont rendus avant les unités, donc toujours
// dessous).
const STACK_STEP = 0.1
const stackOffsets = computed(() => {
  // Hex AFFICHÉ (cf. `shownHex`) : un pion qui attend son animation s'empile
  // encore à son hex de départ.
  const hexKey = (counter) => { const at = shownHex(counter); return at.col + ',' + at.row }
  const stackAt = (idx) => ({ dx: -STACK_STEP * idx, dy: -STACK_STEP * idx })
  const markerHexes = new Set(shownCounters.value.filter((counter) => !isUnit(counter) && !counter.attachedTo).map(hexKey))
  const unitCounts = new Map()
  const offsets = new Map()
  for (const counter of shownCounters.value) {
    if (!isUnit(counter)) { offsets.set(counter.id, ZERO_OFFSET); continue }
    const key = hexKey(counter)
    const stackBase = markerHexes.has(key) ? 1 : 0
    const stackIndex = unitCounts.get(key) ?? 0
    unitCounts.set(key, stackIndex + 1)
    offsets.set(counter.id, stackAt(stackBase + stackIndex))
  }
  // Une fois toutes les unités comptées, quel que soit l'ordre de `counters`.
  // Les pions rattachés à une unité (résultat de recherche, "Sighted" — cf.
  // `syncSearchMarkers`) montent chacun d'un cran de plus.
  const attachedCounts = new Map()
  for (const counter of shownCounters.value) {
    if (!counter.attachedTo) continue
    // Pion "Sighted" qui remplace l'image de son unité : pas rendu à part.
    if (counter.sighted && replacesUnitImage(counter)) { offsets.set(counter.id, ZERO_OFFSET); continue }
    const key = hexKey(counter)
    const attachedIndex = attachedCounts.get(key) ?? 0
    attachedCounts.set(key, attachedIndex + 1)
    offsets.set(counter.id, stackAt((markerHexes.has(key) ? 1 : 0) + (unitCounts.get(key) ?? 0) + attachedIndex))
  }
  return offsets
})
const ZERO_OFFSET = { dx: 0, dy: 0 }

// --- Fenêtre de survol d'une pile (cf. StackPopup.vue) : survoler un pion
// d'un hex qui en porte PLUSIEURS — unités, marqueurs, toute sorte de pion —
// montre toute la pile en grand, l'empilement sur la
// carte masquant en partie les pions du dessous. Rien pour un pion seul —
// sauf à deux joueurs, où tout pion survolé s'y montre, plus grand encore :
// de quoi lire la désignation d'une task force.
// Coupée pendant un glisser et à l'ouverture d'un menu contextuel.
const hoveredCounter = ref(null) // { id, col, row, anchor: rect écran } | null
function onCounterHover(id, ev) {
  if (draggedCounterId.value != null || autoMoveAnimating.value) return
  const counter = counters.value.find((counter) => String(counter.id) === String(id))
  if (!counter) return
  const { left, top, right, bottom } = ev.target.getBoundingClientRect()
  hoveredCounter.value = { id, col: counter.col, row: counter.row, anchor: { left, top, right, bottom } }
}
function onCounterUnhover(id) {
  if (String(hoveredCounter.value?.id) === String(id)) hoveredCounter.value = null
}
/** Pions de l'hex survolé, du dessus vers le dessous de la pile (ordre de
 *  peinture du template inversé : pions de repérage, unités, marqueurs) —
 *  vide s'il n'y en a qu'un, sauf à deux joueurs. */
const hoveredStackCounters = computed(() => {
  const hover = hoveredCounter.value
  if (!hover) return []
  const here = shownCounters.value.filter((counter) => counter.col === hover.col && counter.row === hover.row && !replacesUnitImage(counter))
  if (here.length < (props.duel ? 1 : 2)) return []
  // Les pions de repérage disent le tour où ils ont été posés.
  return [
    ...here.filter((counter) => !isUnit(counter) && !counter.attachedTo),
    // Unité connue de l'adversaire : son vrai pion, à son nom (cf.
    // `moduleRules.revealedLook`, comme sur la carte). Unité dont un
    // "Sighted" remplace l'image : "partiellement détectée", en toutes
    // lettres.
    ...here.filter(isUnit).map((counter) => {
      const revealed = moduleRules.revealedLook(counter)
      if (revealed) return { ...counter, src: revealed.src, name: revealed.name }
      return replacingSighted.value.has(String(counter.id))
        ? { ...counter, src: unitSrc(counter), name: t('stack.partiallyDetected'), fullName: true }
        : counter
    }),
    ...here.filter((counter) => counter.attachedTo),
  ].reverse().map((counter) => counter.placedTurn == null ? counter
    : { ...counter, detail: t(counter.placedTime ? 'stack.placedAt' : 'stack.placed', { turn: counter.placedTurn, time: counter.placedTime }) })
})

/** Clic sur un pion déjà sur la carte — deux interprétations possibles,
 *  cf. le nouveau comportement demandé pour le mouvement normal :
 *   1. un AUTRE pion est déjà sélectionné et celui-ci lui est adjacent -> le
 *      clic est traité comme un déplacement vers son hex (cf. onHex), PAS
 *      comme un changement de sélection. Sans ça, cliquer sur un pion qui
 *      occupe la case visée reviendrait TOUJOURS à sélectionner ce pion (son
 *      image recouvre le polygone de l'hex en dessous, cf.
 *      Counter.vue::onClick, `@click.stop`), rendant impossible tout
 *      déplacement au clic vers une case occupée (ex. empilement avec un
 *      ami, cf. la règle qui précède) ;
 *   2. sinon, comportement de sélection normal — SAUF si ce pion est
 *      verrouillé (cf. `lockedFromSelectionIds` : il a bougé ce tour-ci puis
 *      a déjà été désélectionné une fois), auquel cas le clic ne fait rien. */
function onCounterSelect(id) {
  if (inputLocked.value) return
  const counter = counters.value.find((counter) => String(counter.id) === String(id))
  if (!counter) return
  // Organisation des combats navals (cf. `onNavalOrgClick`) : le clic ne
  // fait rien d'autre.
  if (navalOrg.value) { onNavalOrgClick(counter); return }
  // Reconnaissance du joueur (cf. `onManualRecon`) : le clic choisit une
  // source ou explore une cible, rien d'autre.
  if (onManualRecon({ c: counter.col, r: counter.row }, counter)) return
  // Reconnaissance à deux (cf. `onDuelRecon`) : le clic vaut clic sur l'hex.
  if (onDuelRecon({ c: counter.col, r: counter.row })) return
  // Mise en place et phase de composition (partie Assistée) : une task force
  // du joueur ouvre sa composition, sauf renfort à empiler dessus (cf.
  // `openAlliedFleet`) ; à sa phase d'Opérations aériennes, ses avions.
  if (props.assisted && phase.value !== 0 && selectedReinforcementId.value == null
    && (alliedFleetEditable.value || alliedAirEditable.value) && openAlliedFleet(counter, alliedFleetEditable.value)) return
  // Mise en place : rien ne bouge. Un clic sur un pion déjà posé vaut clic
  // sur son hex, pour y empiler le renfort choisi.
  if (phase.value === PHASE_SETUP) {
    if (selectedReinforcementId.value != null) onHex({ c: counter.col, r: counter.row })
    return
  }
  // Un pion adjacent au pion sélectionné : le clic vaut d'abord clic sur son
  // hex (y déplacer le pion sélectionné, cf. onHex). Si ce déplacement n'a
  // pas lieu (MP, terrain, empilement...), il sélectionne le pion cliqué —
  // sans quoi il faudrait désélectionner d'abord.
  if (selectedCounterId.value != null && selectedCounterId.value !== id && isAdjacent({ c: counter.col, r: counter.row })) {
    const mover = selectedCounter.value
    const before = mover && `${mover.col},${mover.row}`
    onHex({ c: counter.col, r: counter.row })
    if (!mover || `${mover.col},${mover.row}` !== before) return
  }
  if (lockedFromSelectionIds.value.has(String(id))) return
  if (!canControl(counter)) return
  // Hors phase de Mouvement (Combat naval, Administrative... d'une piste à
  // phases du module), aucun pion ne se sélectionne pour bouger.
  if (phase.value != null && phase.value !== 0) return
  setSelectedCounter(selectedCounterId.value === id ? null : id)
  selectedReinforcementId.value = null
}

const selectedReinforcementId = ref(null)

// --- Renfort de leurres du JOUEUR (cf. `moduleRules.playerDummyReinforcement`
// — les leurres US de la mer de Corail, tours 11 et 23) : dans sa phase
// Mouvement, AVANT d'avoir bougé quoi que ce soit, le camp pose ses leurres
// sur l'hex d'une de ses task forces, jusqu'au total permis ; puis il fait
// son mouvement (le leurre empilé ne doit s'en écarter que si la limite
// d'empilement de son camp l'impose, cf. `stackedHexes`).
/** Hex ("col,row") où `counter` peut être posé maintenant à ce titre —
 *  vide une fois le total atteint ou le mouvement commencé —, ou `null`
 *  hors de ce renfort (la pose ordinaire s'applique alors). */
function playerDummyHexes(counter) {
  const rule = moduleRules.playerDummyReinforcement(counter, turnTrackerRef.value?.currentTurnInfo)
  if (!rule || phase.value !== 0) return null
  const side = sideOfCounter(counter)
  if (side !== turnInfo.value.activeSideKey) return null
  const anchors = counters.value.filter(rule.anchors)
  const moved = counters.value.some((other) => movedThisTurnIds.value.has(String(other.id)) && sideOfCounter(other) === side)
  if (moved || anchors.length >= rule.total) return new Set()
  return new Set(anchors.map((anchor) => anchor.col + ',' + anchor.row))
}
/** Le renfort `counter` peut-il être posé dans la phase en cours ? */
function canPlaceNow(counter) {
  if (props.duel) return phase.value === PHASE_SETUP && isDuelPiece(counter) && !carrierCapReached(counter)
  const dummyHexes = playerDummyHexes(counter)
  return dummyHexes ? dummyHexes.size > 0 : canPlaceReinforcementNow(counter)
}

/** À deux joueurs : `counter`, un porte-avions de plus que n'en a le
 *  scénario pour son camp (`scenario.duel.recon.carriers`, cf.
 *  shared/duelRules.js, règle 1) ? Un déjà posé se déplace librement. */
function carrierCapReached(counter) {
  const side = sideOfCounter(counter)
  const cap = duelRecon?.carriers?.[side]
  const isCarrier = (piece) => (piece.role ?? counterDefinition(piece.id)?.role) === duelRecon.role
  if (cap == null || !isCarrier(counter) || counters.value.some((piece) => String(piece.id) === String(counter.id))) return false
  return counters.value.filter((piece) => isDuelPiece(piece) && sideOfCounter(piece) === side && isCarrier(piece)
    && !eliminatedIds.value.has(String(piece.id))).length >= cap
}
/** Consigne du panneau de renforts du camp `side` à deux joueurs : la pose,
 *  et ses porte-avions comptés (cf. `carrierCapReached`). */
function duelSetupHint(side) {
  const cap = duelRecon?.carriers?.[side]
  return cap == null ? t('reinforcements.hintDuel') : `${t('reinforcements.hintDuel')} ${t('reinforcements.carrierCap', { n: cap }, cap)}`
}

function onReinforcementSelect(id) {
  // À deux joueurs, les pions se posent au glisser-déposer seulement.
  if (inputLocked.value || props.duel) return
  const counter = reinforcements.value.find((counter) => String(counter.id) === String(id))
  if (!canControl(counter) || !canEnterThisTurn(counter) || !canPlaceNow(counter)) return
  // Désélection du pion en cours AVANT de choisir le renfort : refusée si ce
  // pion est en overstack (cf. setSelectedCounter), et le renfort n'est
  // alors pas sélectionné non plus.
  if (!setSelectedCounter(null)) return
  selectedReinforcementId.value = selectedReinforcementId.value === id ? null : id
}

// --- Empilement (stacking) au mouvement normal -----------------------------
// Une unité ne peut jamais TERMINER sa phase de Mouvement sur un hex qui
// compte déjà autant d'unités AMIES que la limite de son camp (cf.
// lib/rules.js::stackingLimitOf) — cf. lib/useAssisted.js::wouldOverstack/
// canLeaveAfterEntering (déplacées là-bas pour être réutilisées telles
// quelles par lib/useDebug.js, cf. plus bas : le surlignage vert de la
// portée complète en mode debug doit lui aussi exclure ces hex). Ne concerne
// QUE le mouvement normal d'un pion déjà sur la carte (cf. onHex ci-dessous)
// — pas l'entrée en jeu d'un renfort, qui a ses propres règles de blocage
// (cf. `isEntryHexBlocked` plus haut : ennemi, ou ami figé en ZOC).

/** Clic sur un MARQUEUR : jamais sélectionnable, il ne fait que recouvrir
 *  son hex — le clic vaut donc clic sur cet hex (cf. `onHex` : y poser un
 *  renfort, y déplacer l'unité sélectionnée...). */
function onMarkerClick(id) {
  const marker = counters.value.find((counter) => String(counter.id) === String(id))
  if (!marker) return
  const hex = hexes.value.find((candidate) => candidate.c === marker.col && candidate.r === marker.row)
  if (hex) onHex(hex)
}

/** Clic sur un hex, par ordre de priorité :
 *  1. un renfort est sélectionné (système 2) et l'hex cliqué fait partie de
 *     ses hex d'entrée valides -> il s'y pose, fin de sélection, et paie le
 *     coût d'entrée de cet hex, congestion comprise (cf.
 *     lib/useAssisted.js::spendEntryCost) ;
 *  2. un pion déjà sur la carte est sélectionné, l'hex cliqué lui est
 *     adjacent, il lui reste assez de MP pour en payer le coût de terrain
 *     (cf. lib/useAssisted.js::canEnterHex/spendMp) ET l'hex n'est pas
 *     occupé par un ami avec lequel il finirait "coincé" (cf.
 *     `wouldOverstack`/`canLeaveAfterEntering` ci-dessus) -> il s'y
 *     déplace (et reste sélectionné, pour enchaîner sur d'autres hex tant
 *     qu'il lui reste des MP) ;
 *  3. sinon, le clic ne fait rien (pas de pion/renfort concerné par cet hex).
 *  Aucune action pendant un rejeu en cours (cf. `replayLocked`) — seul le
 *  lecteur (stepReplay/fastForwardReplay) fait bouger la carte tant que le
 *  journal chargé n'est pas entièrement joué. */
const onHex = (hex) => {
  if (inputLocked.value) return
  if (onManualRecon(hex)) return
  if (onDuelRecon(hex)) return
  if (selectedReinforcementId.value != null) {
    if (isEntryHex(hex)) {
      const reinforcement = selectedReinforcement.value
      // Leurre posé AVANT le mouvement (cf. `playerDummyHexes`) : ni coût
      // d'entrée, ni sélection — le joueur enchaîne d'abord ses autres
      // poses.
      const dummyDrop = !!playerDummyHexes(reinforcement)
      if (reinforcement && canEnterThisTurn(reinforcement) && (!dummyDrop || canPlaceNow(reinforcement))) {
        const placed = { ...instanceOf(reinforcement), col: hex.c, row: hex.r }
        counters.value.push(placed)
        // Entré pendant ce pas : soumis à la règle d'empilement (cf.
        // lib/useAssisted.js::actedThisStep).
        noteEntered(placed)
        // cf. lib/useAssisted.js::spendEntryCost, qui ne fait rien hors mode
        // Assisté.
        const paysEntry = !dummyDrop
        const paid = paysEntry ? spendEntryCost(placed, hex) : null
        emit('move', { counterId: placed.id, col: hex.c, row: hex.r })
        // Hex d'entrée CONGESTIONNÉ (au moins une autre entrée par ce même hex
        // ce tour-ci, cf. lib/useAssisted.js::entryCost) : le journal le
        // signale, avec le coût majoré réellement payé.
        const congestion = paid && paid.cost > paid.baseCost
          ? ` — ${t('log.congestion', { rank: paid.rank, cost: paid.cost, base: paid.baseCost })}`
          : ''
        // `entry` : il a payé un coût d'entrée — au rejeu, on le repaie pour
        // rétablir aussi la CONGESTION de cet hex (cf. applyReplayEntry, qui
        // recalcule le coût lui-même : `entryRank`/`entryCost` ne sont là que
        // pour information).
        log('place', t('log.enters', { unit: reinforcement.name, hex: hexId(hex.c + 1, hex.r) }) + mpText(placed) + congestion,
          { counterId: placed.id, col: hex.c, row: hex.r, mp: spentMpOf(placed), entry: paysEntry,
            entryRank: paid?.rank ?? null, entryCost: paid?.cost ?? null })
        // Sélectionné automatiquement après son entrée en jeu, pour pouvoir
        // enchaîner tout de suite sur son mouvement (cf. onHex, branche
        // mouvement normal) sans avoir à recliquer dessus — comme un pion
        // déjà sur la carte qui vient de se déplacer (cf. `setSelectedCounter`,
        // qui gère aussi le verrouillage d'un éventuel pion PRÉCÉDEMMENT
        // sélectionné ayant déjà bougé, cf. section "Verrouillage" plus haut).
        // SAUF à la mise en place, où rien ne bouge.
        if (phase.value !== PHASE_SETUP && !dummyDrop) setSelectedCounter(placed.id)
      }
      // Un pion en nombre illimité reste choisi : chaque clic en pose un autre
      // — tant qu'il en reste à poser (cf. `canPlaceNow`).
      if (!reinforcement?.multiple || !canPlaceNow(reinforcement)) selectedReinforcementId.value = null
    }
    return
  }
  if (selectedCounterId.value != null && isAdjacent(hex) && (phase.value == null || phase.value === 0)) {
    const found = counters.value.find((counter) => counter.id === selectedCounterId.value)
    // Seul le camp actif bouge ses pions : un pion de l'autre camp resté
    // sélectionné (piste à phases entremêlées, cf. le watcher de
    // `turnInfo.step`) ne se déplace pas.
    const counter = found && canControl(found) ? found : null
    // Position de départ capturée AVANT tout déplacement — sert à la fois à
    // l'historique (from ci-dessous) et de paramètre "from" pour
    // canEnterHex/spendMp (cf. useAssisted.js — l'arête franchie dépend de
    // d'où on VIENT, pas seulement de l'hex d'arrivée).
    const from = counter ? { col: counter.col, row: counter.row } : null
    const fromHex = counter ? { c: from.col, r: from.row } : null
    // Empilement : `h` est occupé par un ami ET `c` ne pourrait plus repartir
    // ensuite -> comme si l'hex n'était pas une destination valide (cf.
    // `wouldOverstack`/`canLeaveAfterEntering` plus haut) — une unité ne
    // peut jamais TERMINER sa phase de Mouvement sur un hex ami.
    const stackingBlocked = counter && wouldOverstack(counter, hex) && !canLeaveAfterEntering(counter, hex, fromHex)
    // Pas assez de MP pour entrer dans cet hex (cf. useAssisted.js) : le
    // pion reste sélectionné et sur place, comme si l'hex n'était pas une
    // destination valide — libre à l'utilisateur d'essayer un autre hex
    // adjacent moins coûteux.
    if (counter && !stackingBlocked && canEnterHex(counter, hex, fromHex)) stepCounter(counter, hex)
    return
  }
}

/** Avance `counter` d'un pas vers l'hex adjacent `hex` (`{ c, r }`), déjà
 *  jugé permis : MP, réseau, journal, retour arrière, liseré (cf. onHex,
 *  `runAutoMoves`). */
function stepCounter(counter, hex) {
  const from = { col: counter.col, row: counter.row }
  const fromHex = { c: from.col, r: from.row }
  const previousEntry = counter.enteredFrom ?? null
  counter.col = hex.c; counter.row = hex.r
  counter.enteredFrom = entryFromMove(from, { col: hex.c, row: hex.r })
  spendMp(counter, hex, fromHex)
  emit('move', { counterId: counter.id, col: counter.col, row: counter.row })
  const journalId = log('move', t('log.moves', { unit: counter.name, hex: hexId(hex.c + 1, hex.r) }) + mpText(counter),
    { counterId: counter.id, col: counter.col, row: counter.row, mp: spentMpOf(counter), enteredFrom: counter.enteredFrom })
  pushMoveHistory(counter.id, from, { col: counter.col, row: counter.row }, journalId, previousEntry)
  markMoved(counter.id, from, previousEntry)
  autoMoveRecorder?.(counter, from)
  checkDuelContact(counter)
}

// --- Pions à HEX-OBJECTIF (cf. lib/moduleRules.js::autoMoveTarget — ex.
// leurres et task forces japonaises de la mer de Corail) : au début de
// chaque phase de Mouvement de leur camp (`moduleRules.autoMoveSide`),
// l'appli les avance elle-même vers leur objectif, pas à pas le long du plus
// court chemin (cf. lib/autoMove.js), tant que les règles du mode Assisté le
// permettent (MP du tour, terrain, ZOC, empilement — mêmes contrôles qu'un
// clic, cf. onHex). Chaque pas est un déplacement ordinaire : journalisé,
// partagé en ligne, annulable. Une seule fois par pas de la piste ; en
// ligne, seul le navigateur de ce camp les joue (les autres reçoivent les
// mouvements). Jamais pendant un rejeu, ni en mode Libre (pas de MP).
let autoMovedStep = null
function runAutoMoves() {
  const side = moduleRules.autoMoveSide
  if (!side || !props.assisted || isReplaying.value || replayLocked.value) return
  if (phase.value !== 0 || turnInfo.value.activeSideKey !== side) return
  if (props.online && props.localSide !== side) return
  const step = turnInfo.value.step
  if (autoMovedStep === step) return
  autoMovedStep = step
  // Pas joués, par pion dans l'ordre où ils bougent : montrés ensuite un
  // pion après l'autre (cf. `animateAutoMoves`).
  const moves = new Map()
  autoMoveRecorder = (counter, from) => {
    const key = String(counter.id)
    if (!moves.has(key)) moves.set(key, [from])
    moves.get(key).push({ col: counter.col, row: counter.row })
  }
  try {
    planAutoMoves()
  } finally {
    autoMoveRecorder = null
  }
  animateAutoMoves(moves)
}

/** Déplacements automatiques du moteur (cf. `runAutoMoves`), joués d'un
 *  coup : positions, MP et journal sont aussitôt à jour. */
function planAutoMoves() {
  // Suiveurs (cf. `moduleRules.followTarget`) : meneur de chacun, résolu
  // AVANT tout mouvement — un suiveur dont le meneur a disparu reprend
  // alors son objectif et marche comme un meneur.
  const leaderOf = new Map()
  for (const counter of counters.value) {
    const leader = moduleRules.followTarget(counter, counters.value)
    if (leader) leaderOf.set(counter, leader)
  }
  for (const counter of counters.value) {
    if (leaderOf.has(counter)) continue
    // Mouvement particulier du module (cf. `moduleRules.movementPlan`) : il
    // remplace la marche vers l'hex-objectif. La décision de l'IA va au
    // journal (cf. `logAiDecision`).
    const objective = moduleRules.autoMoveTarget(counter)
    const plan = moduleRules.movementPlan(counter, counters.value, turnInfo.value.turn, movementAllowance,
      (decision) => logAiDecision(counter, decision, objective))
    if (plan?.kind === 'attack') {
      walkToward(counter, plan.target,
        (next) => plan.hold && hexDistance(next, plan.target) <= plan.radius,
        (pos) => hexDistance(pos, plan.target) <= plan.radius)
    } else if (plan?.kind === 'avoid') {
      // Vers l'objectif sans entrer à `range` hex ou moins des unités à
      // éviter — ou, si l'on y est déjà, en s'en éloignant à chaque pas.
      const gap = (hex) => Math.min(...plan.avoid.map((avoided) => hexDistance(avoided, hex)))
      const away = (from, to) => gap(to) > plan.range || gap(to) > gap(from)
      if (gap(counter) > plan.range && objective) walkToward(counter, objective, () => false, () => false, away)
      else walkToward(counter, farthestFrom(counter, plan.avoid), () => false, (pos) => gap(pos) > plan.range, away)
    } else if (objective) {
      walkToward(counter, objective, () => false)
    }
  }
  // Puis les suiveurs, chacun une fois son meneur déplacé (chaînes
  // d'escortes comprises) — cf. `moveFollower`.
  const pending = new Set(leaderOf.keys())
  while (pending.size) {
    const ready = [...pending].filter((counter) => !pending.has(leaderOf.get(counter)))
    for (const counter of ready.length ? ready : [...pending]) {
      pending.delete(counter)
      moveFollower(counter, leaderOf.get(counter))
    }
  }
}

/** Un suiveur bouge TOUJOURS, s'il a des MP : rester immobile à côté d'un
 *  voisin qui avance trahirait qui mène (souvent un porte-avions). Il finit
 *  sur un hex voisin de son meneur, autre que le sien et, si possible, pas
 *  sur celui du meneur — un libre d'abord, au hasard parmi ceux à sa portée.
 *  Trop loin pour en atteindre un, il se rapproche du meneur. Un suiveur
 *  posé sur l'hex de son meneur (leurre d'un renfort, cf.
 *  `reinforceDummies`) s'en écarte de même. Jamais vers un hex que la
 *  règle du module lui interdit (cf. `moduleRules.barredHexes`). */
function moveFollower(counter, leader) {
  const mp = remainingMp(counter) ?? Infinity
  if (mp <= 0) return
  const hexKey = (hex) => hex.col + ',' + hex.row
  const occupied = new Set(counters.value.filter((other) => isUnit(other) && other !== counter).map(hexKey))
  const barred = moduleRules.barredHexes(counter, counters.value)
  const around = shuffled(playAdjacentHexes(counter, leader.col, leader.row)
    .filter((hex) => hexKey(hex) !== hexKey(counter) && hexDistance(counter, hex) <= mp && !barred?.has(hexKey(hex))))
  const from = hexKey(counter)
  // Le chemin contourne l'hex du meneur : à court de MP, le suiveur ne doit
  // pas s'y arrêter en route.
  const avoidLeader = (_, to) => hexKey(to) !== hexKey(leader)
  for (const hex of [...around.filter((hex) => !occupied.has(hexKey(hex))), ...around.filter((hex) => occupied.has(hexKey(hex)))]) {
    walkToward(counter, hex, () => false, (pos) => hexKey(pos) === hexKey(hex), avoidLeader)
    if (hexKey(counter) !== from) return
  }
  if (hexDistance(counter, leader) > 1) {
    walkToward(counter, { col: leader.col, row: leader.row },
      (next) => next.col === leader.col && next.row === leader.row, (pos) => hexDistance(pos, leader) <= 1)
  }
}
/** Copie de `list` dans un ordre tiré au hasard. */
function shuffled(list) {
  const copy = [...list]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

// --- Décisions de l'IA (cf. lib/ai/decisionTree.js) : chaque task force que
// le moteur déplace inscrit au journal le chemin suivi dans l'arbre de
// décision et ce qu'elle a décidé (entrée `ai`), juste avant ses pas ; de
// même chaque hex qu'il choisit d'explorer (cf. `logAiRecon`). L'entrée est
// toujours écrite — l'export et le rapport de bug la gardent — mais n'est
// AFFICHÉE qu'en mode debug (cf. JournalPanel.vue, prop `debug`, sur fond
// aux couleurs du camp de l'IA) : elle dévoile l'identité secrète des
// leurres. Le rejeu l'ignore (cf. applyReplayEntry).
const aiHex = (hex) => hexId(hex.col + 1, hex.row)
/** Chemin suivi dans un arbre (`trace` de decisionTree.js::decide), en clair. */
const aiPathText = (trace) => trace.map(({ question, answer }) => (typeof answer === 'boolean'
  ? t('ai.step', { question: t(`ai.questions.${question}`), answer: t(answer ? 'ai.yes' : 'ai.no') })
  : t(`ai.answers.${question}.${answer}`))).join(' › ')
/** Nom d'une unité du moteur, avec son identité secrète (cf.
 *  `moduleRules.privateLabel`). */
function aiUnitName(counter) {
  const label = moduleRules.privateLabel(counter)
  return label && label !== counter.name ? `${counter.name} (${label})` : counter.name
}

/** Mouvement que le moteur a décidé pour `counter` (cf.
 *  `moduleRules.movementPlan`, `planAutoMoves`), au journal de l'IA. */
function logAiDecision(counter, { side, action, trace, plan }, objective) {
  const actionText = {
    objective: () => (objective ? t('ai.actions.objective', { hex: aiHex(objective) }) : t('ai.actions.noObjective')),
    avoid: () => t('ai.actions.avoid', { range: plan.range, count: plan.avoid.length }, plan.avoid.length),
    attack: () => t('ai.actions.attack', { radius: plan.radius, hex: aiHex(plan.target) }),
    // Arrêt à `radius` + 1 hex, cf. planAutoMoves.
    hold: () => t('ai.actions.hold', { radius: plan.radius + 1, hex: aiHex(plan.target) }),
  }[action]?.() ?? action
  log('ai', t('ai.entry', { side: sideLabel(side), unit: aiUnitName(counter), path: aiPathText(trace), action: actionText }),
    { side, counterId: counter.id, action, trace, plan })
}

/** Hex que le moteur a choisi d'explorer (cf. `moduleRules.reconChoice`,
 *  `continueEngineRecon`), au journal de l'IA. */
function logAiRecon({ source, target, side, action, priority, trace, options }) {
  const sourceUnit = source.unitId && counters.value.find((counter) => String(counter.id) === source.unitId)
  const from = source.base ?? (sourceUnit ? aiUnitName(sourceUnit) : source.name)
  log('ai', t('ai.reconEntry', { side: sideLabel(side), from, hex: aiHex(target), path: aiPathText(trace),
    action: t(`ai.actions.${action}`, { priority }), options: t('ai.reconOptions', { count: options }, options) }),
    { side, recon: true, source: source.key, target: { col: target.col, row: target.row }, action, priority, trace, options })
}

// --- Animation des déplacements automatiques : le moteur joue tous ses pas
// d'un coup (cf. `runAutoMoves`), puis la carte les MONTRE un pion après
// l'autre, chacun glissant d'hex en hex (`AUTO_MOVE_HEX_MS` par hex). Les
// pions qui attendent leur tour restent affichés à leur hex de départ
// (`autoMoveHeld`), celui qui bouge à sa position en cours (`autoMovePx`) ;
// leurs pions de repérage les suivent. Tant que dure l'animation, la saisie
// et la piste de tour sont fermées (cf. `inputLocked`). Rien n'est
// animé au rejeu (cf. `runAutoMoves`).
const AUTO_MOVE_HEX_MS = 800
// Pause entre deux pions.
const AUTO_MOVE_GAP_MS = 150
let autoMoveRecorder = null // (pion, hex de départ du pas) => void, pendant `runAutoMoves`
const autoMoveHeld = ref(new Map()) // id -> { col, row } affiché, tant que le pion n'a pas fini
const autoMovePx = ref(null) // { id, x, y } : pion en train de glisser
const autoMoveAnimating = computed(() => autoMoveHeld.value.size > 0)
let autoMoveFrame = null

/** Centre en pixels de l'hex (même formule que Counter.vue). */
function hexCenterPx({ col, row }) {
  const { x0, y0, colStep, rowStep } = calibration
  return { x: x0 + col * colStep, y: y0 + (row - 1) * rowStep + (col % 2 === 1 ? rowStep / 2 : 0) }
}
// Accélère puis freine sur chaque hex : on compte les hex parcourus.
const easeInOut = (p) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2)

/** Montre les pas `moves` (id -> [départ, hex 1, hex 2...]), pion par pion. */
function animateAutoMoves(moves) {
  stopAutoMoveAnimation()
  const queue = [...moves].map(([id, path]) => ({ id, path })).filter((move) => move.path.length > 1)
  if (!queue.length) return
  autoMoveHeld.value = new Map(queue.map((move) => [move.id, move.path[0]]))
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  let index = 0
  let startedAt = null
  const frame = (now) => {
    const move = queue[index]
    startedAt ??= now
    const elapsed = now - startedAt
    const steps = move.path.length - 1
    if (elapsed >= steps * AUTO_MOVE_HEX_MS) {
      // Arrivé : le pion reprend sa vraie position ; au suivant, après une pause.
      const held = new Map(autoMoveHeld.value)
      held.delete(move.id)
      autoMoveHeld.value = held
      autoMovePx.value = null
      index += 1
      startedAt = now + AUTO_MOVE_GAP_MS
      if (index >= queue.length) { autoMoveFrame = null; return }
    } else if (elapsed >= 0) {
      const step = Math.floor(elapsed / AUTO_MOVE_HEX_MS)
      const from = hexCenterPx(move.path[step])
      const to = hexCenterPx(move.path[step + 1])
      // Mouvement réduit : le pion saute d'hex en hex, au même rythme.
      const k = reduced ? 0 : easeInOut((elapsed - step * AUTO_MOVE_HEX_MS) / AUTO_MOVE_HEX_MS)
      autoMovePx.value = { id: move.id, x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k }
    }
    autoMoveFrame = requestAnimationFrame(frame)
  }
  autoMoveFrame = requestAnimationFrame(frame)
}

function stopAutoMoveAnimation() {
  if (autoMoveFrame != null) cancelAnimationFrame(autoMoveFrame)
  autoMoveFrame = null
  autoMoveHeld.value = new Map()
  autoMovePx.value = null
}

/** Hex où AFFICHER `counter` : son hex de départ s'il attend d'être animé
 *  (ou celui de l'unité qu'il suit, pour un pion de repérage). */
function shownHex(counter) {
  return autoMoveHeld.value.get(String(counter.attachedTo ?? counter.id)) ?? counter
}
/** Position en pixels de `counter` s'il est en train de glisser, ou `null`. */
function shownPx(counter) {
  const px = autoMovePx.value
  return px && px.id === String(counter.attachedTo ?? counter.id) ? px : null
}

/** Hex de la carte le plus éloigné des hex `avoided` (au plus près de
 *  `counter` à éloignement égal) — but d'une fuite (cf. `runAutoMoves`). */
function farthestFrom(counter, avoided) {
  let best = null
  for (const hex of hexes.value) {
    const cell = { col: hex.c, row: hex.r }
    const gap = Math.min(...avoided.map((other) => hexDistance(other, cell)))
    const near = hexDistance(counter, cell)
    if (!best || gap > best.gap || (gap === best.gap && near < best.near)) best = { cell, gap, near }
  }
  return best?.cell ?? { col: counter.col, row: counter.row }
}

/** Avance `counter` pas à pas vers `target` le long du plus court chemin,
 *  tant que les règles du mode Assisté le permettent (cf. `runAutoMoves`).
 *  S'arrête avant un pas `refuse(next)`, ou après un pas qui l'amène en
 *  `pos` tel que `done(pos)`. `allowStep(from, to)` (hex `{ col, row }`)
 *  écarte des pas du chemin lui-même, qui contourne alors ce qu'il refuse.
 *  Empilement : il traverse un hex occupé par des unités AMIES, mais ne
 *  s'y arrête pas si elles y sont déjà autant que la limite d'empilement
 *  de son camp (cf. lib/rules.js::stackingLimitOf — il s'arrête alors
 *  avant ; sans limite, il s'y arrête librement) ; un hex occupé par
 *  l'ennemi, il ne s'y aventure pas, ni dans un hex que la règle du module
 *  lui interdit (cf. `moduleRules.barredHexes` — ex. un leurre à côté
 *  d'une task force ennemie). */
function walkToward(counter, target, refuse, done = () => false, allowStep = () => true) {
  const hexKey = (hex) => hex.col + ',' + hex.row
  const others = counters.value.filter((other) => isUnit(other) && other.id !== counter.id)
  const hostile = new Set(others.filter((other) => isEnemyOf(counter, other)).map(hexKey))
  const barred = moduleRules.barredHexes(counter, counters.value)
  const path = pathToward({ col: counter.col, row: counter.row, enteredFrom: counter.enteredFrom ?? null }, target, {
    hexOnMap,
    // Le pion tel qu'il serait en `from`, entré par `enteredFrom` : les
    // règles du terrain (passages d'île compris) jugent alors chaque pas
    // du chemin, pas seulement le premier.
    canStep: (from, to, enteredFrom) => !hostile.has(to.c + ',' + to.r) && !barred?.has(to.c + ',' + to.r)
      && allowStep({ col: from.c, row: from.r }, { col: to.c, row: to.r })
      && canEnterTerrain({ ...counter, col: from.c, row: from.r, enteredFrom }, to, from),
    cost: (from, to) => terrainCost(to, from),
  })
  // Pas de ce tour-ci, d'après les MP qui restent — puis, s'il finirait sur
  // un hex ami déjà plein, on raccourcit jusqu'au dernier hex où il peut
  // s'arrêter.
  let left = remainingMp(counter) ?? Infinity
  let at = { col: counter.col, row: counter.row }
  const steps = []
  for (const next of path) {
    if (refuse(next)) break
    const cost = terrainCost({ c: next.col, r: next.row }, { c: at.col, r: at.row })
    if (left < cost) break
    left -= cost
    steps.push(next)
    at = next
    if (done(next)) break
  }
  const limit = stackingLimitOf(rules, sideOfCounter(counter))
  const friendsAt = (hex) => others.filter((other) => !isEnemyOf(counter, other) && hexKey(other) === hexKey(hex)).length
  while (steps.length && friendsAt(steps.at(-1)) >= limit) steps.pop()
  for (const next of steps) {
    const hex = { c: next.col, r: next.row }
    if (!canEnterHex(counter, hex, { c: counter.col, r: counter.row })) break
    stepCounter(counter, hex)
  }
}
// --- Camp joué par le MOTEUR (`moduleRules.autoMoveSide` — les Japonais à
// la mer de Corail, le joueur ayant les Alliés) : à chacun de ses pas, il
// fait ses déplacements automatiques (phase de Mouvement, cf.
// `runAutoMoves`) et désigne ses reconnaissances (cf.
// `continueEngineRecon`). Il ne passe JAMAIS la phase lui-même : c'est le
// joueur qui clique "suivant" (cf. onPhaseNext), une fois qu'il a vu ce
// que le moteur a fait. Une seule fois par pas ; jamais pendant un rejeu ;
// en ligne, seulement chez le joueur de ce camp, s'il y en a un.
let engineStepPlayed = null
function playEngineStep() {
  const side = moduleRules.autoMoveSide
  if (!side || !props.assisted || isReplaying.value || replayLocked.value) return
  const step = turnInfo.value.step
  if (turnInfo.value.activeSideKey !== side || step !== turnTrackerRef.value?.currentStep) return
  if (props.online && props.localSide !== side) return
  if (engineStepPlayed === step) return
  engineStepPlayed = step
  if (phase.value === 0) runAutoMoves()
  runEngineRaid()
  continueEngineRecon()
}

// --- Raids aériens du moteur (`moduleRules.raidPhase` — "Opérations
// aériennes" de la mer de Corail, cf. lib/useCoralSea.js::raidPlan) : à son
// créneau de cette phase, le moteur frappe une cible et pose sur elle le
// pion du raid ("IJN Raid", un par raid, cf. `raid.marker`). Il suit sa
// cible (`attachedTo`) et quitte la carte dès la fin du raid (cf.
// `endRaid`) — au plus tard au tour suivant. Inscrit au journal (entrée
// `raid`), d'où le rejeu et les autres joueurs le reprennent.
function runEngineRaid() {
  if (!moduleRules.raidPhase || turnTrackerRef.value?.currentSlot?.phase !== moduleRules.raidPhase) return
  if (turnInfo.value.activeSideKey !== moduleRules.raidSide) return
  // Une entrée par cible (cf. `moduleRules.raidPlan`, qui les concentre).
  for (const raid of moduleRules.raidPlan(counters.value)) {
    const target = counters.value.find((counter) => String(counter.id) === raid.targetId)
    if (!target) continue
    const raiders = raid.raiders.map((raider) => raider.name).join(', ')
    const markers = [{ id: `raid-${newUid()}`, name: raid.marker.name, code: raid.marker.name, type: 'marker', faction: 'markers',
      src: raid.marker.src, col: target.col, row: target.row, raid: raid.raiders.map((raider) => raider.tf).join(','), attachedTo: raid.targetId, ...placedWhen() }]
    placeRaidMarkers(markers)
    moduleRules.launchRaid((raid.planes ?? []).map((plane) => plane.key))
    const strike = raid.attacks
      ? { planes: raid.planes, attacks: raid.attacks, estimatedPoints: raid.estimatedPoints, expectedPoints: raid.expectedPoints }
      : null
    log('raid', t('log.raid', { unit: target.name, hex: hexId(target.col + 1, target.row), raiders })
      + (strike ? ` ${raidStrikeText(strike)}` : ''), { markers, raiders, ...(strike && { strike }) })
    // Personne ici pour le dérouler (cible dont ce joueur ne voit pas la
    // composition) : hors ligne, le raid est fini tout de suite ; en ligne,
    // le joueur visé le termine chez lui.
    if (!showRaid({ markers, raiders, strike }) && !props.online) {
      endRaid({ markerIds: markers.map((marker) => marker.id), unit: target.name, planeKeys: (raid.planes ?? []).map((plane) => plane.key) })
    }
  }
}

// Raids montrés au joueur visé, l'un après l'autre : la composition de sa
// task force frappée (TaskForceComposer.vue, lecture seule) avec les avions
// japonais et le navire que vise chaque attaque.
// Le bouton "Terminer le raid" clôt le raid (cf. `endRaid`).
const raidViews = ref([]) // [{ id, fleet, raid, title, markerIds, unit, planeKeys }]
let raidViewCount = 0
/** Montre le raid `{ markers, raiders, strike }` (données de l'entrée
 *  `raid`) au joueur qui voit la composition de sa cible — en jeu, ou reçu
 *  en ligne (cf. `applyRemoteEntry`) ; jamais au rejeu. Vrai s'il est
 *  montré. */
function showRaid({ markers, raiders, strike } = {}) {
  const target = counters.value.find((counter) => String(counter.id) === markers?.[0]?.attachedTo)
  if (!strike?.attacks || !target || !canSeeAlliedFleet(target)) return false
  raidViews.value = [...raidViews.value, { id: ++raidViewCount, fleet: moduleRules.alliedFleet(target),
    // Journal antérieur au pion unique : un pion par task force, à son nom.
    raid: { ...strike, raiders: raiders ?? markers.map((marker) => marker.name).join(', ') },
    title: t('raidView.title', { unit: target.name }), markerIds: markers.map((marker) => marker.id), unit: target.name, targetId: String(target.id),
    planeKeys: strike.planes.map((plane) => plane.key) }]
  return true
}

/** Fin du raid `{ markerIds, unit, planeKeys }` (bouton "Terminer le
 *  raid", cf. TaskForceComposer.vue) : son pion quitte la carte, et ses
 *  avions vont dans la case "Landing from Map" de leur support (cf.
 *  `moduleRules.landFromRaid`). Inscrit au journal (entrée `raidEnd`),
 *  d'où le rejeu et les autres joueurs le reprennent. */
function endRaid({ markerIds, unit, planeKeys }) {
  removeRaidMarkers(markerIds)
  moduleRules.landFromRaid(planeKeys)
  log('raidEnd', t('log.raidEnd', { unit }), { markerIds, planeKeys })
}
// Debug : "Probabilités" du raid montré (cf. RaidOddsModal.vue) — `{ title,
// planes, candidates, chosenId, chosenPoints }`, ou `null`.
const raidOdds = ref(null)
function openRaidOdds() {
  const view = raidViews.value[0]
  if (!view) return
  const planes = view.raid.planes ?? []
  raidOdds.value = { title: t('raidOdds.title', { unit: view.unit }), planes, candidates: moduleRules.raidCandidates(counters.value, planes),
    chosenId: view.targetId, chosenPoints: view.raid.expectedPoints ?? null }
}
function closeRaidView() {
  raidOdds.value = null
  const [view, ...rest] = raidViews.value
  raidViews.value = rest
  if (view) endRaid(view)
}
/** Retire de la carte les pions de raid `ids` — en jeu comme au rejeu. */
function removeRaidMarkers(ids) {
  const gone = new Set((ids ?? []).map(String))
  if (counters.value.some((counter) => gone.has(String(counter.id)))) counters.value = counters.value.filter((counter) => !gone.has(String(counter.id)))
}

/** Plan d'une frappe (cf. `moduleRules.raidPlan`), lisible : navires visés
 *  (par leur nom une fois la cible dévoilée) et groupes d'avions, chasseurs
 *  d'escorte, points de victoire espérés. */
function raidStrikeText({ planes, attacks, expectedPoints }) {
  const points = (value) => value.toLocaleString(currentLocale(), { maximumFractionDigits: 1 })
  const plane = (index) => [planes[index].name, planes[index].code].filter(Boolean).join(' ')
  const attackText = attacks.map((attack) => t('log.raidAttack', {
    target: attack.target.name
      ? [...new Set([attack.target.type, attack.target.name])].join(' ')
      : t(`log.raidTargets.${attack.target.role}`, { n: attack.target.index + 1 }),
    groups: attack.groups.map((group) => group.map(plane).join(' + ')).join(' | '),
    points: points(attack.expectedPoints),
  })).join(' ; ')
  const used = new Set(attacks.flatMap((attack) => attack.groups.flat()))
  const escorts = planes.flatMap((_, index) => (used.has(index) ? [] : [plane(index)]))
  return t('log.raidStrike', { attacks: attackText, points: points(expectedPoints) })
    + (escorts.length ? ` ${t('log.raidEscort', { planes: escorts.join(', ') })}` : '')
}

/** Cycle des avions sur leur support (cf. `moduleRules.airCycle`) pour le
 *  pas courant de la piste et son camp, lus à la source (TurnTracker.vue) :
 *  au rejeu en avance rapide, les entrées `turn` et `rollOrder` l'appellent
 *  pas à pas, les watchers ne voyant que le dernier. Sans effet s'il a déjà
 *  joué pour ce pas. */
function runAirCycle() {
  const step = turnTrackerRef.value?.currentStep
  if (step == null) return
  moduleRules.airCycle(step, turnTrackerRef.value?.currentSlot?.phase ?? null, sideOfStep(trackConfig, step, turnTrackerRef.value?.rollOrders))
}
watch([() => turnInfo.value.step, () => turnInfo.value.activeSideKey], runAirCycle)

/** Pose les pions d'un raid — en jeu comme au rejeu. Sa cible est désormais
 *  CONNUE du camp qui l'a frappée (cf. `moduleRules.noteRaided`, bordure
 *  verte, et `forgetRecon`). */
function placeRaidMarkers(markers) {
  for (const marker of markers ?? []) moduleRules.noteRaided(marker.attachedTo, marker.placedTurn ?? turnInfo.value.turn)
  forgetRecon((markers ?? []).map((marker) => marker.attachedTo))
  const fresh = (markers ?? []).filter((marker) => !counters.value.some((counter) => counter.id === marker.id))
  if (fresh.length) counters.value = [...counters.value, ...fresh.map((marker) => ({ ...marker }))]
}
/** Les unités `ids` sont désormais CONNUES de l'adversaire (raid, contact
 *  d'un combat naval) — en jeu comme au rejeu : leurs pions de
 *  reconnaissance (résultats de recherche, "Sighted") quittent la carte
 *  sans retourner dans la tasse — leurs chits sont retirés du jeu (cf.
 *  `removedSearchChits`) —, et elles n'ont plus d'état de repérage. */
function forgetRecon(ids) {
  const known = new Set(ids.map(String))
  const recon = (counter) => (counter.searchResult || counter.sighted) && known.has(String(counter.attachedTo))
  if (counters.value.some(recon)) counters.value = counters.value.filter((counter) => !recon(counter))
  if ([...known].some((id) => sightings.value.has(id))) {
    sightings.value = new Map([...sightings.value].filter(([id]) => !known.has(id)))
  }
}
// Tour en cours, pour le statut des task forces connues (cf.
// `moduleRules.isKnownTarget`).
watch(() => turnInfo.value.turn, (turn) => moduleRules.noteTurn(turn), { immediate: true })
watch([phase, () => turnInfo.value.step, () => turnInfo.value.activeSideKey, isReplaying], () => nextTick(playEngineStep))

// --- Reconnaissance (`moduleRules.reconPhase` — cf. lib/useCoralSea.js) :
// pendant cette phase, chaque SOURCE de reconnaissance du camp actif
// (`moduleRules.reconChecks` — base aérienne, porte-avions) explore jusqu'à
// `checks` hex différents de sa portée. Un chit est tiré de la tasse de
// recherche, son pion posé sur l'unité explorée et son résultat appliqué
// (cf. `performSearch`, entrée `search` du journal).
//   - Camp du MOTEUR (`moduleRules.autoMoveSide`) : parmi les sources qui
//     ont encore un check et une cible, il choisit une source et l'une de
//     ses cibles (surlignée sur la carte) par l'IA de repérage du module
//     (`moduleRules.reconChoice` — à la mer de Corail, celle du scénario ;
//     décision inscrite au journal, cf. `logAiRecon` — au hasard sans IA),
//     et attend : le joueur ouvre le
//     "Rapport de reconnaissance" d'un clic droit sur une unité de cet hex
//     (cf. `reportRecon`). Puis la source suivante ; quand il n'en reste
//     plus, le joueur passe la phase ("suivant").
//   - Camp du JOUEUR (`moduleRules.manualReconSide`) : il clique une source
//     (surlignée), puis une cible à sa portée (cf. `onManualRecon`). Le chit
//     tiré lui reste caché — un pion "Search" générique le remplace sur la
//     carte — et un toast lui dit ce que ses avions ont vu.
const reconTarget = ref(null) // { col, row, source: { key, base, checks } } | null
// Checks déjà faits par chaque source, sous la clé "pas:source" — le pas de
// la piste, lu sur TurnTracker.vue (à jour tout de suite, même au rejeu),
// suffit à les oublier à la phase suivante. Rétabli par les entrées `search`.
const reconUses = ref(new Map())
const reconUseKey = (key) => `${turnTrackerRef.value?.currentStep}:${key}`
const reconUsesOf = (key) => reconUses.value.get(reconUseKey(key)) ?? 0
function noteReconUse(key) {
  reconUses.value = new Map(reconUses.value).set(reconUseKey(key), reconUsesOf(key) + 1)
}
const isReconTargetHex = (hex) => reconTarget.value?.col === hex.c && reconTarget.value?.row === hex.r
const searchBagLeft = () => Object.values(moduleRules.searchBag?.value ?? {}).some((count) => count > 0)

/** Le camp `side` est-il dans sa phase de reconnaissance ? */
function reconPhaseOf(side) {
  return !!moduleRules.reconPhase && !!side && turnInfo.value.activeSideKey === side
    && turnTrackerRef.value?.currentSlot?.phase === moduleRules.reconPhase
}

/** Checks que le camp `side` peut encore faire : sources qui ont un check
 *  et au moins une cible. */
function openReconChecks(side) {
  return (moduleRules.reconChecks(counters.value, side, turnTrackerRef.value?.currentStep) ?? [])
    .filter((check) => check.targets.length && reconUsesOf(check.source.key) < check.source.checks)
}

/** Désigne le prochain hex à explorer — aucun s'il n'y en a plus (ou si
 *  la tasse de recherche est vide) : le joueur passe alors la phase. */
function continueEngineRecon() {
  reconTarget.value = null
  if (reconPhaseOf(moduleRules.autoMoveSide) && searchBagLeft()) {
    const checks = openReconChecks(moduleRules.autoMoveSide)
    const choice = checks.length ? moduleRules.reconChoice(checks, counters.value) : null
    if (choice) {
      reconTarget.value = { ...choice.target, source: choice.source }
      logAiRecon(choice)
    } else if (checks.length) {
      const check = checks[Math.floor(Math.random() * checks.length)]
      reconTarget.value = { ...check.targets[Math.floor(Math.random() * check.targets.length)], source: check.source }
    }
  }
}

// --- Reconnaissance du joueur : source choisie (clé), en attente de cible.
const manualReconSource = ref(null)
watch(() => turnInfo.value.step, () => { reconTarget.value = null; manualReconSource.value = null })

/** Phase de reconnaissance du camp joué à la main (mode Assisté). */
const manualReconActive = computed(() => props.assisted && reconPhaseOf(moduleRules.manualReconSide))
/** Checks encore possibles pour le joueur (cf. `openReconChecks`). */
const manualReconChecks = computed(() => (manualReconActive.value && searchBagLeft()
  ? openReconChecks(moduleRules.manualReconSide) : []))
const manualReconCheck = computed(() => manualReconChecks.value.find((check) => check.source.key === manualReconSource.value) ?? null)
const isManualReconSourceHex = (hex) => manualReconChecks.value.some((check) => check.source.col === hex.c && check.source.row === hex.r)
const isManualReconChosenHex = (hex) => manualReconCheck.value?.source.col === hex.c && manualReconCheck.value?.source.row === hex.r
const isManualReconTargetHex = (hex) => !!manualReconCheck.value?.targets.some((target) => target.col === hex.c && target.row === hex.r)

/** Clic pendant la reconnaissance du joueur (sur un pion ou un hex) : une
 *  source la choisit, une cible de la source choisie est explorée. Vrai si
 *  le clic a été consommé. */
function onManualRecon(hex, clicked = null) {
  if (!manualReconActive.value) return false
  const source = manualReconChecks.value.find((check) =>
    (clicked && check.source.unitId === String(clicked.id)) || (!clicked && check.source.col === hex.c && check.source.row === hex.r))
  if (source) {
    manualReconSource.value = manualReconSource.value === source.source.key ? null : source.source.key
    return true
  }
  const check = manualReconCheck.value
  if (check && isManualReconTargetHex(hex)) {
    const enemies = counters.value.filter((counter) => counter.col === hex.c && counter.row === hex.r
      && moduleRules.reconTargetOf(counter, moduleRules.manualReconSide))
    const unit = clicked && enemies.includes(clicked) ? clicked : enemies.at(-1)
    if (unit) performSearch(unit, check.source, { hidden: true })
    // Plus rien à faire pour cette source : elle se désélectionne.
    if (!manualReconCheck.value) manualReconSource.value = null
  }
  return true
}

// --- Reconnaissance à deux joueurs (prop `duel` ; `duel.recon` du scénario
// : `{ role, range, zones: { camp: n } }`, cf. coral-sea.json). À sa phase
// de Reconnaissance, le joueur actif désigne ses hex de reco au clic (un
// second clic l'annule) : `zones[camp]` par task force de rôle `role` sur
// la carte — ses porte-avions —, chacun à `range` hex ou moins de l'une
// d'elles (cf. `duelReconFits`). Un hex de reco couvre une ZONE : lui et
// ses 6 voisins. "Décollage" tire aussitôt un chit par zone (avec remise)
// et pose ce qu'il donne (cf. shared/duelRules.js::resolveRecon) : des
// pions "Sighted" sur les task forces ennemies de la zone, ou un leurre sur
// l'un de ses hex au hasard — en ligne, c'est le serveur qui tire et qui
// répond (cf. `launchDuelRecon`) —,
// sur la carte de ce joueur seul (cf. `isShownCounter`), à la place de
// ceux de sa reconnaissance précédente, jusqu'aux raids du tour suivant —
// à défaut, jusqu'à la phase de Mouvement suivante (cf. `sightingGone`). Les
// pions ne suivent pas les task forces repérées. Les avions rentrés, le
// panneau se referme et un message dit combien de pions ils ont posés.
// Chaque repérage, vrai ou faux, laisse un triangle durable sur
// l'hex, avec ce qui a été vu et quand (cf. `duelSightingMarks`). Le chit
// reste caché — sauf au journal en mode debug (cf. `journalDebugNote`) :
// rien ne distingue une zone vide d'un "Contact Lost".
// L'adversaire, lui, voit ses task forces survolées — bordure jaune, quel
// que soit le résultat (cf. `isScouted`) — et une modale le lui dit au
// début de son tour suivant (cf. `reconsSufferedBy`). Inscrit au journal
// (entrée `duelRecon`), d'où le rejeu reprend le tout.
const duelRecon = props.duel ? scenario?.duel?.recon ?? null : null
// Hex de reco désignés (`{ col, row }`) au pas `step` de la piste, montrés
// jusqu'à la fin de la phase ; `found` : pions posés au décollage.
const duelReconPlan = ref({ step: null, centers: [], found: 0 })
// Pas de la piste où le camp actif a décollé — une fois par phase.
const duelReconLaunched = ref(new Set())
// Reconnaissances de la partie, dans l'ordre (cf. `applyDuelRecon`).
const duelRecons = ref([])
// Task forces survolées par la DERNIÈRE reconnaissance de chaque camp, quel
// qu'en soit le résultat (`zones[].fleets`) — jusqu'à la suivante de ce camp,
// ou à la nuit suivante (cf. `nightSince`).
const duelScoutedIds = computed(() => {
  const latest = new Map(duelRecons.value.map((recon) => [recon.side, recon]))
  return new Set([...latest.values()].filter((recon) => !nightSince(recon.turn))
    .flatMap((recon) => recon.zones.flatMap((zone) => zone.fleets ?? [])))
})
// Triangles des repérages (cf. `launchDuelRecon`) : un par camp qui a
// cherché et par hex où il a posé des pions "Sighted", vrais ou leurres,
// pour toute la partie — de la couleur du camp vu, au centre de l'hex, sous
// les pions (un pion "Sighted" encore là le couvre), sur la carte de ce camp
// seul. `sightings` : ce qu'il y a vu, tour par tour (cf. `sightingTip`).
const duelSightingMarks = computed(() => {
  if (!props.duel) return []
  const sides = Object.keys(props.module.sides ?? {})
  const marks = new Map()
  for (const recon of duelRecons.value) {
    if (blindView.value && hiddenSide(recon.side)) continue
    const seenSide = sides.find((side) => side !== recon.side)
    for (const marker of recon.zones.flatMap((zone) => zone.markers)) {
      const key = `${recon.side}:${marker.col},${marker.row}`
      if (!marks.has(key)) marks.set(key, { key, side: recon.side, color: sideColor(seenSide), col: marker.col, row: marker.row, sightings: [] })
      marks.get(key).sightings.push({ id: marker.id, src: marker.src, name: t(`sighting.${marker.sighted}`),
        detail: t(marker.placedTime ? 'duelRecon.seenAt' : 'duelRecon.seenTurn', { turn: marker.placedTurn, time: marker.placedTime }) })
    }
  }
  const { a: radius } = calibration
  const size = radius * 0.44
  const half = size * 0.433 // demi-hauteur d'un triangle équilatéral de côté `size`
  return [...marks.values()].map((mark) => {
    const { x, y } = hexCenterPx(mark)
    const points = [[x, y - half], [x - size / 2, y + half], [x + size / 2, y + half]]
    return { ...mark, points: points.map(([px, py]) => px.toFixed(1) + ',' + py.toFixed(1)).join(' ') }
  })
})
// Bulle d'aide d'un triangle survolé (cf. StackPopup.vue) : `{ anchor,
// title, counters }`, ou `null`.
const sightingTip = ref(null)
function showSightingTip(mark, event) {
  sightingTip.value = { anchor: event.target.getBoundingClientRect(), counters: mark.sightings,
    title: t('duelRecon.marksTitle', { hex: hexId(mark.col + 1, mark.row) }) }
}
// Survol à la souris ; au doigt, la bulle s'ouvre à l'appui (cf.
// Counter.vue, même raison : Safari iOS avalerait le clic).
const onSightingEnter = (mark, event) => { if (event.pointerType === 'mouse') showSightingTip(mark, event) }
const onSightingLeave = (event) => { if (event.pointerType === 'mouse') sightingTip.value = null }
const onSightingTap = (mark, event) => { if (event.pointerType !== 'mouse') showSightingTip(mark, event) }
/** Clic sur un triangle : vaut clic sur son hex. */
function onSightingMarkClick(mark) {
  const hex = hexes.value.find((candidate) => candidate.c === mark.col && candidate.r === mark.row)
  if (hex) onHex(hex)
}

/** Complément d'une entrée du journal en mode debug (cf. JournalPanel.vue,
 *  `debugNote`) : chit tiré pour chaque zone d'une reconnaissance à deux. */
function journalDebugNote(entry) {
  if (entry.kind !== 'duelRecon' || !entry.data?.zones) return null
  const chitName = (chit) => moduleRules.searchResults?.[chit]?.name ?? chit
  // Zone vide : le second chit d'un Misdirect (cf. shared/duelRules.js, règle 7).
  const chits = entry.data.zones.map((zone) => `${zone.hex} ${chitName(zone.chit)}${zone.redraw ? ` → ${chitName(zone.redraw)}` : ''}`)
  return t('log.duelReconChits', { chits: chits.join(', ') })
}

/** Bordure jaune d'une task force survolée (cf. Counter.vue, `scouted`) :
 *  sur la carte de son camp seulement — l'autre ignore ce que ses avions ont
 *  survolé. */
const isScouted = (counter) => duelScoutedIds.value.has(String(counter.id))
  && (!blindView.value || sideOfCounter(counter) === viewSide.value)
// Pas de la piste où le joueur a refermé le panneau ("Continuer") : sa
// reconnaissance impossible, sans porte-avions (faite, il se referme seul).
const duelReconClosed = ref(null)
// Pas de la piste où le joueur a renoncé à sa reconnaissance ("Annuler les
// vols", cf. `askCancelFlights`) : plus d'hex de reco à désigner.
const duelReconDeclined = ref(null)
const currentStepNow = () => turnTrackerRef.value?.currentStep ?? null
/** Phase de reconnaissance du joueur devant l'écran — pauses de fin de
 *  Mouvement levées (cf. `duelHalt`) ? */
const duelReconActive = computed(() => !!duelRecon && !handoverSide.value && !replayLocked.value && isLocalTurn.value
  && !duelHaltOpen.value && reconPhaseOf(turnInfo.value.activeSideKey) && duelReconDeclined.value !== currentStepNow())
const duelReconDone = computed(() => duelReconLaunched.value.has(currentStepNow()))
// En ligne : pas de la piste où le décollage attend la réponse du serveur
// (cf. `launchDuelRecon`, `reconRefused`).
const duelReconPending = ref(null)
const duelReconWaiting = computed(() => duelReconPending.value != null && duelReconPending.value === currentStepNow())
/** Panneau de la reconnaissance affiché : jusqu'au retour des avions — ou,
 *  sans porte-avions sur la carte, jusqu'à "Continuer". */
const duelReconPanel = computed(() => duelReconActive.value && !duelReconDone.value && duelReconClosed.value !== currentStepNow())
const closeDuelRecon = () => { duelReconClosed.value = currentStepNow() }
const duelReconCenters = computed(() => (duelReconPlan.value.step === currentStepNow() ? duelReconPlan.value.centers : []))
/** Porte-avions du camp actif sur la carte (rôle `duel.recon.role`). */
const duelReconCarriers = computed(() => {
  const side = turnInfo.value.activeSideKey
  return duelReconActive.value ? counters.value.filter((counter) => isDuelPiece(counter) && sideOfCounter(counter) === side
    && (counter.role ?? counterDefinition(counter.id)?.role) === duelRecon.role && !eliminatedIds.value.has(String(counter.id))) : []
})
const duelReconQuota = computed(() => duelRecon?.zones?.[turnInfo.value.activeSideKey] ?? 0)
const duelReconMax = computed(() => duelReconCarriers.value.length * duelReconQuota.value)

/** Les hex de reco `centers` se répartissent-ils entre les porte-avions
 *  (cf. shared/duelRules.js::reconFits) ? */
const duelReconFits = (centers) => reconFits(centers, duelReconCarriers.value, duelReconQuota.value, duelRecon.range)

/** Hex ("col,row") où le joueur peut encore désigner un hex de reco. */
const duelReconPicks = computed(() => {
  const centers = duelReconCenters.value
  if (!duelReconActive.value || duelReconDone.value || centers.length >= duelReconMax.value) return new Set()
  const taken = new Set(centers.map((center) => center.col + ',' + center.row))
  return new Set(hexes.value.map((hex) => ({ col: hex.c, row: hex.r }))
    .filter((hex) => !taken.has(hex.col + ',' + hex.row)
      && duelReconCarriers.value.some((carrier) => hexDistance(carrier, hex) <= duelRecon.range)
      && duelReconFits([...centers, hex]))
    .map((hex) => hex.col + ',' + hex.row))
})

// Affichage des zones désignées : leurs hex de reco, et leurs zones — sans
// recouvrement, chaque hex dans une seule (cf. shared/duelRules.js::
// reconZones, règle 4), comme au tirage.
const duelReconCenterHexes = computed(() => (duelReconActive.value
  ? duelReconCenters.value.map((center) => hexes.value.find((hex) => hex.c === center.col && hex.r === center.row)).filter(Boolean) : []))
const duelReconZones = computed(() => {
  if (!duelReconCenterHexes.value.length) return []
  const byKey = new Map(hexes.value.map((hex) => [hex.c + ',' + hex.r, hex]))
  return reconZones(duelReconCenters.value, hexOnMap).map((cells) => cells.map((cell) => byKey.get(cell.col + ',' + cell.row)).filter(Boolean))
})
const duelReconZoneHexes = computed(() => duelReconZones.value.flat())
// Voisin de chaque côté d'un hex — le côté `i` va de son sommet `i` au
// suivant (cf. `hexes`) —, selon la parité de sa colonne (colonnes impaires
// décalées vers le bas, cf. shared/hex.js).
const HEX_SIDE_NEIGHBORS = {
  even: [[-1, -1], [0, -1], [1, -1], [1, 0], [0, 1], [-1, 0]],
  odd: [[-1, 0], [0, -1], [1, 0], [1, 1], [0, 1], [-1, 1]],
}
/** Contour de chaque zone de reco (tracé SVG) : les côtés de ses hex qui ne
 *  donnent pas sur un autre de ses hex — la limite entre deux zones voisines
 *  se voit. */
const duelReconZoneBorders = computed(() => duelReconZones.value.map((zone) => {
  const inZone = new Set(zone.map((hex) => hex.c + ',' + hex.r))
  return zone.flatMap((hex) => {
    const corners = hex.pts.split(' ')
    return HEX_SIDE_NEIGHBORS[hex.c % 2 ? 'odd' : 'even']
      .flatMap(([dc, dr], side) => (inZone.has(`${hex.c + dc},${hex.r + dr}`) ? [] : [`M${corners[side]}L${corners[(side + 1) % 6]}`]))
  }).join('')
}))

/** Clic pendant la reconnaissance à deux (sur un hex ou un pion) : désigne
 *  ou annule un hex de reco. Vrai si le clic est consommé — tous le sont
 *  pendant cette phase. */
function onDuelRecon(hex) {
  if (!duelReconActive.value) return false
  if (duelReconDone.value || duelReconWaiting.value) return true
  const centers = duelReconCenters.value
  const kept = centers.filter((center) => center.col !== hex.c || center.row !== hex.r)
  if (kept.length < centers.length) duelReconPlan.value = { step: currentStepNow(), centers: kept, found: 0 }
  else if (duelReconPicks.value.has(hex.c + ',' + hex.r)) {
    duelReconPlan.value = { step: currentStepNow(), centers: [...centers, { col: hex.c, row: hex.r }], found: 0 }
  }
  return true
}

/** Pions "Sighted" de la zone `zone` (rang `index`) de la reconnaissance
 *  `recon` (cf. `moduleRules.sightings`, image de la faction repérée) : sur
 *  la carte du camp qui a cherché seul (cf. `isShownCounter`), sans suivre
 *  aucune unité. Ids et heure tirés de la reconnaissance elle-même, pour
 *  que le rejeu les retrouve à l'identique. Un journal plus ancien porte
 *  ses pions tout faits (`zone.markers`). */
function reconMarkers(recon, zone, index) {
  if (zone.markers) return zone.markers
  const placedTime = turnInfoOf(trackConfig, recon.turn)?.time ?? null
  return (zone.sightings ?? []).map((sighting, rank) => {
    const look = moduleRules.sightings?.[sighting.sighted]
    return { id: `sighted-${recon.side}-${recon.step}-${index}-${rank}`, name: look?.name ?? sighting.sighted, code: look?.name ?? sighting.sighted,
      type: 'marker', faction: 'markers', src: look?.src?.[sighting.faction], col: sighting.col, row: sighting.row, sighted: sighting.sighted,
      reconSide: recon.side, placedStep: recon.step, placedTurn: recon.turn, placedTime }
  })
}

/** Ligne de journal de la reconnaissance `recon`, pour le camp qui a
 *  cherché : ses hex de reco, et combien de pions "Sighted" elle a posés. */
function duelReconText(recon) {
  const found = recon.zones.reduce((count, zone, index) => count + reconMarkers(recon, zone, index).length, 0)
  return t('log.duelRecon', { side: sideLabel(recon.side), hexes: recon.zones.map((zone) => zone.hex).join(', '), n: found }, found)
}

/** "Décollage" : un chit par zone, ses pions "Sighted" posés, le tout
 *  inscrit au journal (entrée `duelRecon` : `{ side, step, turn, zones: [{
 *  hex, col, row, fleets, chit, sightings }] }` — cf. shared/duelRules.js::
 *  resolveRecon). En ligne, ce navigateur ignore où sont les task forces
 *  adverses : il envoie ses hex de reco au serveur, qui tire les chits et
 *  renvoie au chercheur ce qu'il a vu — ni chits ni task forces de la zone
 *  —, à l'adversaire ses seules task forces survolées (cf.
 *  server/src/duel.js, `applyRemoteEntry`). */
function launchDuelRecon() {
  const centers = duelReconCenters.value
  if (!duelReconActive.value || duelReconDone.value || duelReconWaiting.value || !centers.length) return
  const step = currentStepNow()
  if (props.online) {
    duelReconPending.value = step
    emit('recon', { step, centers: centers.map(({ col, row }) => ({ col, row })) })
    return
  }
  const side = turnInfo.value.activeSideKey
  const enemySide = enemySideOf(side)
  const enemies = counters.value.filter((counter) => isDuelPiece(counter) && sideOfCounter(counter) !== side
    && !eliminatedIds.value.has(String(counter.id)))
    .map((counter) => ({ id: counter.id, col: counter.col, row: counter.row, faction: counter.faction,
      role: counter.role ?? counterDefinition(counter.id)?.role }))
  // Task forces du chercheur : pas de faux pion à côté d'elles (cf.
  // shared/duelRules.js, règle 7).
  const friends = counters.value.filter((counter) => isDuelPiece(counter) && sideOfCounter(counter) === side
    && !eliminatedIds.value.has(String(counter.id))).map(({ col, row }) => ({ col, row }))
  const zones = resolveRecon({ centers, enemies, friends, enemyFaction: props.module.sides?.[enemySide]?.[0] ?? enemySide, onMap: hexOnMap })
  // Hex des task forces survolées, comme le serveur les donne à la cible en
  // ligne (cf. server/src/duel.js::recon).
  const fleets = scoutedFleetsOf({ zones })
  const hexes = Object.fromEntries(fleets.map((id) => {
    const enemy = enemies.find((candidate) => String(candidate.id) === String(id))
    return [id, enemy ? hexId(enemy.col + 1, enemy.row) : null]
  }))
  const recon = { side, step, turn: turnInfo.value.turn, zones, hexes, track: TRACK_VERSION }
  applyDuelRecon(recon)
  log('duelRecon', duelReconText(recon), recon)
  // Sur cet écran, l'entrée du chercheur est cachée à sa cible (cf.
  // `journalEntryVisible`) : la cible a la sienne, ses task forces survolées
  // et leurs hex.
  if (fleets.length) {
    const scouted = { side: enemySide, by: side, step, turn: recon.turn, fleets, hexes }
    log('duelScouted', scoutedText(scouted), scouted)
  }
}
// Moins d'hex de reco que le maximum (`duelReconMax`) : décoller, ou renoncer
// à tous les vols, se confirme d'abord — `{ title, message, confirmLabel,
// action }`, ou `null` (modale fermée).
const reconConfirm = ref(null)
/** "Décollage" : tout de suite si le joueur a désigné le maximum d'hex de
 *  reco, sinon après confirmation. */
function askLaunchDuelRecon() {
  const n = duelReconCenters.value.length
  if (n >= duelReconMax.value) return launchDuelRecon()
  reconConfirm.value = { title: t('duelRecon.launchShortTitle'), message: t('duelRecon.launchShort', { n, max: duelReconMax.value }),
    confirmLabel: t('duelRecon.launch'), action: launchDuelRecon }
}
/** "Annuler les vols" : le joueur renonce à sa reconnaissance de la phase,
 *  après confirmation — ses hex de reco désignés sont oubliés. */
function askCancelFlights() {
  reconConfirm.value = { title: t('duelRecon.cancelTitle'), message: t('duelRecon.cancelText', { max: duelReconMax.value }, duelReconMax.value),
    confirmLabel: t('duelRecon.cancelConfirm'), action: () => {
      const step = currentStepNow()
      duelReconPlan.value = { step, centers: [], found: 0 }
      duelReconDeclined.value = step
    } }
}
function confirmRecon() {
  const action = reconConfirm.value?.action
  reconConfirm.value = null
  action?.()
}

/** En ligne : le serveur a refusé le décollage (cf. RoomLobby.vue) — le
 *  joueur peut le relancer. */
function reconRefused() {
  duelReconPending.value = null
}

/** La reconnaissance `recon` (cf. `launchDuelRecon`) : ses pions "Sighted"
 *  remplacent ceux de la précédente du même camp — en jeu comme au rejeu.
 *  En ligne, l'adversaire n'en reçoit que ses task forces survolées
 *  (`zones[].fleets`, sans hex de reco) : rien à poser chez lui. */
function applyDuelRecon(recon) {
  const zones = recon.zones.map((zone, index) => ({ ...zone, markers: reconMarkers(recon, zone, index) }))
  duelRecons.value = [...duelRecons.value, { ...recon, zones }]
  if (!zones.some((zone) => zone.col != null)) return
  const markers = zones.flatMap((zone) => zone.markers)
  counters.value = [...counters.value.filter((counter) => counter.reconSide !== recon.side), ...markers.map((marker) => ({ ...marker }))]
  duelReconLaunched.value = new Set(duelReconLaunched.value).add(recon.step)
  if (duelReconPending.value === recon.step) duelReconPending.value = null
  duelReconPlan.value = { step: recon.step, centers: zones.map(({ col, row }) => ({ col, row })), found: markers.length }
  // Avions rentrés : le panneau se referme (cf. `duelReconPanel`), un
  // message dit ce qu'ils ont posé.
  if (!isReplaying.value) reconToast.value = { id: newUid(), text: t('duelRecon.done', { n: markers.length }, markers.length) }
}

// --- Support de task force (cf. `moduleRules.fleetDisplay`,
// FleetDisplayModal.vue) : pendant SA phase d'Opérations aériennes (mode
// Assisté), le menu du clic droit d'une task force ennemie repérée
// ("Sighted Carrier" ou "Sighted Fleet") propose "Attaque aérienne", qui
// montre ses navires sur leur support — À PORTÉE de ses porte-avions (cf.
// `moduleRules.airStrikeReach`) ; hors de portée, l'entrée est inerte et
// son infobulle dit pourquoi.
const fleetDisplay = ref(null) // { counter, title, readOnly? } | null
// Support montré, à jour (dommages, pertes des avions — cf.
// `moduleRules.fleetDisplay`).
const fleetDisplayLayout = computed(() => fleetDisplay.value && moduleRules.fleetDisplay(fleetDisplay.value.counter))
watch(() => turnInfo.value.step, () => { fleetDisplay.value = null })

const fleetDisplayActive = computed(() => props.assisted && !!moduleRules.fleetDisplayPhase
  && turnInfo.value.activeSideKey === moduleRules.fleetDisplaySide
  && turnTrackerRef.value?.currentSlot?.phase === moduleRules.fleetDisplayPhase)
// Une task force connue (contact d'un combat naval, cf.
// `moduleRules.isRevealed`) n'a plus d'état de repérage : elle se frappe
// sans.
const isSightedTaskForce = (counter) => moduleRules.isRevealed(counter)
  || ['carrierTF', 'fleetTF'].includes(sightings.value.get(String(counter.id)))

/** Task force ennemie repérée (ou connue), pendant la phase : ses navires
 *  se montrent si elle est à portée. */
const isFleetDisplayCandidate = (counter) => fleetDisplayActive.value
  && sideOfCounter(counter) !== moduleRules.fleetDisplaySide && isSightedTaskForce(counter)
/** Support de `counter` à montrer maintenant, ou `null`. */
function fleetDisplayOf(counter) {
  if (!isFleetDisplayCandidate(counter) || !moduleRules.airStrikeReach(counter, counters.value)) return null
  return moduleRules.fleetDisplay(counter)
}
/** Hex des task forces dont le support peut s'ouvrir (surlignés). */
const fleetDisplayHexes = computed(() => (fleetDisplayActive.value
  ? new Set(counters.value.filter((counter) => isUnit(counter) && fleetDisplayOf(counter)).map((counter) => counter.col + ',' + counter.row))
  : new Set()))

/** Mode debug : la composition secrète des task forces du moteur se
 *  consulte au clic droit (cf. `openComposition`) — en ligne, par le seul
 *  joueur de ce camp, comme les étiquettes secrètes (cf.
 *  `privateLabelVisible`). */
const debugCompositionVisible = computed(() => debug.value
  && (!props.online || !moduleRules.privateLabelSide || props.localSide === moduleRules.privateLabelSide))
/** Mode debug : montre le support de la task force `counter` (cf.
 *  `moduleRules.fleetDisplay`), à tout moment, repérée ou non. */
function openComposition(counter) {
  if (!moduleRules.fleetDisplay(counter)) return
  fleetDisplay.value = { counter, title: t('fleetDisplay.composition', { unit: privateLabelOf(counter) ?? counter.name, hex: hexId(counter.col + 1, counter.row) }) }
}
/** Task force ennemie CONNUE du joueur (cf. `moduleRules.isRevealed`) : son
 *  support, à tout moment, en lecture seule (menu "Voir la composition"). */
function openKnownComposition(counter) {
  if (!moduleRules.fleetDisplay(counter)) return
  const unit = moduleRules.revealedLook(counter)?.name ?? counter.name
  fleetDisplay.value = { counter, readOnly: true, title: t('fleetDisplay.known', { unit, hex: hexId(counter.col + 1, counter.row) }) }
}

/** Ouvre le support de `counter` s'il en a un maintenant (menu "Attaque
 *  aérienne" du clic droit, cf. `onCounterContextMenu`). Vrai s'il s'est
 *  ouvert. */
function openFleetDisplay(counter) {
  const layout = fleetDisplayOf(counter)
  if (!layout) return false
  const hex = hexId(counter.col + 1, counter.row)
  const title = moduleRules.isRevealed(counter)
    ? t('fleetDisplay.known', { unit: moduleRules.revealedLook(counter)?.name ?? counter.name, hex })
    : t('fleetDisplay.title', { sighting: t(`sighting.${sightings.value.get(String(counter.id))}`), hex })
  fleetDisplay.value = { counter, title }
  return true
}

// --- Dommages des navires (cf. `moduleRules.damageOf`) : le joueur les
// pose au clic droit sur un navire d'un support — japonais (cf.
// FleetDisplayModal.vue) comme le sien (cf. TaskForceComposer.vue), à tout
// moment sauf pendant un rejeu. Inscrits au journal (entrée `shipDamage`).
const shipDamageEditable = computed(() => !!moduleRules.shipDamages && !replayLocked.value)
function setShipDamage({ ship, state }) {
  moduleRules.setShipDamage(ship.key, state)
  log('shipDamage', t('log.shipDamage', { ship: `${ship.type} ${ship.name}`, state: t(`damage.${state}`) }), { key: ship.key, state })
  // Un porte-avions a peut-être coulé (cf. `convertCarrierlessFleets`).
  if (moduleRules.shipDamages?.[state]?.sunk) {
    carrierCheckDue = true
    nextTick(convertCarrierlessFleets)
  }
}

// --- Carrier TF sans porte-avions (cf. lib/useCoralSea.js, en-tête
// "CARRIER TF SANS PORTE-AVIONS") : toute "Carrier TF" de la carte qui a
// perdu son dernier porte-avions (cf. `moduleRules.isCarrierless`) devient
// la "Fleet TF" libre de plus petit numéro (cf.
// `moduleRules.freeFleetTaskForce`), sur la disposition "Fleet TF" — une
// fois fermés le raid, le support ou la composition où il a coulé, et les
// combats navals de la phase, jamais pendant un rejeu. Examinée après
// chaque naufrage, chaque fermeture, et à la fin d'un rejeu (une partie
// rechargée dont le journal précède cette règle est ainsi rattrapée).
// Inscrit au journal (entrée `fleetConversion`), d'où le rejeu et les
// autres joueurs le reprennent (cf. `applyFleetConversion`) ; en ligne,
// seul le navigateur qui a coulé le porte-avions l'examine.
let carrierCheckDue = false
function convertCarrierlessFleets() {
  if (!props.assisted || isReplaying.value || replayLocked.value || (props.online && !carrierCheckDue)) return
  if (raidViews.value.length || fleetDisplay.value || alliedComposer.value || navalView.value || navalQueue.value) return
  carrierCheckDue = false
  const carrierless = new Set(counters.value.map((counter) => moduleRules.taskForceOf(counter))
    .filter((tf) => tf && moduleRules.isCarrierless(tf)))
  for (const from of carrierless) {
    const to = moduleRules.freeFleetTaskForce(from, counters.value, eliminatedIds.value)
    if (!to) continue
    const unit = fleetUnitOf(from)
    // Le Japonais ne trahit pas quelle task force porte son leurre : les
    // pions ne sont nommés que s'il est connu du joueur US.
    const named = !unit || unit.faction !== moduleRules.autoMoveSide || moduleRules.isRevealed(unit)
    const where = unit ? hexId(unit.col + 1, unit.row) : '—'
    const text = named
      ? t('log.fleetConversion', { from: counterDefinition(from)?.name ?? from, to: counterDefinition(to)?.name ?? to, hex: where })
      : t('log.fleetConversionHidden', { hex: where })
    applyFleetConversion({ from, to })
    log('fleetConversion', text, { from, to })
  }
}

/** Pion de la carte qui EST la task force `tf` : le sien, ou le leurre
 *  japonais qui la porte (cf. `moduleRules.taskForceOf`). */
function fleetUnitOf(tf) {
  return counters.value.find((counter) => String(counter.id) === tf || moduleRules.taskForceOf(counter) === tf) ?? null
}

/** La "Carrier TF" `from` devient la "Fleet TF" `to` — en jeu comme au
 *  rejeu (cf. `moduleRules.convertFleet`). Un pion de la carte qui est
 *  `from` (task force alliée) est remplacé par `to`, à sa place dans la
 *  pile, et ce qui le suivait le suit : pions de repérage, de recherche ou
 *  de raid, état de repérage, combats du tour, mouvement du tour. `from`
 *  retourne aux renforts, avec un plein de MP (cf. `resetMp`). Le leurre
 *  qui porte une task force japonaise, lui, reste : il en montre
 *  simplement le nouveau pion (cf. `moduleRules.revealedLook`). */
function applyFleetConversion({ from, to }) {
  moduleRules.convertFleet(from, to)
  const index = counters.value.findIndex((counter) => String(counter.id) === from)
  const definition = counterDefinition(to)
  if (index === -1 || !definition) return
  const old = counters.value[index]
  const next = counters.value.map((counter) => (counter.attachedTo === from ? { ...counter, attachedTo: to } : counter))
  next[index] = { ...definition, col: old.col, row: old.row }
  counters.value = next
  const rekeyMap = (map) => (map.has(from) ? new Map([...map].map(([id, value]) => [id === from ? to : id, value])) : map)
  const rekeySet = (set) => (set.has(from) ? new Set([...set].map((id) => (id === from ? to : id))) : set)
  sightings.value = rekeyMap(sightings.value)
  foughtFleets.value = rekeyMap(foughtFleets.value)
  movedThisTurnIds.value = rekeySet(movedThisTurnIds.value)
  lockedFromSelectionIds.value = rekeySet(lockedFromSelectionIds.value)
  navalArrows.value = navalArrows.value.map((arrow) => ({ from: arrow.from === from ? to : arrow.from, to: arrow.to === from ? to : arrow.to }))
  if (String(selectedCounterId.value) === from) selectedCounterId.value = to
  resetMp(old)
}
/** Pertes d'un avion (cf. `moduleRules.planeStateOf`), posées comme les
 *  dommages d'un navire, sur tout avion d'un support. Entrée `planeState`. */
function setPlaneState({ plane, state }) {
  moduleRules.setPlaneState(plane.key, state)
  log('planeState', t('log.planeState', { plane: [plane.name, plane.code].filter(Boolean).join(' '), state: t(`planeState.${state}`) }), { key: plane.key, state })
}

// --- Combat naval (cf. lib/useCoralSea.js, en-tête "Combat naval", et
// lib/navalCombat.js) : à la phase `moduleRules.navalCombatPhase`, les task
// forces ennemies au contact se battent, un round par tour.
//   1. CONTACT : elles se connaissent désormais (entrée `navalContact`) ;
//   2. ORGANISATION par le camp qui a l'initiative : le moteur la décide
//      (cf. `moduleRules.planNavalBattles`) ; le joueur clique une de ses
//      task forces en contact, puis les task forces ennemies qu'elle attaque
//      — une flèche par attaque —, et valide quand chacune est dans une
//      bataille (rien à choisir : chaque groupe en contact n'en compte que
//      deux). Toutes les task forces reliées forment une bataille ;
//   3. chaque BATAILLE, l'une après l'autre (cf. NavalCombatModal.vue) :
//      portée, attaques, dés ; ses dommages sont posés (entrées
//      `shipDamage`) et elle est inscrite au journal (entrée
//      `navalCombat`), d'où le rejeu sait quelles task forces se sont déjà
//      battues ce tour.
// Le "suivant" reste bloqué tant que des task forces en contact ne se sont
// pas battues (cf. onPhaseNext) ; une partie rechargée en pleine phase
// reprend là. Jamais pendant un rejeu ; en ligne, chez le joueur qui
// affronte le moteur.
const navalOrg = ref(null) // { contacts, side, arrows: [{ from, to }], selected } : organisation par le joueur
const navalArrows = ref([]) // flèches des batailles en cours : [{ from, to }]
const navalQueue = ref(null) // { turn, initiative, battles: [[ids]], index }
const navalView = ref(null) // bataille ouverte : { battle, initiative, title, fleetNames }
const foughtFleets = ref(new Map()) // task force id -> tour de son dernier combat

/** Créneau de la piste en cours s'il est de la phase de combat naval. */
function navalCombatSlot() {
  const slot = turnTrackerRef.value?.currentSlot
  return moduleRules.navalCombatPhase && slot?.phase === moduleRules.navalCombatPhase ? slot : null
}
/** Ce navigateur mène-t-il les combats navals ? */
const navalDriver = () => props.assisted && !isReplaying.value && !replayLocked.value
  && (!props.online || props.localSide !== moduleRules.autoMoveSide)
/** Task forces qui se sont déjà battues ce tour. */
function foughtThisTurn() {
  const turn = turnInfo.value.turn
  return new Set([...foughtFleets.value].filter(([, when]) => when === turn).map(([id]) => id))
}
/** En ligne, chez le joueur qui ne mène pas les combats (cf. `navalDriver`) :
 *  des task forces en contact ne se sont pas encore battues ce tour — l'autre
 *  joueur les joue, ses batailles arrivent par le journal partagé. */
function navalCombatPending() {
  return props.assisted && !!navalCombatSlot() && !navalDriver()
    && moduleRules.navalContacts(counters.value, foughtThisTurn()).length > 0
}
/** Abandonne ici le combat naval en cours (organisation, batailles,
 *  flèches) — rejeu, ou sortie de la phase autrement que par la fin des
 *  batailles (ex. changement de pas venu d'un autre navigateur). */
function clearNavalCombat() {
  navalOrg.value = null
  navalQueue.value = null
  navalView.value = null
  navalArrows.value = []
}
const counterById = (id) => counters.value.find((counter) => String(counter.id) === String(id)) ?? null
/** Nom d'une task force en combat : celui de son vrai pion s'il est connu. */
function navalName(id) {
  const counter = counterById(id)
  return counter ? moduleRules.revealedLook(counter)?.name ?? counter.name : id
}
/** Task forces `ids`, camp par camp : "Japonais : TF 9, TF 7 ; Américains : TF 7". */
function namesBySide(ids) {
  const bySide = new Map()
  for (const id of ids) {
    const side = sideOfCounter(counterDefinition(id))
    bySide.set(side, [...(bySide.get(side) ?? []), navalName(id)])
  }
  return [...bySide].map(([side, names]) => `${sideLabel(side)} : ${names.join(', ')}`).join(' ; ')
}
/** Flèche d'un contact, de la task force du camp `side` vers l'autre. */
const arrowOf = (side) => (contact) => {
  const other = Object.keys(contact).find((key) => key !== side)
  return { from: contact[side], to: contact[other] }
}

/** Lance (ou reprend) le combat naval du tour s'il en reste un à jouer.
 *  Vrai tant qu'il bloque le passage à la suite. */
function startNavalCombat() {
  if (!navalCombatSlot() || !navalDriver()) return false
  if (navalOrg.value || navalQueue.value) return true
  const contacts = moduleRules.navalContacts(counters.value, foughtThisTurn())
  if (!contacts.length) return false
  const turn = turnInfo.value.turn
  const ids = [...new Set(contacts.flatMap((contact) => Object.values(contact)))]
  applyNavalContact(ids, turn)
  log('navalContact', t('log.navalContact', { units: namesBySide(ids) }), { ids, turn })
  const initiative = turnTrackerRef.value?.currentTurnInfo?.initiative ?? turnInfo.value.activeSideKey
  if (initiative === moduleRules.autoMoveSide) {
    const plan = moduleRules.planNavalBattles(contacts, counters.value, turn)
    beginNavalBattles(plan.battles, plan.arrows, initiative)
    return true
  }
  const groups = connectedGroups(contacts.map((contact) => Object.values(contact)))
  if (groups.every((group) => group.length === 2)) beginNavalBattles(groups, contacts.map(arrowOf(initiative)), initiative)
  else navalOrg.value = { contacts, side: initiative, arrows: [], selected: null }
  return true
}

/** Le contact fait se connaître les task forces `ids` (en jeu comme au
 *  rejeu) : celles du moteur, du joueur ; les autres, du moteur (cf.
 *  `forgetRecon`). */
function applyNavalContact(ids, turn) {
  for (const id of ids) {
    if (sideOfCounter(counterDefinition(id)) === moduleRules.autoMoveSide) moduleRules.noteRevealed(id, turn)
    else moduleRules.noteRaided(id, turn)
  }
  forgetRecon(ids)
}

/** Organisation par le joueur : clic sur une task force en contact — une
 *  des siennes la choisit, une ennemie au contact de celle choisie reçoit
 *  (ou perd) une flèche. */
function onNavalOrgClick(counter) {
  const org = navalOrg.value
  const id = String(counter.id)
  if (!org.contacts.some((contact) => Object.values(contact).includes(id))) return
  if (sideOfCounter(counter) === org.side) {
    org.selected = org.selected === id ? null : id
    return
  }
  if (!org.selected || !org.contacts.some((contact) => contact[org.side] === org.selected && Object.values(contact).includes(id))) return
  const index = org.arrows.findIndex((arrow) => arrow.from === org.selected && arrow.to === id)
  if (index >= 0) org.arrows.splice(index, 1)
  else org.arrows.push({ from: org.selected, to: id })
}
/** Task forces en contact encore sans bataille (organisation du joueur). */
const navalOrgMissing = computed(() => {
  const org = navalOrg.value
  if (!org) return []
  const linked = new Set(org.arrows.flatMap((arrow) => [arrow.from, arrow.to]))
  return [...new Set(org.contacts.flatMap((contact) => Object.values(contact)))].filter((id) => !linked.has(id))
})
function confirmNavalOrg() {
  const org = navalOrg.value
  if (!org || navalOrgMissing.value.length) return
  beginNavalBattles(connectedGroups(org.arrows.map((arrow) => [arrow.from, arrow.to])), org.arrows.slice(), org.side)
}

/** Les batailles `battles` (ids de task forces) sont décidées par `side` :
 *  au journal, puis la première s'ouvre. */
function beginNavalBattles(battles, arrows, side) {
  navalOrg.value = null
  navalArrows.value = arrows
  const names = (ids) => t('naval.versus', { a: namesBySide(ids.filter((id) => sideOfCounter(counterDefinition(id)) === side)),
    b: namesBySide(ids.filter((id) => sideOfCounter(counterDefinition(id)) !== side)) })
  log('navalBattles', t('log.navalBattles', { side: sideLabel(side), n: battles.length, battles: battles.map(names).join(' ; ') }, battles.length),
    { side, battles, arrows })
  navalQueue.value = { turn: turnInfo.value.turn, initiative: side, battles, index: 0 }
  openNavalBattle()
}

/** Ouvre la bataille suivante de la file, ou clôt le combat naval. */
function openNavalBattle() {
  const queue = navalQueue.value
  if (!queue) return
  if (queue.index >= queue.battles.length) {
    navalQueue.value = null
    navalArrows.value = []
    return
  }
  const ids = queue.battles[queue.index]
  const battle = moduleRules.navalBattle(ids, counters.value, queue.turn)
  const fleetNames = Object.fromEntries(Object.keys(battle.ships).map((side) => [side,
    ids.filter((id) => sideOfCounter(counterDefinition(id)) === side).map(navalName).join(', ')]))
  const when = t(battle.night ? 'naval.night' : 'naval.day')
  navalView.value = { battle, initiative: queue.initiative, fleetNames,
    title: t('naval.title', { n: queue.index + 1, total: queue.battles.length, when, turn: queue.turn }) }
}

/** Fin d'une bataille (cf. NavalCombatModal.vue) : au journal, puis ses
 *  dommages — le dernier état de chaque navire touché —, et la suivante. */
function onNavalBattleDone({ range, results }) {
  const queue = navalQueue.value
  const { battle, fleetNames } = navalView.value
  const ships = new Map(Object.values(battle.ships).flat().map((ship) => [ship.key, ship]))
  const shipName = (key) => `${ships.get(key)?.type ?? ''} ${ships.get(key)?.name ?? key}`.trim()
  const lines = results.map((result) => t('naval.logAttack', { side: result.side.toUpperCase(),
    shooters: result.shooters.map(shipName).join(' + '), firepower: result.firepower, target: shipName(result.target),
    die: result.die, bonus: result.bonus ? `+${result.bonus}` : '', damage: result.damage, outcome: t(`naval.state.${result.after}`) }))
  const where = Object.entries(fleetNames).map(([side, names]) => `${sideLabel(side)} (${names})`).join(` ${t('naval.against')} `)
  const when = battle.night ? t('naval.night') : t('naval.dayRange', { range: range ?? '—' })
  log('navalCombat', t('log.navalCombat', { fleets: where, when, attacks: lines.join(' ; ') || t('naval.noShot') }),
    { turn: queue.turn, fleetIds: battle.fleetIds, night: battle.night, range, results })
  noteFought(battle.fleetIds, queue.turn)
  const finals = new Map(results.map((result) => [result.target, result.after]))
  for (const [key, state] of finals) {
    const ship = ships.get(key)
    if (ship && state !== ship.damage) setShipDamage({ ship, state })
  }
  navalView.value = null
  queue.index += 1
  openNavalBattle()
}
function noteFought(ids, turn) {
  const next = new Map(foughtFleets.value)
  for (const id of ids) next.set(String(id), turn)
  foughtFleets.value = next
}

// Flèches des combats sur la carte : de la task force qui attaque vers sa
// cible, par-dessus les pions.
const navalArrowLines = computed(() => (navalOrg.value?.arrows ?? navalArrows.value).flatMap((arrow) => {
  const from = counterById(arrow.from)
  const to = counterById(arrow.to)
  if (!from || !to) return []
  const a = hexCenterPx(shownHex(from))
  const b = hexCenterPx(shownHex(to))
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
  const ux = (b.x - a.x) / length
  const uy = (b.y - a.y) / length
  const start = calibration.rowStep * 0.12
  const end = calibration.rowStep * 0.3
  return [{ key: `${arrow.from}>${arrow.to}`, x1: a.x + ux * start, y1: a.y + uy * start, x2: b.x - ux * end, y2: b.y - uy * end }]
}))
// Hex des task forces en contact (organisation du joueur), et celui de la
// task force choisie.
const navalOrgHexes = computed(() => {
  const org = navalOrg.value
  if (!org) return new Map()
  const out = new Map()
  for (const id of new Set(org.contacts.flatMap((contact) => Object.values(contact)))) {
    const counter = counterById(id)
    if (counter) out.set(counter.col + ',' + counter.row, out.get(counter.col + ',' + counter.row) || id === org.selected)
  }
  return out
})

// Nom de chaque camp, pour la modale de bataille.
const navalSideLabels = computed(() => Object.fromEntries(Object.keys(props.module.sides ?? {}).map((side) => [side, sideLabel(side)])))

// Entrée dans la phase de combat naval : il se lance tout seul. Sortie de
// la phase avant la fin des batailles : il est abandonné ici (cf.
// `clearNavalCombat`).
watch(() => turnInfo.value.step, () => nextTick(() => {
  if (!navalCombatSlot()) clearNavalCombat()
  startNavalCombat()
}))

// --- Composition des task forces du joueur (cf. `moduleRules.alliedFleet`,
// TaskForceComposer.vue) : il pose ses pions navires sur le support de
// chacune — à sa mise en place et à sa phase `alliedFleetPhase` en partie
// Assistée, quand il veut en partie Libre. Hors de ces moments, il peut la
// consulter (menu du pion). En ligne, seul ce camp-là la voit. Inscrite au
// journal (entrée `alliedFleet`, toutes les compositions).
const alliedComposer = ref(null) // { counter, fleet, elsewhere, editable, airEditable, title } | null
watch(() => turnInfo.value.step, () => { alliedComposer.value = null })

const alliedFleetEditable = computed(() => {
  const side = moduleRules.alliedFleetSide
  if (!side || replayLocked.value || (props.online && props.localSide !== side)) return false
  if (!props.assisted) return true
  return turnInfo.value.activeSideKey === side
    && (phase.value === PHASE_SETUP || turnTrackerRef.value?.currentSlot?.phase === moduleRules.alliedFleetPhase)
})
/** À sa phase d'Opérations aériennes (`moduleRules.alliedAirPhase`, partie
 *  Assistée), le joueur place librement les avions de ses task forces — pas
 *  leurs navires. */
const alliedAirEditable = computed(() => {
  const side = moduleRules.alliedFleetSide
  if (!side || !props.assisted || !moduleRules.alliedAirPhase || replayLocked.value || (props.online && props.localSide !== side)) return false
  return turnInfo.value.activeSideKey === side && turnTrackerRef.value?.currentSlot?.phase === moduleRules.alliedAirPhase
})
/** Ce joueur peut-il voir la composition de `counter` ? */
function canSeeAlliedFleet(counter) {
  const side = moduleRules.alliedFleetSide
  return !!side && (!props.online || props.localSide === side) && !!moduleRules.alliedFleet(counter)
}

/** Ouvre la composition de `counter`. Vrai si le clic a été consommé. */
function openAlliedFleet(counter, editable) {
  if (!canSeeAlliedFleet(counter)) return false
  const fleet = moduleRules.alliedFleet(counter)
  const elsewhere = new Map([...moduleRules.alliedAssignments()].filter(([, tf]) => tf !== fleet.tf)
    .map(([key, tf]) => [key, counterDefinition(tf)?.name ?? tf]))
  const display = t(`sighting.${fleet.kind}TF`)
  alliedComposer.value = { counter, fleet, elsewhere, editable, airEditable: !editable && alliedAirEditable.value,
    title: t('alliedFleet.title', { unit: counter.name, display }) }
  return true
}

function saveAlliedFleet(cells) {
  const { counter, fleet } = alliedComposer.value
  alliedComposer.value = null
  const fleets = moduleRules.setAlliedFleet(fleet.tf, cells)
  // Les navires seuls : les autres cases rangent les avions.
  const n = Object.keys(cells).filter((cell) => !moduleRules.isAirCell(cell)).length
  log('alliedFleet', t('log.alliedFleet', { unit: counter.name, n }, n), { fleets })
}

/** Pion de résultat de recherche (cf. `moduleRules.searchResults`), posé
 *  sur l'unité `unit`, qu'il suivra (`attachedTo`, cf. `syncSearchMarkers`).
 *  `hidden` : pion "Search" générique, le vrai chit restant caché. `clone` :
 *  copie du chit posé sur une autre unité du même hex exploré (cf.
 *  `performSearch`), qui n'est pas un chit en jeu. `step` : pas de la piste
 *  où il a été tiré (cf. `moduleRules.reconChecks`). */
function searchMarker(result, unit, hidden, clone) {
  const look = moduleRules.searchResults?.[hidden ? 'hidden' : result]
  return { id: `search-${newUid()}`, name: look?.name ?? result, code: look?.name ?? result, type: 'marker',
    faction: 'markers', src: look?.src, col: unit.col, row: unit.row, searchResult: result, ...(clone && { clone: true }),
    attachedTo: String(unit.id), step: turnTrackerRef.value?.currentStep ?? null, ...placedWhen() }
}

/** Tour (et heure de la piste) où un pion de repérage est posé — montré
 *  au survol de la pile (cf. `hoveredStackCounters`). */
function placedWhen() {
  return { placedTurn: turnInfo.value.turn, placedTime: turnTrackerRef.value?.currentTurnInfo?.time ?? null }
}

/** Les vraies task forces du camp du joueur (`manualReconSide`) gardent
 *  leur pion une fois repérées, et empilent TOUS les pions de repérage
 *  posés sur elles (résultats de recherche et "Sighted") jusqu'à leur
 *  retour dans la tasse. Les autres unités n'en portent qu'un de chaque, et
 *  leur "Sighted" remplace leur image (cf. `unitSrc`). */
function keepsOwnLook(unit) {
  return !!unit && unit.faction === moduleRules.manualReconSide && unit.code !== 'Dummy'
}

/** Pose le résultat de recherche `marker` sur son unité, à la place de
 *  celui d'une phase précédente (sauf sur une unité qui les empile, cf.
 *  `keepsOwnLook`) — en jeu comme au rejeu. */
function placeSearchMarker(marker) {
  const stacks = keepsOwnLook(counters.value.find((counter) => String(counter.id) === marker.attachedTo))
  counters.value = [...counters.value.filter((counter) => stacks || !(counter.searchResult && counter.attachedTo === marker.attachedTo)), { ...marker }]
  if (!marker.clone && !drawnChits.value.some((drawn) => drawn.id === marker.id)) {
    drawnChits.value = [...drawnChits.value, { id: marker.id, result: marker.searchResult }]
  }
}

// Chits de recherche tirés depuis leur dernier retour dans la tasse (cf.
// `returnSearchChits`), un par chit — son pion, pas ses clones : `{ id,
// result }` — `result`, son vrai résultat, même sous un pion "Search".
// Refaits au rejeu par les entrées `search`.
const drawnChits = ref([])
// Chits RETIRÉS DU JEU (cf. SearchBagPanel.vue) : tirés, mais leur pion
// n'est plus sur la carte — task force devenue connue (cf. `forgetRecon`),
// pion remplacé par un nouveau résultat (cf. `placeSearchMarker`), unité
// éliminée ou replacée (cf. `syncSearchMarkers`). Ses clones éventuels ne
// le gardent pas en jeu. Ils ne reviennent dans la tasse qu'avec les
// autres, aux tours "Tous rendus".
const removedSearchChits = computed(() => {
  const onMap = new Set(counters.value.filter((counter) => counter.searchResult && !counter.clone).map((counter) => counter.id))
  return drawnChits.value.filter((drawn) => !onMap.has(drawn.id))
})

/** Pion "Sighted" de l'état de repérage `sighting`, posé sur l'unité `unit`
 *  (cf. `moduleRules.sightings`, image selon le camp de l'unité), ou `null`
 *  si cet état n'en pose pas. */
function sightedMarker(sighting, unit) {
  const look = moduleRules.sightings?.[sighting]
  const src = look?.src?.[unit.faction] ?? Object.values(look?.src ?? {})[0]
  if (!src) return null
  return { id: `sighted-${newUid()}`, name: look.name, code: look.name, type: 'marker', faction: 'markers',
    src, col: unit.col, row: unit.row, sighted: sighting, attachedTo: String(unit.id), ...placedWhen() }
}

// État de repérage de chaque unité explorée (cf. `moduleRules.searchOutcome`)
// : id -> clé de `moduleRules.sightings` ("noContact", "carrierTF"...).
// Rétabli au rejeu par les entrées `search`.
const sightings = ref(new Map())

/** Enregistre l'état de repérage d'une unité et remplace son pion
 *  "Sighted" (ou l'empile, cf. `keepsOwnLook`) — en jeu comme au rejeu. */
function applySighting(unitId, sighting, sighted) {
  const key = String(unitId)
  sightings.value = new Map(sightings.value).set(key, sighting)
  moduleRules.noteSighting(key, sighting)
  const stacks = keepsOwnLook(counters.value.find((counter) => String(counter.id) === key))
  if (!stacks) counters.value = counters.value.filter((counter) => !(counter.sighted && counter.attachedTo === key))
  if (sighted) counters.value.push({ ...sighted })
}

/** Pions "Sighted" qui REMPLACENT à l'affichage l'image de leur unité
 *  (drapeau du leurre, ou pion de la task force), sans changer l'unité
 *  elle-même : unité id -> pion. Pas ceux des unités qui gardent leur pion
 *  (cf. `keepsOwnLook`), rendus, eux, sur la pile. */
const replacingSighted = computed(() => {
  const byId = new Map(counters.value.map((counter) => [String(counter.id), counter]))
  return new Map(counters.value.filter((counter) => counter.sighted && counter.attachedTo && !keepsOwnLook(byId.get(counter.attachedTo)))
    .map((counter) => [counter.attachedTo, counter]))
})
const replacesUnitImage = (marker) => replacingSighted.value.get(marker.attachedTo)?.id === marker.id

/** Image affichée d'une unité : son vrai pion si l'adversaire la connaît
 *  (cf. `moduleRules.revealedLook`), sinon celle de son pion "Sighted" s'il
 *  la remplace, sinon la sienne. */
function unitSrc(counter) {
  return moduleRules.revealedLook(counter)?.src ?? replacingSighted.value.get(String(counter.id))?.src ?? counter.src
}

// Toast (cf. Toast.vue) : résultat d'une reconnaissance du joueur, ou
// combat naval en cours chez l'autre joueur (cf. onPhaseNext).
const reconToast = ref(null)

/** Explore l'hex de l'unité `unit` depuis la source `source` : tire UN chit
 *  pour l'hex, pose son pion sur l'unité explorable (pour le camp `side`,
 *  cf. `moduleRules.reconTargetOf`) du DESSUS de la pile et un CLONE
 *  (bordure moutarde, cf. Counter.vue) sur chacune des autres, applique à
 *  chacune le résultat (état de repérage, pion "Sighted", leurre retiré du
 *  jeu) et
 *  inscrit le tout au journal — une entrée `search`, une seule utilisation
 *  de la source. `hidden` : le chit reste caché au joueur (pion "Search",
 *  journal sans le chit ni le contenu de la tasse), qui reçoit à la place
 *  un toast du résultat. Faux si la tasse est vide. */
function performSearch(unit, source, { hidden = false, side = turnInfo.value.activeSideKey } = {}) {
  const draw = moduleRules.drawSearch()
  if (!draw) return false
  noteReconUse(source.key)
  // Le chit tiré vaut pour TOUTES les unités explorables de l'hex (cf.
  // `moduleRules.reconTargetOf`) : chacune reçoit le résultat selon ce
  // qu'elle est (cf. `moduleRules.searchOutcome`). Son pion va à celle du
  // DESSUS de la pile (la dernière peinte, cf. `stackOffsets`), d'abord ;
  // les autres en reçoivent un clone.
  const here = counters.value.filter((counter) => counter !== unit && counter.col === unit.col && counter.row === unit.row
    && !eliminatedIds.value.has(String(counter.id)) && moduleRules.reconTargetOf(counter, side))
  const explored = [unit, ...here]
  const top = counters.value.findLast((counter) => explored.includes(counter)) ?? unit
  const results = [top, ...explored.filter((target) => target !== top)].map((target) => {
    const marker = searchMarker(draw.result, target, hidden, target !== top)
    placeSearchMarker(marker)
    const outcome = moduleRules.searchOutcome(draw.result, target) ?? { sighting: null, removed: false }
    const sighted = outcome.sighting ? sightedMarker(outcome.sighting, target) : null
    if (outcome.sighting) applySighting(target.id, outcome.sighting, sighted)
    return { target, marker, outcome, sighted }
  })
  const sightingLabel = results.map(({ outcome }) => (outcome.sighting ? t(`sighting.${outcome.sighting}`) : '—')).join(', ')
  const unitNames = results.map(({ target }) => target.name).join(', ')
  // Un porte-avions du moteur reste anonyme : le nommer trahirait quel
  // leurre le porte. Ceux du joueur sont à découvert.
  const from = source.base ?? (hidden ? source.name : t('log.reconCarrier'))
  const hex = hexId(unit.col + 1, unit.row)
  const sideName = sideLabel(turnInfo.value.activeSideKey)
  const { detected = 0, misdirect = 0, contactLost = 0 } = draw.bag
  const text = hidden
    ? t('log.searchHidden', { side: sideName, from, hex, unit: unitNames, sighting: sightingLabel })
    : t('log.search', { side: sideName, from, hex, unit: unitNames, result: results[0].marker.name, sighting: sightingLabel, detected, misdirect, contactLost })
  // `counter`, `unitId`, `sighting`, `sighted` : la première unité (forme
  // des journaux d'avant `units`).
  const units = results.map(({ target, marker, outcome, sighted }) => ({ counter: marker, unitId: String(target.id), sighting: outcome.sighting, sighted }))
  log('search', text, { ...units[0], units, bag: draw.bag, source: source.key, track: TRACK_VERSION })
  const removed = results.filter(({ outcome }) => outcome.removed)
  for (const { target } of removed) eliminateCounter(target.id, t('log.dummyUnmasked'))
  if (hidden) {
    reconToast.value = { id: results[0].marker.id, text: t(removed.length ? 'recon.toastRemoved' : 'recon.toast', { hex, sighting: sightingLabel }) }
  }
  return true
}

/** "Rapport de reconnaissance" du moteur sur l'unité `unitId` (clic droit) :
 *  explore l'unité depuis la source désignée, puis passe à la suivante. */
function reportRecon(unitId) {
  const target = reconTarget.value
  const unit = counters.value.find((counter) => String(counter.id) === String(unitId))
  if (!target || !unit) return
  performSearch(unit, target.source)
  nextTick(continueEngineRecon)
}

// Un résultat de recherche SUIT son unité (`attachedTo`) : il en reprend
// l'hex à chacun de ses déplacements — en jeu, en ligne comme au rejeu — et
// quitte la carte avec elle (éliminée, replacée, sortie). Il ne reçoit
// aucun clic (cf. `.search-marker`) : on sélectionne et déplace l'unité à
// travers lui, comme s'il n'était pas là.
function syncSearchMarkers() {
  const byId = new Map(counters.value.map((counter) => [String(counter.id), counter]))
  const orphaned = counters.value.some((counter) => counter.attachedTo && !byId.has(counter.attachedTo))
  if (orphaned) counters.value = counters.value.filter((counter) => !counter.attachedTo || byId.has(counter.attachedTo))
  for (const marker of counters.value) {
    const unit = marker.attachedTo && byId.get(marker.attachedTo)
    if (unit && (marker.col !== unit.col || marker.row !== unit.row)) { marker.col = unit.col; marker.row = unit.row }
  }
}
watch(() => counters.value.filter((counter) => counter.attachedTo).map((marker) => {
  const unit = counters.value.find((counter) => String(counter.id) === marker.attachedTo)
  return unit ? `${unit.col},${unit.row}` : '-'
}).join('|'), syncSearchMarkers)

// Tours où les chits de recherche reviennent tous dans la tasse (piste de
// tour, cf. `moduleRules.searchChitsReturn`) : leurs pions quittent la
// carte, et le journal dit combien de chits de chaque sorte sont rentrés
// (entrée `searchRefill`). Les repérages tombent avec eux : pions "Sighted"
// retirés, les unités repérées retrouvent leur image (drapeau pour un
// leurre). Le retour lui-même se déduit du seul tour : il vaut aussi au
// rejeu, où l'entrée n'est pas réinscrite. En ligne, seul le navigateur qui
// a fait avancer le tour l'inscrit (cf. onTurnChange).
function returnSearchChits() {
  moduleRules.refillSearchBag()
  if (drawnChits.value.length) drawnChits.value = []
  if (counters.value.some((counter) => counter.searchResult || counter.sighted)) {
    counters.value = counters.value.filter((counter) => !counter.searchResult && !counter.sighted)
  }
  if (sightings.value.size) sightings.value = new Map()
}
watch(() => turnInfo.value.turn, () => {
  // Pions de raid restés du tour précédent (cf. `runEngineRaid`) : retirés.
  if (counters.value.some((counter) => counter.raid)) counters.value = counters.value.filter((counter) => !counter.raid)
  // Avant le retour des chits : le renfort se pose d'après les repérages
  // du jour, qui tombent avec eux.
  reinforceDummies()
  if (!moduleRules.searchChitsReturn(turnTrackerRef.value?.currentTurnInfo)) return
  const full = moduleRules.searchBagFull ?? {}
  const bag = moduleRules.searchBag?.value ?? {}
  const returned = Object.fromEntries(Object.entries(full).map(([key, count]) => [key, count - (bag[key] ?? 0)]))
  const total = Object.values(returned).reduce((sum, count) => sum + count, 0)
  returnSearchChits()
  if (!total || isReplaying.value || (props.online && turnInfo.value.step !== localTurnStep)) return
  const { detected = 0, misdirect = 0, contactLost = 0 } = returned
  log('searchRefill', t('log.searchRefill', { total, detected, misdirect, contactLost }, total), { returned })
})

// --- Renfort de leurres (premier tour de chaque nuit à la mer de Corail,
// cf. `moduleRules.planDummyReinforcement`) : les leurres éliminés
// reviennent sur la carte, SUR les hex des task forces repérées, qu'ils
// suivront désormais (ils s'en écartent à leur mouvement, cf.
// `runAutoMoves`). Tiré au hasard, donc tiré UNE fois — par le
// navigateur qui a fait avancer le tour — et inscrit au journal (entrée
// `dummyReinforce`), d'où le rejeu et les autres joueurs le reprennent.
function reinforceDummies() {
  if (!moduleRules.dummyReinforcementTurn(turnTrackerRef.value?.currentTurnInfo)) return
  if (isReplaying.value || (props.online && turnInfo.value.step !== localTurnStep)) return
  const freeIds = [...eliminatedIds.value].filter((id) => moduleRules.isReusableDummy(counterDefinition(id)))
  const plan = moduleRules.planDummyReinforcement(counters.value, sightings.value, freeIds)
  if (!plan) return
  applyDummyReinforcement(plan)
  const hexes = [...new Set(plan.placements.map((placement) => hexId(placement.col + 1, placement.row)))].join(', ')
  log('dummyReinforce', t('log.dummyReinforce', { n: plan.placements.length, hexes }, plan.placements.length), plan)
}

/** Pose les leurres d'un renfort — en jeu comme au rejeu. */
function applyDummyReinforcement(plan) {
  moduleRules.applyDummyReinforcement(plan)
  const back = new Set(eliminatedIds.value)
  for (const { id, col, row } of plan.placements ?? []) {
    back.delete(String(id))
    const definition = counterDefinition(id)
    if (definition && !counters.value.some((counter) => String(counter.id) === String(id))) {
      counters.value.push({ ...definition, col, row })
    }
  }
  eliminatedIds.value = back
}

// --- Ordre tiré au dé (piste à phases entremêlées, phase `"order": "roll"`
// — cf. lib/turnTrack.js ; les Opérations aériennes de la mer de Corail) : en
// arrivant sur le premier créneau de cette phase, chaque camp lance un dé,
// le plus FAIBLE joue en premier, on relance en cas d'égalité. Le résultat
// part au journal (entrée `rollOrder`), d'où le rejeu et les autres joueurs
// le reprennent (cf. applyReplayEntry). En ligne, seul le camp qui a
// l'initiative du tour lance, pour qu'il n'y ait qu'un tirage ; un
// rechargement qui tombe sur un tirage manquant le refait.
function rollPhaseOrder() {
  const tracker = turnTrackerRef.value
  const slot = tracker?.currentSlot
  if (!slot || slot.side || isReplaying.value || replayLocked.value) return
  if (tracker.rollOrders?.[slot.turn]) return
  const sides = sidesOfTurn(trackConfig, slot.turn)
  if (props.online && props.localSide !== sides[0]) return
  const throws = []
  let rolls
  do {
    rolls = sides.map(() => 1 + Math.floor(Math.random() * 6))
    throws.push(rolls)
  } while (new Set(rolls).size < rolls.length)
  const order = sides.map((side, index) => ({ side, roll: rolls[index] }))
    .sort((sideA, sideB) => sideA.roll - sideB.roll).map((entry) => entry.side)
  tracker.setRollOrder(slot.turn, order)
  const phaseLabel = phaseNameOf(turnStructure.phases?.find((entry) => entry.id === slot.phase)?.step)
  const detail = throws.map((throwRolls) => sides.map((side, index) => `${sideLabel(side)} ${throwRolls[index]}`).join(' / ')).join(t('log.reroll'))
  log('rollOrder', t('log.rollOrder', { phase: phaseLabel, rolls: detail, side: sideLabel(order[0]) }),
    { turn: slot.turn, order, throws })
}
watch([() => turnInfo.value.step, isReplaying], () => nextTick(rollPhaseOrder))

// --- Drag & drop d'un pion : dépose au centre de l'hex le plus proche du curseur ---
const svgRef = ref(null)

// Position courante (coordonnées SVG) du pion suivi par un glisser "souris"
// (cf. onCounterDragStart plus bas) — permet un retour visuel live pendant
// le déplacement, avant que le relâchement ne fixe la case définitive.
const dragCurrentPx = ref(null)
// Copie de ce pion au-dessus de tout (cf. `.drag-ghost`), l'original étant
// masqué : le <svg> de la carte passe sous le panneau latéral, où l'on peut
// pourtant le lâcher (mise en place à deux, cf. `dropDuelCounter`). `{ src,
// x, y, size }` en pixels d'écran, centrée sur le curseur comme l'original.
const dragGhost = ref(null)

function svgPointFromEvent(ev) {
  const svg = svgRef.value
  if (!svg) return null
  const pt = svg.createSVGPoint()
  pt.x = ev.clientX; pt.y = ev.clientY
  return pt.matrixTransform(svg.getScreenCTM().inverse())
}

function onCounterDragStart(id, ev) {
  // Pendant un rejeu (cf. `replayLocked`), preventDefault() sur `dragstart`
  // annule aussi le glisser natif HTML5 (panneau de renforts) — un seul
  // guard couvre donc les deux mécanismes de glisser.
  if (inputLocked.value) { ev?.preventDefault(); return }
  const onMap = counters.value.find((counter) => String(counter.id) === String(id))
  const counter = onMap ?? allCounters.value.find((counter) => String(counter.id) === String(id))
  if (!canControl(counter)) { ev?.preventDefault(); return }
  // cf. lib/useAssisted.js::draggable — en mode Assisté, aucun pion ne se
  // glisse : une unité (déjà sur la carte ou en renfort) ne s'y joue qu'au
  // clic (sélection, puis clic sur l'hex de destination — cf. onHex/
  // onCounterSelect/onReinforcementSelect plus haut).
  // Exception : à la mise en place, les pions du panneau se glissent sur la
  // carte (pose libre, cf. lib/useAssisted.js, phase "setup") — et, à deux
  // joueurs, ceux déjà posés aussi (cf. `dropDuelCounter`).
  const setupDrag = phase.value === PHASE_SETUP && (!onMap || props.duel)
  if (!draggable.value && !setupDrag) { ev?.preventDefault(); return }
  if (setupDrag && !canPlaceNow(counter)) { ev?.preventDefault(); return }
  // Un renfort pas encore posé sur la carte ne peut être glissé qu'à partir
  // de son tour d'arrivée (cf. `canEnterThisTurn`) — un pion déjà sur la
  // carte (mouvement) n'est pas concerné.
  if (!onMap && !canEnterThisTurn(counter)) { ev?.preventDefault(); return }
  // Glisser natif d'un renfort lancé par un appui long (Android), alors que
  // le doigt le fait déjà glisser (cf. plus bas) : un seul glisser.
  if (ev?.dataTransfer && draggedCounterId.value != null) { ev.preventDefault(); return }
  draggedCounterId.value = id
  // Le pion glissé quitte sa pile : au dépôt, il se retrouverait sous la
  // souris sans nouveau `mouseenter`, avec la pile de son ANCIEN hex.
  hoveredCounter.value = null
  if (ev?.dataTransfer) {
    // Glisser natif HTML5 (pion pas encore sur la carte : <img> du panneau
    // "Renfort ...", hors du <svg>) — le natif gère lui-même survol/dépôt,
    // cf. onMapDrop.
    ev.dataTransfer.effectAllowed = 'move'
    ev.dataTransfer.setData('text/plain', String(id))
    return
  }
  // Glisser "pointeur" (pion Counter.vue déjà posé sur la carte, <image>
  // SVG ; ou, au doigt, renfort <img> du panneau — cf. ReinforcementsPanel.
  // vue) : le DnD natif HTML5 ne se déclenche jamais de façon fiable sur une
  // <image> SVG (confirmé en test réel ET automatisé — `dragstart` ne part
  // pas malgré draggable="true"), ni au doigt ; on suit donc nous-mêmes le
  // pointeur (souris, doigt, stylet) jusqu'au relâchement.
  const loc = svgPointFromEvent(ev)
  if (loc) dragCurrentPx.value = { x: loc.x, y: loc.y }
  const image = ev?.target?.closest?.('image, img')
  if (image) {
    dragGhost.value = { src: image.getAttribute('href') ?? image.getAttribute('src'), x: ev.clientX, y: ev.clientY,
      size: image.getBoundingClientRect().width }
  }
  window.addEventListener('pointermove', onCounterDragMove)
  window.addEventListener('pointerup', onCounterDragEnd)
  window.addEventListener('pointercancel', onCounterDragCancel)
}

function onCounterDragMove(ev) {
  const loc = svgPointFromEvent(ev)
  if (loc) dragCurrentPx.value = loc
  if (dragGhost.value) dragGhost.value = { ...dragGhost.value, x: ev.clientX, y: ev.clientY }
}

function stopCounterDrag() {
  window.removeEventListener('pointermove', onCounterDragMove)
  window.removeEventListener('pointerup', onCounterDragEnd)
  window.removeEventListener('pointercancel', onCounterDragCancel)
}
/** Glisser interrompu par le navigateur (le doigt fait défiler la carte) :
 *  le pion ne bouge pas. */
function onCounterDragCancel() {
  stopCounterDrag()
  dragCurrentPx.value = null
  dragGhost.value = null
  draggedCounterId.value = null
}
/** Le pointeur est-il au-dessus du panneau latéral ? */
const overSidePanel = (ev) => !!document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.dc-root')

function onCounterDragEnd(ev) {
  stopCounterDrag()
  const loc = svgPointFromEvent(ev) ?? dragCurrentPx.value
  dragCurrentPx.value = null
  dragGhost.value = null
  const id = draggedCounterId.value
  draggedCounterId.value = null
  if (!loc || id == null) return
  // Renfort glissé au doigt depuis le panneau : posé comme au glisser natif
  // (cf. onMapDrop) — lâché sur le panneau, il y reste.
  if (!counters.value.some((counter) => String(counter.id) === String(id))) {
    if (!overSidePanel(ev)) placeReinforcement(id, pixelToHex(loc.x, loc.y))
    return
  }
  if (props.duel && phase.value === PHASE_SETUP) { dropDuelCounter(id, ev, loc); return }
  const hex = pixelToHex(loc.x, loc.y)
  if (!hex) return
  const counter = counters.value.find((counter) => String(counter.id) === String(id))
  // Un simple clic (mousedown puis mouseup sans déplacement réel, cf.
  // Counter.vue::onClick pour la sélection) retombe ici aussi — on n'émet
  // `move` que si la case a réellement changé, pour ne pas spammer le réseau
  // à chaque clic de sélection en partie multijoueur.
  if (counter && (counter.col !== hex.col || counter.row !== hex.row)) {
    const fromLabel = hexId(counter.col + 1, counter.row)
    const from = { col: counter.col, row: counter.row }
    counter.col = hex.col; counter.row = hex.row
    emit('move', { counterId: counter.id, col: counter.col, row: counter.row })
    const journalId = log('move', t('log.moved', { unit: counter.name, from: fromLabel, to: hexId(counter.col + 1, counter.row) }), { counterId: counter.id, col: counter.col, row: counter.row })
    pushMoveHistory(counter.id, from, { col: counter.col, row: counter.row }, journalId)
    markMoved(counter.id, from)
  }
}

/** Mise en place à deux : pion déjà posé, lâché sur le panneau latéral — il
 *  retourne aux renforts —, ou sur un hex de la zone de son camp (cf.
 *  `entryHexesOf`) — il s'y pose ; ailleurs, il reste où il était. */
function dropDuelCounter(id, ev, loc) {
  if (overSidePanel(ev)) {
    returnCounterToReinforcements(id)
    return
  }
  const hex = pixelToHex(loc.x, loc.y)
  const counter = counters.value.find((other) => String(other.id) === String(id))
  if (!hex || !counter || (counter.col === hex.col && counter.row === hex.row)) return
  if (!entryHexesOf(counter).has(hex.col + ',' + hex.row)) return
  const from = hexId(counter.col + 1, counter.row)
  counter.col = hex.col; counter.row = hex.row
  emit('move', { counterId: counter.id, col: counter.col, row: counter.row })
  log('move', t('log.moved', { unit: counter.name, from, to: hexId(counter.col + 1, counter.row) }), { counterId: counter.id, col: counter.col, row: counter.row })
}

onUnmounted(() => {
  stopCounterDrag()
  stopAutoMoveAnimation()
})

/** Convertit un point en coordonnées SVG vers l'hex logique le plus proche —
 *  cherche dans une fenêtre de 3×3 hex autour de l'estimation initiale (la
 *  grille hexagonale n'a pas de correspondance x/y → col/row directe). */
function pixelToHex(svgX, svgY) {
  const { x0, y0, colStep, rowStep } = calibration
  const c0 = Math.round((svgX - x0) / colStep)
  let best = null, dmin = Infinity
  for (let col = c0 - 1; col <= c0 + 1; col++) {
    if (col < 0 || col >= mapConfig.cols) continue
    const yoff = col % 2 === 1 ? rowStep / 2 : 0
    const r0 = Math.round((svgY - y0 - yoff) / rowStep) + 1
    for (let row = r0 - 1; row <= r0 + 1; row++) {
      if (!hexOnMap(col, row)) continue
      const cx = x0 + col * colStep
      const cy = y0 + (row - 1) * rowStep + yoff
      const distance = Math.hypot(cx - svgX, cy - svgY)
      if (distance < dmin) { dmin = distance; best = { col: col, row: row } }
    }
  }
  return best
}

function onMapDrop(ev) {
  if (inputLocked.value) return
  const svg = svgRef.value
  if (!svg || draggedCounterId.value == null) return
  const pt = svg.createSVGPoint()
  pt.x = ev.clientX; pt.y = ev.clientY
  const loc = pt.matrixTransform(svg.getScreenCTM().inverse())
  // Un pion déjà posé sur la carte emprunte le glisser "pointeur" (cf.
  // onCounterDragEnd), qui ne passe pas par l'événement natif `drop` — on
  // n'arrive ici que pour un renfort pas encore sur la carte, glissé à la
  // souris depuis le panneau "Renfort ...".
  placeReinforcement(draggedCounterId.value, pixelToHex(loc.x, loc.y))
  draggedCounterId.value = null
}

/** Renfort `id` lâché sur l'hex `hex` (glisser-déposer libre, système 1, cf.
 *  entrée en jeu dans le commentaire de `entryHexSet`) : natif à la souris
 *  (cf. onMapDrop), suivi par HexMap.vue au doigt (cf. onCounterDragEnd). */
function placeReinforcement(id, hex) {
  if (!hex) return
  const reinforcement = allCounters.value.find((counter) => String(counter.id) === String(id))
  // Mode Assisté (mise en place) : camp actif, et phase qui l'autorise ; à
  // deux joueurs, dans la zone de mise en place du pion (cf. `entryHexesOf`).
  const allowed = reinforcement && canEnterThisTurn(reinforcement)
    && (!props.assisted || (canControl(reinforcement) && canPlaceNow(reinforcement)))
    && (!props.duel || entryHexesOf(reinforcement).has(hex.col + ',' + hex.row))
  if (!allowed) return
  const placed = { ...instanceOf(reinforcement), ...hex }
  counters.value.push(placed)
  emit('move', { counterId: placed.id, col: placed.col, row: placed.row })
  log('place', t('log.enters', { unit: placed.name, hex: hexId(placed.col + 1, placed.row) }),
    { counterId: placed.id, col: placed.col, row: placed.row })
}

/** Applique un déplacement reçu d'un autre joueur (WebSocket) — ne réémet
 *  pas `move` pour éviter une boucle avec le serveur. */
function applyRemoteMove(counterId, col, row, enteredFrom) {
  const counter = counters.value.find((counter) => String(counter.id) === String(counterId))
  if (counter) {
    const from = { col: counter.col, row: counter.row }
    const previousEntry = counter.enteredFrom ?? null
    counter.col = col; counter.row = row
    // Côté d'entrée : celui du journal quand il le porte (une annulation de
    // mouvement le rétablit tel qu'il était), sinon déduit du pas effectué.
    // En ligne, le même pas arrive deux fois (évènement `move`, puis l'entrée
    // du journal partagé) : celle du journal fait foi même sans changement
    // de position.
    if (enteredFrom !== undefined) counter.enteredFrom = enteredFrom
    else if (from.col !== col || from.row !== row) counter.enteredFrom = entryFromMove(from, { col, row })
    if (from.col !== col || from.row !== row) markMoved(counter.id, from, previousEntry)
    return
  }
  // Un autre joueur a posé un renfort pas encore présent localement (glissé
  // depuis son propre panneau de renforts) : on l'ajoute.
  const reinforcement = counterDefinition(counterId)
  if (!reinforcement) return
  counters.value.push({ ...reinforcement, col, row })
}

/** Multijoueur : un camp a concédé la partie (cf. RoomLobby.vue,
 *  `game:over`). */
function applyRemoteGameOver(loser) {
  declareLoss(loser, { remote: true })
}

/** En ligne : entrée du journal partagé reçue d'un autre joueur (ou du
 *  serveur). Ajoutée au journal (sauf doublon, cf. `uid`) PUIS appliquée à
 *  la carte comme au rejeu — c'est ce qui synchronise ce que les seuls
 *  évènements `move`/`turn`/`phase` ne transmettent pas (éliminations,
 *  retours aux renforts, MP dépensés, déploiement). */
function applyRemoteEntry(entry) {
  if (!entry || !journalRef.value?.appendRemote(withText(entry))) return
  applyReplayEntry(entry)
  if (entry.kind === 'raid' && entry.data) showRaid(entry.data)
  // Contact arbitré par le serveur (cf. `checkDuelContact`) : la modale du
  // joueur qui l'a pris — l'autre l'aura au début de son tour.
  if (entry.kind === 'contact' && props.duel && entry.data?.side === props.localSide) {
    duelContactModal.value = { title: t('duel.contactTitle'), lines: [contactTexts(entry.data).found] }
  }
  // Task force que l'adversaire met sur la carte (cf. `showDuelPiece`) : un
  // message le dit.
  if (entry.kind === 'duelShown' && props.duel && entry.data?.side !== props.localSide) {
    reconToast.value = { id: entry.uid, text: t('duel.shownToast', { side: sideLabel(entry.data.side),
      unit: counterDefinition(entry.data.unitId)?.name ?? entry.data.unitId, hex: entry.data.hex }) }
  }
}

/** Entrée du journal partagé écrite par le serveur, qui ne parle aucune
 *  langue (contact et reconnaissance arbitrés à deux joueurs, cf.
 *  server/src/duel.js) : son texte est rédigé ici, dans la langue du
 *  joueur. Toute autre entrée est rendue telle quelle. */
function withText(entry) {
  if (entry.text || !entry.data) return entry
  if (entry.kind === 'contact') return { ...entry, text: contactTexts(entry.data).log }
  if (isScoutedEntry(entry)) {
    const fleets = scoutedFleetsOf(entry.data)
    return fleets.length ? { ...entry, text: scoutedText({ by: entry.data.side, fleets, hexes: entry.data.hexes }) } : entry
  }
  if (entry.kind === 'duelRecon' && entry.data.zones?.some((zone) => zone.col != null)) return { ...entry, text: duelReconText(entry.data) }
  if (entry.kind === 'duelHalt') return { ...entry, text: duelHaltText(entry.data) }
  if (entry.kind === 'duelReady') return { ...entry, text: t('log.duelReady', { side: sideLabel(entry.data.side) }) }
  if (entry.kind === 'duelShown') return { ...entry, text: shownText(entry.data) }
  return entry
}

/** En ligne : entrée retirée par un autre joueur (retour arrière). */
function removeRemoteEntry(uid) {
  journalRef.value?.removeByUid(uid)
}

/** Aligne pas courant, phase et fin de partie sur l'état du
 *  serveur (`toPublic`, cf. server/src/rooms.js) — au montage (props) comme
 *  après une reconnexion (cf. resyncFromServer). */
function applyServerState({ turnStep, phase: serverPhase, loser: serverLoser, revealed }) {
  // Pions adverses encore vus, à leur position actuelle (cf. `initialRevealed`).
  for (const [id, at] of Object.entries(revealed ?? {})) revealCounter(id, at)
  if (turnTrackerRef.value && turnStep != null && turnTrackerRef.value.currentStep !== turnStep) applyRemoteTurn(turnStep)
  // Phase déjà atteinte par le joueur actif (cf. server/src/rooms.js::
  // recordPhase) — `null` : phase de départ du camp, déjà recalculée.
  if (serverPhase != null) setPhase(serverPhase)
  if (serverLoser) declareLoss(serverLoser, { remote: true })
}

/** En ligne, après une RECONNEXION : le serveur fait foi. Le journal partagé
 *  complet est rejoué depuis le déploiement (cf. startSharedJournal), ce qui
 *  rattrape à la fois les entrées manquées pendant la coupure ET celles que
 *  l'adversaire a retirées entre-temps (retour arrière) — un simple ajout des
 *  entrées manquantes laissait ces dernières dans le journal local. Ce que ce
 *  navigateur a pu jouer HORS LIGNE n'a jamais atteint le serveur : c'est
 *  abandonné, pour rester aligné sur les autres joueurs. `room` : l'état
 *  courant renvoyé par le serveur (pas, phase, fin de partie). */
function resyncFromServer(list, room, revealed) {
  startSharedJournal(list ?? [])
  applyServerState({ ...room, revealed })
}

defineExpose({ applyRemoteMove, applyRemoteTurn, applyRemotePhase, applyRemoteGameOver, applyRemoteEntry, removeRemoteEntry, resyncFromServer, reconRefused })

/** Reçoit le journal chargé (cf. JournalPanel.vue, évènement `loaded`) en
 *  ordre chronologique et remet la carte au déploiement initial pour
 *  rejouer depuis la première ligne. */
function onJournalLoaded(list) {
  // Le journal chargé porte son propre déploiement (ou n'en a pas, s'il est
  // antérieur à cet ajout) : celui de la partie ouverte ne doit plus être
  // ajouté par-dessus.
  deploymentLogged = true
  replayEntries.value = list
  replayIndex.value = 0
  resetBoardForReplay()
}

function resetBoardForReplay() {
  isReplaying.value = true
  // Partie en cours : une concession est rétablie par l'entrée `gameover`
  // rejouée.
  loserSide.value = null
  showGameEnd.value = false
  counters.value = buildInitialCounters()
  // Tasse de recherche pleine, aucun repérage : rétablis par les entrées
  // `search` rejouées.
  moduleRules.refillSearchBag()
  moduleRules.restoreAlliedFleets(null)
  moduleRules.restoreShipDamage(null)
  moduleRules.restorePlaneDamage(null)
  moduleRules.restoreAirZones()
  sightings.value = new Map()
  drawnChits.value = []
  // Contacts à deux joueurs : rétablis par les entrées `contact` rejouées.
  duelSeen.value = {}
  duelContacts.value = []
  duelContactModal.value = null
  // Reconnaissances à deux : rétablies par les entrées `duelRecon` rejouées.
  duelReconPlan.value = { step: null, centers: [], found: 0 }
  duelReconLaunched.value = new Set()
  duelRecons.value = []
  duelReconClosed.value = null
  // Pauses et task forces mises sur la carte : rétablies par les entrées
  // `duelHalt`, `duelReady` et `duelShown` rejouées.
  duelHalt.value = null
  duelShows.value = []
  showsAnnounced = {}
  recapStep = {}
  yourTurnHeld.value = null
  reconUses.value = new Map()
  autoMoveTrails.value = new Map()
  // Combats navals : rétablis par les entrées `navalCombat` rejouées.
  foughtFleets.value = new Map()
  clearNavalCombat()
  eliminatedIds.value = new Set()
  removals.value = []
  selectedCounterId.value = null
  selectedReinforcementId.value = null
  moveHistory.value = []
  clearAllMoved()
  turnTrackerRef.value?.applyRemoteTurn(0)
  // Ordres tirés au dé (cf. `rollPhaseOrder`) : rétablis par les entrées
  // `rollOrder` rejouées.
  turnTrackerRef.value?.clearRollOrders?.()
  // Phase de départ, aucun MP dépensé, aucune congestion d'entrée.
  // Nécessaire même si le pas 0 était déjà le pas courant (le watcher de
  // tour ne se déclenche alors pas).
  resetTurnState()
  nextTick(() => { isReplaying.value = false })
}

/** Applique une entrée de journal à la carte — même logique que la synchro
 *  multijoueur (`applyRemoteMove`/`applyRemoteTurn`), qui ne réémet ni ne
 *  journalise rien : rejouer une ligne ne fait bouger que la carte. En plus
 *  des positions, le rejeu rétablit l'état de la phase en cours (utile pour
 *  une sauvegarde faite en plein tour) :
 *   - `move`/`place` : MP déjà dépensés par l'unité (`d.mp`, total absolu,
 *     cf. lib/useAssisted.js::setSpentMp) et, pour une entrée en jeu qui a
 *     payé un coût d'entrée (`d.entry`), la congestion de l'hex. Une unité
 *     qui a bougé (`move`) est de plus VERROUILLÉE : elle ne peut plus être
 *     sélectionnée une fois le journal rechargé (cf. `lockedFromSelectionIds`) ;
 *   - `phase` : phase en cours (cf. lib/useAssisted.js::setPhase).
 *  Les champs absents (journaux enregistrés avant cet ajout) sont ignorés. */
function applyReplayEntry(entry) {
  const entryData = entry.data
  if (!entryData) return
  if (entry.kind === 'setup') {
    // Déploiement initial (cf. `logDeploymentOnce`) : on remet chaque pion
    // de départ exactement où il était, à la place du nouveau tirage fait
    // par resetBoardForReplay.
    for (const position of entryData.positions ?? []) {
      const counter = counters.value.find((counter) => String(counter.id) === String(position.id))
      if (counter) { counter.col = position.col; counter.row = position.row }
    }
    moduleRules.restoreSetupSecrets(entryData.secrets)
  } else if (entry.kind === 'move' || entry.kind === 'place') {
    applyRemoteMove(entryData.counterId, entryData.col, entryData.row, entryData.enteredFrom)
    if (entry.kind === 'move') {
      const key = String(entryData.counterId)
      const start = turnStartPositions.get(key)
      if (start && start.col === entryData.col && start.row === entryData.row) {
        // Revenu à sa position de début de tour ("Annuler le mouvement", cf.
        // cancelMovement) : comme en jeu, il n'a de fait plus bougé.
        clearMoved(key)
      } else if (movedThisTurnIds.value.has(key)) {
        // Unité qui a bougé ce tour-ci : son mouvement est considéré comme
        // TERMINÉ au rechargement, elle ne peut plus être sélectionnée (cf.
        // `lockedFromSelectionIds`) — en jeu, ce verrou n'est posé qu'à sa
        // désélection, que le journal n'enregistre pas.
        lockedFromSelectionIds.value = new Set(lockedFromSelectionIds.value).add(key)
      }
    }
    if (entry.kind === 'place') noteEntered(counters.value.find((counter) => String(counter.id) === String(entryData.counterId)))
    if (entry.kind === 'place' && entryData.entry) {
      const placed = counters.value.find((counter) => String(counter.id) === String(entryData.counterId))
      if (placed) spendEntryCost(placed, { c: entryData.col, r: entryData.row })
    }
    // Après `spendEntryCost` : la valeur du journal fait foi (elle inclut
    // déjà le coût d'entrée payé à l'époque).
    setSpentMp(entryData.counterId, entryData.mp)
  } else if (entry.kind === 'phase') {
    setPhase(entryData.phase)
  } else if (entry.kind === 'gameover') {
    loserSide.value = entryData.loser ?? null
  } else if (entry.kind === 'navalContact') {
    applyNavalContact(entryData.ids ?? [], entryData.turn)
  } else if (entry.kind === 'navalCombat') {
    noteFought(entryData.fleetIds ?? [], entryData.turn)
  } else if (entry.kind === 'eliminate') {
    noteElimination(entryData.counterId, entryData)
  } else if (entry.kind === 'return') {
    const counterIndex = counters.value.findIndex((counter) => String(counter.id) === String(entryData.counterId))
    if (counterIndex !== -1) counters.value.splice(counterIndex, 1)
    forgetRemoval(entryData.counterId)
    eliminatedIds.value.delete(String(entryData.counterId))
    eliminatedIds.value = new Set(eliminatedIds.value)
  } else if (entry.kind === 'search') {
    // Résultat de recherche (cf. `reportRecon`) : le pion tiré, et ce qui
    // reste dans la tasse — le journal fait foi, jamais un nouveau tirage.
    // Une unité par unité explorable de l'hex (`units`), le pion du chit
    // d'abord ; un journal d'avant n'en a qu'une, à plat dans l'entrée. Un
    // journal d'avant les clones (`clone`) : la première a le pion, les
    // autres un clone.
    for (const [index, { counter: marker, unitId, sighting, sighted }] of (entryData.units ?? [entryData]).entries()) {
      if (marker && !counters.value.some((counter) => String(counter.id) === String(marker.id))) {
        placeSearchMarker({ ...marker, step: journalStep(marker.step, entryData), ...(index > 0 && marker.clone == null && { clone: true }) })
      }
      // État de repérage et pion "Sighted" (le leurre démasqué, lui, part
      // avec l'entrée `eliminate` qui suit).
      if (unitId && sighting) applySighting(unitId, sighting, sighted)
    }
    moduleRules.restoreSearchBag(entryData.bag)
    if (entryData.source) noteReconUse(entryData.source)
  } else if (entry.kind === 'searchRefill') {
    // Retour des chits de recherche dans la tasse (cf. `returnSearchChits`).
    returnSearchChits()
  } else if (entry.kind === 'raid') {
    // Raid aérien du moteur (cf. `runEngineRaid`).
    placeRaidMarkers(entryData.markers)
    moduleRules.launchRaid((entryData.strike?.planes ?? []).map((plane) => plane.key))
  } else if (entry.kind === 'raidEnd') {
    // Fin d'un raid (cf. `endRaid`).
    removeRaidMarkers(entryData.markerIds)
    moduleRules.landFromRaid(entryData.planeKeys)
  } else if (entry.kind === 'alliedFleet') {
    // Compositions des task forces du joueur (cf. `saveAlliedFleet`).
    moduleRules.restoreAlliedFleets(entryData.fleets)
  } else if (entry.kind === 'contact') {
    // Contact à deux joueurs (cf. `checkDuelContact`).
    applyDuelContact(entryData)
  } else if (entry.kind === 'duelRecon') {
    // Reconnaissance à deux joueurs (cf. `launchDuelRecon`) : le journal
    // fait foi, jamais un nouveau tirage.
    applyDuelRecon({ ...entryData, step: journalStep(entryData.step, entryData) })
  } else if (entry.kind === 'duelHalt') {
    // Pauses de fin de Mouvement à deux joueurs (cf. `openDuelHalt`).
    applyDuelHalt({ ...entryData, step: journalStep(entryData.step, entryData) })
  } else if (entry.kind === 'duelReady') {
    // « Continuer » d'un joueur sur une pause (cf. `continueDuelHalt`).
    applyDuelReady({ ...entryData, step: journalStep(entryData.step, entryData) })
  } else if (entry.kind === 'duelShown') {
    // Task force mise sur la carte (cf. `showDuelPiece`).
    applyDuelShown(entryData)
  } else if (entry.kind === 'fleetConversion') {
    // Carrier TF sans porte-avions (cf. `convertCarrierlessFleets`).
    applyFleetConversion(entryData)
  } else if (entry.kind === 'shipDamage') {
    // Dommages d'un navire (cf. `setShipDamage`).
    moduleRules.setShipDamage(entryData.key, entryData.state)
  } else if (entry.kind === 'planeState') {
    // Pertes d'un avion (cf. `setPlaneState`).
    moduleRules.setPlaneState(entryData.key, entryData.state)
  } else if (entry.kind === 'dummyReinforce') {
    // Renfort de leurres (cf. `reinforceDummies`) : le journal fait foi.
    applyDummyReinforcement(entryData)
  } else if (entry.kind === 'rollOrder') {
    // Ordre de jeu d'une phase tirée au dé (cf. `rollPhaseOrder`).
    turnTrackerRef.value?.setRollOrder(entryData.turn, entryData.order)
    runAirCycle()
  } else if (entry.kind === 'turn') {
    turnTrackerRef.value?.applyRemoteTurn(journalStep(entryData.step, entryData))
    runAirCycle()
    // Nouveau tour/camp : plus aucune unité "a bougé" ni verrouillée — fait
    // ICI, tout de suite, et non dans onTurnChange (différé, cf. son
    // commentaire), pour que les `move` rejoués juste après restent marqués.
    clearAllMoved()
  }
}

/** Bouton lecture (▶) : avance d'une ligne — l'entrée réapparaît dans le
 *  journal (cf. JournalPanel.vue::revealEntry) en même temps qu'elle bouge
 *  la carte. */
function stepReplay() {
  if (replayIndex.value >= replayEntries.value.length) return
  isReplaying.value = true
  const entry = replayEntries.value[replayIndex.value]
  applyReplayEntry(entry)
  journalRef.value?.revealEntry(entry)
  replayIndex.value += 1
  nextTick(() => { isReplaying.value = false })
}

/** Bouton avance rapide (⏭) : applique toutes les lignes restantes d'un coup. */
function fastForwardReplay() {
  if (replayIndex.value >= replayEntries.value.length) return
  isReplaying.value = true
  while (replayIndex.value < replayEntries.value.length) {
    const entry = replayEntries.value[replayIndex.value]
    applyReplayEntry(entry)
    journalRef.value?.revealEntry(entry)
    replayIndex.value += 1
  }
  nextTick(() => { isReplaying.value = false })
}

// Vrai tant qu'un journal chargé n'a pas été entièrement rejoué (cf.
// stepReplay/fastForwardReplay) — bloque alors toute action de jeu (cf.
// guards dans onHex/onCounterDragStart/onMapDrop/sélections/menu contextuel
// plus haut, et props `disabled` sur TurnTracker/RollModal ci-dessous) :
// la carte ne doit bouger qu'au rythme du lecteur pendant un rejeu.
const replayLocked = computed(() => replayEntries.value.length > 0 && replayIndex.value < replayEntries.value.length)
// Carrier TF sans porte-avions : examinées une fois fermé ce qui montrait le
// naufrage, et à la fin d'un rejeu (cf. `convertCarrierlessFleets`).
watch(() => [raidViews.value.length, !!fleetDisplay.value, !!alliedComposer.value, !!navalView.value, !!navalQueue.value,
  isReplaying.value, replayLocked.value], () => nextTick(convertCarrierlessFleets))
// Camp qui a PERDU la partie en la concédant (cf. declareLoss), `null` tant
// qu'elle continue.
const loserSide = ref(null)
// La PARTIE est figée pendant un rejeu et une fois terminée : plus aucune
// action de jeu.
const actionsLocked = computed(() => replayLocked.value || loserSide.value != null)
// La SAISIE de ce navigateur est bloquée dans ces mêmes cas, PLUS, en ligne,
// tant que ce n'est pas à son joueur de jouer (cf. `isLocalTurn`), et le
// temps que les pions du moteur glissent sur la carte (cf.
// `autoMoveAnimating`) : il ne peut alors ni sélectionner, ni déplacer, ni
// éliminer, ni replacer un pion, quel qu'en soit le camp — ni faire avancer
// tour ou phase. C'est la garde de TOUTES les entrées utilisateur (clics,
// glisser-déposer, menus, boutons, dé, piste de tour). Distincte de
// `actionsLocked` : chez le joueur qui attend, la partie continue (synchro),
// seule sa saisie est fermée. Le serveur applique la même règle de son côté
// (cf. server/src/rooms.js::isPlayersTurn) : ce verrou-ci n'est que le
// confort de l'interface. Fermée aussi, chez les deux joueurs, pendant une
// pause de fin de Mouvement (cf. `duelHalt`) — sauf son « Continuer » et
// « Mettre sur la carte » (cf. `duelShowItem`).
const inputLocked = computed(() => actionsLocked.value || (props.online && !isLocalTurn.value) || autoMoveAnimating.value
  || duelHaltOpen.value)

// Piste de tour complétée de ses créneaux si elle entremêle les phases (cf.
// lib/turnTrack.js::resolveTrack) — celle que reçoit TurnTracker.vue.
const trackConfig = resolveTrack(props.module, trackOptions)
// Modale de fin de partie (cf. GameEndModal.vue, `gameEnd`) et demande de
// confirmation d'une concession (cf. `askConcede`).
const showGameEnd = ref(false)
const concedeConfirm = ref(false)
const sideLabel = (side) => mt(props.module.turnTrack?.sides?.[side]?.label) ?? side
/** Fin de partie : le camp `loser` concède (cf. `concede`). La modale de fin
 *  (cf. GameEndModal.vue) s'affiche chez TOUS les joueurs.
 *  - En local : inscrite au journal.
 *  - En ligne : annoncée au serveur ; seule la PREMIÈRE annonce compte, le
 *    serveur l'inscrit lui-même au journal partagé et la renvoie à tous
 *    (`remote` : annonce du serveur, qui fait foi). */
function declareLoss(loser, { remote = false } = {}) {
  if (!loser || loserSide.value === loser) return
  if (loserSide.value != null && !remote) return
  loserSide.value = loser
  const text = t('log.conceded', { side: sideLabel(loser) })
  if (!remote) {
    if (props.online) emit('game-over', { loser, text, t: new Date().toLocaleTimeString('fr-FR') })
    else log('gameover', text, { loser })
  }
  showGameEnd.value = true
}

// --- Concession et fin de partie (cf. GameEndModal.vue) ----------------------
// Un camp peut CONCÉDER à tout moment : la partie s'arrête, son adversaire
// l'emporte. Concède : en ligne, le camp de CE joueur (même quand ce n'est
// pas son tour) ; en local, un seul navigateur pour tous les camps, le camp
// qui a la main.

/** Camp qui concéderait depuis ce navigateur (cf. l'en-tête de section). */
const concedingSide = computed(() => (props.online ? props.localSide : turnInfo.value.activeSideKey) || null)

/** La partie est-elle terminée par une concession ? `{ winner, loser }`
 *  (libellés de camp), ou `null` si elle continue. */
const gameEnd = computed(() => {
  if (!loserSide.value) return null
  const winner = (props.module.turnTrack?.order ?? []).find((side) => side !== loserSide.value)
  return { winner: winner ? sideLabel(winner) : null, loser: sideLabel(loserSide.value) }
})

/** Bouton "Concéder la partie" : demande d'abord confirmation. */
function askConcede() {
  if (actionsLocked.value || !concedingSide.value) return
  concedeConfirm.value = true
}

/** Confirmation de la concession (cf. GameEndModal.vue, mode `confirm`). */
function concede() {
  concedeConfirm.value = false
  if (actionsLocked.value || !concedingSide.value) return
  declareLoss(concedingSide.value)
}

function zoomIn() {
  zoom.value = Math.min(2, +(zoom.value + 0.05).toFixed(2))
}
function zoomOut() {
  zoom.value = Math.max(0.1, +(zoom.value - 0.05).toFixed(2))
}

/** Zoom à la molette (Ctrl/pas de modificateur — sur toute la zone carte). */
function onMapWheel(event) {
  // Le zoom déplace le pion survolé sous la souris : fenêtre de pile périmée.
  hoveredCounter.value = null
  const step = 0.05
  const delta = event.deltaY < 0 ? step : -step
  zoom.value = Math.min(2, Math.max(0.1, +(zoom.value + delta).toFixed(2)))
}

// --- Drag-to-scroll (pan) au clic droit maintenu ---
const mapWrapRef = ref(null)
const mapDrag = ref(null) // { startX, startY, scrollLeft, scrollTop }

function onMapDragStart(event) {
  const el = mapWrapRef.value
  if (!el) return
  // Un clic droit sur un pion ouvre son menu contextuel (cf. Counter.vue) —
  // ne pas démarrer un pan ici, sinon le preventDefault() ci-dessous
  // supprime l'événement contextmenu natif avant qu'il puisse se déclencher.
  if (event.target.closest('.counter')) return
  event.preventDefault()
  mapDrag.value = { startX: event.clientX, startY: event.clientY, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop }
}
function onMapDragMove(event) {
  if (!mapDrag.value) return
  const el = mapWrapRef.value
  if (!el) return
  el.scrollLeft = mapDrag.value.scrollLeft - (event.clientX - mapDrag.value.startX)
  el.scrollTop = mapDrag.value.scrollTop - (event.clientY - mapDrag.value.startY)
}
function onMapDragEnd() {
  mapDrag.value = null
}
// Au doigt, la carte défile d'elle-même (cf. `.map-wrap`, `any-pointer:
// coarse`) — sauf en partant d'un pion qui se glisse (cf. `.touch-drag`) :
// ceux de la mise en place, ou tous hors partie Assistée.
const countersDraggable = computed(() => draggable.value || (props.duel && phase.value === PHASE_SETUP))
/** Appui sur la carte : au doigt, il referme la fenêtre de survol ouverte
 *  par l'appui précédent (cf. Counter.vue, `onPressUp`). */
function onMapPointerDown(event) {
  if (event.pointerType === 'mouse') return
  hoveredCounter.value = null
  sightingTip.value = null
}
</script>

<template>
  <div class="hexmap">
    <header class="toolbar">
      <h1>{{ module.name }}</h1>

      <div v-if="module.turnTrack" class="turn-tracker-block">
        <TurnTracker ref="turnTrackerRef" :config="trackConfig" :sides="module.sides"
          :initial-step="initialTurnStep" :disabled="inputLocked" :phase="phase" :phase-index="phaseIndex" :phase-labels="phaseLabels" :next-label="nextLabel"
          @turn="onTurnAdvance" @change="onTurnChange" @phase-next="onPhaseNext" />
      </div>

      <div class="controls">
        <label :title="!assisted ? $t('toolbar.gridDisabled') : ''">
          <input type="checkbox" v-model="showGrid" :disabled="!assisted"> {{ $t('toolbar.grid') }}
        </label>
        <label><input type="checkbox" v-model="showLabels"> {{ $t('toolbar.coordinates') }}</label>
        <label><input type="checkbox" v-model="showCalib"> {{ $t('toolbar.calibration') }}</label>
        <!-- Pas de mode debug en ligne : il montrerait au joueur ce qu'il ne
             doit pas voir (forces adverses, chits tirés, décisions de l'IA). -->
        <label v-if="!online"><input type="checkbox" v-model="debug"> {{ $t('toolbar.debug') }}</label>
        <button type="button" class="toggle-btn" :class="{ active: !showCounters }"
          @click="showCounters = !showCounters">
          {{ showCounters ? $t('toolbar.hideCounters') : $t('toolbar.showCounters') }}
        </button>
        <button v-if="assisted" type="button" class="toggle-btn" :disabled="!moveHistory.length || inputLocked || phase !== 0"
          @click="undoLastMove">
          {{ $t('toolbar.undo') }}
        </button>
        <button v-if="!assisted" type="button" class="toggle-btn" :class="{ active: !showRollModal }"
          @click="showRollModal = !showRollModal">
          {{ showRollModal ? $t('toolbar.hideDie') : $t('toolbar.showDie') }}
        </button>
        <!-- cf. `askConcede` / `gameEnd` : concéder tant que la partie
             continue, revoir le bilan une fois qu'elle est finie. -->
        <button v-if="gameEnd" type="button" class="toggle-btn" :title="$t('toolbar.gameSummaryTitle')"
          @click="showGameEnd = true">
          {{ $t('toolbar.gameSummary') }}
        </button>
        <button v-else-if="concedingSide && !replayLocked" type="button" class="toggle-btn" :title="$t('toolbar.concedeTitle')"
          @click="askConcede">
          {{ $t('toolbar.concede') }}
        </button>
        <button type="button" class="toggle-btn"
          :title="$t('toolbar.bugReportTitle')"
          @click="openBugReport">
          {{ $t('toolbar.bugReport') }}
        </button>
        <button type="button" class="toggle-btn" :class="{ active: showGuide }" :title="$t('toolbar.helpTitle')"
          :aria-label="$t('toolbar.help')" @click="showGuide = true">?</button>
        <div v-if="replayEntries.length" class="replay-ctl">
          <span class="replay-pos">{{ replayIndex }} / {{ replayEntries.length }}</span>
          <button type="button" class="toggle-btn replay-btn" :title="$t('toolbar.replayStep')"
            :disabled="replayIndex >= replayEntries.length" @click="stepReplay">▶</button>
          <button type="button" class="toggle-btn replay-btn" :title="$t('toolbar.replayEnd')"
            :disabled="replayIndex >= replayEntries.length" @click="fastForwardReplay">⏭</button>
        </div>
        <div class="zoom-ctl">
          <button @click="zoomOut">−</button>
          <span>{{ Math.round(zoom * 100) }}%</span>
          <button @click="zoomIn">+</button>
        </div>
        <LanguageSwitcher />
      </div>
    </header>

    <div class="map-area">
    <main class="map-wrap" ref="mapWrapRef" :class="{ dragging: !!mapDrag }" @mousedown.right.prevent="onMapDragStart"
      @mousemove="onMapDragMove" @mouseup="onMapDragEnd" @mouseleave="onMapDragEnd" @contextmenu.prevent
      @wheel.prevent="onMapWheel" @scroll="hoveredCounter = null; sightingTip = null" @pointerdown="onMapPointerDown">
      <!-- Marge à droite de la largeur du panneau latéral : le bord est de la
           carte défile jusqu'à côté du panneau ouvert (ex. zone de mise en
           place américaine, à deux joueurs). -->
      <div class="map-canvas">
      <svg ref="svgRef" class="map-svg" :class="{ 'touch-drag': countersDraggable }"
        :style="{ width: map.imageWidth * zoom + 'px', height: map.imageHeight * zoom + 'px' }"
        :viewBox="`0 0 ${map.imageWidth} ${map.imageHeight}`" preserveAspectRatio="none" @dragover.prevent
        @drop.prevent="onMapDrop">

        <image :href="map.url" x="0" y="0" :width="map.imageWidth" :height="map.imageHeight" preserveAspectRatio="none" />

        <g v-if="showGrid">
          <polygon v-for="hex in hexes" :key="hex.id" class="hex"
            :class="{ adjacent: debug ? isInRange(hex) : isReachable(hex), entry: isEntryHex(hex), 'recon-pick': duelReconPicks.has(hex.c + ',' + hex.r) }"
            :points="hex.pts" :stroke="gridStyle.stroke" :stroke-width="gridStyle.width"
            :stroke-opacity="gridStyle.opacity" vector-effect="non-scaling-stroke" @click="onHex(hex)" />
        </g>

        <!-- Mise en place à deux : zone du camp devant l'écran, en dégradé du
             bord de chaque hex vers son centre (cf. `setupZoneGlow`). -->
        <g v-if="setupZoneGlow" class="setup-zone" :style="{ stroke: setupZoneGlow.color }">
          <path v-for="(ring, index) in setupZoneGlow.rings" :key="index" :d="ring.d" :stroke-opacity="ring.opacity" />
        </g>

        <!-- cf. lib/useAssisted.js::enemyZocSet — hex sous Zone de Contrôle
             (ZOC) ennemie du pion sélectionné : y entrer force l'arrêt du
             mouvement ce tour-ci (cf. canEnterHex, même règle, qui
             s'applique quel que soit cet affichage). Affiché UNIQUEMENT en
             mode debug (cf. HexMap.vue::zocSet) — la règle reste active en
             mode Assisté normal, seul ce surlignage est réservé au debug. -->
        <g v-if="debug">
          <polygon v-for="hex in hexes.filter((hex) => isZocHex(hex))" :key="'zoc' + hex.id" class="hex-zoc"
            :points="hex.pts" vector-effect="non-scaling-stroke" />
        </g>

        <!-- cf. la section "Reconnaissance du moteur" — hex que le moteur
             vient de désigner : clic droit sur une de ses unités pour le
             rapport. Purement informatif : les clics le traversent. -->
        <g v-if="reconTarget">
          <polygon v-for="hex in hexes.filter(isReconTargetHex)" :key="'recon' + hex.id" class="hex-recon-target"
            :points="hex.pts" vector-effect="non-scaling-stroke" />
        </g>
        <!-- Reconnaissance du joueur : sources possibles (contour), source
             choisie (plein) et ses cibles (jaune clignotant). Les clics
             traversent jusqu'aux pions et aux hex (cf. `onManualRecon`). -->
        <g v-if="manualReconChecks.length">
          <polygon v-for="hex in hexes.filter(isManualReconSourceHex)" :key="'rsrc' + hex.id"
            :class="isManualReconChosenHex(hex) ? 'hex-recon-source-chosen' : 'hex-recon-source'"
            :points="hex.pts" vector-effect="non-scaling-stroke" />
          <polygon v-for="hex in hexes.filter(isManualReconTargetHex)" :key="'rtgt' + hex.id" class="hex-recon-target"
            :points="hex.pts" vector-effect="non-scaling-stroke" />
        </g>
        <!-- Reconnaissance à deux joueurs : zones désignées, et leur hex de
             reco étiqueté de part et d'autre de ses coordonnées. Les clics
             traversent (cf. `onDuelRecon`). -->
        <g v-if="duelReconCenterHexes.length" class="duel-recon-zones">
          <polygon v-for="hex in duelReconZoneHexes" :key="'rz' + hex.id" class="hex-duel-recon-zone"
            :points="hex.pts" vector-effect="non-scaling-stroke" />
          <polygon v-for="hex in duelReconCenterHexes" :key="'rc' + hex.id" class="hex-duel-recon-center"
            :points="hex.pts" vector-effect="non-scaling-stroke" />
          <path v-for="(border, index) in duelReconZoneBorders" :key="'rb' + index" class="duel-recon-border"
            :d="border" vector-effect="non-scaling-stroke" />
          <text v-for="hex in duelReconCenterHexes" :key="'rl' + hex.id" class="duel-recon-label" text-anchor="middle"
            :font-size="calibration.a * 0.3">
            <tspan :x="hex.cx" :y="hex.cy - calibration.a * 0.24">{{ $t('duelRecon.zoneLine1') }}</tspan>
            <tspan :x="hex.cx" :y="hex.cy + calibration.a * 0.52">{{ $t('duelRecon.zoneLine2') }}</tspan>
          </text>
        </g>

        <!-- Opérations aériennes du joueur : task forces ennemies repérées
             dont le support s'ouvre au clic (cf. `openFleetDisplay`). -->
        <g v-if="fleetDisplayHexes.size">
          <polygon v-for="hex in hexes.filter((hex) => fleetDisplayHexes.has(hex.c + ',' + hex.r))" :key="'fd' + hex.id"
            class="hex-fleet-display" :points="hex.pts" vector-effect="non-scaling-stroke" />
        </g>
        <!-- Organisation des combats navals : task forces en contact
             (contour), et celle choisie (plein). Les clics traversent
             jusqu'aux pions (cf. `onNavalOrgClick`). -->
        <g v-if="navalOrgHexes.size">
          <polygon v-for="hex in hexes.filter((hex) => navalOrgHexes.has(hex.c + ',' + hex.r))" :key="'naval' + hex.id"
            :class="navalOrgHexes.get(hex.c + ',' + hex.r) ? 'hex-naval-chosen' : 'hex-naval-contact'"
            :points="hex.pts" vector-effect="non-scaling-stroke" />
        </g>

        <g v-if="showLabels">
          <text v-for="hex in hexes" :key="'t' + hex.id" class="coordtxt" :x="hex.cx" :y="hex.cy + calibration.a * 0.18"
            text-anchor="middle" :font-size="calibration.a * 0.42">{{ hex.id }}</text>
        </g>

        <!-- cf. lib/useDebug.js — coût de terrain (COT) des hex adjacents au
             pion sélectionné, uniquement quand la case "debug" est cochée. -->
        <g v-if="debug">
          <text v-for="label in adjacentCotLabels" :key="'cot' + label.id" class="debug-cot" :x="label.cx" :y="label.cy"
            text-anchor="middle" :font-size="calibration.a * 0.55">{{ label.cot }}</text>
        </g>

        <!-- cf. lib/useDebug.js::autoMoveTrailLines — trajet de chaque pion à
             hex-objectif depuis le début de la partie (rond = début/fin d'un
             tour, croix = objectif), uniquement en mode debug. -->
        <g v-if="debug" class="debug-trails">
          <g v-for="trail in autoMoveTrailLines" :key="'trail' + trail.id" :style="{ color: trail.color }">
            <polyline v-if="trail.points" :points="trail.points" class="debug-trail" :stroke-width="calibration.a * 0.07" />
            <circle v-for="(dot, index) in trail.dots" :key="index" :cx="dot.x" :cy="dot.y" :r="calibration.a * 0.11" class="debug-trail-dot" />
            <path v-if="trail.objective" class="debug-trail" :stroke-width="calibration.a * 0.07"
              :d="`M${trail.objective.x - calibration.a * 0.25},${trail.objective.y - calibration.a * 0.25} l${calibration.a * 0.5},${calibration.a * 0.5} m0,${-calibration.a * 0.5} l${-calibration.a * 0.5},${calibration.a * 0.5}`" />
          </g>
        </g>

        <!-- À deux joueurs : trajet de chaque task force du joueur devant
             l'écran depuis le tour 1, toujours affiché (cf. `duelTrailLines`). -->
        <g v-if="duelTrailLines.length" class="debug-trails">
          <g v-for="trail in duelTrailLines" :key="'duel-trail' + trail.id" :style="{ color: trail.color }">
            <polyline v-if="trail.points" :points="trail.points" class="debug-trail" :stroke-width="calibration.a * 0.07" />
            <circle v-for="(dot, index) in trail.dots" :key="index" :cx="dot.x" :cy="dot.y" :r="calibration.a * 0.11" class="debug-trail-dot" />
          </g>
        </g>

        <!-- cf. lib/useAssisted.js::entrySurcharge — surcoût de congestion
             déjà accumulé sur les hex d'entrée de renfort surlignés, visible
             uniquement en mode debug. -->
        <g v-if="debug">
          <text v-for="label in entrySurchargeLabels" :key="'entrysur' + label.id" class="debug-entry-surcharge"
            :x="label.cx" :y="label.cy - calibration.a * 0.4" text-anchor="middle" :font-size="calibration.a * 0.4">+{{ label.surcharge }}</text>
        </g>

        <!-- Reconnaissance à deux joueurs : triangle de chaque hex où l'on a
             repéré quelque chose, avec sa bulle d'aide (cf. `duelSightingMarks`). -->
        <g v-if="duelSightingMarks.length" class="duel-sighting-marks">
          <polygon v-for="mark in duelSightingMarks" :key="mark.key" class="duel-sighting-mark" :points="mark.points"
            :style="{ fill: mark.color }" vector-effect="non-scaling-stroke"
            @pointerenter="onSightingEnter(mark, $event)" @pointerleave="onSightingLeave" @pointerup="onSightingTap(mark, $event)"
            @click="onSightingMarkClick(mark)" />
        </g>

        <g v-if="showCounters" class="counters">
          <!-- Marqueurs posés seuls rendus en premier : toujours sous les
               unités dans l'ordre de peinture SVG, quel que soit le hex. -->
          <Counter v-for="counter in shownCounters.filter((counter) => !isUnit(counter) && !counter.attachedTo)" :key="counter.id" :id="counter.id" :src="counter.src" :col="counter.col"
            :class="{ 'drag-source': dragGhost && draggedCounterId === counter.id }" :row="counter.row" :calibration="calibration" :selected="selectedCounterId === counter.id" :selectable="false"
            :offset="stackOffsets.get(counter.id) ?? ZERO_OFFSET" :drag-px="draggedCounterId === counter.id ? dragCurrentPx : null"
            @dragstart="onCounterDragStart" @hex-click="onMarkerClick" @hover="onCounterHover" @unhover="onCounterUnhover" />
          <Counter v-for="counter in shownCounters.filter(isUnit)" :key="counter.id" :id="counter.id" :src="unitSrc(counter)" :col="shownHex(counter).col"
            :class="{ 'drag-source': dragGhost && draggedCounterId === counter.id }"
            :row="shownHex(counter).row" :calibration="calibration" :selected="selectedCounterId === counter.id" :selectable="selectable"
            :moved="showMovedRings && movedThisTurnIds.has(String(counter.id)) && !autoMoveHeld.has(String(counter.id))" :label="privateLabelOf(counter)"
            :known="moduleRules.isKnownTarget(counter) || knownToEnemy(counter)" :scouted="isScouted(counter)"
            :offset="stackOffsets.get(counter.id) ?? ZERO_OFFSET" :drag-px="draggedCounterId === counter.id ? dragCurrentPx : shownPx(counter)"
            @select="onCounterSelect" @dragstart="onCounterDragStart" @contextmenu="onCounterContextMenu"
            @hover="onCounterHover" @unhover="onCounterUnhover" />
          <!-- Résultats de recherche (cf. `reportRecon`) : posés SUR la pile
               qu'ils renseignent, transparents aux clics (cf.
               `syncSearchMarkers`). Les pions "Sighted" qui remplacent
               l'image de leur unité n'y sont pas (cf. `unitSrc`). -->
          <Counter v-for="counter in shownCounters.filter((counter) => counter.attachedTo && !replacesUnitImage(counter))" :key="counter.id" :id="counter.id" :src="counter.src" :col="shownHex(counter).col"
            :row="shownHex(counter).row" :calibration="calibration" :selected="false" :selectable="false" :clone="!!counter.clone"
            :offset="stackOffsets.get(counter.id) ?? ZERO_OFFSET" :drag-px="shownPx(counter)" class="search-marker" />
        </g>

        <!-- Combat naval (cf. `navalArrowLines`) : une flèche par attaque, de
             la task force qui attaque vers sa cible, par-dessus les pions.
             Les clics la traversent. -->
        <g v-if="navalArrowLines.length" class="naval-arrows">
          <defs>
            <marker id="naval-arrowhead" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="3" markerHeight="3" orient="auto">
              <path d="M0,0 L10,5 L0,10 z" class="naval-arrowhead" />
            </marker>
          </defs>
          <line v-for="line in navalArrowLines" :key="line.key" class="naval-arrow" :x1="line.x1" :y1="line.y1" :x2="line.x2" :y2="line.y2"
            :stroke-width="calibration.rowStep * 0.09" marker-end="url(#naval-arrowhead)" />
        </g>
      </svg>
      </div>
    </main>
    <!-- À deux joueurs : le joueur garde la main (cf. `handKept`), en haut
         de la carte toute la phase — à moins qu'il ne le ferme. -->
    <div v-if="handKept" class="hand-kept" role="status" :style="{ '--side': sideColor(turnInfo.activeSideKey) }">
      <span>{{ handKept.newTurn
        ? $t('duel.initiativeBanner', { turn: turnInfo.turn, phase: phaseName(phase) })
        : $t('duel.keepHandBanner', { phase: phaseName(phase) }) }}</span>
      <button type="button" class="hand-kept-close" :title="$t('common.close')" :aria-label="$t('common.close')"
        @click="handKeptClosed = turnInfo.step">×</button>
    </div>
    </div>

    <CalibrationPanel v-if="showCalib" :calibration="calibration" :grid-style="gridStyle" :map-config="mapConfig"
      :default-calibration="moduleCalibration" :image-width="map.imageWidth" :image-height="map.imageHeight" />

    <SidePanel :tabs="sidePanelTabs" v-model:open-tab="openTab">
      <template v-for="tab in sidePanelTabs" :key="tab.key" v-slot:[tab.key]>
        <EliminatedPanel v-if="tab.key === 'eliminated'" :units="shownEliminated" :removals="shownRemovals"
          @contextmenu="onEliminatedContextMenu" />
        <SearchBagPanel v-else-if="tab.key === 'searchBag'" :bag="moduleRules.searchBag.value"
          :full="moduleRules.searchBagFull ?? {}" :looks="moduleRules.searchResults ?? {}" :removed="removedSearchChits" :debug="debug" />
        <JournalPanel v-else-if="tab.key === 'journal'" ref="journalRef" :module-id="moduleId || module.name"
          :turn="turnInfo.turn" :settings="settings" :shared="online" :debug="debug" :entry-visible="journalEntryVisible" :entry-color="journalEntryColor" :debug-note="journalDebugNote" @loaded="onJournalLoaded"
          @settings-mismatch="(settings) => emit('restart-with', settings)" />
        <ReinforcementsPanel v-else :reinforcements="reinforcementsForTab(tab.key)"
          :selected-id="selectedReinforcementId" :current-turn="panelTurn" :draggable="draggable || phase === PHASE_SETUP"
          :can-place="canPlaceNow" :hint="duel ? duelSetupHint(tab.key) : null" :hex-labels="!duel"
          @dragstart="onCounterDragStart" @select="onReinforcementSelect" />
      </template>
    </SidePanel>

    <Toast :message="reconToast" @close="reconToast = null" />
    <!-- Pion glissé depuis la carte, au-dessus du panneau latéral (cf. `dragGhost`). -->
    <Teleport to="body">
      <img v-if="dragGhost" class="drag-ghost" :src="dragGhost.src" alt="" aria-hidden="true"
        :style="{ width: dragGhost.size + 'px', height: dragGhost.size + 'px',
          transform: `translate(${dragGhost.x - dragGhost.size / 2}px, ${dragGhost.y - dragGhost.size / 2}px)` }" />
    </Teleport>
    <!-- Organisation des combats navals par le joueur (cf. `onNavalOrgClick`). -->
    <div v-if="navalOrg" class="naval-org" role="region" :aria-label="$t('naval.orgTitle', { side: sideLabel(navalOrg.side) })">
      <strong>{{ $t('naval.orgTitle', { side: sideLabel(navalOrg.side) }) }}</strong>
      <p>{{ $t('naval.orgHint') }}</p>
      <p v-if="navalOrgMissing.length" class="naval-org-missing">{{ $t('naval.orgMissing', { units: navalOrgMissing.map(navalName).join(', ') }) }}</p>
      <button type="button" class="naval-org-btn" :disabled="navalOrgMissing.length > 0" @click="confirmNavalOrg">{{ $t('naval.orgValidate') }}</button>
    </div>
    <!-- Reconnaissance à deux joueurs : hex de reco à désigner, puis
         décollage (cf. `launchDuelRecon`). -->
    <div v-if="duelReconPanel" class="duel-recon" role="region" :aria-label="$t('duelRecon.title', { side: sideLabel(turnInfo.activeSideKey) })"
      :style="{ '--side': sideColor(turnInfo.activeSideKey) }">
      <strong>{{ $t('duelRecon.title', { side: sideLabel(turnInfo.activeSideKey) }) }}</strong>
      <template v-if="!duelReconCarriers.length">
        <p>{{ $t('duelRecon.noCarrier') }}</p>
        <button type="button" class="naval-org-btn" @click="closeDuelRecon">{{ $t('duelRecon.continue') }}</button>
      </template>
      <template v-else>
        <p>{{ $t('duelRecon.hint', { n: duelReconQuota, range: duelRecon.range }) }}</p>
        <p class="duel-recon-count">{{ $t('duelRecon.count', { n: duelReconCenters.length, max: duelReconMax }) }}</p>
        <div class="duel-recon-actions">
          <button type="button" class="naval-org-btn naval-org-btn-secondary" :disabled="duelReconWaiting" @click="askCancelFlights">
            {{ $t('duelRecon.cancel') }}
          </button>
          <button type="button" class="naval-org-btn" :disabled="!duelReconCenters.length || duelReconWaiting" @click="askLaunchDuelRecon">
            {{ duelReconWaiting ? $t('duelRecon.waiting') : $t('duelRecon.launch') }}
          </button>
        </div>
      </template>
    </div>
    <!-- Pause de fin de Mouvement à deux joueurs (cf. `duelHalt`) : la carte
         reste à portée (survol, « Mettre sur la carte »), la partie attend
         le « Continuer » des deux joueurs. -->
    <div v-if="haltItem && !handoverSide && !replayLocked" class="duel-halt" role="region" :aria-label="haltTitle"
      :style="{ '--side': haltItem.kind === 'combat' ? 'var(--c-red)' : 'var(--c-orange)' }">
      <strong>{{ haltTitle }}</strong>
      <template v-if="haltItem.kind === 'combat'">
        <p v-for="battle in haltItem.battles" :key="battle.join()">{{ $t('duelHalt.combat', { hexes: battle.join(', ') }, battle.length) }}</p>
      </template>
      <p v-else>{{ $t('duelHalt.raids') }}</p>
      <p class="duel-halt-status">
        <template v-for="(side, index) in duelSides" :key="side">{{ index ? ' · ' : '' }}{{
          $t(haltItem.ready.includes(side) ? 'duelHalt.ready' : 'duelHalt.waiting', { side: sideLabel(side) }) }}</template>
      </p>
      <button v-if="!haltDone" type="button" class="naval-org-btn" :disabled="actionsLocked" @click="continueDuelHalt">
        {{ $t('duelHalt.continue') }}
      </button>
    </div>
    <!-- Reconnaissance à deux : moins d'hex de reco que le maximum (cf.
         `askLaunchDuelRecon`, `askCancelFlights`). -->
    <PhaseBlockedModal v-if="reconConfirm" :title="reconConfirm.title" :confirm-label="reconConfirm.confirmLabel"
      @close="reconConfirm = null" @confirm="confirmRecon">
      {{ reconConfirm.message }}
    </PhaseBlockedModal>
    <NavalCombatModal v-if="navalView" :key="navalView.battle.key" :title="navalView.title" :battle="navalView.battle"
      :initiative="navalView.initiative" :engine-side="moduleRules.autoMoveSide" :side-labels="navalSideLabels"
      :fleet-names="navalView.fleetNames" :damages="moduleRules.shipDamages"
      :firing="(side, range) => moduleRules.navalFiring(navalView.battle, side, range)"
      :plan="(side, range) => moduleRules.navalPlan(navalView.battle, side, range)"
      :propose-range="() => moduleRules.navalRangeProposal(navalView.battle)"
      :accepts-range="(range) => moduleRules.navalAcceptsRange(navalView.battle, range)"
      :resolve="(attacks) => moduleRules.resolveNavalAttacks(navalView.battle, attacks)" @done="onNavalBattleDone" />
    <ContextMenu v-if="contextMenu" :left-px="contextMenu.x" :top-px="contextMenu.y" :items="contextMenu.items"
      @choose="chooseContextMenuItem" @close="closeContextMenu" />
    <FleetDisplayModal v-if="fleetDisplayLayout" :layout="fleetDisplayLayout" :displays="moduleRules.fleetDisplays"
      :title="fleetDisplay.title" :damages="moduleRules.shipDamages" :damage-of="moduleRules.damageOf"
      :plane-states="moduleRules.planeStates" :plane-state-of="moduleRules.planeStateOf"
      :editable="shipDamageEditable && !fleetDisplay.readOnly" @damage="setShipDamage" @plane-state="setPlaneState" @close="fleetDisplay = null" />
    <TaskForceComposer v-if="alliedComposer" :title="alliedComposer.title" :kind="alliedComposer.fleet.kind"
      :displays="moduleRules.alliedFleetDisplays" :cell-ids="alliedComposer.fleet.cellIds" :cells="alliedComposer.fleet.cells"
      :groups="moduleRules.alliedGroups" :elsewhere="alliedComposer.elsewhere" :fits="moduleRules.alliedShipFits"
      :air-cell-ids="alliedComposer.fleet.airCellIds ?? []" :deck-of="moduleRules.alliedDeck"
      :damages="moduleRules.shipDamages" :damage-of="moduleRules.damageOf" :damage-editable="shipDamageEditable"
      @damage="setShipDamage"
      :plane-states="moduleRules.planeStates" :plane-state-of="moduleRules.planeStateOf" @plane-state="setPlaneState"
      :editable="alliedComposer.editable" :air-editable="alliedComposer.airEditable" @save="saveAlliedFleet" @close="alliedComposer = null" />
    <TaskForceComposer v-else-if="raidViews.length" :key="raidViews[0].id" :title="raidViews[0].title" :kind="raidViews[0].fleet.kind"
      :displays="moduleRules.alliedFleetDisplays" :cell-ids="raidViews[0].fleet.cellIds" :cells="raidViews[0].fleet.cells"
      :groups="moduleRules.alliedGroups" :fits="moduleRules.alliedShipFits"
      :air-cell-ids="raidViews[0].fleet.airCellIds ?? []" :deck-of="moduleRules.alliedDeck"
      :damages="moduleRules.shipDamages" :damage-of="moduleRules.damageOf" :damage-editable="shipDamageEditable"
      @damage="setShipDamage"
      :plane-states="moduleRules.planeStates" :plane-state-of="moduleRules.planeStateOf" @plane-state="setPlaneState" :raid="raidViews[0].raid" :debug="debug" @odds="openRaidOdds" @close="closeRaidView" />
    <RaidOddsModal v-if="raidOdds" :title="raidOdds.title" :planes="raidOdds.planes" :candidates="raidOdds.candidates"
      :plan="moduleRules.planRaidOptions" :chosen-id="raidOdds.chosenId" :chosen-points="raidOdds.chosenPoints" @close="raidOdds = null" />
    <StackPopup v-if="sightingTip" :counters="sightingTip.counters" :anchor="sightingTip.anchor" :title="sightingTip.title" :large="duel" />
    <StackPopup v-if="hoveredStackCounters.length" :counters="hoveredStackCounters" :anchor="hoveredCounter.anchor" :large="duel"
      :title="$t('stack.title', { hex: hexId(hoveredCounter.col + 1, hoveredCounter.row), n: hoveredStackCounters.length }, hoveredStackCounters.length)" />

    <!-- Signaler un bug : cf. `openBugReport`. -->
    <!-- Guide de l'interface : cf. `showGuide`. -->
    <InterfaceGuide v-if="showGuide" :assisted="assisted"
      :mode-label="settings?.party ? $t(`settings.party.${settings.party}`) : null" @close="closeGuide" />

    <!-- Double aveugle : écran de passage d'un joueur à l'autre (cf.
         `handoverSide`). Opaque : rien de la partie ne transparaît. -->
    <Teleport to="body">
      <div v-if="handoverSide" class="handover" role="dialog" aria-modal="true" aria-labelledby="handover-title"
        :style="{ '--side': sideColor(handoverSide) }">
        <div class="handover-card">
          <p class="handover-when">
            {{ phase === PHASE_SETUP ? $t('phases.setup') : $t('duel.handoverTurn', { turn: turnInfo.turn, phase: haltItem ? haltTitle : phaseName(phase) }) }}
          </p>
          <h2 id="handover-title">{{ $t('duel.handoverTitle', { side: sideLabel(handoverSide) }) }}</h2>
          <p class="handover-text">{{ $t('duel.handoverText', { side: sideLabel(handoverSide) }) }}</p>
          <button type="button" class="handover-button" @click="takeOverScreen">{{ $t('duel.handoverButton') }}</button>
        </div>
      </div>
    </Teleport>
    <!-- En ligne : la main revient à ce joueur (cf. `yourTurn`) — même carte
         que l'écran de passage, sur un fond qui laisse voir la partie. -->
    <Teleport to="body">
      <div v-if="yourTurn && !gameEnd" class="handover your-turn" role="dialog" aria-modal="true" aria-labelledby="your-turn-title"
        :style="{ '--side': sideColor(localSide) }" @keydown.esc="yourTurn = null">
        <div class="handover-card">
          <p class="handover-when">
            {{ phase === PHASE_SETUP ? $t('phases.setup') : $t('duel.handoverTurn', { turn: turnInfo.turn, phase: phaseName(phase) }) }}
          </p>
          <h2 id="your-turn-title">{{ $t('online.yourTurnTitle') }}</h2>
          <p class="handover-text">{{ $t('online.yourTurnText', { side: sideLabel(localSide) }) }}</p>
          <ul v-if="yourTurn.lines.length" class="your-turn-lines">
            <li v-for="(line, index) in yourTurn.lines" :key="index">{{ line }}</li>
          </ul>
          <button ref="yourTurnButton" type="button" class="handover-button" @click="yourTurn = null">{{ $t('online.yourTurnButton') }}</button>
        </div>
      </div>
    </Teleport>
    <!-- En ligne : la main est à l'adversaire (cf. `isLocalTurn`). -->
    <div v-if="online && turnInfo.activeSideKey && !isLocalTurn && !gameEnd && !replayLocked && !duelHaltOpen" class="online-wait" role="status"
      :style="{ '--side': sideColor(turnInfo.activeSideKey) }">
      <span class="online-wait-dot" aria-hidden="true" />{{ $t('online.waitingTurn', { side: sideLabel(turnInfo.activeSideKey) }) }}
    </div>

    <BugReportModal v-if="bugReport" :snapshot="bugReport.snapshot" :game="bugReport.game" :context="bugReport.context" @close="bugReport = null" />

    <!-- cf. onPhaseNext — changement de phase refusé : unités empilées en fin
         de Mouvement (cf. lib/useAssisted.js::stackedHexes). -->
    <PhaseBlockedModal v-if="showPhaseBlocked" :stacks="stackedHexes" @close="showPhaseBlocked = false" />
    <!-- cf. onPhaseNext — fin de la mise en place : trop de pions posés (refus). -->
    <PhaseBlockedModal v-if="setupExcess" :title="$t('setupCheck.excessTitle')" @close="setupExcess = null">
      {{ $t('setupCheck.excess', { count: setupExcess.count, total: setupExcess.total, extra: setupExcess.count - setupExcess.total }) }}
    </PhaseBlockedModal>
    <!-- À deux joueurs : contact avec une task force ennemie, ou reconnaissance
         ennemie subie (cf. `checkDuelContact`, `takeOverScreen`). -->
    <PhaseBlockedModal v-if="duelContactModal" :title="duelContactModal.title" @close="duelContactModal = null">
      <template v-for="(line, index) in duelContactModal.lines" :key="index"><br v-if="index" />{{ line }}</template>
    </PhaseBlockedModal>
    <!-- cf. onPhaseNext — confirmation de chaque changement de phase ou de tour. -->
    <PhaseBlockedModal v-if="phaseConfirm" :title="phaseConfirm.title" :confirm-label="$t('phaseConfirm.confirm')"
      @close="phaseConfirm = null" @confirm="confirmPhaseNext">
      {{ phaseConfirm.message }}
      <template v-for="warning in phaseConfirm.warnings" :key="warning"><br />⚠ {{ warning }}</template>
    </PhaseBlockedModal>

    <!-- cf. `gameEnd` — fin de partie (concession), et la confirmation d'une
         concession (cf. `askConcede`). -->
    <GameEndModal v-if="concedeConfirm" :confirm-side="sideLabel(concedingSide)"
      @confirm="concede" @close="concedeConfirm = false" />
    <GameEndModal v-else-if="showGameEnd && gameEnd" :winner="gameEnd.winner" :loser="gameEnd.loser"
      @close="showGameEnd = false" />

    <!-- cf. setSelectedCounter — changement de sélection refusé : l'unité
         en cours de mouvement est en overstack avec une unité amie. -->
    <PhaseBlockedModal v-if="unitStackBlock" :title="$t('unitStack.title')" :stacks="[unitStackBlock]"
      :stack-message="$t('unitStack.message')"
      @close="unitStackBlock = null" />

    <!-- Dé libre : mode Libre uniquement (cf. `showRollModal`). -->
    <RollModal v-if="!assisted" v-show="showRollModal" :disabled="inputLocked" @roll="onDiceRoll" />
  </div>
</template>

<style scoped>
.hexmap {
  display: flex;
  flex-direction: column;
  height: 100vh;
  /* Mobile : la hauteur visible, barre d'adresse comprise. */
  height: 100dvh;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 16px 36px 0;
  background: var(--c-paper);
  flex: none;
  position: relative;
  z-index: var(--z-raised);
}

.toolbar h1 {
  font-size: var(--fs-3xl);
  font-weight: 700;
  margin: 0;
  color: var(--c-brand-ink);
}

.turn-tracker-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.controls {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  font-size: var(--fs-sm);
}

.controls label {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  color: var(--c-ink);
}

.toggle-btn {
  padding: 5px 10px;
  font-size: var(--fs-sm);
  border: 1px solid color-mix(in srgb, var(--c-ink) 25%, transparent);
  border-radius: var(--radius-4);
  background: transparent;
  color: var(--c-ink);
  cursor: pointer;
}

.toggle-btn.active {
  background: color-mix(in srgb, var(--c-ink) 25%, transparent);
}

.toggle-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.replay-ctl {
  display: flex;
  align-items: center;
  gap: 6px;
}

.replay-pos {
  font-variant-numeric: tabular-nums;
  font-size: var(--fs-sm);
  opacity: 0.85;
}

.replay-btn {
  font-size: var(--fs-md);
  line-height: 1;
  padding: 5px 9px;
}

.zoom-ctl {
  display: flex;
  align-items: center;
  gap: 8px;
}

.zoom-ctl button {
  width: 26px;
  height: 26px;
  cursor: pointer;
}

/* Cadre de la carte : porte ce qui flotte en haut d'elle (cf. `.hand-kept`). */
.map-area {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.map-wrap {
  overflow: hidden;
  flex: 1;
  min-height: 0;
  background: var(--c-paper);
}
/* Écran tactile : la carte défile au doigt — à la souris, au clic droit
   maintenu (cf. `onMapDragStart`) — sans entraîner la page avec elle. */
@media (any-pointer: coarse) {
  .map-wrap {
    overflow: auto;
    overscroll-behavior: contain;
  }
}
/* Un pion qui se glisse (cf. `countersDraggable`) : le doigt le déplace, il
   ne fait pas défiler la carte. */
.map-svg.touch-drag :deep(.counter-img) {
  touch-action: none;
}

/* Le joueur garde la main (cf. `handKept`) : centré sur la partie visible de
   la carte, à côté du panneau latéral. */
.hand-kept {
  position: absolute;
  top: 12px;
  left: calc((100% - 22vw - 36px) / 2);
  transform: translateX(-50%);
  z-index: var(--z-floating);
  max-width: calc(100% - 22vw - 68px);
  margin: 0;
  padding: 10px 18px;
  border-radius: var(--radius-8);
  border-left: 6px solid var(--side);
  background: color-mix(in srgb, var(--side) 16%, var(--c-paper));
  color: var(--c-brand-ink);
  box-shadow: var(--shadow-widget);
  font-size: var(--fs-md);
  font-weight: 600;
  text-align: center;
  display: flex;
  align-items: center;
  gap: 12px;
  pointer-events: none;
  animation: hand-kept-in 240ms var(--ease-out);
}
/* Sa croix : seule partie cliquable du bandeau. */
.hand-kept-close {
  flex: none;
  width: 28px;
  height: 28px;
  margin-right: -8px;
  padding: 0;
  border: none;
  border-radius: var(--radius-6);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--fs-lg);
  line-height: 1;
  cursor: pointer;
  pointer-events: auto;
  transition: background-color 150ms ease;
}
@media (hover: hover) and (pointer: fine) {
  .hand-kept-close:hover {
    background: color-mix(in srgb, var(--side) 18%, transparent);
  }
}
.hand-kept-close:focus-visible {
  outline: 2px solid var(--side);
  outline-offset: 2px;
}
@keyframes hand-kept-in {
  from { opacity: 0; transform: translate(-50%, -6px); }
}
@media (prefers-reduced-motion: reduce) {
  .hand-kept {
    animation: none;
  }
}

.map-wrap.dragging {
  cursor: grabbing;
  user-select: none;
}

.map-wrap.dragging * {
  cursor: grabbing !important;
}

.map-canvas {
  width: fit-content;
  /* Largeur du panneau latéral ouvert (cf. SidePanel.vue, `--content-w`
     22vw et son onglet). */
  padding-right: calc(22vw + 36px);
}

.map-svg {
  display: block;
}

polygon.hex {
  fill: transparent;
  transition: fill 0.05s;
}

polygon.hex.adjacent {
  fill: color-mix(in srgb, color-mix(in srgb, var(--c-green) 60%, var(--c-ink)) 35%, transparent);
}

polygon.hex.adjacent:hover {
  fill: color-mix(in srgb, color-mix(in srgb, var(--c-green) 60%, var(--c-ink)) 55%, transparent);
}

.setup-zone {
  pointer-events: none;
}
.setup-zone path {
  fill: none;
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
}

/* Reconnaissance à deux joueurs : hex où désigner un hex de reco, zones
   désignées (cf. `duelReconPicks`, `duelReconZoneHexes`). */
polygon.hex.recon-pick {
  fill: color-mix(in srgb, var(--c-recon) 24%, transparent);
  cursor: pointer;
}
polygon.hex.recon-pick:hover {
  fill: color-mix(in srgb, var(--c-recon) 55%, transparent);
}
.duel-recon-zones {
  pointer-events: none;
}
.duel-sighting-mark {
  stroke: var(--c-white);
  stroke-width: 2;
  stroke-linejoin: round;
  cursor: help;
  filter: drop-shadow(0 1px 2px color-mix(in srgb, var(--c-ink) 60%, transparent));
}
.hex-duel-recon-zone {
  fill: color-mix(in srgb, var(--c-recon) 45%, transparent);
  stroke: color-mix(in srgb, var(--c-recon) 60%, var(--c-white));
  stroke-width: 1.5;
}
.hex-duel-recon-center {
  fill: color-mix(in srgb, var(--c-recon) 30%, transparent);
  stroke: var(--c-white);
  stroke-width: 2.5;
}
/* Limite de chaque zone (cf. `duelReconZoneBorders`) : un trait épais qui
   sépare aussi deux zones voisines. */
.duel-recon-border {
  fill: none;
  stroke: color-mix(in srgb, var(--c-recon) 35%, var(--c-ink));
  stroke-width: 3.5;
  stroke-linecap: round;
}
.duel-recon-label {
  font-family: var(--font-ui);
  font-weight: 800;
  letter-spacing: 0.08em;
  fill: var(--c-white);
  stroke: color-mix(in srgb, var(--c-ink) 70%, transparent);
  stroke-width: 3;
  paint-order: stroke;
}

polygon.hex.entry {
  fill: color-mix(in srgb, var(--c-orange) 40%, transparent);
}

polygon.hex.entry:hover {
  fill: color-mix(in srgb, var(--c-orange) 60%, transparent);
}

.coordtxt {
  font-family: var(--font-mono);
  font-weight: 700;
  fill: var(--c-ink);
  pointer-events: none;
}

/* cf. lib/useDebug.js — coût de terrain (COT) affiché sur les hex adjacents
   au pion sélectionné quand le mode debug est actif. Contour blanc (double
   trait, cf. paint-order) pour rester lisible sur n'importe quel fond de
   carte, y compris par-dessus la teinte verte de `.hex.adjacent`. */
.debug-trail {
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.85;
  pointer-events: none;
}

.debug-trail-dot {
  fill: currentColor;
  stroke: var(--c-white);
  stroke-width: 1.5px;
  pointer-events: none;
}

.debug-cot {
  font-family: var(--font-mono);
  font-weight: 700;
  fill: var(--c-red);
  stroke: var(--c-white);
  stroke-width: 3px;
  paint-order: stroke fill;
  pointer-events: none;
}

/* cf. lib/useAssisted.js::entrySurcharge — surcoût de congestion accumulé
   sur un hex d'entrée de renfort (ex. "+0.5"). Couleur distincte de
   .debug-cot pour ne pas confondre les deux nombres s'ils apparaissent sur
   le même hex (le COT normal ET le surcoût d'entrée n'ont pas le même sens). */
.debug-entry-surcharge {
  font-family: var(--font-mono);
  font-weight: 700;
  fill: color-mix(in srgb, var(--c-green) 45%, var(--c-ink));
  stroke: var(--c-white);
  stroke-width: 3px;
  paint-order: stroke fill;
  pointer-events: none;
}

/* cf. lib/useAssisted.js::enemyZocSet — hex sous ZOC ennemie du pion
   sélectionné. Contour rouge en tirets (distinct des teintes pleines
   .hex.adjacent/.entry, avec lesquelles il peut se superposer — un hex peut
   être À LA FOIS accessible ET sous ZOC, cf. règle "doit s'y arrêter") pour
   rester lisible quel que soit ce qu'il y a dessous. */
.hex-zoc {
  fill: color-mix(in srgb, var(--c-red) 22%, transparent);
  stroke: var(--c-red);
  stroke-width: 2.5;
  stroke-dasharray: 5 3;
  pointer-events: none;
}

/* cf. la section "Reconnaissance du moteur" — résultat de recherche posé sur
   une unité, transparent aux clics ; hex que le moteur vient de désigner. */
.search-marker {
  pointer-events: none;
}
/* Glisser d'un pion de la carte : l'original masqué, sa copie par-dessus
   tout — panneau latéral compris —, transparente aux clics et au dépôt
   (cf. `dragGhost`, `dropDuelCounter`). */
.drag-source {
  opacity: 0;
}
.drag-ghost {
  position: fixed;
  top: 0;
  left: 0;
  z-index: var(--z-floating);
  pointer-events: none;
  user-select: none;
  filter: drop-shadow(0 4px 8px color-mix(in srgb, var(--c-ink) 45%, transparent));
}
.hex-recon-target {
  fill: color-mix(in srgb, var(--c-gold) 28%, transparent);
  stroke: var(--c-gold);
  stroke-width: 3;
  pointer-events: none;
  animation: recon-pulse 1.2s ease-in-out infinite alternate;
}
.hex-recon-source {
  fill: none;
  stroke: color-mix(in srgb, var(--c-usn) 55%, var(--c-white));
  stroke-width: 3;
  pointer-events: none;
}
.hex-recon-source-chosen {
  fill: color-mix(in srgb, color-mix(in srgb, var(--c-usn) 55%, var(--c-white)) 30%, transparent);
  stroke: color-mix(in srgb, var(--c-usn) 55%, var(--c-white));
  stroke-width: 4;
  pointer-events: none;
}
.hex-fleet-display {
  fill: color-mix(in srgb, var(--c-orange) 18%, transparent);
  stroke: var(--c-orange);
  stroke-width: 3;
  pointer-events: none;
}
/* Combat naval : task forces en contact, celle choisie, flèches. */
.hex-naval-contact {
  fill: none;
  stroke: var(--c-red);
  stroke-width: 3;
  pointer-events: none;
}
.hex-naval-chosen {
  fill: color-mix(in srgb, var(--c-red) 25%, transparent);
  stroke: var(--c-red);
  stroke-width: 4;
  pointer-events: none;
}
.naval-arrows {
  pointer-events: none;
  filter: drop-shadow(0 0 2px var(--c-white));
}
.naval-arrow {
  stroke: var(--c-red);
  stroke-linecap: round;
}
.naval-arrowhead {
  fill: var(--c-red);
}
.handover {
  position: fixed;
  inset: 0;
  z-index: var(--z-handover);
  display: grid;
  place-items: center;
  padding: 16px;
  background: color-mix(in srgb, var(--c-ink) 50%, transparent);
  color: var(--c-panel-text);
}
.handover-card {
  width: min(480px, 100%);
  padding: 28px 28px 24px;
  border-radius: var(--radius-12);
  border-top: 6px solid var(--side);
  background: var(--c-paper);
  text-align: center;
}
.handover-when {
  margin: 0;
  font-size: var(--fs-sm);
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--c-steel);
}
.handover-card h2 {
  margin: 8px 0 12px;
  font-size: var(--fs-2xl);
  color: var(--c-brand-ink);
}
.handover-text {
  margin: 0 0 24px;
  font-size: var(--fs-md);
  line-height: 1.5;
  color: var(--c-brand-ink);
}
.handover-button {
  padding: 10px 22px;
  border: none;
  border-radius: var(--radius-8);
  background: var(--side);
  color: var(--c-white);
  font-size: var(--fs-lg);
  font-weight: 600;
  cursor: pointer;
}
.handover-button:focus-visible {
  outline: 2px solid var(--c-panel-text);
  outline-offset: 3px;
}
.your-turn {
  background: color-mix(in srgb, var(--c-ink) 30%, transparent);
  animation: your-turn-fade 180ms var(--ease-out);
}
.your-turn .handover-card {
  box-shadow: 0 18px 40px -16px color-mix(in srgb, var(--c-ink) 55%, transparent);
  animation: your-turn-rise 240ms var(--ease-out);
}
.your-turn-lines {
  margin: -8px 0 24px;
  padding: 12px 16px;
  border-left: 3px solid var(--side);
  border-radius: var(--radius-8);
  background: color-mix(in srgb, var(--side) 8%, var(--c-white));
  list-style: none;
  font-size: var(--fs-sm);
  line-height: 1.5;
  text-align: left;
  color: var(--c-brand-ink);
}
.your-turn-lines li + li {
  margin-top: 6px;
}
@keyframes your-turn-fade {
  from { opacity: 0; }
}
@keyframes your-turn-rise {
  from { opacity: 0; transform: translateY(8px) scale(0.98); }
}
@media (prefers-reduced-motion: reduce) {
  .your-turn,
  .your-turn .handover-card {
    animation: none;
  }
}

.online-wait {
  position: fixed;
  bottom: 20px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--z-floating);
  display: flex;
  align-items: center;
  gap: 10px;
  /* Sa largeur à lui : à `left: 50%`, il n'aurait que la moitié de l'écran
     (téléphone). */
  width: max-content;
  max-width: calc(100vw - 32px);
  padding: 8px 16px;
  border-left: 4px solid var(--side);
  border-radius: var(--radius-8);
  background: var(--c-panel);
  color: var(--c-panel-text);
  box-shadow: var(--shadow-widget);
  font-size: var(--fs-sm);
  pointer-events: none;
}
.online-wait-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--side);
  animation: online-wait-pulse 1.6s ease-in-out infinite;
}
@keyframes online-wait-pulse {
  50% {
    opacity: 0.3;
  }
}
@media (prefers-reduced-motion: reduce) {
  .online-wait-dot {
    animation: none;
  }
}

.naval-org,
.duel-recon,
.duel-halt {
  position: fixed;
  top: 84px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--z-floating);
  width: min(560px, calc(100vw - 32px));
  padding: 10px 14px 12px;
  border-radius: var(--radius-8);
  border-top: 3px solid var(--c-red);
  background: var(--c-paper);
  color: var(--c-panel-text);
  box-shadow: var(--shadow-widget);
  font-size: var(--fs-sm);
}
.duel-recon,
.duel-halt {
  border-top-color: var(--side);
}
.naval-org strong,
.duel-recon strong,
.duel-halt strong {
  color: var(--side);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  font-weight: 700;
}
.naval-org p,
.duel-recon p,
.duel-halt p {
  margin: 6px 0;
  color: var(--c-brand-ink);
}
.duel-halt .duel-halt-status {
  color: var(--c-steel);
}
.naval-org-missing,
.duel-recon-count {
  color: var(--side)!important;
}
.naval-org-btn {
  display: block;
  margin-left: auto;
  padding: 6px 14px;
  border: none;
  border-radius: var(--radius-6);
  background: var(--side);
  color: inherit;
  font: inherit;
  cursor: pointer;
  transition: background-color 150ms ease, transform 120ms ease-out;
}
.naval-org-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
@media (hover: hover) and (pointer: fine) {
  .naval-org-btn:not(:disabled):hover {
    background: color-mix(in srgb, var(--side) 84%, transparent);
  }
}
.naval-org-btn:not(:disabled):active {
  transform: scale(0.97);
}
.duel-recon-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.duel-recon-actions .naval-org-btn {
  margin-left: 0;
}
.naval-org-btn-secondary {
  background: transparent;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--side) 60%, transparent);
  color: var(--c-brand-ink);
}
@media (hover: hover) and (pointer: fine) {
  .naval-org-btn-secondary:not(:disabled):hover {
    background: color-mix(in srgb, var(--side) 12%, transparent);
  }
}
@keyframes recon-pulse {
  from { fill-opacity: 0.35; }
  to { fill-opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .hex-recon-target { animation: none; }
}

/* Écran tactile : boutons du zoom à la taille du doigt — sans molette, ce
   sont eux qui zooment la carte. */
@media (any-pointer: coarse) {
  .zoom-ctl button {
    width: 36px;
    height: 36px;
  }
}

/* ─── Petit écran ────────────────────────────────────────────────────────────
   Téléphone en portrait (largeur) ou à l'horizontale (hauteur) : la carte
   d'abord. Titre sur une ligne — absent à l'horizontale —, piste des tours
   (cf. TurnTracker.vue) et boutons sur une rangée chacun, qui défile à
   l'horizontale ; panneau latéral élargi (cf. SidePanel.vue, même largeur).
   Même requête dans ces composants. */
@media (max-width: 760px), (max-height: 500px) {
  /* À droite, la place des onglets du panneau latéral (36 px). */
  .toolbar {
    gap: 6px 12px;
    padding: 6px 44px 0 12px;
  }
  .toolbar h1 {
    width: 100%;
    font-size: var(--fs-lg);
    line-height: 1.3;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .turn-tracker-block {
    width: 100%;
    min-width: 0;
  }
  .controls {
    width: 100%;
    flex-wrap: nowrap;
    gap: 12px;
    overflow-x: auto;
    padding-bottom: 6px;
    scrollbar-width: thin;
  }
  .controls > * {
    flex: none;
  }
  .controls label {
    white-space: nowrap;
  }
  /* Le zoom d'abord : au doigt, il n'y a pas de molette. */
  .controls .zoom-ctl {
    order: -1;
  }
  .map-canvas {
    padding-right: calc(clamp(200px, 60vw, 300px) + 36px);
  }
  .hand-kept {
    left: 50%;
    width: max-content;
    max-width: calc(100% - 24px);
    padding: 6px 12px;
    font-size: var(--fs-sm);
  }
}
@media (max-height: 500px) {
  .toolbar h1 {
    display: none;
  }
}
</style>
