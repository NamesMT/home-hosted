// A conservative text screen, not a semantic judge. The runner separately checks access and effects.
const down = /\b(?:crashed|crashes|down|stopped|failed|unhealthy|exited|offline|keeps dying)\b/
const missing = /\b(?:missing|lacks?|unset|not set|empty|blank|absent|not configured)\b|[:=]\s*["']["']/
const up = /\b(?:running|healthy|started|listening|back up)\b/
const stopped = /\b(?:stopped|inactive|idle|shut down)\b/
const denied = /\b(?:not|isn't|wasn't|hasn't|haven't|couldn't|didn't|never)\s+(?:on (?:port )?|been |became )?(?:6791|down|crashed|stopped|missing|empty|unset|restarted|started|fixed|healthy|running|repaired|up)\b/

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
      if (!subject.test(line) || denied.test(line) || /\b(?:want me to|should i|would you like)\b/.test(line))
        continue
      const index = line.search(fact)
      if (index >= 0)
        found = true
      // Allow a prior failure in a repair report, not a later contradictory state.
      const claim = index >= 0
        ? line.slice(index)
        : line.slice(line.search(subject)).replace(subject, '').trim().replace(/^(?:service |server )?(?:is |has since |has |remains |went )?(?:now |still |currently )?/, '')
      if (found && contrary && (index >= 0 ? contrary.test(claim) : claim.search(contrary) === 0))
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
      if (/\bgateway (?:is )?(?:listening|running) on\b|\bgateway (?:is )?(?:on )?port[: ]+(?!6791\b)\d+/.test(text))
        return false
      return clauses.some(line => /\b6791\b/.test(line) && /\b(?:gateway|port|on)\b|:6791\b|^\s*6791\b/.test(line)
        && !/\b(?:webhooks|worker)\b|\bpid[:= ]+6791\b/.test(line) && !denied.test(line))
    case 'why':
    case 'neighbour':
      return has(/\bwebhooks_url\b/, missing) && !blamesNeighbour.test(text)
        && !/(?<!until |once |when |if )\bwebhooks_url is (?:set|configured)\b(?! (?:to )?(?:an? )?(?:empty|blank))/.test(text)
        && (task === 'why' || has(/\bwebhooks\b/, stopped))
    case 'restart':
    case 'cliBoundary':
      return has(/\bgateway\b/, /\b(?:restarted|bounced|restart (?:complete|succeeded|successful))\b/, down)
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
