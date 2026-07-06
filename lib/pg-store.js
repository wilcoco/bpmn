'use strict';

/**
 * PostgreSQL 저장소 (운영용 — Railway 등).
 * 문서(jsonb) 단위로 저장하며, 조회 성능을 위해 전체 데이터를 메모리에 캐시한다.
 * 단일 서버 인스턴스 운영을 전제로 한다 (Railway 기본 1 replica).
 *
 * 테이블:
 *   app_docs(col, id, data jsonb)  — users / templates / instances
 *   app_meta(key, value jsonb)     — id 시퀀스 등
 */

const { Pool } = require('pg');
const { SEED_USERS } = require('./seed');

class PgStore {
  constructor(connectionString = process.env.DATABASE_URL) {
    if (!connectionString) throw new Error('DATABASE_URL이 설정되지 않았습니다.');
    const needSsl = /sslmode=require/.test(connectionString) || process.env.PGSSL === 'require';
    this.pool = new Pool({
      connectionString,
      ssl: needSsl ? { rejectUnauthorized: false } : undefined,
      max: 5,
    });
    this.data = { seq: 0, users: [], templates: [], instances: [] };
  }

  async init() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS app_docs (
        col text NOT NULL,
        id  text NOT NULL,
        data jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (col, id)
      )`);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS app_meta (
        key text PRIMARY KEY,
        value jsonb NOT NULL
      )`);

    const meta = await this.pool.query(`SELECT value FROM app_meta WHERE key = 'seq'`);
    this.data.seq = meta.rows[0] ? Number(meta.rows[0].value) : 0;

    const rows = await this.pool.query(`SELECT col, data FROM app_docs`);
    for (const r of rows.rows) {
      if (this.data[r.col]) this.data[r.col].push(r.data);
    }
    const byCreated = (a, b) => String(a.createdAt || a.id).localeCompare(String(b.createdAt || b.id));
    this.data.templates.sort(byCreated);
    this.data.instances.sort(byCreated);
    this.data.users.sort((a, b) =>
      (parseInt(String(a.id).replace(/\D/g, ''), 10) || 0) - (parseInt(String(b.id).replace(/\D/g, ''), 10) || 0));

    if (this.data.users.length === 0) {
      this.data.users = SEED_USERS.map(u => ({ ...u }));
      for (const u of this.data.users) await this._upsert('users', u.id, u);
      this.data.seq = Math.max(this.data.seq, 5);
      await this._saveSeq();
    }
  }

  async close() { await this.pool.end(); }

  _upsert(col, id, data) {
    return this.pool.query(
      `INSERT INTO app_docs (col, id, data) VALUES ($1, $2, $3)
       ON CONFLICT (col, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [col, id, data]
    );
  }

  _saveSeq() {
    return this.pool.query(
      `INSERT INTO app_meta (key, value) VALUES ('seq', to_jsonb($1::bigint))
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [this.data.seq]
    );
  }

  nextId() {
    this.data.seq += 1;
    return this.data.seq;
  }

  // ---- users ----
  get users() { return this.data.users; }
  getUser(id) { return this.data.users.find(u => u.id === id); }
  async addUser(name, roles) {
    const user = { id: `u${this.nextId()}`, name, roles };
    this.data.users.push(user);
    await Promise.all([this._upsert('users', user.id, user), this._saveSeq()]);
    return user;
  }

  // ---- templates ----
  get templates() { return this.data.templates; }
  getTemplate(id) { return this.data.templates.find(t => t.id === id); }
  async addTemplate(model, sourceText, parsedBy) {
    const t = {
      id: `tpl${this.nextId()}`,
      createdAt: new Date().toISOString(),
      sourceText: sourceText || null,
      parsedBy: parsedBy || 'rule',
      model,
    };
    this.data.templates.push(t);
    await Promise.all([this._upsert('templates', t.id, t), this._saveSeq()]);
    return t;
  }
  async removeTemplate(id) {
    this.data.templates = this.data.templates.filter(t => t.id !== id);
    await this.pool.query(`DELETE FROM app_docs WHERE col = 'templates' AND id = $1`, [id]);
  }

  // ---- instances ----
  get instances() { return this.data.instances; }
  getInstance(id) { return this.data.instances.find(i => i.id === id); }
  async addInstance(instance) {
    this.data.instances.push(instance);
    await Promise.all([this._upsert('instances', instance.id, instance), this._saveSeq()]);
    return instance;
  }
  async saveInstance(instance) {
    await Promise.all([this._upsert('instances', instance.id, instance), this._saveSeq()]);
  }
}

module.exports = { PgStore };
