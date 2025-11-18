import fetch from 'node-fetch';
import pkg from 'pg';
const { Pool } = pkg;

const pool = new Pool({
  host: 'localhost',
  port: 5432,
  user: 'jonathanyarnold',
  database: 'redb'
});

const LAYER_BASE = 'https://gis.marinpublic.com/arcgis/rest/services/Base/Parcels/FeatureServer/0';

// find layer metadata to learn objectIdFieldName and confirm public access
async function getLayerInfo() {
  const res = await fetch(`${LAYER_BASE}?f=json`);
  if (!res.ok) throw new Error(`Layer info HTTP ${res.status}`);
  const info = await res.json();
  if (info.error) throw new Error(`Layer info error: ${JSON.stringify(info.error)}`);
  return info;
}

function esriPolyToGeoJSON(geom) {
  if (!geom || !geom.rings) return null;
  return { type: 'MultiPolygon', coordinates: [ geom.rings ] };
}

function guessApnField(fields) {
  const names = fields.map(f => f.name.toLowerCase());
  const candidates = [
    'apn', 'apn_num', 'apn13', 'parcel', 'parcelid', 'parcel_id', 'parcelno', 'assessor_parcel_number'
  ];
  for (const c of candidates) {
    const i = names.indexOf(c);
    if (i !== -1) return fields[i].name; // return original case
  }
  // fallback: first field that contains 'apn'
  const idx = names.findIndex(n => n.includes('apn'));
  return idx >= 0 ? fields[idx].name : null;
}

async function fetchChunk(objectIdField, lastId, pageSize) {
  const body = new URLSearchParams({
    where: `${objectIdField} > ${lastId}`,
    outFields: '*',
    orderByFields: `${objectIdField} ASC`,
    returnGeometry: 'true',
    outSR: '4326',
    resultRecordCount: String(pageSize),
    f: 'json'
  });
  const res = await fetch(`${LAYER_BASE}/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Query HTTP ${res.status}: ${t.slice(0,300)}`);
  }
  const data = await res.json();
  if (data.error) throw new Error(`ArcGIS error: ${JSON.stringify(data.error)}`);
  return data.features || [];
}

async function importAll() {
  await pool.query(`
    CREATE EXTENSION IF NOT EXISTS postgis;
    CREATE TABLE IF NOT EXISTS parcel_polygons (
      apn  TEXT PRIMARY KEY,
      geom GEOMETRY(MultiPolygon, 4326)
    );
    CREATE INDEX IF NOT EXISTS idx_parcel_polygons_geom ON parcel_polygons USING GIST(geom);
  `);

  const info = await getLayerInfo();
  const objectIdField = info.objectIdField || info.objectIdFieldName || 'OBJECTID';
  const apnField = guessApnField(info.fields || []) || 'APN';

  console.log('objectIdField =', objectIdField, '| apnField =', apnField);

  const pageSize = 1000;
  let lastId = -1;
  let total = 0;

  while (true) {
    const features = await fetchChunk(objectIdField, lastId, pageSize);
    if (features.length === 0) break;

    for (const f of features) {
      const attrs = f.attributes || {};
      const apnRaw = (attrs[apnField] ?? '').toString().trim();
      if (!apnRaw) { lastId = attrs[objectIdField]; continue; }

      const gj = esriPolyToGeoJSON(f.geometry);
      if (!gj) { lastId = attrs[objectIdField]; continue; }

      await pool.query(
        `INSERT INTO parcel_polygons(apn, geom)
         VALUES ($1, ST_SetSRID(ST_Multi(ST_GeomFromGeoJSON($2)), 4326))
         ON CONFLICT (apn) DO UPDATE SET geom = EXCLUDED.geom`,
        [apnRaw, JSON.stringify(gj)]
      );
      total++;
      lastId = attrs[objectIdField];
    }

    console.log(`Imported so far: ${total} (last ${objectIdField}=${lastId})`);
    if (features.length < pageSize) break; // finished
  }

  console.log('Done. Total polygons:', total);
}

importAll()
  .catch(e => { console.error(e); process.exit(1); })
  .finally(() => pool.end());
