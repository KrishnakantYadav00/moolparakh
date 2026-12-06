// src/lib/mongo.ts
//
// Optional MongoDB helper for append-only raw KYB audit logs.
// If MONGODB_URI is unset, all helpers gracefully no-op so dev/Docker never crash.

import { MongoClient, type Db } from 'mongodb';

const MONGODB_URI = process.env.MONGODB_URI;
const MONGODB_DB_NAME = process.env.MONGODB_DB_NAME || 'moolparakh';
const AUDIT_COLLECTION = 'kyb_audit_logs';

export const mongoEnabled = Boolean(MONGODB_URI);

let _client: MongoClient | null = null;
let _db: Db | null = null;
let _connectPromise: Promise<Db | null> | null = null;
let _indexesEnsured = false;

/** Return a cached MongoDB Db instance, or null when MONGODB_URI is unset. */
export async function getMongoDb(): Promise<Db | null> {
  if (!MONGODB_URI) return null;
  if (_db) return _db;
  if (_connectPromise) return _connectPromise;

  _connectPromise = (async () => {
    try {
      const client = new MongoClient(MONGODB_URI, {
        serverSelectionTimeoutMS: 5000,
      });
      await client.connect();
      _client = client;
      _db = client.db(MONGODB_DB_NAME);

      if (!_indexesEnsured) {
        _indexesEnsured = true;
        const col = _db.collection(AUDIT_COLLECTION);
        await Promise.all([
          col.createIndex({ vendorId: 1, createdAt: -1 }),
          col.createIndex({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 90 }),
        ]).catch((err) => console.error('MongoDB index init warning:', err));
      }

      return _db;
    } catch (err) {
      _client = null;
      _db = null;
      _connectPromise = null;
      throw err;
    }
  })();

  return _connectPromise;
}

/** Fire-and-forget audit writer; never throws into primary Postgres/KYB flows. */
export async function logRawAuditEvent(entry: {
  vendorId: string;
  eventType: string;
  source: string;
  success: boolean;
  payload: unknown;
}): Promise<void> {
  try {
    const mdb = await getMongoDb();
    if (!mdb) return;
    await mdb.collection(AUDIT_COLLECTION).insertOne({
      ...entry,
      createdAt: new Date(),
    });
  } catch (err) {
    console.error('MongoDB audit log failed:', err);
  }
}

/** Fetch recent raw KYB audit documents for a vendor. */
export async function getVendorRawLogs(vendorId: string, limit = 25) {
  const mdb = await getMongoDb();
  if (!mdb) return [];
  return mdb
    .collection(AUDIT_COLLECTION)
    .find({ vendorId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();
}
