import { DatabaseSync } from 'node:sqlite';

const SQL_SYM = Symbol('tgcloud.sql');
const COL_SYM = Symbol('tgcloud.col');
const TBL_SYM = Symbol('tgcloud.table');
const ORDER_SYM = Symbol('tgcloud.order');

let _sqlite = new DatabaseSync(':memory:');

export function getSqlite() {
  return _sqlite;
}

export function resetSqlite(filename = ':memory:') {
  try {
    _sqlite?.close();
  } catch {}
  _sqlite = new DatabaseSync(filename);
  return _sqlite;
}

class SqlExpr {
  constructor(chunks) {
    this[SQL_SYM] = true;
    this.chunks = chunks; // Array of { kind: 'raw', text } | { kind: 'param', value } | { kind: 'col', col }
  }
}

export function sql(strings, ...values) {
  const chunks = [];
  for (let i = 0; i < strings.length; i++) {
    if (strings[i]) chunks.push({ kind: 'raw', text: strings[i] });
    if (i < values.length) {
      const v = values[i];
      if (v && v[SQL_SYM]) {
        chunks.push(...v.chunks);
      } else if (v && v[COL_SYM]) {
        chunks.push({ kind: 'col', col: v });
      } else {
        chunks.push({ kind: 'param', value: v });
      }
    }
  }
  return new SqlExpr(chunks);
}

sql.raw = (text) => new SqlExpr([{ kind: 'raw', text: String(text) }]);

