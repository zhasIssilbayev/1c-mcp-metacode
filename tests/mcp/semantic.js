// Поиск по смыслу и граф вызовов между модулями — по видам модулей.
// node tests/mcp/semantic.js [url] [крупных=2] [случайных=2] [процедур_на_модуль=3]
//
// Для модулей, выбранных из выгрузки (как в modules.js):
//  - search_bsl_code по всей конфигурации: фраза из имени процедуры (ЗарезервироватьТовары → «зарезервировать товары»),
//    попадание — процедура в топ-10;
//  - search_bsl_routines mode=description: по комментарию-описанию процедуры (если есть), топ-10;
//  - find_metadata_objects search_by=description: по синониму владельца модуля, владелец в топ-10;
//  - граф между модулями: вызовы `ОбщийМодуль.Метод(` из .bsl всей выгрузки — каждая вызывающая процедура
//    должна быть в callers (код обычных форм из Form.bin здесь не ищется, поэтому граф может знать больше).
// Не проверяются: общие имена (процедура с таким именем есть в ≥5 модулях — по одному имени её
// не отличить), регламентированные отчёты (search_bsl_code их исключает), неинформативные описания
// (ссылки на задачи, «только для внутреннего использования», меньше 4 слов).
// Попадание в топ-10 — ориентир качества поиска, а не строгий критерий: промахи печатаются для разбора.
const fs = require('fs');
const { connect, parse } = require('./mcp');
const { CFG, walk, pickModules, loadModule, analyze } = require('./lib');
const URL_ = process.argv[2] || 'http://localhost:6001/mcp';
const N_BIG = +(process.argv[3] || 2), N_RND = +(process.argv[4] || 2), N_ROUT = +(process.argv[5] || 3);
const TOP = 10;

