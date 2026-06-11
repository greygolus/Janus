// Telemetry bus: every interesting moment inside either agent is reported to
// the hub so the dashboard can replay the whole conversation step by step.
//
// Events are posted on a serialized promise chain so the hub receives them in
// the exact order each process produced them. The hub assigns global sequence
// numbers on arrival.
//
// Event contract (also documented in README):
//   actor:     'buyer' | 'seller' | 'hub'      — who emitted it
//   lane:      'buyer' | 'seller' | 'wire'     — which dashboard column renders it
//   phase:     scenario phase key (brief, discovery, evaluation, order, ...)
//   kind:      'phase' | 'thought' | 'state' | 'system'
//              | 'wire.request' | 'wire.response' | 'wire.webhook'
//   title:     short human label
//   note:      one-sentence plain-English explanation (drives the explainer bar)
//   data:      payload (JSON shown in the UI; for state events: { panel, data })
//   taskName:  AdCP task for wire events
//   direction: 'buyer->seller' | 'seller->buyer' for wire events
//   ref:       correlation id pairing wire.request with its wire.response
//   simDay:    simulated flight day, when relevant

export function createBus({ actor, hubUrl }) {
  let chain = Promise.resolve();

  function emit(evt) {
    const payload = { actor, ts: Date.now(), ...evt };
    chain = chain
      .then(() =>
        fetch(`${hubUrl}/ingest`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      )
      .catch(() => {
        /* hub offline — telemetry is best-effort, never break the agents */
      });
    return chain;
  }

  return { emit };
}
