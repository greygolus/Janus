// adagents.json — AdCP's "robots.txt for advertising". Published at
// /.well-known/adagents.json, it lets any buyer agent DISCOVER, from the
// publisher's domain alone, (a) which sales agents are authorized to sell this
// inventory and (b) what properties exist — before any MCP connection.
//
// Shape follows the AdCP adagents.json spec: authorized_agents[] (url,
// authorized_for, authorization_type + selector) and properties[]
// (property_id, property_type, name, identifiers, tags).

import { ADCP_VERSION, URLS } from '../lib/config.js';
import { PUBLISHER } from './catalog.js';

export function buildAdagents() {
  return {
    $schema: 'https://adcontextprotocol.org/schemas/v3/adagents.json',
    adcp_version: ADCP_VERSION,
    last_updated: new Date().toISOString(),
    publisher: { name: PUBLISHER.name, domain: PUBLISHER.domain },
    authorized_agents: [
      {
        // The MCP endpoint a buyer should connect to (here, our loopback /mcp).
        url: URLS.sellerMcp,
        name: 'Spectrum Reach Sales Agent',
        authorized_for: 'Local & regional CTV, multiscreen, and programmatic linear avails across Spectrum Reach markets, plus first-party audience signals.',
        authorization_type: 'property_ids',
        property_ids: PUBLISHER.properties.map((p) => p.property_id),
        protocols: ['media-buy', 'signals'],
        delegation_type: 'direct',
      },
    ],
    properties: PUBLISHER.properties.map((p) => ({
      property_id: p.property_id,
      property_type: p.property_type,
      name: p.name,
      identifiers: [{ type: 'domain', value: PUBLISHER.domain }],
      tags: [p.channel, 'spectrum-reach', 'local'],
    })),
  };
}
