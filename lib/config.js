// Shared configuration for the Janus AdCP demo stack.
// Everything binds to loopback only — this is a local simulation.

export const PORTS = {
  hub: 4000, // dashboard + telemetry collector
  seller: 4001, // Meridian Media sales agent (AdCP server)
  buyer: 4002, // Janus buyer agent (AdCP client + webhook receiver)
};

export const HOST = '127.0.0.1';

export const URLS = {
  hub: `http://${HOST}:${PORTS.hub}`,
  seller: `http://${HOST}:${PORTS.seller}`,
  buyer: `http://${HOST}:${PORTS.buyer}`,
  sellerMcp: `http://${HOST}:${PORTS.seller}/mcp`,
  buyerWebhook: `http://${HOST}:${PORTS.buyer}/webhooks/adcp`,
};

// AdCP schema version this demo speaks (latest stable line at time of writing).
export const ADCP_VERSION = '3.0.15';

// Bearer token the seller has issued to this buyer principal.
// In production these come from an account-provisioning flow.
export const BUYER_AUTH_TOKEN = 'tok_meridian_4f8a21c9_janus';

// Shared secret the seller signs webhook deliveries with.
export const WEBHOOK_SECRET = 'whsec_9d31bb7e2c';

// Simulation pacing: one simulated flight day per tick.
export const SIM = {
  tickMs: 1100, // real ms per simulated day
  flightDays: 14, // campaign flight length in simulated days
  orderDeskReviewMs: 4200, // human-approval simulation for guaranteed buys
};
