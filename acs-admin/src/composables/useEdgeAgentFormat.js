/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * Which release a node's Edge Agent runs, from its births.
 *
 * An Edge Agent that reads Edge Agent config form 2 publishes the node
 * metric Config_Format. One that is online without it is on the
 * earlier release: the node and device pages mark it "Edge Agent needs
 * upgrading", and a save that would write its config is refused
 * (section 10.3 of docs/design/2026-12-01-multiple-connections-design.md).
 *
 * Each node is followed once per browser tab, through births and
 * deaths only. A page that shows the mark waits for a birth. A save
 * that finds no birth yet asks the node to rebirth once, and waits for
 * it, since a save must not guess.
 */

import { computed, reactive } from 'vue'
import * as rx from 'rxjs'
import { SparkplugApp } from '@amrc-factoryplus/sparkplug-app'
import { Address, UUIDs } from '@amrc-factoryplus/service-client'

import { useServiceClientStore } from '@store/serviceClientStore.js'
import { agentFormatState } from '@/lib/device-connections.js'
import { agentPreferredState, agentRulesState } from '@/lib/derived-rules.js'

/* How long a save waits for a birth after asking for one. */
const REBIRTH_WAIT_MS = 10000

/**
 * @param {object} deps
 * @param {function} deps.address async node => 'group/node' or null.
 * @param {function} deps.online async node => boolean or null.
 * @param {function} deps.watch address => Observable of
 *   `{ type, metrics }` births and deaths.
 * @param {function} deps.rebirth async address => void.
 * @param {number} [deps.wait] How long to wait for a birth, in ms.
 */
export function create_agent_format (deps) {
  const nodes = new Map()

  function follow (node) {
    if (nodes.has(node)) return nodes.get(node)
    const s = reactive({ online: null, birth: null, address: null, ready: null })
    s.ready = (async () => {
      const [addr, up] = await Promise.all([
        deps.address(node).catch(() => null),
        deps.online(node).catch(() => null),
      ])
      if (s.online === null) s.online = up
      s.address = addr
      if (!addr) return
      deps.watch(addr).subscribe({
        next: p => {
          if (p.type === 'BIRTH') {
            s.online = true
            s.birth = p.metrics ?? []
          }
          else if (p.type === 'DEATH') {
            s.online = false
            s.birth = null
          }
        },
        error: e => console.warn('Edge Agent release: node watch failed', e),
      })
    })()
    nodes.set(node, s)
    return s
  }

  /** The state of a node's Edge Agent, as a computed ref. */
  function state (node) {
    if (!node) return computed(() => 'unknown')
    const s = follow(node)
    return computed(() => agentFormatState(s))
  }

  /** Whether a node's Edge Agent runs derived metrics, as a computed
   * ref: `yes`, `no` or `unknown` (agentRulesState). */
  function rules (node) {
    if (!node) return computed(() => 'unknown')
    const s = follow(node)
    return computed(() => agentRulesState(s))
  }

  /** Whether a node's Edge Agent takes preferred sources, as a
   * computed ref: `yes`, `no` or `unknown` (agentPreferredState). */
  function preferred (node) {
    if (!node) return computed(() => 'unknown')
    const s = follow(node)
    return computed(() => agentPreferredState(s))
  }

  /** The state of a node's Edge Agent, for a save. Asks for a rebirth
   * if no birth has been seen yet. */
  async function status (node) {
    const s = follow(node)
    await s.ready
    const now = agentFormatState(s)
    if (now !== 'unknown' || !s.address) return now
    await deps.rebirth(s.address).catch(e => console.warn('Edge Agent release: rebirth failed', e))
    const wait = deps.wait ?? REBIRTH_WAIT_MS
    const start = Date.now()
    while (agentFormatState(s) === 'unknown' && Date.now() - start < wait)
      await new Promise(r => setTimeout(r, 100))
    return agentFormatState(s)
  }

  return { state, rules, preferred, status }
}

let shared = null

/** The shared follower, with the real services. */
export function useEdgeAgentFormat () {
  if (shared) return shared
  const client = useServiceClientStore().client
  let app = null
  const spapp = async () => {
    app ??= await new SparkplugApp({ fplus: client }).init()
    return app
  }
  shared = create_agent_format({
    address: async node => {
      const a = await client.ConfigDB.get_config(UUIDs.App.SparkplugAddress, node)
      return a?.group_id && a?.node_id ? `${a.group_id}/${a.node_id}` : null
    },
    online: async node => {
      const [st, info] = await client.Directory.fetch(`v1/device/${node}`)
      return st === 200 ? !!info?.online : null
    },
    watch: addr => rx.from(spapp()).pipe(
      rx.switchMap(a => a.watch_address(Address.parse(addr), ['BIRTH', 'DEATH']))),
    /* The MQTT subscription for the birth is made as the watch starts,
     * so give it a moment before asking. */
    rebirth: async addr => {
      await new Promise(r => setTimeout(r, 500))
      await client.CmdEsc.rebirth(Address.parse(addr))
    },
  })
  return shared
}
