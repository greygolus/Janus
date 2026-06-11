// JSON-RPC 2.0 client with MCP-style tools/call sugar.
// AdCP rides on MCP (or A2A) as transport; this demo uses MCP-flavored
// JSON-RPC over HTTP POST plus the A2A-inspired `tasks/get` method for
// polling long-running task status.

let rpcId = 0;

export async function rpc(url, method, params, headers = {}) {
  const id = ++rpcId;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const body = await res.json();
  if (body.error) {
    const err = new Error(body.error.message || 'RPC error');
    err.rpcError = body.error;
    throw err;
  }
  return body.result;
}

// Calls an MCP tool and unwraps the AdCP task envelope from structuredContent.
export async function callTool(url, name, args, headers = {}) {
  const result = await rpc(url, 'tools/call', { name, arguments: args }, headers);
  if (result && result.structuredContent) return result.structuredContent;
  const text = result?.content?.find((c) => c.type === 'text')?.text;
  return text ? JSON.parse(text) : {};
}
