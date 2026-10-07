// Мини-клиент MCP metacode: const mcp = await connect(url); const text = await mcp.call(tool, args)
const H = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };

async function connect(url = 'http://localhost:6001/mcp') {
  let sid;
  const rpc = async (b) => {
    const r = await fetch(url, { method: 'POST', headers: sid ? { ...H, 'mcp-session-id': sid } : H, body: JSON.stringify(b) });
    if (!sid) sid = r.headers.get('mcp-session-id');
    const t = await r.text();
    const l = t.split('\n').find((x) => x.startsWith('data: '));
    return l ? JSON.parse(l.slice(6)) : null;
  };
  await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
  let id = 2;
  return {
    async call(name, args) {
      const t0 = Date.now();
      const r = await rpc({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } });
      const ms = Date.now() - t0;
      if (!r) return { text: '', error: 'empty response', ms };
      if (r.error) return { text: '', error: JSON.stringify(r.error), ms };
      let text = (r.result.content || []).map((c) => c.text || '').join('\n');
      try { const j = JSON.parse(text); if (typeof j.result === 'string') text = j.result; } catch {}
      const error = r.result.isError || /^Error:/.test(text) ? text.slice(0, 300) : null;
      return { text, error, ms };
    },
  };
}

// Разбор табличных блоков ответа: name[N]{f1,f2}:\n  v1,v2 -> [{f1:v1,f2:v2}]; @qn/@config/@cat подставляются.
function parse(text) {
  const dict = {};
  for (const m of text.matchAll(/^\s+"(@(?:qn|config|cat|p):\d+)": (.+)$/gm)) dict[m[1]] = m[2].replace(/^"|"$/g, '');
  const expand = (v) => {
    let prev;
    do { prev = v; v = v.replace(/@(?:qn|config|cat|p):\d+/g, (k) => dict[k] ?? k); } while (v !== prev);
    return v;
  };
  const tables = {};
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)(?:- )?(\w+)\[(\d+)\]\{([^}]*)\}:\s*$/);
    if (!m) continue;
    const indent = m[1].length, fields = m[4].split(','), rows = [];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (!l.trim() || l.search(/\S/) <= indent) break;
      const cells = []; let cur = '', q = false;
      const s = l.trim();
      for (let c = 0; c < s.length; c++) {
        const ch = s[c];
        if (q && ch === '\\' && c + 1 < s.length) { const n = s[++c]; cur += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n; }
        else if (ch === '"') q = !q;
        else if (ch === ',' && !q) { cells.push(cur); cur = ''; }
        else cur += ch;
      }
      cells.push(cur);
      rows.push(Object.fromEntries(fields.map((f, k) => [f, expand(cells[k] ?? '')])));
    }
    (tables[m[2]] = tables[m[2]] || []).push(...rows);
  }
  const returned = +((text.match(/returned: (\d+)/) || [])[1] ?? NaN);
  return { tables, returned, dict, expand };
}

module.exports = { connect, parse };
