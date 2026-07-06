'use strict';

/**
 * 저장소 팩토리.
 *  - DATABASE_URL 설정 시 → PostgreSQL (운영: Railway Postgres)
 *  - 미설정 시            → JSON 파일 (로컬 개발/테스트)
 */

const { FileStore, DB_FILE } = require('./file-store');
const { PgStore } = require('./pg-store');

function createStore() {
  if (process.env.DATABASE_URL) return new PgStore();
  return new FileStore();
}

module.exports = { createStore, Store: FileStore, FileStore, PgStore, DB_FILE };
