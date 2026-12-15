// Общее для проверок: выбор модулей из выгрузки, поиск модуля в metacode, разбор BSL.
const fs = require('fs');
const path = require('path');
const { parse } = require('./mcp');

if (!process.env.METACODE_CONFIG_DIR) {
  console.error('Не задан METACODE_CONFIG_DIR — каталог XML-выгрузки конфигурации, которую индексирует сервер.');
  process.exit(2);
}
const CFG = process.env.METACODE_CONFIG_DIR.split(path.sep).join('/').replace(/\/+$/, '');
const CONFIG_NAME = 'УправлениеТорговымПредприятиемДляКазахстана';
const APP_KIND = 'Модуль приложения/сеанса';

// ---- выбор модулей ----
function walk(d, out = []) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.bsl') || e.name === 'Form.bin') out.push(p.replace(/\\/g, '/').slice(CFG.length + 1));
  }
  return out;
}
const formType = (formXml) => { try { return (fs.readFileSync(formXml, 'utf8').match(/<FormType>(\w+)/) || [])[1]; } catch { return null; } };
function classify(rel) {
  const p = rel.split('/');
  if (p[0] === 'Ext') return APP_KIND;
  if (p[0] === 'CommonModules') return 'Общий модуль';
  if (p[0] === 'CommonCommands') return 'Общая команда';
  if (p[0] === 'CommonForms') return formType(`${CFG}/CommonForms/${p[1]}.xml`) === 'Ordinary' ? 'Общая форма обычная' : 'Общая форма упр.';
  if (p[2] === 'Commands') return 'Команда объекта';
  if (p[2] === 'Forms') return formType(`${CFG}/${p.slice(0, 4).join('/')}.xml`) === 'Ordinary' ? 'Форма обычная' : 'Форма упр.';
  if (p[3] === 'ObjectModule.bsl') return 'Модуль объекта';
  if (p[3] === 'ManagerModule.bsl') return 'Модуль менеджера';
  return null;
}
// как найти модуль в metacode по пути файла
function locator(rel) {
  const p = rel.split('/');
  if (p[0] === 'Ext') return { mode: 'modules_of_owner', owner_kind: 'Configuration', owner_ref: CONFIG_NAME };
  if (p[0] === 'CommonModules') return { common: p[1] };
  if (p[0] === 'CommonCommands' || p[0] === 'CommonForms') return { mode: 'modules_by_owner_name', owner_ref: p[1] };
  if (p[2] === 'Commands') return { mode: 'modules_by_owner_name', owner_kind: 'Command', owner_ref: p[3] };
  if (p[2] === 'Forms') return { mode: 'modules_by_owner_name', owner_kind: 'Form', owner_ref: p[3] };
  return { mode: 'modules_by_owner_name', owner_ref: p[1] };
}
// по каждому виду: nBig самых крупных + nRnd случайных (модули приложения/сеанса — все)
function pickModules(nBig, nRnd) {
  const groups = {};
  for (const rel of walk(CFG)) {
    const k = classify(rel); if (!k) continue;
    if (rel.endsWith('.bsl') && rel.includes('/Forms/') && fs.existsSync(`${CFG}/${rel.replace(/Form\/Module\.bsl$/, 'Form.bin')}`)) continue;
    (groups[k] = groups[k] || []).push({ rel, size: fs.statSync(`${CFG}/${rel}`).size });
  }
  const chosen = [];
  for (const [k, list] of Object.entries(groups)) {
    list.sort((a, b) => b.size - a.size);
    const pick = k === APP_KIND ? list : list.slice(0, nBig);
    const rest = list.filter((x) => !pick.includes(x));
    for (let i = 0; i < nRnd && rest.length && k !== APP_KIND; i++) pick.push(rest.splice(Math.floor(Math.random() * rest.length), 1)[0]);
    pick.forEach((x) => chosen.push({ kind: k, rel: x.rel, total: list.length }));
  }
  return chosen;
}

