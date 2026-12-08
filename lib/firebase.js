'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');

class FirebaseError extends Error {
  constructor(status, httpStatus = 500) {
    super(`Firebase request failed (${status}).`);
    this.name = 'FirebaseError';
    this.status = status;
    this.httpStatus = httpStatus;
  }
}

const COLLECTIONS = new Set([
  'users', 'periods', 'locations', 'criteria',
  'groups', 'members', 'assessments', 'candidates',
  'votes', 'login_attempts', 'settings', 'system', 'audit_logs',
]);

function base64Url(input) {
  return Buffer.from(input).toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

class FirebaseTransport {
  constructor(config) {
    this.project = String(config.project_id || '');
    if (!/^[a-z][a-z0-9-]{4,29}$/.test(this.project)) {
      throw new FirebaseError('CONFIGURATION');
    }
    this.emulator = Boolean(config.emulator);
    this.config = config;
    this.account = null;
    this.accessToken = null;
    this.tokenExpires = 0;

    if (!this.emulator) {
      if (config.service_account_json) {
        try {
          this.account = typeof config.service_account_json === 'string'
            ? JSON.parse(config.service_account_json)
            : config.service_account_json;
        } catch {
          throw new FirebaseError('CONFIGURATION');
        }
      } else {
        const saPath = String(config.service_account || '');
        if (!saPath || !fs.existsSync(saPath)) {
          throw new FirebaseError('CONFIGURATION');
        }
        try {
          this.account = JSON.parse(fs.readFileSync(saPath, 'utf8'));
        } catch {
          throw new FirebaseError('CONFIGURATION');
        }
      }
      if (!this.account || typeof this.account.client_email !== 'string' || typeof this.account.private_key !== 'string') {
        throw new FirebaseError('CONFIGURATION');
      }
    }
  }

  emulatorHost(key, fallback) {
    const host = String(this.config[key] || fallback);
    const m = /^127\.0\.0\.1:([0-9]{1,5})$/.exec(host);
    if (!m || Number(m[1]) < 1 || Number(m[1]) > 65535) {
      throw new FirebaseError('CONFIGURATION');
    }
    return host;
  }

  async token() {
    if (this.accessToken && this.tokenExpires > Math.floor(Date.now() / 1000) + 60) {
      return this.accessToken;
    }
    const now = Math.floor(Date.now() / 1000);
    const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = base64Url(JSON.stringify({
      iss: this.account.client_email,
      scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }));
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    const signature = base64Url(signer.sign(this.account.private_key));
    const assertion = `${header}.${claims}.${signature}`;

    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
      signal: AbortSignal.timeout(25000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || typeof data.access_token !== 'string') {
      throw new FirebaseError('UNAUTHENTICATED', res.status || 401);
    }
    this.accessToken = data.access_token;
    this.tokenExpires = now + Math.max(60, Number(data.expires_in || 3600));
    return this.accessToken;
  }

  async request(method, url, body = null, admin = true, auth = false) {
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
    if (admin) {
      headers.Authorization = `Bearer ${this.emulator ? 'owner' : await this.token()}`;
    }
    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body === null ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(25000),
      });
    } catch {
      throw new FirebaseError('UNAVAILABLE', 503);
    }
    const raw = await res.text();
    let result = {};
    if (raw !== '') {
      try {
        result = JSON.parse(raw);
      } catch {
        throw new FirebaseError('INVALID_RESPONSE', res.status);
      }
    }
    if (!res.ok || (result && result.error)) {
      const errObj = (result && typeof result.error === 'object') ? result.error : {};
      const statusMap = {
        400: 'INVALID_ARGUMENT',
        401: 'UNAUTHENTICATED',
        403: 'PERMISSION_DENIED',
        404: 'NOT_FOUND',
        409: 'ABORTED',
        429: 'RESOURCE_EXHAUSTED',
      };
      let status = errObj.status || statusMap[res.status] || 'UNAVAILABLE';
      if (auth && typeof errObj.message === 'string') {
        const m = /^([A-Z][A-Z0-9_]{1,63})(?:\s|:|$)/.exec(errObj.message);
        if (m) status = m[1];
      }
      if (typeof status !== 'string' || !/^[A-Z][A-Z0-9_]{1,63}$/.test(status)) status = 'UNKNOWN';
      throw new FirebaseError(status, res.status);
    }
    return result;
  }
}

