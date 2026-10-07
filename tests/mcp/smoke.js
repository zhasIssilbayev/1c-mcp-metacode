// Смоук-тест MCP metacode: каждый инструмент на паре примеров.
// node tests/mcp/smoke.js [url] [out.json]
const URL_ = process.argv[2] || 'http://localhost:6001/mcp';
const OUT = process.argv[3];
const H = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
let sid;

async function rpc(body) {
  const r = await fetch(URL_, { method: 'POST', headers: sid ? { ...H, 'mcp-session-id': sid } : H, body: JSON.stringify(body) });
  if (!sid) sid = r.headers.get('mcp-session-id');
  const t = await r.text();
  const line = t.split('\n').find(l => l.startsWith('data: '));
  return line ? JSON.parse(line.slice(6)) : (t ? JSON.parse(t) : null);
}

const RID = '18786728e080d482382265987b26699ff234b983'; // БрокерИДоставка.ПровестиЗаказИОтправитьПоБазам

const cases = [
  ['get_metadata', { mode: 'summary' }],
  ['get_metadata', { mode: 'objects', category: 'ОбщиеМодули', object_name: 'Брокер', object_match: 'contains', limit: 5 }],
  ['find_metadata_objects', { search_by: 'description', search_text: 'брокер заказов', limit: 5 }],
  ['find_metadata_objects', { search_by: 'attribute', search_text: 'ИНН', search_match: 'exact', limit: 5 }],
  ['get_metadata_object_structure', { object_ref: 'Справочник.Номенклатура', limit: 5 }],
  ['get_metadata_object_structure', { object_ref: 'HTTPСервисы.OrderBroker', limit: 5 }],
  ['find_metadata_elements', { element_type: 'attribute', element_name: 'Контрагент', owner_object: 'Документ.ЗаказПокупателя', limit: 5 }],
  ['find_metadata_elements', { element_type: 'form', owner_object: 'Справочник.Номенклатура', limit: 5 }],
  ['find_metadata_usages', { mode: 'objects', target_ref: 'Справочник.Номенклатура', limit: 5 }],
  ['find_metadata_usages', { mode: 'register_movements', target_ref: 'РегистрНакопления.ТоварыНаСкладах', limit: 5 }],
  ['get_metadata_element_type', { object_ref: 'Документ.ЗаказПокупателя', element_type: 'attribute', element_name: 'Контрагент' }],
  ['get_metadata_element_type', { object_ref: 'Справочник.Номенклатура', element_type: 'attribute', element_name: 'ЕдиницаХраненияОстатков' }],
  ['find_predefined_values', { mode: 'name', owner_object: 'Справочник.ВидыКонтактнойИнформации', criterion: 'Телефон', criterion_match: 'contains', limit: 5 }],
  ['find_predefined_values', { mode: 'name', criterion: 'Основной', criterion_match: 'contains', limit: 5 }],
  ['get_tool_return_schema', { tool_name: 'search_bsl_code' }],
  ['get_tool_return_schema', { tool_name: 'get_metadata' }],
  ['get_access_rights', { mode: 'roles_for_target', target_ref: 'Справочник.Номенклатура', limit: 5 }],
  ['get_access_rights', { mode: 'targets_of_role', role_ref: 'ПолныеПрава', limit: 5 }],
  ['get_metadata_details', { mode: 'resolve', ref_type: 'object', ref: 'ОбщийМодуль.БрокерЗаказов' }],
  ['get_metadata_details', { mode: 'properties', ref_type: 'object', ref: 'Справочник.Номенклатура' }],
  ['get_form_structure', { object_ref: 'Справочник.Номенклатура', form_name: 'ФормаЭлемента', limit: 5 }],
  ['get_form_structure', { object_ref: 'Документ.ЗаказПокупателя', form_name: 'ФормаДокумента', sections: ['events'], limit: 5 }],
  ['find_form_links', { mode: 'controls_bound_to', binding_target: 'Контрагент', limit: 5 }],
  ['find_form_links', { mode: 'events_handled_by_routine', routine_ref: 'ПриОткрытии', limit: 5 }],
  ['get_event_subscriptions', { mode: 'list', limit: 5 }],
  ['get_event_subscriptions', { mode: 'of_object', source_object: 'Документ.РеализацияТоваровУслуг', limit: 5 }],
  ['find_dependency_paths', { start_ref: 'ОбщийМодуль.БрокерЗаказов', direction: 'downstream', depth: 1, limit: 5 }],
  ['find_dependency_paths', { start_ref: 'HTTPСервисы.OrderBroker', direction: 'both', depth: 1, limit: 5 }],
  ['inspect_metadata_object', { object_ref: 'Документ.ЗаказПокупателя', detail: 'brief' }],
  ['inspect_metadata_object', { object_ref: 'ОбщийМодуль.БрокерЗаказов', detail: 'brief' }],
  ['get_extension_object_diff', { object_ref: 'Справочник.Номенклатура', detail: 'brief' }],
  ['get_extension_object_diff', { object_ref: 'ОбщийМодуль.БрокерЗаказов', detail: 'brief' }],
  ['search_bsl_routines', { mode: 'name', search_text: 'ФоновоеОбработкаЗаказа', limit: 5 }],
  ['search_bsl_routines', { mode: 'description', search_text: 'отправка заказа в брокер', limit: 5 }],
  ['search_bsl_routines', { mode: 'exported', owner_ref: 'ОбщийМодуль.БрокерЗаказов', limit: 5 }],
  ['get_bsl_routine_body', { routine_ref: 'ФоновоеОбработкаЗаказа', routine_ref_type: 'name', routine_owner_ref: 'ОбщийМодуль.БрокерЗаказов', body_limit: 300 }],
  ['get_bsl_routine_body', { routine_ref: RID, routine_ref_type: 'id', body_limit: 300 }],
  ['get_bsl_modules', { mode: 'common_module_routines', module_ref: 'БрокерЗаказов', limit: 5 }],
  ['get_bsl_modules', { mode: 'modules_of_owner', owner_ref: 'Документ.ЗаказПокупателя', limit: 5 }],
  ['get_bsl_call_graph', { mode: 'callees', routine_id: RID, depth: 1, limit: 5 }],
  ['get_bsl_call_graph', { mode: 'callers', routine_id: RID, depth: 1, limit: 5 }],
  ['search_bsl_code', { query: 'где отправляется заказ в брокер заказов', limit: 3, include_fragments: false }],
  ['search_bsl_code', { query: 'как рассчитывается скидка по карте лояльности', limit: 3, include_fragments: false }],
];