const AMBIGUOUS = 5;
const informative = (doc) => {
  const s = doc.replace(/https?:\/\/\S+/g, ' ').replace(/[+-]{2}/g, ' ');
  if (/только для внутреннего использования/i.test(s)) return false;
  return (s.match(/[А-Яа-яЁёA-Za-z]{3,}/g) || []).length >= 4;
};
const humanize = (name) => name.replace(/([а-яёa-z0-9])([А-ЯЁA-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase().trim();
const shuffle = (a) => a.map((x) => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map((x) => x[1]);
function synonymOf(rel) {
  const p = rel.split('/');
  const xml = p[0] === 'Ext' ? null : `${CFG}/${p[0]}/${p[1]}.xml`;
  if (!xml || !fs.existsSync(xml)) return null;
  const m = fs.readFileSync(xml, 'utf8').match(/<Synonym>\s*<v8:item>\s*<v8:lang>ru<\/v8:lang>\s*<v8:content>([^<]+)<\/v8:content>/);
  return m ? { name: p[1], synonym: m[1].trim() } : null;
}

// индекс квалифицированных вызовов «модуль.метод» → [{rel, routine}] по всем .bsl выгрузки
function buildQualifiedCallIndex() {
  const idx = new Map();
  for (const rel of walk(CFG)) {
    if (!rel.endsWith('.bsl')) continue;
    const routines = analyze(fs.readFileSync(`${CFG}/${rel}`, 'utf8'));
    for (const r of routines) {
      for (const m of r.body.join('\n').matchAll(/(?<![.\wА-Яа-яЁё])([\wА-Яа-яЁё]+)\.([\wА-Яа-яЁё]+)\s*\(/g)) {
        const k = `${m[1]}.${m[2]}`.toLowerCase();
        if (!idx.has(k)) idx.set(k, []);
        idx.get(k).push({ rel, routine: r.name });
      }
    }
  }
  return idx;
}

(async () => {
  const mcp = await connect(URL_);
  const modules = pickModules(N_BIG, N_RND);
  console.log(`Сервер ${URL_}; модулей: ${modules.length}; индексирую вызовы Модуль.Метод( в выгрузке…`);
  const qIdx = buildQualifiedCallIndex();
  const stats = {}; const misses = [];
  const add = (k, f, hit) => { const s = (stats[k] = stats[k] || {}); s[f] = s[f] || [0, 0]; s[f][1]++; if (hit) s[f][0]++; };
  const seenOwners = new Set();
  const skipped = { ambiguous: 0, regulated: 0, doc: 0 };

  for (const { kind, rel } of modules) {
    const lm = await loadModule(mcp, rel);
    if (lm.error) continue;
    const isBin = rel.endsWith('.bin');
    const fRoutines = isBin ? null : analyze(fs.readFileSync(`${CFG}/${rel}`, 'utf8'));
    const big = (x) => isBin || ((fRoutines.find((f) => f.name.toLowerCase() === x.name.toLowerCase()) || {}).body || []).length >= 5;
    const sample = shuffle(lm.routines.filter((x) => humanize(x.name).split(' ').length >= 2 && big(x))).slice(0, N_ROUT);

    const regulated = /\/Отчеты\/Регламентированн/.test(lm.ownerQn);
    for (const x of sample) {
      if (regulated) { skipped.regulated++; break; }
      const same = await mcp.call('search_bsl_routines', { mode: 'name', search_text: x.name, limit: AMBIGUOUS });
      if (parse(same.text).returned >= AMBIGUOUS) { skipped.ambiguous++; continue; }

      // поиск по коду: фраза из имени процедуры
      const q = humanize(x.name);
      const sc = await mcp.call('search_bsl_code', { query: q, limit: TOP, include_fragments: false });
      const hit = (sc.text.match(/routine_id: ([0-9a-f]{40})/g) || []).some((s) => s.endsWith(x.id));
      add(kind, 'код', hit); if (!hit) misses.push(`${kind} ${rel} | код: «${q}» → нет ${x.name} в топ-${TOP}`);

      // поиск по описанию, если оно содержательное
      const b = await mcp.call('get_bsl_routine_body', { routine_ref: x.id, routine_ref_type: 'id', body_limit: 1 });
      const doc = (((parse(b.text).tables.routines || [])[0] || {}).doc_description || '').replace(/\s+/g, ' ').trim();
      if (!doc) continue;
      if (!informative(doc)) { skipped.doc++; continue; }
      {
        const sd = await mcp.call('search_bsl_routines', { mode: 'description', search_text: doc.slice(0, 300), limit: TOP });
        const dhit = (parse(sd.text).tables.routines || []).some((r) => r.id === x.id);
        add(kind, 'описание', dhit); if (!dhit) misses.push(`${kind} ${rel} | описание: «${doc.slice(0, 60)}» → нет ${x.name}`);
      }
    }

    // поиск объекта по синониму владельца
    const syn = synonymOf(rel);
    if (syn && !seenOwners.has(syn.name)) {
      seenOwners.add(syn.name);
      const so = await mcp.call('find_metadata_objects', { search_by: 'description', search_text: syn.synonym, limit: TOP });
      const ohit = Object.values(parse(so.text).tables).flat().some((o) => o.name === syn.name);
      add(kind, 'объект', ohit); if (!ohit) misses.push(`${kind} ${rel} | объект: «${syn.synonym}» → нет ${syn.name}`);
    }

    // граф между модулями: callers экспортных процедур общего модуля
    if (kind === 'Общий модуль') {
      const modName = rel.split('/')[1];
      const exported = shuffle(lm.routines.filter((r) => r.export === 'true')).slice(0, N_ROUT);
      for (const r of exported) {
        const expected = qIdx.get(`${modName}.${r.name}`.toLowerCase()) || [];
        if (!expected.length) continue;
        const c = await mcp.call('get_bsl_call_graph', { mode: 'callers', routine_id: r.id, depth: 1, limit: 1000 });
        const got = new Set((parse(c.text).tables.calls || []).map((y) => (y.caller || y.caller_name || '').toLowerCase()));
        const lost = [...new Set(expected.map((e) => e.routine))].filter((n) => !got.has(n.toLowerCase()));
        add(kind, 'callers', !lost.length);
        if (lost.length) misses.push(`${kind} ${modName}.${r.name} | callers: в исходниках ${new Set(expected.map((e) => e.routine)).size}, в графе нет: ${lost.slice(0, 4).join(', ')}`);
      }
    }
    process.stdout.write('.');
  }

  const cols = ['код', 'описание', 'объект', 'callers'];
  console.log(`\n\nВид модуля                     | ${cols.map((c) => c.padStart(10)).join(' | ')}   (найдено/проверено)`);
  for (const [k, s] of Object.entries(stats)) console.log(`${k.padEnd(30)} | ${cols.map((c) => (s[c] ? `${s[c][0]}/${s[c][1]}` : '-').padStart(10)).join(' | ')}`);
  const tot = (c) => Object.values(stats).reduce((a, s) => (s[c] ? [a[0] + s[c][0], a[1] + s[c][1]] : a), [0, 0]);
  console.log(`${'ИТОГО'.padEnd(30)} | ${cols.map((c) => { const t = tot(c); return `${t[0]}/${t[1]}`.padStart(10); }).join(' | ')}`);
  console.log(`\nПропущено: общих имён ${skipped.ambiguous}, модулей регламентированных отчётов ${skipped.regulated}, неинформативных описаний ${skipped.doc}`);
  console.log('\nПроверенные модули:\n  ' + modules.map((m) => m.rel).join('\n  '));
  console.log(misses.length ? `\nПРОМАХИ (${misses.length}):\n- ` + misses.join('\n- ') : '\nпромахов нет');
})();