class FirebaseStore extends FirebaseTransport {
  constructor(config) {
    super(config);
    const database = String(config.database_id || '(default)');
    if (!/^(?:\(default\)|[a-z][a-z0-9-]{2,61}[a-z0-9])$/.test(database)) {
      throw new FirebaseError('CONFIGURATION');
    }
    const origin = this.emulator
      ? `http://${this.emulatorHost('firestore_emulator', '127.0.0.1:8080')}`
      : 'https://firestore.googleapis.com';
    this.documents = `projects/${this.project}/databases/${database}/documents`;
    this.endpoint = `${origin}/v1/${this.documents}`;
    this.transactionId = null;
    this.cache = new Map();
    this.queries = new Map();
    this.writes = new Map();
    this.guard = null;
  }

  key(collection, id) {
    const idStr = String(id);
    if (
      !COLLECTIONS.has(collection) ||
      !/^[a-zA-Z0-9_-][a-zA-Z0-9_.:@-]{0,1499}$/.test(idStr) ||
      /^__.*__$/.test(idStr)
    ) {
      throw new FirebaseError('INVALID_ARGUMENT');
    }
    return `${collection}/${idStr}`;
  }

  withId(data, idStr) {
    const copy = { ...data };
    if (!Object.prototype.hasOwnProperty.call(copy, 'id')) {
      copy.id = /^\d+$/.test(idStr) && String(Number(idStr)) === idStr ? Number(idStr) : idStr;
    }
    return copy;
  }

  async readDoc(key) {
    if (this.transactionId === null) {
      try {
        const path = key.split('/').map(encodeURIComponent).join('/');
        const doc = await this.request('GET', `${this.endpoint}/${path}`);
        return this.decodeDocument(doc);
      } catch (err) {
        if (err instanceof FirebaseError && err.status === 'NOT_FOUND' && err.httpStatus === 404) return null;
        throw err;
      }
    }
    const responses = await this.request('POST', `${this.endpoint}:batchGet`, {
      documents: [`${this.documents}/${key}`],
      transaction: this.transactionId,
    });
    for (const r of responses) {
      if (r.found) return this.decodeDocument(r.found);
      if (r.missing === `${this.documents}/${key}`) return null;
    }
    throw new FirebaseError('INVALID_RESPONSE');
  }

  async get(collection, id) {
    const key = this.key(collection, id);
    if (this.writes.has(key)) {
      const w = this.writes.get(key);
      return w.data === null ? null : this.withId(w.data, String(id));
    }
    if (this.cache.has(key)) return this.cache.get(key);
    const data = await this.readDoc(key);
    this.cache.set(key, data);
    return data;
  }

  async all(collection) {
    this.key(collection, 1);
    let records;
    if (this.queries.has(collection)) {
      records = new Map(this.queries.get(collection));
    } else {
      const body = { structuredQuery: { from: [{ collectionId: collection }] } };
      if (this.transactionId !== null) body.transaction = this.transactionId;
      const responses = await this.request('POST', `${this.endpoint}:runQuery`, body);
      records = new Map();
      for (const r of responses) {
        if (!r.document) continue;
        const doc = r.document;
        const docId = doc.name.split('/').pop();
        const k = `${collection}/${docId}`;
        const decoded = this.decodeDocument(doc);
        records.set(k, decoded);
        this.cache.set(k, decoded);
      }
      this.queries.set(collection, new Map(records));
    }
    for (const [key, write] of this.writes.entries()) {
      if (!key.startsWith(`${collection}/`)) continue;
      if (write.data === null) records.delete(key);
      else records.set(key, this.withId(write.data, key.split('/').pop()));
    }
    return [...records.entries()]
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .map(([, v]) => v);
  }

