// Сравнить ответы смоук-теста двух серверов: node tests/mcp/compare.js prod.json dev.json
// Печатает номера вызовов (как в выводе smoke.js), где ответы различаются.
const [a, b] = process.argv.slice(2).map((f) => JSON.parse(require('fs').readFileSync(f, 'utf8')));
let diff = 0;
a.forEach((x, i) => { if (x !== b[i]) { diff++; console.log(`DIFF #${i + 1}`); } });
console.log(`вызовов: ${a.length}, различий: ${diff}`);
process.exit(diff ? 1 : 0);
