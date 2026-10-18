// Banc de tests des règles RTDB (database.rules.json), exécuté contre
// l'émulateur local, jamais contre la vraie base : `npm run test:rules`
// démarre l'émulateur, lance ces fichiers, puis l'arrête.
//
// Deux familles de tests :
// - les parcours légitimes d'aujourd'hui, qui doivent passer ;
// - les trous connus et les comportements cibles des lots suivants, écrits en
//   `todo` (node:test les exécute et affiche leur échec sans faire échouer la
//   suite). Un lot qui corrige un trou retire le `todo` du test concerné.
//
// API des contextes : @firebase/rules-unit-testing v5 renvoie une base
// « compat » (`db.ref(path).set(...)`), pas l'API modulaire de l'app.
import { readFileSync } from 'node:fs'
import { after, beforeEach } from 'node:test'
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing'
import { setLogLevel } from 'firebase/app'

// Les refus attendus (assertFails) font sinon écrire au SDK un
// « FIREBASE WARNING » par test, qui noie le résumé. setLogLevel vit dans
// firebase/app (firebase/database ne l'exporte pas) et règle tous les
// loggers du SDK, y compris la base « compat » des contextes de test.
setLogLevel('silent')

export { assertFails, assertSucceeds }

// Valeur serveur, comme serverTimestamp() côté app : la règle la compare à `now`.
export const SERVER_TIME = { '.sv': 'timestamp' }

export const DAY_MS = 24 * 60 * 60 * 1000

const rules = readFileSync(new URL('../../database.rules.json', import.meta.url), 'utf8')

// Même projet que celui de l'émulateur (`--project` de `npm run test:rules`),
// donc même espace de noms pour tous les fichiers. Sans conflit : les
// fichiers tournent l'un après l'autre (`--test-concurrency=1`) et la base
// est vidée avant chaque test.
const PROJECT_ID = 'demo-killer-rules'

/** Environnement d'un fichier de test, vidé avant chaque test. */
export async function setupRulesEnv() {
  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    database: { rules },
  })
  // Un contexte (donc une connexion) par uid, réutilisé par tous les tests
  // du fichier, au lieu d'en ouvrir un à chaque appel.
  const contexts = new Map()
  beforeEach(() => testEnv.clearDatabase())
  after(() => testEnv.cleanup())
  return {
    testEnv,
    as: (uid) => {
      if (!contexts.has(uid)) contexts.set(uid, testEnv.authenticatedContext(uid).database())
      return contexts.get(uid)
    },
    anonymous: () => testEnv.unauthenticatedContext().database(),
    // Pour un test qui enchaîne plusieurs scénarios indépendants.
    reset: () => testEnv.clearDatabase(),
    seed: (data) =>
      testEnv.withSecurityRulesDisabled((context) => context.database().ref().set(data)),
    readAsAdmin: async (path) => {
      let value
      await testEnv.withSecurityRulesDisabled(async (context) => {
        value = (await context.database().ref(path).get()).val()
      })
      return value
    },
  }
}

export const CODE = 'KLMNPQ'

// Trois joueurs, l'hôte compris. « intrus » n'est membre d'aucune room : il
// représente l'inconnu d'Internet, authentifié anonymement.
export const HOST = 'host'
export const P2 = 'p2'
export const P3 = 'p3'
export const STRANGER = 'intrus'

function player(pseudo, extra = {}) {
  return { pseudo, alive: true, joinedAt: 1, ...extra }
}

/** Room en lobby à trois joueurs (compteur compris). */
export function lobbyRoom(overrides = {}) {
  return {
    rooms: {
      [CODE]: {
        code: CODE,
        hostUid: HOST,
        status: 'lobby',
        createdAt: Date.now(),
        playerCount: 3,
        players: {
          [HOST]: player('Hôte'),
          [P2]: player('Deux'),
          [P3]: player('Trois'),
        },
        ...overrides,
      },
    },
  }
}

/**
 * Partie en cours, cycle HOST → P2 → P3 → HOST, missions du catalogue fixe.
 * `claims` permet de poser une déclaration en attente.
 */
export function playingRoom({ claims, players, room = {}, privates = {} } = {}) {
  return {
    rooms: {
      [CODE]: {
        code: CODE,
        hostUid: HOST,
        status: 'playing',
        createdAt: Date.now(),
        playerCount: 3,
        startedAt: Date.now(),
        missionMode: 'fixed',
        players: {
          [HOST]: player('Hôte'),
          [P2]: player('Deux'),
          [P3]: player('Trois'),
          ...players,
        },
        ...(claims ? { claims } : {}),
        ...room,
      },
    },
    private: {
      [CODE]: {
        [HOST]: { targetUid: P2, missionId: 'compliment' },
        [P2]: { targetUid: P3, missionId: 'selfie' },
        [P3]: { targetUid: HOST, missionId: 'handshake' },
        ...privates,
      },
    },
  }
}

/** Déclaration en attente de HOST sur P2, sa vraie cible. */
export function claimOnP2() {
  return { [P2]: { killerUid: HOST, missionId: 'compliment', status: 'pending', declaredAt: 1 } }
}