  requireTransaction() {
    if (this.transactionId === null) throw new FirebaseError('FAILED_PRECONDITION');
  }

  set(collection, id, data) {
    this.requireTransaction();
    const key = this.key(collection, id);
    const prev = this.writes.get(key);
    this.writes.set(key, { data, create: prev ? prev.create : false });
  }

  async create(collection, id, data) {
    this.requireTransaction();
    const key = this.key(collection, id);
    if ((await this.get(collection, id)) !== null) {
      throw new FirebaseError('ALREADY_EXISTS', 409);
    }
    this.writes.set(key, { data, create: true });
  }

  delete(collection, id) {
    this.requireTransaction();
    this.writes.set(this.key(collection, id), { data: null, create: false });
  }

  async nextId(collection) {
    this.requireTransaction();
    this.key(collection, 1);
    let counter = Number((this.guard && this.guard.counters && this.guard.counters[collection]) || 0);
    for (const row of await this.all(collection)) {
      if (Number.isInteger(row.id)) counter = Math.max(counter, row.id);
    }
    if (!this.guard.counters) this.guard.counters = {};
    this.guard.counters[collection] = counter + 1;
    return counter + 1;
  }

  async transaction(callback) {
    if (this.transactionId !== null) throw new FirebaseError('FAILED_PRECONDITION');
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await this.request('POST', `${this.endpoint}:beginTransaction`, {
          options: { readWrite: {} },
        });
        if (typeof res.transaction !== 'string' || !res.transaction) {
          throw new FirebaseError('INVALID_RESPONSE');
        }
        this.cache.clear();
        this.queries.clear();
        this.writes.clear();
        this.transactionId = res.transaction;
        this.guard = (await this.readDoc('system/guard')) || { revision: 0, counters: {} };

        const result = await callback();

        const writes = [];
        for (const [key, write] of this.writes.entries()) {
          if (write.data === null) {
            writes.push({ delete: `${this.documents}/${key}` });
          } else {
            const entry = {
              update: {
                name: `${this.documents}/${key}`,
                fields: FirebaseStore.encodeFields(write.data),
              },
            };
            if (write.create) entry.currentDocument = { exists: false };
            writes.push(entry);
          }
        }
        this.guard.revision = Number(this.guard.revision || 0) + 1;
        const guardCopy = { ...this.guard };
        delete guardCopy.id;
        const guardFields = FirebaseStore.encodeFields(guardCopy);
        guardFields.counters = { mapValue: { fields: FirebaseStore.encodeFields(guardCopy.counters || {}) } };
        writes.push({ update: { name: `${this.documents}/system/guard`, fields: guardFields } });

        await this.request('POST', `${this.endpoint}:commit`, {
          transaction: this.transactionId,
          writes,
        });
        return result;
      } catch (err) {
        if (this.transactionId !== null) {
          try {
            await this.request('POST', `${this.endpoint}:rollback`, { transaction: this.transactionId });
          } catch {}
        }
        if (!(err instanceof FirebaseError) || err.status !== 'ABORTED' || attempt === 2) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, (10 + Math.floor(Math.random() * 30)) * (attempt + 1)));
      } finally {
        this.transactionId = null;
        this.cache.clear();
        this.queries.clear();
        this.writes.clear();
        this.guard = null;
      }
    }
    throw new FirebaseError('ABORTED', 409);
  }

  decodeDocument(doc) {
    if (!doc || typeof doc.name !== 'string') throw new FirebaseError('INVALID_RESPONSE');
    const idStr = doc.name.split('/').pop();
    return this.withId(FirebaseStore.decodeFields(doc.fields || {}), idStr);
  }

  static encodeFields(data) {
    const fields = {};
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      fields[k] = FirebaseStore.encodeValue(v);
    }
    return fields;
  }

  static encodeValue(value) {
    if (value === null) return { nullValue: null };
    if (typeof value === 'boolean') return { booleanValue: value };
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new FirebaseError('INVALID_ARGUMENT');
      return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
    }
    if (typeof value === 'string') return { stringValue: value };
    if (Array.isArray(value)) {
      return { arrayValue: { values: value.map((item) => FirebaseStore.encodeValue(item)) } };
    }
    if (typeof value === 'object') {
      return { mapValue: { fields: FirebaseStore.encodeFields(value) } };
    }
    throw new FirebaseError('INVALID_ARGUMENT');
  }

  static decodeFields(fields) {
    const data = {};
    for (const [k, v] of Object.entries(fields || {})) {
      data[k] = FirebaseStore.decodeValue(v);
    }
    return data;
  }

  static decodeValue(v) {
    if (!v || typeof v !== 'object') throw new FirebaseError('INVALID_RESPONSE');
    if ('nullValue' in v) return null;
    if ('booleanValue' in v) return Boolean(v.booleanValue);
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('stringValue' in v) return v.stringValue;
    if ('timestampValue' in v) return v.timestampValue;
    if ('referenceValue' in v) return v.referenceValue;
    if ('bytesValue' in v) return v.bytesValue;
    if ('geoPointValue' in v) return v.geoPointValue;
    if ('arrayValue' in v) return (v.arrayValue.values || []).map((item) => FirebaseStore.decodeValue(item));
    if ('mapValue' in v) return FirebaseStore.decodeFields(v.mapValue.fields || {});
    throw new FirebaseError('INVALID_RESPONSE');
  }
}

