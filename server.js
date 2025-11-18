import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { pool } from './db.js';

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

// health check
app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

// main search
app.get('/search', async (req, res) => {
  try {
    const zip = req.query.zip;
    const min_acres = Number(req.query.min_acres || 1);
    if (!zip) return res.status(400).json({ error: 'zip is required' });

    const q = `
      SELECT
        p.apn,
        p.site_address,
        p.acreage,
        p.land_value_assessed,
        p.improvement_value_assessed,
        f.event_type,
        f.sale_date,
        f.status AS foreclosure_status,
        l.open_instruments,
        l.est_outstanding_amount,
        z.zoning_code,
        z.max_du_per_acre,
        z.min_lot_size_sqft,
        z.notes
      FROM parcels p
      LEFT JOIN foreclosure_events f ON f.apn = p.apn AND f.status = 'active'
      LEFT JOIN parcel_outstanding_loans l ON l.apn = p.apn
      LEFT JOIN zoning_rules z ON z.jurisdiction = p.jurisdiction AND z.zoning_code = p.zoning_code
      WHERE p.zip = $1 AND (p.acreage IS NULL OR p.acreage >= $2)
      ORDER BY p.acreage DESC NULLS LAST
      LIMIT 500;
    `;
    const params = [zip, min_acres];
    const result = await pool.query(q, params);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'server error' });
  }
});

const PORT = Number(process.env.PORT || 4000);
// use plain quotes to avoid any funky backtick characters
console.log('API running on http://localhost:' + PORT);
app.listen(PORT);
