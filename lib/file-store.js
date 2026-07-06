'use strict';

/**
 * JSON 파일 저장소 (로컬 개발/테스트용).
 * PgStore 와 동일한 인터페이스를 제공한다. 메서드는 동기지만 await 해도 무방하다.
 */

const fs = require('fs');
const path = require('path');
const { SEED_USERS } = require('./seed');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

class FileStore {
  constructor(file = DB_FILE) {
    this.file = file;
    this.data = { seq: 0, users: [], templates: [], instances: [] };
    this.load();
  }

  async init() {}
  async close() {}

  load() {
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      this.data = { seq: 0, users: SEED_USERS, templates: [], instances: [] };
      this.save();
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  nextId() {
    this.data.seq += 1;
    return this.data.seq;
  }

  // ---- users ----
  get users() { return this.data.users; }
  getUser(id) { return this.data.users.find(u => u.id === id); }
  addUser(name, roles) {
    const user = { id: `u${this.nextId()}`, name, roles };
    this.data.users.push(user);
    this.save();
    return user;
  }

  // ---- templates ----
  get templates() { return this.data.templates; }
  getTemplate(id) { return this.data.templates.find(t => t.id === id); }
  addTemplate(model, sourceText, parsedBy) {
    const t = {
      id: `tpl${this.nextId()}`,
      createdAt: new Date().toISOString(),
      sourceText: sourceText || null,
      parsedBy: parsedBy || 'rule',
      model,
    };
    this.data.templates.push(t);
    this.save();
    return t;
  }
  removeTemplate(id) {
    this.data.templates = this.data.templates.filter(t => t.id !== id);
    this.save();
  }

  // ---- instances ----
  get instances() { return this.data.instances; }
  getInstance(id) { return this.data.instances.find(i => i.id === id); }
  addInstance(instance) {
    this.data.instances.push(instance);
    this.save();
    return instance;
  }
  saveInstance() { this.save(); }
}

module.exports = { FileStore, DB_FILE };
