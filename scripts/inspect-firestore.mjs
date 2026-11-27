// inspect-firestore.mjs — dump das collections do Firestore via REST API.
// Uso: FIRESTORE_TOKEN=$(gcloud auth application-default print-access-token) node inspect-firestore.mjs
const PROJECT = 'yagu-106';
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const token = process.env.FIRESTORE_TOKEN;
if (!token) { console.error('defina FIRESTORE_TOKEN'); process.exit(1); }

const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

function decodeValue(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values ?? []).map(decodeValue);
  if ('mapValue' in v) {
    const o = {};
    for (const [k, val] of Object.entries(v.mapValue.fields ?? {})) o[k] = decodeValue(val);
    return o;
  }
  return v;
}

function docSummary(doc) {
  const id = doc.name.split('/').pop();
  const fields = {};
  for (const [k, v] of Object.entries(doc.fields ?? {})) fields[k] = decodeValue(v);
  return { id, fields };
}

async function listDocs(path) {
  const res = await fetch(`${BASE}${path}`, { headers: H });
  if (!res.ok) return { error: `${res.status} ${await res.text()}` };
  return res.json();
}

async function listCollectionIds(path) {
  const res = await fetch(`${BASE}${path}:listCollectionIds`, {
    method: 'POST', headers: H, body: '{}',
  });
  if (!res.ok) return { error: `${res.status} ${await res.text()}` };
  return res.json();
}

const roots = await listCollectionIds('');
if (roots.error) { console.error('listCollectionIds falhou:', roots.error); process.exit(1); }
console.log('Collections raiz:', roots.collectionIds ?? []);

for (const col of roots.collectionIds ?? []) {
  const data = await listDocs(`/${col}?pageSize=15`);
  const docs = data.documents ?? [];
  console.log(`\n=== ${col} (${docs.length} docs) ===`);
  for (const doc of docs) {
    const { id, fields } = docSummary(doc);
    const path = doc.name.split('/documents/')[1];
    const fieldStr = Object.keys(fields).length ? JSON.stringify(fields).slice(0, 400) : '(sem campos)';
    console.log(`  ${id}: ${fieldStr}`);
    const subs = await listCollectionIds(`/${path}`);
    for (const sub of subs.collectionIds ?? []) {
      const subData = await listDocs(`/${path}/${sub}?pageSize=15`);
      const subDocs = subData.documents ?? [];
      console.log(`    └─ ${sub} (${subDocs.length} docs)`);
      for (const sd of subDocs) {
        const s = docSummary(sd);
        console.log(`       ${s.id}: ${JSON.stringify(s.fields).slice(0, 400)}`);
      }
    }
  }
}
console.log('\nDone.');