function summarize(res) {
  if (!res) return ['ERR', 'пустой ответ', ''];
  if (res.error) return ['ERR', JSON.stringify(res.error).slice(0, 200), ''];
  const txt = (res.result.content || []).map(c => c.text || '').join('\n');
  let body = txt;
  try { const j = JSON.parse(txt); if (typeof j.result === 'string') body = j.result; } catch {}
  if (res.result.isError || /^Error:/.test(body)) return ['ERR', body.replace(/\s+/g, ' ').slice(0, 200), body];
  const m = body.match(/returned: (\d+)/) || body.match(/^\w+\[(\d+)\]/m);
  const n = m ? +m[1] : null;
  const names = [...new Set((body.match(/^\s+(?:- )?(?:name|object|routine_name): [^\n]{1,60}/gm) || [])
    .map(x => x.replace(/^\s+(?:- )?\w+: /, '')))].slice(0, 3);
  return [n === 0 ? 'EMPTY' : 'OK', ((n === null ? '' : 'n=' + n + ' ') + names.join(' | ')) || body.split('\n').slice(0, 2).join(' ').slice(0, 150), body];
}

(async () => {
  await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } });
  await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const bodies = [];
  let id = 2;
  for (const [tool, args] of cases) {
    const t0 = Date.now();
    let status, info, body;
    try {
      const res = await rpc({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name: tool, arguments: args } });
      [status, info, body] = summarize(res);
    } catch (e) { status = 'FAIL'; info = e.message; body = ''; }
    bodies.push(body);
    const a = Object.entries(args).filter(([k]) => !['limit', 'detail', 'include_fragments', 'body_limit', 'depth'].includes(k))
      .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' ');
    console.log(`${status.padEnd(5)} ${String(Date.now() - t0).padStart(6)}ms  ${tool}  [${a}]\n        ${info}`);
  }
  if (OUT) require('fs').writeFileSync(OUT, JSON.stringify(bodies));
})();
