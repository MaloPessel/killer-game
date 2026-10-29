// Reporter de `npm run test:rules` et `npm run test:integration` (node:test, `--test-reporter`).
//
// Le reporter `spec` affiche un test `todo` en échec avec la même croix
// qu'un vrai échec : impossible de les distinguer d'un coup d'œil. Ici :
// - une ligne par fichier, avec ses compteurs ;
// - un résumé final, où les todo sont regroupés par lot et les vrais échecs
//   listés à part, avec leur message ;
// - les todo qui passent déjà sont signalés : le trou est peut-être fermé,
//   ou le test passe pour une mauvaise raison. Dans les deux cas, à revoir.
import { basename } from 'node:path'

const LOT_PATTERN = /lot\s*(\d+)/i

export default async function* rulesReporter(source) {
  const passed = []
  const failures = []
  const todosByLot = new Map()
  const passingTodos = []
  const perFile = new Map()
  const suiteStack = []
  // Titre du résumé selon la suite lancée : règles seules, ou intégration.
  let sawNonRulesFile = false

  const fileStats = (file) => {
    if (file && !file.includes('/tests/rules/')) sawNonRulesFile = true
    const key = file ? basename(file) : '(hors fichier)'
    if (!perFile.has(key)) perFile.set(key, { pass: 0, todo: 0, fail: 0 })
    return perFile.get(key)
  }
  const fullName = (data) => [...suiteStack.slice(0, data.nesting), data.name].join(' › ')

  for await (const { type, data } of source) {
    if (type === 'test:start') {
      suiteStack[data.nesting] = data.name
      suiteStack.length = data.nesting + 1
      continue
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue
    // Un fichier qui plante au chargement remonte comme un test de niveau 0
    // sans type : il compte comme vrai échec. Les suites, elles, ne font que
    // refléter leurs tests.
    if (data.details?.type === 'suite') continue

    const stats = fileStats(data.file)
    const name = fullName(data)
    if (data.todo !== undefined && data.todo !== false) {
      const label = typeof data.todo === 'string' ? data.todo : 'todo'
      if (type === 'test:pass') {
        passingTodos.push({ file: data.file, name, label })
        stats.todo++
        continue
      }
      const lot = LOT_PATTERN.exec(label)?.[1] ?? '?'
      if (!todosByLot.has(lot)) todosByLot.set(lot, [])
      todosByLot.get(lot).push(name)
      stats.todo++
    } else if (type === 'test:pass') {
      passed.push(name)
      stats.pass++
    } else {
      const error = data.details?.error
      const message = String(error?.cause?.message ?? error?.message ?? error ?? 'échec')
      failures.push({ file: data.file, name, message: message.split('\n')[0] })
      stats.fail++
    }
  }

  yield '\n'
  for (const [file, stats] of perFile) {
    const parts = [`✔ ${stats.pass}`]
    if (stats.todo) parts.push(`○ ${stats.todo} todo`)
    if (stats.fail) parts.push(`✖ ${stats.fail} échec${stats.fail > 1 ? 's' : ''}`)
    yield `  ${file.padEnd(28)} ${parts.join('   ')}\n`
  }

  const todoTotal = [...todosByLot.values()].reduce((sum, names) => sum + names.length, 0)
  const title = sawNonRulesFile ? 'Résumé de l’intégration' : 'Résumé des règles'
  yield `\n── ${title} ${'─'.repeat(Math.max(4, 48 - title.length))}\n`
  yield `  ✔ ${passed.length} test${passed.length > 1 ? 's' : ''} réussi${passed.length > 1 ? 's' : ''}\n`
  yield `  ○ ${todoTotal} todo restant${todoTotal > 1 ? 's' : ''} (trous connus ou comportements à venir, n'échouent pas la suite)\n`
  const lots = [...todosByLot.keys()].sort((a, b) => Number(a) - Number(b))
  for (const lot of lots) {
    const names = todosByLot.get(lot)
    yield `      lot ${lot} : ${names.length}\n`
    for (const name of names) yield `        · ${name}\n`
  }

  if (passingTodos.length > 0) {
    yield `\n  ⚠ ${passingTodos.length} todo passe${passingTodos.length > 1 ? 'nt' : ''} déjà : retirer le todo, ou vérifier que le test ne passe pas pour une mauvaise raison\n`
    for (const { file, name, label } of passingTodos) {
      yield `      · ${basename(file ?? '')} › ${name} (${label})\n`
    }
  }

  if (failures.length === 0) {
    yield '\n  ✔ Aucun vrai échec.\n'
  } else {
    yield `\n  ✖ ${failures.length} VRAI${failures.length > 1 ? 'S' : ''} ÉCHEC${failures.length > 1 ? 'S' : ''} :\n`
    for (const { file, name, message } of failures) {
      yield `      · ${basename(file ?? '')} › ${name}\n          ${message}\n`
    }
  }
  yield '\n'
}