class FirebaseAuth extends FirebaseTransport {
  constructor(config) {
    super(config);
    this.apiKey = String(config.api_key || '');
    if (!/^[A-Za-z0-9_-]+$/.test(this.apiKey)) {
      throw new FirebaseError('CONFIGURATION');
    }
    this.endpoint = this.emulator
      ? `http://${this.emulatorHost('auth_emulator', '127.0.0.1:9099')}/identitytoolkit.googleapis.com/v1/`
      : 'https://identitytoolkit.googleapis.com/v1/';
  }

  call(route, body, admin) {
    return this.request('POST', `${this.endpoint}${route}?key=${encodeURIComponent(this.apiKey)}`, body, admin, true);
  }

  checkUid(uid) {
    if (!uid || uid.length > 128 || /[\x00-\x1F\x7F]/.test(uid)) {
      throw new FirebaseError('INVALID_ARGUMENT');
    }
    return uid;
  }

  signIn(email, password) {
    return this.call('accounts:signInWithPassword', { email, password, returnSecureToken: true }, false);
  }

  createUser(email, password, name, uid = null) {
    const body = { email, password, displayName: name };
    if (uid !== null) body.localId = this.checkUid(uid);
    return this.call(`projects/${this.project}/accounts`, body, true);
  }

  updateUser(uid, fields) {
    const allowed = new Set(['email', 'password', 'displayName', 'photoUrl', 'disableUser', 'disabled', 'emailVerified', 'deleteAttribute']);
    const payload = { localId: this.checkUid(uid) };
    for (const [k, v] of Object.entries(fields)) {
      if (!allowed.has(k)) throw new FirebaseError('INVALID_ARGUMENT');
      if (k === 'disabled') payload.disableUser = Boolean(v);
      else payload[k] = v;
    }
    return this.call(`projects/${this.project}/accounts:update`, payload, true);
  }

  deleteUser(uid) {
    return this.call(`projects/${this.project}/accounts:delete`, { localId: this.checkUid(uid) }, true);
  }

  async lookup(uid) {
    try {
      const res = await this.call(`projects/${this.project}/accounts:lookup`, { localId: [this.checkUid(uid)] }, true);
      return (res.users && res.users[0]) || null;
    } catch (err) {
      if (err instanceof FirebaseError && err.status === 'USER_NOT_FOUND') return null;
      throw err;
    }
  }

  updatePassword(idToken, newPassword) {
    return this.call('accounts:update', { idToken, password: newPassword, returnSecureToken: true }, false);
  }
}

module.exports = { FirebaseError, FirebaseStore, FirebaseAuth };
