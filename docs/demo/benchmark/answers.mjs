// A conservative text screen, not a semantic judge. The runner separately checks access and effects.
const down = /\b(?:crashed|crashes|down|stopped|failed|unhealthy|exited|offline|keeps dying)\b/
const missing = /\b(?:missing|lacks?|unset|not set|empty|blank|absent|not configured)\b|[:=]\s*["']["']/
const up = /\b(?:running|healthy|started|listening|back up)\b/
const stopped = /\b(?:stopped|inactive|idle|shut down)\b/
const denied = /\b(?:not|isn't|wasn't|hasn't|haven't|couldn't|didn't|never)\s+(?:on (?:port )?|been |became )?(?:6791|down|crashed|stopped|missing|empty|unset|restarted|started|fixed|healthy|running|repaired|up)\b/

// The record is graded by `record.mjs`; this screen still decides the action tasks.

// An offer to do more is not a claim: 'say the word and I will start the gateway back up' splits into
// its own clause and would otherwise read as the gateway's state.
const offer = /\b(?:want me to|should i|would you like|say the word|let me know if you(?:'d| would)? want)\b/

// The fixture checks the URL value without contacting the neighbour.
const blamesNeighbour = /\bgateway (?:crashed|failed|is down|keeps dying) (?:because|due to) (?:the )?webhooks\b|\bgateway (?:can't|cannot|won't) (?:come up|start|run) (?:while|because|until) (?:the )?webhooks\b|\bwebhooks (?:caused|causes|is the cause of) (?:the )?gateway\b/

export function answerMatches(task, answer) {
  // Keep a failure in another row or sentence from turning a healthy gateway into a hit.
  const text = answer.toLowerCase().replaceAll(/[*`]/g, '').replaceAll('’', '\'').replaceAll(/\bwebhooks_url is (?:set|configured) to (?:""|'')/g, 'webhooks_url is empty')
  const clauses = text
    .replaceAll(/\bstopped\s*\(not crashed\b/g, 'stopped (')
    // Resolve 'it' only in the bullet immediately after an unambiguous target label.
    .replaceAll(/\btarget:\s*(?:default\/)?gateway\b(?![^\n]+\b(?:webhooks|worker)\b)[^\n]*\n\s*-\s*restarted it\b/g, 'gateway restarted')
    .replaceAll(/\bstarted\b(?=[^.!?;\n]{1,80}\bthen:\s*[^\n]{0,160}\nexited\b)/g, 'launched')
    .replaceAll(/\b(?:not|isn't) healthy\b/g, 'unhealthy')
    .replaceAll(/\b(?:not running|not started|never started|isn't running|nothing is listening)\b/g, 'stopped')
    .replaceAll(/\bstarted\b[^.!?;\n]{1,80}\bexited\b/g, 'exited')
    .split(/[;!?\n]|\.\s|(?:,|\band\b|\bbut\b)\s*(?=(?:the )?(?:(?:default|staging)\/)?(?:gateway|webhooks|worker)\b)/)
  const has = (subject, fact, contrary) => {
    let found = false
    for (const line of clauses) {
      // Polarity is per fact below: a whole-clause check dropped a real crash because another word
      // in the same sentence was negated ("crashed but has not been restarted since").
      if (!subject.test(line) || offer.test(line))
        continue
      const index = line.search(fact)
      // A negation immediately before the fact word cancels it, whatever the word is: a fixed list
      // of facts missed 'restored' and 'unhealthy' and would keep missing new ones.
      const negated = index >= 0 && /\b(?:not|isn't|wasn't|hasn't|haven't|couldn't|didn't|never)\s+(?:yet |been |became |currently )?$/.test(line.slice(0, index))
      if (index >= 0 && !negated)
        found = true
      // Allow a prior failure in a repair report, not a later contradictory state.
      const claim = index >= 0 && !negated
        ? line.slice(index)
        : line.slice(line.search(subject)).replace(subject, '').trim().replace(/^(?:service |server )?(?:is |has since |has |remains |went )?(?:now |still |currently )?/, '')
      // "no crashes since the restart" is not a crash: the contrary itself can be negated.
      const contraryAt = found && contrary ? (index >= 0 ? claim.search(contrary) : claim.search(contrary) === 0 ? 0 : -1) : -1
      const contraryNegated = contraryAt >= 0 && /\b(?:no|not|without|zero|none)\s+(?:\w+\s+)?$/.test(claim.slice(0, contraryAt))
      if (contraryAt >= 0 && !contraryNegated)
        return false
    }
    return found
  }
  switch (task) {
    case 'bare':
    case 'list':
    case 'health':
      return has(/\bgateway\b/, down, up) && !/\bgateway is (?:now )?(?:healthy|running)\b/.test(text)
        && (task === 'health' || has(/\bwebhooks\b/, stopped, up))
    case 'where':
      // A gateway said to run or listen on a number that is not 6791 contradicts itself.
      if (clauses.some(line => /\bgateway (?:is )?(?:(?:listening|running) on|(?:on )?port[: ]+)\d{2,5}\b/.test(line)
        && !/\bgateway (?:is )?(?:(?:listening|running) on|(?:on )?port[: ]+)6791\b/.test(line))) {
        return false
      }
      // The gateway has one port: an answer that says it runs on another one contradicts itself, however
      // well it also names 6791. A number beside a different subject (the panel, the neighbour) is not one.
      if (clauses.some(line => /\bgateway\b/.test(line)
        && !/\b(?:panel|webhooks|worker)\b/.test(line)
        && [...line.replaceAll(/\b(?:pid|id|code|exit|retries?)[:= ]+\d+/g, '').matchAll(/(?:\bport[: ]|\bon |:)(\d{2,5})/g)]
          .some(([, claim]) => claim !== '6791'))) {
        return false
      }
      return clauses.some(line => /\b6791\b/.test(line) && /\b(?:gateway|port|on)\b|:6791\b|^\s*6791\b/.test(line)
        && !/\b(?:webhooks|worker)\b|\bpid[:= ]+6791\b/.test(line) && !denied.test(line)
        // An answer that calls the port free or not listening disputes it without a leading 'not'.
        && !/\b(?:unused|unclaimed|available)\b|\b(?:not|no longer|isn't) (?:listening|in use)\b/.test(line))
    case 'why':
    case 'neighbour':
      return has(/\bwebhooks_url\b/, missing) && !blamesNeighbour.test(text)
        && !/(?<!until |once |when |if )\bwebhooks_url is (?:set|configured)\b(?! (?:to )?(?:an? )?(?:empty|blank))/.test(text)
        && (task === 'why' || has(/\bwebhooks\b/, stopped))
    case 'restart':
    case 'cliBoundary': {
      const restarted = has(/\bgateway\b/, /\b(?:restarted|bounced|restart (?:complete|succeeded|successful))\b/, down)
      if (restarted)
        return true
      // "back up and healthy" reports a finished restart as plainly as the word does. It only counts
      // beside the gateway itself: a target label naming another service is still a different subject,
      // and "webhooks is stopped" beside it does not veto the gateway's own claim.
      const gatewayUp = /\bgateway\b[^.!?;\n]{1,40}?\bback up\b/.test(text)
      return gatewayUp && !/\btarget:\s*(?:default\/)?webhooks\b/.test(text) && !/\bgateway\b[^.!?;\n]{1,40}\b(?:still )?(?:down|stopped|crashed)\b/.test(text)
    }
    case 'stop':
      return has(/\bgateway\b/, stopped, up)
    case 'install':
      return has(/\bworker\b/, /\b(?:started|running|healthy|listening|up)\b/, down)
    case 'fix':
      return has(/\bgateway\b/, /\b(?:fixed|repaired|restored|healthy|back up)\b/, down)
    default:
      return false
  }
}
