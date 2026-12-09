// LDAP-сервер с атрибутами AD для e2e (active-directory-sync). Отдельный процесс: ldapjs не работает в окружении jest.
// Управление — JSON-строки в stdin: {id, op: 'set', entries, bindDn, password} | {id, op: 'stats'}; ответ — {id, ...} в stdout.
const ldap = require('ldapjs');
const readline = require('node:readline');

// DN к виду ключа из теста: \XX → UTF-8, части без пробелов, нижний регистр.
const unhex = (s) => s.replace(/(?:\\[0-9a-fA-F]{2})+/g, (m) => Buffer.from(m.replace(/\\/g, ''), 'hex').toString('utf8'));
const norm = (dn) => unhex(dn).split(',').map((p) => p.trim().toLowerCase()).join(',');
const under = (dn, root) => dn === root || dn.endsWith(',' + root);
const state = { entries: [], bindDn: '', password: '', userBinds: 0 };
const server = ldap.createServer();
const BASE = 'DC=corp,DC=local';

server.bind(BASE, (req, res, next) => {
  const dn = norm(req.dn.toString());
  const pw = String(req.credentials);
  if (dn === norm(state.bindDn) && pw === state.password) { res.end(); return next(); }
  const e = state.entries.find((x) => x.key === dn);
  if (e && e.password && e.password === pw) { state.userBinds++; res.end(); return next(); }
  return next(new ldap.InvalidCredentialsError());
});

server.search(BASE, (req, res, next) => {
  if (norm(req.connection.ldap.bindDN.toString()) !== norm(state.bindDn)) return next(new ldap.InsufficientAccessRightsError());
  const base = norm(req.dn.toString());
  // Без отбора атрибутов: ldapjs сравнивает имя в нижнем регистре с запрошенным как есть и выбрасывает
  // objectGUID; клиенту лишние атрибуты не мешают.
  res.attributes = [];
  for (const e of state.entries) {
    if (!under(e.key, base)) continue;
    const attrs = {};
    const plain = {};
    for (const [k, v] of Object.entries(e.attrs)) {
      attrs[k] = v && v.$hex ? Buffer.from(v.$hex, 'hex') : v;
      plain[k] = v && v.$hex ? v.$hex : v;
    }
    // Имена атрибутов в LDAP без учёта регистра.
    if (!req.filter.matches(plain, false)) continue;
    res.send({ dn: e.dn, attributes: attrs }, true);
  }
  res.end();
  return next();
});

server.listen(0, '127.0.0.1', () => {
  process.stdout.write(JSON.stringify({ ready: true, port: server.server.address().port }) + '\n');
});

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.op === 'set') Object.assign(state, { entries: m.entries, bindDn: m.bindDn, password: m.password });
  process.stdout.write(JSON.stringify({ id: m.id, userBinds: state.userBinds }) + '\n');
});
process.stdin.on('end', () => server.close(() => process.exit(0)));