function encodeRawParam(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return Math.floor(v.getTime() / 1000);
  if (v instanceof Uint8Array) return v;
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

function encodeColValue(col, v) {
  if (v === undefined || v === null) return null;
  if (v && v[SQL_SYM]) return v;
  if (v && v[COL_SYM]) return v;
  const mode = col?._mode;
  if (mode === 'boolean') return v ? 1 : 0;
  if (mode === 'json') return typeof v === 'string' ? v : JSON.stringify(v);
  if (mode === 'timestamp') {
    if (v instanceof Date) return Math.floor(v.getTime() / 1000);
    if (typeof v === 'number') return v > 1e11 ? Math.floor(v / 1000) : Math.floor(v);
    const parsed = Date.parse(String(v));
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
  }
  if (mode === 'timestamp_ms') {
    if (v instanceof Date) return v.getTime();
    return Number(v) || 0;
  }
  if (mode === 'bytes' || col?._type === 'BLOB') {
    return v instanceof Uint8Array ? v : new Uint8Array(v);
  }
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

function decodeColValue(col, raw) {
  if (raw === null || raw === undefined) return null;
  const mode = col?._mode;
  if (mode === 'boolean') return Boolean(raw);
  if (mode === 'json') {
    if (typeof raw === 'string') {
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    }
    return raw;
  }
  if (mode === 'timestamp') {
    const n = Number(raw);
    return Number.isFinite(n) ? new Date(n * 1000) : null;
  }
  if (mode === 'timestamp_ms') {
    const n = Number(raw);
    return Number.isFinite(n) ? new Date(n) : null;
  }
  if (mode === 'bytes' || col?._type === 'BLOB') {
    return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  }
  return raw;
}

function compileSqlExpr(expr, params) {
  if (expr === null || expr === undefined) return 'NULL';
  if (expr[COL_SYM]) return expr._colName;
  if (!expr[SQL_SYM]) {
    params.push(encodeRawParam(expr));
    return '?';
  }
  let out = '';
  for (const ch of expr.chunks) {
    if (ch.kind === 'raw') {
      out += ch.text;
    } else if (ch.kind === 'col') {
      out += ch.col._colName;
    } else if (ch.kind === 'param') {
      params.push(encodeRawParam(ch.value));
      out += '?';
    }
  }
  return out;
}

class ColumnBuilder {
  constructor(sqlType, name, opts = {}) {
    this[COL_SYM] = true;
    this._type = sqlType;
    this._colName = name || null;
    this._jsName = null;
    this._tableName = null;
    this._mode = opts?.mode || null;
    this._pk = false;
    this._autoIncrement = false;
    this._notNull = false;
    this._unique = false;
    this._hasDefault = false;
    this._default = undefined;
    this._generated = null;
    this._constraints = [];
    this._deprecated = false;
  }
  primaryKey(opts = {}) {
    this._pk = true;
    this._autoIncrement = Boolean(opts?.autoIncrement);
    return this;
  }
  notNull() {
    this._notNull = true;
    return this;
  }
  unique() {
    this._unique = true;
    return this;
  }
  default(val) {
    this._hasDefault = true;
    this._default = val;
    return this;
  }
  generatedAlwaysAs(expr, opts = {}) {
    this._generated = { expr, mode: opts?.mode || 'virtual' };
    return this;
  }
  constraint(ddl) {
    this._constraints.push(ddl);
    return this;
  }
  references() {
    throw new Error('Foreign keys are not supported in tgcloud SQLite runtime.');
  }
  deprecated(reason = '') {
    this._deprecated = true;
    this._deprecatedReason = reason;
    return this;
  }
}

export const integer = (name, opts) => new ColumnBuilder('INTEGER', name, opts);
export const text = (name, opts) => new ColumnBuilder('TEXT', name, opts);
export const real = (name, opts) => new ColumnBuilder('REAL', name, opts);
export const float = real;
export const numeric = (name, opts) => new ColumnBuilder('NUMERIC', name, opts);
export const blob = (name, opts) => new ColumnBuilder('BLOB', name, { ...opts, mode: 'bytes' });
export const boolean = (name) => new ColumnBuilder('INTEGER', name, { mode: 'boolean' });
export const json = (name) => new ColumnBuilder('TEXT', name, { mode: 'json' });

class IndexBuilder {
  constructor(name, uniqueFlag = false) {
    this._kind = 'index';
    this._name = name;
    this._unique = uniqueFlag;
    this._cols = [];
    this._where = null;
    this._deprecated = false;
  }
  on(...cols) {
    this._cols = cols;
    return this;
  }
  where(expr) {
    this._where = expr;
    return this;
  }
  deprecated(reason = '') {
    this._deprecated = true;
    this._deprecatedReason = reason;
    return this;
  }
}

export const index = (name) => new IndexBuilder(name, false);
export const uniqueIndex = (name) => new IndexBuilder(name, true);
export const unique = (name) => new IndexBuilder(name, true);
export const primaryKey = ({ columns }) => ({ _kind: 'pk', columns });
export const check = (name, expr) => ({ _kind: 'check', name, expr });
export const foreignKey = () => {
  throw new Error('Foreign keys are not supported in tgcloud SQLite runtime.');
};

export function table(tableName, columnsDef, extraFn) {
  const tbl = {
    [TBL_SYM]: true,
    _name: tableName,
    _columns: {},
    _colByDbName: {},
    _extras: {},
    _deprecated: false,
    _strict: false,
    _withoutRowid: false,
    _constraints: [],
    strict() { this._strict = true; return this; },
    withoutRowid() { this._withoutRowid = true; return this; },
    constraint(ddl, name) { this._constraints.push({ ddl, name }); return this; },
    deprecated(reason = '') { this._deprecated = true; this._deprecatedReason = reason; return this; },
  };

  for (const [jsName, col] of Object.entries(columnsDef)) {
    col._jsName = jsName;
    if (!col._colName) col._colName = jsName;
    col._tableName = tableName;
    tbl[jsName] = col;
    if (!col._deprecated) {
      tbl._columns[jsName] = col;
      tbl._colByDbName[col._colName] = col;
    }
  }

  if (typeof extraFn === 'function') {
    tbl._extras = extraFn(tbl) || {};
  }
  return tbl;
}

function formatDdlDefault(col, val) {
  if (val && val[SQL_SYM]) {
    const p = [];
    return compileSqlExpr(val, p);
  }
  if (col._mode === 'json') {
    return `'${JSON.stringify(val).replace(/'/g, "''")}'`;
  }
  if (typeof val === 'boolean') return val ? '1' : '0';
  if (typeof val === 'number') return String(val);
  if (val === null) return 'NULL';
  return `'${String(val).replace(/'/g, "''")}'`;
}

export function applySchema(schemaModule, sqlite = _sqlite) {
  for (const exp of Object.values(schemaModule)) {
    if (!exp || !exp[TBL_SYM] || exp._deprecated) continue;
    const colDefs = [];
    for (const col of Object.values(exp._columns)) {
      const parts = [col._colName, col._type];
      if (col._pk) {
        parts.push('PRIMARY KEY');
        if (col._autoIncrement) parts.push('AUTOINCREMENT');
      }
      if (col._notNull) parts.push('NOT NULL');
      if (col._unique) parts.push('UNIQUE');
      if (col._hasDefault) parts.push(`DEFAULT ${formatDdlDefault(col, col._default)}`);
      if (col._generated) {
        const p = [];
        const gSql = compileSqlExpr(col._generated.expr, p);
        parts.push(`GENERATED ALWAYS AS (${gSql}) ${col._generated.mode === 'stored' ? 'STORED' : 'VIRTUAL'}`);
      }
      if (col._constraints.length) parts.push(...col._constraints);
      colDefs.push(parts.join(' '));
    }
    for (const ex of Object.values(exp._extras)) {
      if (!ex || ex._deprecated) continue;
      if (ex._kind === 'pk') {
        colDefs.push(`PRIMARY KEY (${ex.columns.map(c => c._colName).join(', ')})`);
      } else if (ex._kind === 'check') {
        const p = [];
        colDefs.push(`CONSTRAINT ${ex.name} CHECK (${compileSqlExpr(ex.expr, p)})`);
      }
    }
    for (const c of exp._constraints) {
      colDefs.push(c.name ? `CONSTRAINT ${c.name} ${c.ddl}` : c.ddl);
    }
    const suffixes = [];
    if (exp._withoutRowid) suffixes.push('WITHOUT ROWID');
    if (exp._strict) suffixes.push('STRICT');
    const createSql = `CREATE TABLE IF NOT EXISTS ${exp._name} (\n  ${colDefs.join(',\n  ')}\n)${suffixes.length ? ' ' + suffixes.join(', ') : ''};`;
    sqlite.exec(createSql);

    for (const ex of Object.values(exp._extras)) {
      if (!ex || ex._deprecated || ex._kind !== 'index') continue;
      const exprs = ex._cols.map(c => {
        if (c && c[COL_SYM]) return c._colName;
        if (c && c[SQL_SYM]) {
          const p = [];
          return `(${compileSqlExpr(c, p)})`;
        }
        return String(c);
      });
      let idxSql = `CREATE ${ex._unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS ${ex._name} ON ${exp._name} (${exprs.join(', ')})`;
      if (ex._where) {
        const p = [];
        idxSql += ` WHERE ${compileSqlExpr(ex._where, p)}`;
      }
      sqlite.exec(`${idxSql};`);
    }
  }
}

// Operators
function binOp(op) {
  return (col, val) => {
    if (val && val[COL_SYM]) {
      return new SqlExpr([{ kind: 'col', col }, { kind: 'raw', text: ` ${op} ` }, { kind: 'col', col: val }]);
    }
    if (val && val[SQL_SYM]) {
      return new SqlExpr([{ kind: 'col', col }, { kind: 'raw', text: ` ${op} (` }, ...val.chunks, { kind: 'raw', text: ')' }]);
    }
    const encoded = col && col[COL_SYM] ? encodeColValue(col, val) : encodeRawParam(val);
    return new SqlExpr([{ kind: 'col', col }, { kind: 'raw', text: ` ${op} ` }, { kind: 'param', value: encoded }]);
  };
}

export const eq = binOp('=');
export const ne = binOp('!=');
export const gt = binOp('>');
export const gte = binOp('>=');
export const lt = binOp('<');
export const lte = binOp('<=');
export const like = binOp('LIKE');
export const notLike = binOp('NOT LIKE');
export const isNull = (col) => new SqlExpr([{ kind: 'col', col }, { kind: 'raw', text: ' IS NULL' }]);
export const isNotNull = (col) => new SqlExpr([{ kind: 'col', col }, { kind: 'raw', text: ' IS NOT NULL' }]);

export function and(...conds) {
  const valid = conds.filter(Boolean);
  if (!valid.length) return undefined;
  if (valid.length === 1) return valid[0];
  const chunks = [{ kind: 'raw', text: '(' }];
  valid.forEach((c, idx) => {
    if (idx > 0) chunks.push({ kind: 'raw', text: ' AND ' });
    chunks.push(...c.chunks);
  });
  chunks.push({ kind: 'raw', text: ')' });
  return new SqlExpr(chunks);
}

export function or(...conds) {
  const valid = conds.filter(Boolean);
  if (!valid.length) return undefined;
  if (valid.length === 1) return valid[0];
  const chunks = [{ kind: 'raw', text: '(' }];
  valid.forEach((c, idx) => {
    if (idx > 0) chunks.push({ kind: 'raw', text: ' OR ' });
    chunks.push(...c.chunks);
  });
  chunks.push({ kind: 'raw', text: ')' });
  return new SqlExpr(chunks);
}

export function not(cond) {
  return new SqlExpr([{ kind: 'raw', text: 'NOT (' }, ...cond.chunks, { kind: 'raw', text: ')' }]);
}

export function between(col, a, b) {
  return new SqlExpr([
    { kind: 'col', col },
    { kind: 'raw', text: ' BETWEEN ' },
    { kind: 'param', value: encodeColValue(col, a) },
    { kind: 'raw', text: ' AND ' },
    { kind: 'param', value: encodeColValue(col, b) },
  ]);
}

export function notBetween(col, a, b) {
  return new SqlExpr([
    { kind: 'col', col },
    { kind: 'raw', text: ' NOT BETWEEN ' },
    { kind: 'param', value: encodeColValue(col, a) },
    { kind: 'raw', text: ' AND ' },
    { kind: 'param', value: encodeColValue(col, b) },
  ]);
}

export function inArray(col, arr) {
  if (!Array.isArray(arr) || arr.length === 0) return sql.raw('1 = 0');
  const chunks = [{ kind: 'col', col }, { kind: 'raw', text: ' IN (' }];
  arr.forEach((v, idx) => {
    if (idx > 0) chunks.push({ kind: 'raw', text: ', ' });
    chunks.push({ kind: 'param', value: encodeColValue(col, v) });
  });
  chunks.push({ kind: 'raw', text: ')' });
  return new SqlExpr(chunks);
}

export function notInArray(col, arr) {
  if (!Array.isArray(arr) || arr.length === 0) return sql.raw('1 = 1');
  const chunks = [{ kind: 'col', col }, { kind: 'raw', text: ' NOT IN (' }];
  arr.forEach((v, idx) => {
    if (idx > 0) chunks.push({ kind: 'raw', text: ', ' });
    chunks.push({ kind: 'param', value: encodeColValue(col, v) });
  });
  chunks.push({ kind: 'raw', text: ')' });
  return new SqlExpr(chunks);
}

export const count = (col) => col ? new SqlExpr([{ kind: 'raw', text: 'COUNT(' }, { kind: 'col', col }, { kind: 'raw', text: ')' }]) : sql.raw('COUNT(*)');
export const sum = (col) => new SqlExpr([{ kind: 'raw', text: 'SUM(' }, { kind: 'col', col }, { kind: 'raw', text: ')' }]);
export const avg = (col) => new SqlExpr([{ kind: 'raw', text: 'AVG(' }, { kind: 'col', col }, { kind: 'raw', text: ')' }]);
export const min = (col) => new SqlExpr([{ kind: 'raw', text: 'MIN(' }, { kind: 'col', col }, { kind: 'raw', text: ')' }]);
export const max = (col) => new SqlExpr([{ kind: 'raw', text: 'MAX(' }, { kind: 'col', col }, { kind: 'raw', text: ')' }]);

export const asc = (col) => ({ [ORDER_SYM]: true, expr: col, dir: 'ASC' });
export const desc = (col) => ({ [ORDER_SYM]: true, expr: col, dir: 'DESC' });

function mapRowWithTable(tbl, rawRow, projection) {
  if (!rawRow) return null;
  const out = {};
  if (!projection) {
    for (const [jsName, col] of Object.entries(tbl._columns)) {
      if (Object.prototype.hasOwnProperty.call(rawRow, col._colName)) {
        out[jsName] = decodeColValue(col, rawRow[col._colName]);
      }
    }
    return out;
  }
  for (const [alias, expr] of Object.entries(projection)) {
    const val = rawRow[alias];
    out[alias] = (expr && expr[COL_SYM]) ? decodeColValue(expr, val) : val;
  }
  return out;
}

function buildProjectionSql(tbl, projection, params) {
  if (!projection) {
    return Object.values(tbl._columns).map(c => c._colName).join(', ');
  }
  return Object.entries(projection).map(([alias, expr]) => {
    const exprSql = compileSqlExpr(expr, params);
    return `${exprSql} AS ${alias}`;
  }).join(', ');
}

function checkParamLimit(params) {
  if (params.length > 999) {
    throw new Error(`too many SQL variables (${params.length} > 999)`);
  }
}

class SelectBuilder {
  constructor(projection) {
    this._projection = projection || null;
    this._table = null;
    this._where = [];
    this._orderBy = [];
    this._groupBy = [];
    this._having = null;
    this._limit = null;
    this._offset = null;
    this._distinct = false;
  }
  from(tbl) { this._table = tbl; return this; }
  distinct() { this._distinct = true; return this; }
  where(...conds) {
    const flat = conds.filter(Boolean);
    if (flat.length) this._where.push(...flat);
    return this;
  }
  groupBy(...exprs) { this._groupBy.push(...exprs.filter(Boolean)); return this; }
  having(expr) { this._having = expr; return this; }
  orderBy(...items) { this._orderBy.push(...items.filter(Boolean)); return this; }
  limit(n) { this._limit = Math.max(0, Math.trunc(Number(n))); return this; }
  offset(n) { this._offset = Math.max(0, Math.trunc(Number(n))); return this; }

  _compile() {
    const params = [];
    const proj = buildProjectionSql(this._table, this._projection, params);
    let q = `SELECT ${this._distinct ? 'DISTINCT ' : ''}${proj} FROM ${this._table._name}`;
    if (this._where.length) {
      const cond = this._where.length > 1 ? and(...this._where) : this._where[0];
      q += ` WHERE ${compileSqlExpr(cond, params)}`;
    }
    if (this._groupBy.length) {
      q += ` GROUP BY ${this._groupBy.map(g => compileSqlExpr(g, params)).join(', ')}`;
    }
    if (this._having) {
      q += ` HAVING ${compileSqlExpr(this._having, params)}`;
    }
    if (this._orderBy.length) {
      const parts = this._orderBy.map(o => {
        if (o && o[ORDER_SYM]) return `${compileSqlExpr(o.expr, params)} ${o.dir}`;
        return `${compileSqlExpr(o, params)} ASC`;
      });
      q += ` ORDER BY ${parts.join(', ')}`;
    }
    if (this._limit !== null) q += ` LIMIT ${this._limit}`;
    if (this._offset !== null) q += ` OFFSET ${this._offset}`;
    checkParamLimit(params);
    return { q, params };
  }

  async all() {
    const { q, params } = this._compile();
    const rows = _sqlite.prepare(q).all(...params);
    return rows.map(r => mapRowWithTable(this._table, r, this._projection));
  }
  async get() {
    const { q, params } = this._compile();
    const row = _sqlite.prepare(q).get(...params);
    return row ? mapRowWithTable(this._table, row, this._projection) : null;
  }
  async values() {
    const { q, params } = this._compile();
    const rows = _sqlite.prepare(q).all(...params);
    return rows.map(r => Object.values(r));
  }
  then(resolve, reject) {
    return this.all().then(resolve, reject);
  }
}

class InsertBuilder {
  constructor(tbl) {
    this._table = tbl;
    this._rows = [];
    this._conflict = null;
    this._returning = undefined;
  }
  values(v) {
    this._rows = Array.isArray(v) ? v : [v];
    return this;
  }
  onConflictDoNothing(opts = {}) {
    this._conflict = { type: 'nothing', target: opts?.target || null };
    return this;
  }
  onConflictDoUpdate(opts = {}) {
    this._conflict = { type: 'update', target: opts.target, set: opts.set };
    return this;
  }
  returning(proj) {
    this._returning = proj || true;
    return this;
  }
  async run() {
    if (!this._rows.length) {
      return this._returning ? [] : { rowsAffected: 0, lastInsertRowid: 0, rows: [] };
    }
    const keySet = new Set();
    for (const row of this._rows) {
      for (const [k, v] of Object.entries(row || {})) {
        if (v !== undefined && this._table._columns[k]) keySet.add(k);
      }
    }
    const jsKeys = Array.from(keySet);
    const dbCols = jsKeys.map(k => this._table._columns[k]._colName);
    const params = [];

    const tuples = this._rows.map(row => {
      const vals = jsKeys.map(k => {
        const col = this._table._columns[k];
        const v = row[k];
        if (v && v[SQL_SYM]) return compileSqlExpr(v, params);
        params.push(encodeColValue(col, v));
        return '?';
      });
      return `(${vals.join(', ')})`;
    });

    let q = `INSERT INTO ${this._table._name} (${dbCols.join(', ')}) VALUES ${tuples.join(', ')}`;
    if (this._conflict) {
      const targets = this._conflict.target
        ? (Array.isArray(this._conflict.target) ? this._conflict.target : [this._conflict.target]).map(c => c._colName).join(', ')
        : '';
      if (this._conflict.type === 'nothing') {
        q += targets ? ` ON CONFLICT (${targets}) DO NOTHING` : ' ON CONFLICT DO NOTHING';
      } else if (this._conflict.type === 'update') {
        const sets = [];
        for (const [k, v] of Object.entries(this._conflict.set || {})) {
          if (v === undefined || !this._table._columns[k]) continue;
          const col = this._table._columns[k];
          if (v && v[SQL_SYM]) {
            sets.push(`${col._colName} = ${compileSqlExpr(v, params)}`);
          } else if (v && v[COL_SYM]) {
            sets.push(`${col._colName} = ${v._colName}`);
          } else {
            params.push(encodeColValue(col, v));
            sets.push(`${col._colName} = ?`);
          }
        }
        q += ` ON CONFLICT (${targets}) DO UPDATE SET ${sets.join(', ')}`;
      }
    }

    if (this._returning) {
      const projObj = this._returning === true ? null : this._returning;
      const retSql = buildProjectionSql(this._table, projObj, params);
      q += ` RETURNING ${retSql}`;
      checkParamLimit(params);
      const rows = _sqlite.prepare(q).all(...params);
      return rows.map(r => mapRowWithTable(this._table, r, projObj));
    }

    checkParamLimit(params);
    const res = _sqlite.prepare(q).run(...params);
    return {
      rowsAffected: Number(res.changes) || 0,
      lastInsertRowid: Number(res.lastInsertRowid) || 0,
      rows: [],
    };
  }
  then(resolve, reject) {
    return this.run().then(resolve, reject);
  }
}

class UpdateBuilder {
  constructor(tbl) {
    this._table = tbl;
    this._set = null;
    this._where = [];
    this._returning = undefined;
  }
  set(obj) { this._set = obj; return this; }
  where(...conds) {
    const flat = conds.filter(Boolean);
    if (flat.length) this._where.push(...flat);
    return this;
  }
  returning(proj) {
    this._returning = proj || true;
    return this;
  }
  async run() {
    const params = [];
    const sets = [];
    for (const [k, v] of Object.entries(this._set || {})) {
      if (v === undefined || !this._table._columns[k]) continue;
      const col = this._table._columns[k];
      if (v && v[SQL_SYM]) {
        sets.push(`${col._colName} = ${compileSqlExpr(v, params)}`);
      } else if (v && v[COL_SYM]) {
        sets.push(`${col._colName} = ${v._colName}`);
      } else {
        params.push(encodeColValue(col, v));
        sets.push(`${col._colName} = ?`);
      }
    }
    if (!sets.length) {
      return this._returning ? [] : { rowsAffected: 0, lastInsertRowid: 0, rows: [] };
    }
    let q = `UPDATE ${this._table._name} SET ${sets.join(', ')}`;
    if (this._where.length) {
      const cond = this._where.length > 1 ? and(...this._where) : this._where[0];
      q += ` WHERE ${compileSqlExpr(cond, params)}`;
    }
    if (this._returning) {
      const projObj = this._returning === true ? null : this._returning;
      const retSql = buildProjectionSql(this._table, projObj, params);
      q += ` RETURNING ${retSql}`;
      checkParamLimit(params);
      const rows = _sqlite.prepare(q).all(...params);
      return rows.map(r => mapRowWithTable(this._table, r, projObj));
    }
    checkParamLimit(params);
    const res = _sqlite.prepare(q).run(...params);
    return {
      rowsAffected: Number(res.changes) || 0,
      lastInsertRowid: Number(res.lastInsertRowid) || 0,
      rows: [],
    };
  }
  then(resolve, reject) {
    return this.run().then(resolve, reject);
  }
}

class DeleteBuilder {
  constructor(tbl) {
    this._table = tbl;
    this._where = [];
    this._returning = undefined;
  }
  where(...conds) {
    const flat = conds.filter(Boolean);
    if (flat.length) this._where.push(...flat);
    return this;
  }
  returning(proj) {
    this._returning = proj || true;
    return this;
  }
  async run() {
    const params = [];
    let q = `DELETE FROM ${this._table._name}`;
    if (this._where.length) {
      const cond = this._where.length > 1 ? and(...this._where) : this._where[0];
      q += ` WHERE ${compileSqlExpr(cond, params)}`;
    }
    if (this._returning) {
      const projObj = this._returning === true ? null : this._returning;
      const retSql = buildProjectionSql(this._table, projObj, params);
      q += ` RETURNING ${retSql}`;
      checkParamLimit(params);
      const rows = _sqlite.prepare(q).all(...params);
      return rows.map(r => mapRowWithTable(this._table, r, projObj));
    }
    checkParamLimit(params);
    const res = _sqlite.prepare(q).run(...params);
    return {
      rowsAffected: Number(res.changes) || 0,
      lastInsertRowid: Number(res.lastInsertRowid) || 0,
      rows: [],
    };
  }
  then(resolve, reject) {
    return this.run().then(resolve, reject);
  }
}

function prepareRaw(queryOrSql, rawParams) {
  if (queryOrSql && queryOrSql[SQL_SYM]) {
    const params = [];
    const q = compileSqlExpr(queryOrSql, params);
    return { q, params, named: false };
  }
  const q = String(queryOrSql);
  if (rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)) {
    return { q, params: rawParams, named: true };
  }
  return { q, params: Array.isArray(rawParams) ? rawParams.map(encodeRawParam) : [], named: false };
}

export const db = {
  select: (projection) => new SelectBuilder(projection),
  insert: (tbl) => new InsertBuilder(tbl),
  update: (tbl) => new UpdateBuilder(tbl),
  delete: (tbl) => new DeleteBuilder(tbl),
  async $count(tbl, whereCond) {
    let q = new SelectBuilder({ c: count() }).from(tbl);
    if (whereCond) q = q.where(whereCond);
    const row = await q.get();
    return Number(row?.c) || 0;
  },
  async run(queryOrSql, rawParams) {
    const { q, params, named } = prepareRaw(queryOrSql, rawParams);
    const stmt = _sqlite.prepare(q);
    if (/^\s*VACUUM\b/i.test(q) || /^\s*PRAGMA\b/i.test(q)) {
      _sqlite.exec(q);
      return { rowsAffected: 0, lastInsertRowid: 0, rows: [] };
    }
    if (/\bRETURNING\b/i.test(q)) {
      const rows = named ? stmt.all(params) : stmt.all(...params);
      return { rowsAffected: rows.length, lastInsertRowid: 0, rows: rows.map(r => ({ ...r })) };
    }
    const res = named ? stmt.run(params) : stmt.run(...params);
    return {
      rowsAffected: Number(res.changes) || 0,
      lastInsertRowid: Number(res.lastInsertRowid) || 0,
      rows: [],
    };
  },
  async all(queryOrSql, rawParams) {
    const { q, params, named } = prepareRaw(queryOrSql, rawParams);
    const stmt = _sqlite.prepare(q);
    const rows = named ? stmt.all(params) : stmt.all(...params);
    return rows.map(r => ({ ...r }));
  },
  async get(queryOrSql, rawParams) {
    const { q, params, named } = prepareRaw(queryOrSql, rawParams);
    const stmt = _sqlite.prepare(q);
    const row = named ? stmt.get(params) : stmt.get(...params);
    return row ? { ...row } : null;
  },
  async values(queryOrSql, rawParams) {
    const { q, params, named } = prepareRaw(queryOrSql, rawParams);
    const stmt = _sqlite.prepare(q);
    const rows = named ? stmt.all(params) : stmt.all(...params);
    return rows.map(r => Object.values(r));
  },
};

export default db;