// модуль в metacode: { mod, routines, ownerQn } или { error }
async function loadModule(mcp, rel) {
  const loc = locator(rel);
  if (loc.common) {
    const r = await mcp.call('get_bsl_modules', { mode: 'common_module_routines', module_ref: loc.common, limit: 5000 });
    if (r.error) return { error: r.error };
    const p = parse(r.text);
    const ownerQn = Object.values(p.dict).find((v) => v.endsWith('/ОбщиеМодули/' + loc.common)) || '';
    return { mod: { module_type: 'CommonModule', path: 'code/' + rel }, routines: p.tables.routines || [], ownerQn };
  }
  const r = await mcp.call('get_bsl_modules', { ...loc, limit: 5000 });
  const mod = (parse(r.text).tables.modules || []).find((x) => x.path === 'code/' + rel);
  if (!mod) return { error: r.error || 'модуль не найден в metacode' };
  const rr = await mcp.call('get_bsl_modules', { mode: 'module_routines', module_ref: mod.id, limit: 5000 });
  const p = parse(rr.text);
  return { mod, routines: p.tables.routines || [], ownerQn: p.dict['@qn:1'] || '' };
}

// ---- разбор BSL ----
function stripCode(src) {
  let out = '', i = 0, inStr = false;
  while (i < src.length) {
    const ch = src[i];
    if (inStr) {
      if (ch === '"') { if (src[i + 1] === '"') { out += '  '; i += 2; continue; } inStr = false; out += '"'; i++; continue; }
      out += ch === '\n' || ch === '\r' ? ch : ' '; i++; continue;
    }
    if (ch === '"') { inStr = true; out += '"'; i++; continue; }
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++; continue; }
    out += ch; i++;
  }
  return out;
}
const KW = new Set(['если', 'иначеесли', 'пока', 'для', 'возврат', 'и', 'или', 'не', 'новый', 'new', 'if', 'while', 'return', 'вызватьисключение', 'тогда', 'цикл', 'каждого']);
// процедуры: name, line (по LF, как Read/git), lineSplit (как VS Code/metacode), endLine (по LF), body, calls
function analyze(src) {
  const code = stripCode(src);
  const lines = code.split('\n');
  const routines = []; let cur = null, crBefore = 0;
  lines.forEach((l, idx) => {
    const crs = (l.match(/\r(?!$)/g) || []).length; // лишние CR внутри строки (CR CR LF, одиночный CR)
    const m = l.match(/^\s*(?:Асинх\s+)?(Процедура|Функция|Procedure|Function)\s+([\wА-Яа-яЁё]+)\s*\(/i);
    if (m) { cur = { name: m[2], line: idx + 1, lineSplit: idx + 1 + crBefore, endLine: idx + 1, body: [] }; routines.push(cur); }
    else if (/^\s*(КонецПроцедуры|КонецФункции|EndProcedure|EndFunction)(?![\wА-Яа-яЁё])/i.test(l)) { if (cur) cur.endLine = idx + 1; cur = null; }
    else if (cur) cur.body.push(l);
    crBefore += crs;
  });
  for (const r of routines) {
    r.calls = new Set();
    const text = r.body.join('\n');
    for (const m of text.matchAll(/(^|[^.\wА-Яа-яЁё])(Новый\s+)?([\wА-Яа-яЁё]+)\s*\(/gi)) { if (m[2]) continue; const n = m[3].toLowerCase(); if (!KW.has(n)) r.calls.add(n); }
    for (const m of text.matchAll(/Новый\s+ОписаниеОповещения\s*\(\s*"([\wА-Яа-яЁё]+)"/gi)) r.calls.add(m[1].toLowerCase());
  }
  return routines;
}
const exportsOf = (rel) => {
  const raw = fs.readFileSync(`${CFG}/${rel}`, 'utf8');
  return new Set([...raw.matchAll(/^\s*(?:Процедура|Функция)\s+([\wА-Яа-яЁё]+)\s*\([^)]*\)\s*Экспорт/gim)].map((m) => m[1].toLowerCase()));
};

module.exports = { CFG, CONFIG_NAME, walk, classify, locator, pickModules, loadModule, stripCode, analyze, exportsOf };
