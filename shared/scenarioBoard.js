// ═══════════════════════════════════════════════════════════════════════════
// Plateau propre à un scénario (`scenario.board` du module, ex. Midway dans
// coral-sea.json) : ce qu'il déclare remplace, pour ce scénario, ce que le
// module donne à tous les siens —
//   - `name` : titre du plateau ;
//   - `map` : carte (image, grille, calibration — même forme que `map` du
//     module) ;
//   - `terrain` : obstacles et passages (`{}` : aucun) ;
//   - `turns` : dernier tour de la piste ;
//   - `taskForces` : camp -> ids des task forces du scénario (les autres
//     ne sont pas en jeu ; leurres et marqueurs restent) ;
//   - `roles` : id -> rôle d'une task force (ex. "carrier"), à la place de
//     celui du module.
// Partagé par le jeu (DemoPlay.vue, RoomLobby.vue) et l'arbitre des parties
// en ligne (server/src/duel.js), qui jouent ainsi le même plateau.
// ═══════════════════════════════════════════════════════════════════════════

/** Le module `module` tel que le joue son scénario `scenarioId` : son
 *  plateau (`scenario.board`) à la place de celui du module — le module tel
 *  quel pour un scénario sans plateau à lui. */
export function moduleForScenario(module, scenarioId) {
  const board = (module?.scenarios ?? []).find((scenario) => scenario.id === scenarioId)?.board
  if (!board) return module
  const kept = board.taskForces ? new Set(Object.values(board.taskForces).flat().map(String)) : null
  const inPlay = (counter) => !kept || counter.type !== 'task force' || counter.code === 'Dummy' || kept.has(String(counter.id))
  const withRole = (counter) => (board.roles?.[counter.id] ? { ...counter, role: board.roles[counter.id] } : counter)
  return {
    ...module,
    name: board.name ?? module.name,
    map: board.map ?? module.map,
    terrain: board.terrain ?? module.terrain,
    turnTrack: board.turns && module.turnTrack ? { ...module.turnTrack, turns: board.turns } : module.turnTrack,
    counters: Object.fromEntries(Object.entries(module.counters ?? {})
      .map(([faction, list]) => [faction, list.filter(inPlay).map(withRole)])),
  }
}
