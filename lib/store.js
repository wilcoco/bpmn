'use strict';

/**
 * 단순 JSON 파일 저장소. data/db.json 에 전체 상태를 저장한다.
 */

const fs = require('fs');
const path = require('path');

// Railway 등 PaaS 배포 시 볼륨 마운트 경로를 DATA_DIR 로 지정 (예: /data)
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const SEED_USERS = [
  { id: 'u1', name: '김요청', roles: ['구매요청자', '담당자'] },
  { id: 'u2', name: '박팀장', roles: ['팀장'] },
  { id: 'u3', name: '이구매', roles: ['구매팀', '담당자'] },
  { id: 'u4', name: '최대표', roles: ['대표', '결재권자'] },
  { id: 'u5', name: '관리자', roles: ['*'] },
];

class Store {
  constructor(file = DB_FILE) {
    this.file = file;
    this.data = { seq: 0, users: [], templates: [], instances: [] };
    this.load();
  }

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
}

module.exports = { Store, DB_FILE };
