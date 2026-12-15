// Проверка metacode по видам модулей. Модули выбираются из config/ автоматически:
// по каждому виду — самые крупные и случайные. Ожидаемое считается из исходников на каждом запуске.
// node tests/mcp/modules.js [url] [на_вид_крупных=2] [на_вид_случайных=2]
// Каталог выгрузки — переменная окружения METACODE_CONFIG_DIR (обязательна).
// Номера строк сверяются с нумерацией VS Code/metacode: CR тоже перевод строки (CR CR LF = 2 строки).
const fs = require('fs');
const path = require('path');
const { connect, parse } = require('./mcp');
const { CFG, pickModules: pick, loadModule, analyze, exportsOf } = require('./lib');
const URL_ = process.argv[2] || 'http://localhost:6001/mcp';
const N_BIG = +(process.argv[3] || 2), N_RND = +(process.argv[4] || 2);
const pickModules = () => pick(N_BIG, N_RND);


(async () => {
  const mcp = await connect(URL_);
  const modules = pickModules();
  const stats = {}; const problems = []; const notes = [];
  const add = (k, f, v = 1) => { stats[k] = stats[k] || { modules: 0, routines: 0, exp: 0, found: 0, crLines: 0 }; stats[k][f] += v; };
  console.log(`Сервер ${URL_}; модулей к проверке: ${modules.length}`);

  for (const { kind, rel, total } of modules) {
    const lm = await loadModule(mcp, rel);
    const noCode = rel.endsWith('.bin') && !/(^|\n)\s*(Процедура|Функция)\s/.test(fs.readFileSync(`${CFG}/${rel}`).toString('utf8'));
    if (lm.error) { (noCode ? notes : problems).push(`${kind} ${rel}: модуль не найден в metacode${rel.endsWith('.bin') ? ' (вероятно, у обычной формы нет модуля)' : ''} (${lm.error.slice(0, 100)})`); continue; }
    const { mod, routines: mRoutines, ownerQn } = lm;
    add(kind, 'modules'); add(kind, 'routines', mRoutines.length);

    const isBin = rel.endsWith('.bin');
    let src;
    if (!isBin) src = fs.readFileSync(`${CFG}/${rel}`, 'utf8');
    else {
      const parts = [];
      for (const x of mRoutines) {
        const b = await mcp.call('get_bsl_routine_body', { routine_ref: x.id, routine_ref_type: 'id', body_limit: 500000 });
        parts.push(((parse(b.text).tables.routines || [])[0] || {}).body || '');
      }
      src = parts.join('\n');
      if (parts.some((x) => !x)) problems.push(`${kind} ${rel}: пустые тела у ${parts.filter((x) => !x).length} процедур`);
    }
    const fRoutines = analyze(src);
    const fNames = new Set(fRoutines.map((x) => x.name.toLowerCase()));
    const mNames = new Set(mRoutines.map((x) => x.name.toLowerCase()));
    const onlyFile = [...fNames].filter((n) => !mNames.has(n)), onlyMc = [...mNames].filter((n) => !fNames.has(n));
    if (onlyFile.length || onlyMc.length) problems.push(`${kind} ${rel}: процедуры расходятся (нет в metacode: ${onlyFile.slice(0, 3).join(', ') || '-'}; нет в исходнике: ${onlyMc.slice(0, 3).join(', ') || '-'})`);
    if (!isBin) {
      let crShift = 0, bad = [];
      for (const x of mRoutines) {
        const f = fRoutines.find((y) => y.name.toLowerCase() === x.name.toLowerCase()); if (!f) continue;
        if (+x.line !== f.lineSplit) bad.push(`${x.name}: metacode ${x.line}, VS Code ${f.lineSplit}`);
        else if (f.lineSplit !== f.line) crShift++;
      }
      if (crShift) add(kind, 'crLines', crShift);
      if (bad.length) problems.push(`${kind} ${rel}: номера строк (${bad.slice(0, 2).join('; ')})`);
    }

    // вызовы внутри модуля (+ из обычной формы в модуль объекта)
    let objExports = new Set();
    if (kind === 'Форма обычная') { const om = rel.split('/').slice(0, 2).join('/') + '/Ext/ObjectModule.bsl'; if (fs.existsSync(`${CFG}/${om}`)) objExports = exportsOf(om); }
    const idByName = Object.fromEntries(mRoutines.map((x) => [x.name.toLowerCase(), x.id]));
    const missing = [];
    for (const fr of fRoutines) {
      const want = [...fr.calls].filter((n) => fNames.has(n) || objExports.has(n));
      const rid = idByName[fr.name.toLowerCase()];
      if (!want.length || !rid) continue;
      const c = await mcp.call('get_bsl_call_graph', { mode: 'callees', routine_id: rid, depth: 1, limit: 1000 });
      const got = new Set((parse(c.text).tables.calls || []).map((x) => (x.callee || '').toLowerCase()));
      for (const n of want) { add(kind, 'exp'); if (got.has(n)) add(kind, 'found'); else missing.push(`${fr.name} → ${n}`); }
    }
    if (missing.length) problems.push(`${kind} ${rel}: нет в графе ${missing.length} вызовов (${missing.slice(0, 3).join('; ')})`);

    // тело, поиск по имени в пределах владельца, поиск по смыслу в пределах владельца
    const sample = mRoutines.find((x) => x.export === 'true') || mRoutines[0];
    if (sample) {
      const b = await mcp.call('get_bsl_routine_body', { routine_ref: sample.id, routine_ref_type: 'id', body_limit: 200 });
      if (!((parse(b.text).tables.routines || [])[0] || {}).body) problems.push(`${kind} ${rel}: пустое тело ${sample.name}`);
      const s = await mcp.call('search_bsl_routines', { mode: 'name', search_text: sample.name, owner_ref: ownerQn, limit: 50 });
      if (!(parse(s.text).tables.routines || []).some((x) => x.id === sample.id)) problems.push(`${kind} ${rel}: search_bsl_routines name не находит ${sample.name}`);
      const sc = await mcp.call('search_bsl_code', { query: sample.name, owner_qn: ownerQn, limit: 3, include_fragments: false });
      if (sc.error) problems.push(`${kind} ${rel}: search_bsl_code ERR ${sc.error.slice(0, 80)}`);
    }

    // формы: события из Form.xml vs get_form_structure и find_form_links
    if (kind.includes('форма') || kind.includes('Форма')) {
      const p = rel.split('/');
      const isCommon = p[0] === 'CommonForms';
      const formXml = isCommon ? `${CFG}/CommonForms/${p[1]}/Ext/Form.xml` : `${CFG}/${p.slice(0, 4).join('/')}/Ext/Form.xml`;
      const xmlHandlers = fs.existsSync(formXml) ? [...fs.readFileSync(formXml, 'utf8').matchAll(/<Event name="[^"]+"[^>]*>([^<]+)<\/Event>/g)].map((m) => m[1]) : [];
      const objRef = isCommon ? `ОбщаяФорма.${p[1]}` : ownerQn.split('/').slice(2, 4).join('.');
      const fsr = await mcp.call('get_form_structure', { object_ref: objRef, ...(isCommon ? {} : { form_name: p[3] }), sections: ['events'], limit: 1000 });
      const actions = parse(fsr.text).tables.event_actions || [];
      if (xmlHandlers.length && !actions.length) notes.push(`${kind} ${p[1]}${isCommon ? '' : '/' + p[3]}: в Form.xml ${xmlHandlers.length} обработчиков, get_form_structure — 0${isBin ? ' (обычная форма)' : ''}`);
      if (xmlHandlers.length) {
        // обработчик, у которого есть процедура в модуле (в выгрузке бывают ссылки на несуществующие)
        const h = xmlHandlers.find((n) => mNames.has(n.toLowerCase()));
        const orphan = xmlHandlers.filter((n) => !mNames.has(n.toLowerCase()));
        if (orphan.length) notes.push(`${kind} ${p[1]}${isCommon ? '' : '/' + p[3]}: в Form.xml обработчики без процедуры в модуле: ${orphan.slice(0, 3).join(', ')}`);
        if (h) {
          const fl = await mcp.call('find_form_links', { mode: 'events_handled_by_routine', routine_ref: h, routine_owner_ref: ownerQn, limit: 200 });
          const rows = parse(fl.text).tables.links || [];
          const ok = rows.some((x) => isCommon ? x.object === p[1] : x.form === p[3]);
          if (!ok) problems.push(`${kind} ${p[1]}${isCommon ? '' : '/' + p[3]}: find_form_links не находит событие с обработчиком ${h}`);
        }
      }
    }
    process.stdout.write('.');
  }

  console.log('\n\nВид модуля                     | модулей | процедур | вызовов в исх. | в графе | из них номер по LF другой (CR CR LF)');
  for (const [k, s] of Object.entries(stats)) console.log(`${k.padEnd(30)} | ${String(s.modules).padStart(7)} | ${String(s.routines).padStart(8)} | ${String(s.exp).padStart(14)} | ${String(s.found).padStart(7)} | ${s.crLines}`);
  console.log('\nПроверенные модули:\n  ' + modules.map((m) => m.rel).join('\n  '));
  if (notes.length) console.log('\nОжидаемо (известные ограничения):\n- ' + notes.join('\n- '));
  console.log(problems.length ? '\nЗАМЕЧАНИЯ:\n- ' + problems.join('\n- ') : '\nзамечаний нет');
})();
