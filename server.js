require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json({ limit: '5mb' }));
const PUBLIC_DIR = fs.existsSync(path.join(__dirname, 'public', 'index.html'))
  ? path.join(__dirname, 'public')
  : __dirname;
app.use(express.static(PUBLIC_DIR));

const PORT = process.env.PORT || 10000;
const DATA_DIR = fs.existsSync(path.join(__dirname, 'data', 'hsn_fta_catalog.json'))
  ? path.join(__dirname, 'data')
  : __dirname;
const CATALOG = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'hsn_fta_catalog.json'), 'utf8'));

const BUYERS_FILE = path.join(DATA_DIR, 'buyers_live.json');
const COO_FILE = path.join(DATA_DIR, 'coo_requests.json');
const ACTIVITY_FILE = path.join(DATA_DIR, 'activity_log.json');
const READINESS_FILE = path.join(DATA_DIR, 'readiness_assessments.json');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');

function readJson(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {}
  return fallback;
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function getIstDateStr(d = new Date()) {
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}
function getIstTimestamp(d = new Date()) {
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().replace('T', ' ').slice(0, 19) + ' IST';
}

function recordActivity({ action, category = 'PUBLIC', memberPhone = '', hsn = '', country = '', company = '', details = '', req = null }) {
  try {
    const list = readJson(ACTIVITY_FILE, []);
    const phone = cleanPhone10(memberPhone || req?.headers?.['x-member-phone'] || req?.body?.phone || '') || 'Guest';
    const ip = req ? String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim() : '';
    const entry = {
      id: `ACT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      timestamp: new Date().toISOString(),
      istTime: getIstTimestamp(),
      date: getIstDateStr(),
      category,
      action,
      memberPhone: phone,
      hsn: String(hsn || '').trim(),
      country: String(country || '').trim(),
      company: String(company || '').trim(),
      details: String(details || '').slice(0, 400),
      ip
    };
    list.unshift(entry);
    if (list.length > 5000) list.length = 5000;
    writeJson(ACTIVITY_FILE, list);
    return entry;
  } catch (_) {
    return null;
  }
}

function createDailyBackup(trigger = 'auto') {
  try {
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    const today = getIstDateStr();
    const customBuyers = readJson(BUYERS_FILE, []);
    const cooRequests = readJson(COO_FILE, []);
    const activityLogs = readJson(ACTIVITY_FILE, []);
    const readinessAssessments = readJson(READINESS_FILE, []);
    const todayLogs = activityLogs.filter((a) => a.date === today);
    const uniqueMembersToday = Array.from(new Set(todayLogs.map((a) => a.memberPhone).filter((p) => p && p !== 'Guest'))).length;
    const hsnCounts = {};
    todayLogs.forEach((a) => {
      if (a.hsn) hsnCounts[a.hsn] = (hsnCounts[a.hsn] || 0) + 1;
    });
    const topHsns = Object.entries(hsnCounts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([hsn, count]) => ({ hsn, count }));

    const snapshot = {
      date: today,
      generatedAt: new Date().toISOString(),
      generatedAtIst: getIstTimestamp(),
      trigger,
      summary: {
        totalCustomBuyers: customBuyers.length,
        totalCooRequests: cooRequests.length,
        totalReadinessAssessments: readinessAssessments.length,
        totalActivityEvents: activityLogs.length,
        todayActivityEvents: todayLogs.length,
        uniqueMembersToday,
        topHsns
      },
      customBuyers,
      cooRequests,
      readinessAssessments,
      activityLogs
    };
    const file = path.join(BACKUPS_DIR, `backup-${today}.json`);
    writeJson(file, snapshot);
    return snapshot;
  } catch (_) {
    return null;
  }
}

// In-memory OTP store
const otpStore = new Map();

function cleanPhone10(p) {
  const d = String(p || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
}

async function sendTwilioWhatsAppOtp(phone10, otp) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_WHATSAPP_FROM || 'whatsapp:+918601855549';
  const contentSid = process.env.TWILIO_OTP_CONTENT_SID;
  if (!sid || !token) return { sent: false, reason: 'twilio_not_configured' };

  const auth = 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64');
  const url = `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`;

  if (contentSid) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          From: from,
          To: `whatsapp:+91${phone10}`,
          ContentSid: contentSid,
          ContentVariables: JSON.stringify({ '1': otp })
        }).toString()
      });
      if (r.ok) return { sent: true, provider: 'twilio_auth_template' };
    } catch (_) {}
  }

  try {
    const r2 = await fetch(url, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        From: from,
        To: `whatsapp:+91${phone10}`,
        Body: `IIA Export Connect (IEFC): Your OTP verification code is ${otp}. Valid for 10 minutes.`
      }).toString()
    });
    if (r2.ok) return { sent: true, provider: 'twilio_whatsapp' };
  } catch (_) {}
  return { sent: false, reason: 'fallback_preview' };
}

// Health check
app.get('/api/health', (req, res) => {
  const customBuyers = readJson(BUYERS_FILE, []);
  const activityLogs = readJson(ACTIVITY_FILE, []);
  const readiness = readJson(READINESS_FILE, []);
  const backups = fs.existsSync(BACKUPS_DIR) ? fs.readdirSync(BACKUPS_DIR).filter((f) => f.endsWith('.json')) : [];
  res.json({
    ok: true,
    app: 'IIA Export Connect (IEFC) API',
    phase: 'Phase 3 Live (Export Readiness + Activity Audit Log + Daily Backups)',
    twilioConfigured: Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN),
    apolloConfigured: Boolean(process.env.APOLLO_API_KEY),
    gleifLive: true,
    freeEnrichmentLive: true,
    comtradeLive: true,
    phase3ComplianceLive: true,
    dailyBackupLive: true,
    hsnCount: CATALOG.hsnCatalog.length,
    ftaCount: CATALOG.ftas.length,
    customBuyersCount: customBuyers.length,
    activityEventsCount: activityLogs.length,
    readinessCount: readiness.length,
    backupsCount: backups.length
  });
});

// Public Activity Telemetry Endpoint (logs every public portal interaction in detail)
app.post('/api/activity/log', (req, res) => {
  const { action, category = 'PUBLIC', memberPhone = '', hsn = '', country = '', company = '', details = '' } = req.body || {};
  if (!action) return res.status(400).json({ ok: false, error: 'action is required' });
  const entry = recordActivity({ action, category, memberPhone, hsn, country, company, details, req });
  res.json({ ok: true, id: entry?.id || null });
});

// OTP Request & Verify
app.post('/api/auth/request-otp', async (req, res) => {
  const phone10 = cleanPhone10(req.body.phone);
  if (!phone10) return res.status(400).json({ error: 'Valid 10-digit Indian mobile number is required.' });
  const otp = String(Math.floor(1000 + Math.random() * 9000));
  otpStore.set(phone10, { otp, expiresAt: Date.now() + 10 * 60 * 1000 });
  const wa = await sendTwilioWhatsAppOtp(phone10, otp);
  recordActivity({ action: 'OTP_REQUESTED', category: 'AUTH', memberPhone: phone10, details: `Delivery: ${wa.sent ? wa.provider : 'preview'}`, req });
  res.json({
    ok: true,
    phone: phone10,
    deliveryMode: wa.sent ? wa.provider : 'preview',
    previewOtp: wa.sent ? undefined : otp,
    message: wa.sent
      ? `OTP sent to WhatsApp +91 ${phone10} via IIA Official (+91 86018 55549)`
      : `Preview Mode — enter OTP ${otp} below to sign in.`
  });
});

app.post('/api/auth/verify-otp', (req, res) => {
  const phone10 = cleanPhone10(req.body.phone);
  const code = String(req.body.otp || '').trim();
  const rec = otpStore.get(phone10);
  if (!rec || rec.expiresAt < Date.now() || rec.otp !== code) {
    return res.status(401).json({ error: 'Invalid or expired OTP.' });
  }
  otpStore.delete(phone10);
  recordActivity({ action: 'MEMBER_LOGIN', category: 'AUTH', memberPhone: phone10, details: 'Verified WhatsApp OTP login', req });
  res.json({ ok: true, token: `iia-exp-${phone10}-${Date.now()}`, phone: phone10 });
});

// Catalog (HSN + FTAs)
app.get('/api/catalog', (req, res) => {
  res.json({ ftas: CATALOG.ftas, hsnCatalog: CATALOG.hsnCatalog });
});

// Live UN Comtrade India Export Lookup for any 4/6-digit HSN
const comtradeCache = new Map();
let partnerMap = {
  36: 'Australia', 40: 'Austria', 56: 'Belgium', 76: 'Brazil', 120: 'Cameroon',
  124: 'Canada', 156: 'China', 208: 'Denmark', 251: 'France', 276: 'Germany',
  344: 'Hong Kong', 352: 'Iceland', 360: 'Indonesia', 372: 'Ireland', 376: 'Israel',
  380: 'Italy', 392: 'Japan', 404: 'Kenya', 410: 'South Korea', 414: 'Kuwait',
  458: 'Malaysia', 480: 'Mauritius', 484: 'Mexico', 504: 'Morocco', 524: 'Nepal',
  528: 'Netherlands', 554: 'New Zealand', 566: 'Nigeria', 579: 'Norway', 512: 'Oman',
  608: 'Philippines', 616: 'Poland', 634: 'Qatar', 643: 'Russia', 682: 'Saudi Arabia',
  702: 'Singapore', 704: 'Vietnam', 706: 'Somalia', 710: 'South Africa', 724: 'Spain',
  752: 'Sweden', 757: 'Switzerland', 764: 'Thailand', 784: 'United Arab Emirates',
  792: 'Turkey', 818: 'Egypt', 826: 'United Kingdom', 834: 'Tanzania', 842: 'USA',
  50: 'Bangladesh', 144: 'Sri Lanka', 96: 'Brunei', 116: 'Cambodia', 418: 'Laos', 104: 'Myanmar'
};
let partnerMapLoaded = false;

const PARTNER_FTA_MAP = {
  784: 'UAE CEPA',
  36: 'Australia ECTA',
  757: 'EFTA TEPA', 579: 'EFTA TEPA', 352: 'EFTA TEPA',
  392: 'Japan CEPA',
  410: 'South Korea CEPA',
  480: 'Mauritius CECPA',
  702: 'ASEAN AIFTA', 458: 'ASEAN AIFTA', 704: 'ASEAN AIFTA', 764: 'ASEAN AIFTA',
  360: 'ASEAN AIFTA', 608: 'ASEAN AIFTA', 96: 'ASEAN AIFTA', 116: 'ASEAN AIFTA',
  418: 'ASEAN AIFTA', 104: 'ASEAN AIFTA',
  50: 'SAFTA', 144: 'SAFTA', 524: 'SAFTA'
};

async function ensurePartnerMap() {
  if (partnerMapLoaded) return;
  try {
    const r = await fetch('https://comtradeapi.un.org/files/v1/app/reference/partnerAreas.json', {
      signal: AbortSignal.timeout(8000)
    });
    if (r.ok) {
      const json = await r.json();
      for (const item of json.results || []) {
        const code = Number(item.id);
        if (code && item.text) partnerMap[code] = item.text;
      }
      partnerMapLoaded = true;
    }
  } catch (_) {}
}

const COUNTRY_FTA_BY_NAME = {
  'United Arab Emirates': 'UAE CEPA',
  'Australia': 'Australia ECTA',
  'Switzerland': 'EFTA TEPA', 'Norway': 'EFTA TEPA', 'Iceland': 'EFTA TEPA', 'Liechtenstein': 'EFTA TEPA',
  'Japan': 'Japan CEPA',
  'South Korea': 'South Korea CEPA',
  'Mauritius': 'Mauritius CECPA',
  'Singapore': 'ASEAN AIFTA', 'Malaysia': 'ASEAN AIFTA', 'Vietnam': 'ASEAN AIFTA', 'Thailand': 'ASEAN AIFTA',
  'Indonesia': 'ASEAN AIFTA', 'Philippines': 'ASEAN AIFTA', 'Brunei': 'ASEAN AIFTA', 'Cambodia': 'ASEAN AIFTA',
  'Laos': 'ASEAN AIFTA', 'Myanmar': 'ASEAN AIFTA', 'Burma': 'ASEAN AIFTA',
  'Bangladesh': 'SAFTA', 'Sri Lanka': 'SAFTA', 'Nepal': 'SAFTA', 'Bhutan': 'SAFTA', 'Maldives': 'SAFTA'
};

function getHsSection(hsn) {
  const ch = Number(String(hsn).slice(0, 2));
  if (ch <= 5) return '01';
  if (ch <= 14) return '02';
  if (ch === 15) return '03';
  if (ch <= 24) return '04';
  if (ch <= 27) return '05';
  if (ch <= 38) return '06';
  if (ch <= 40) return '07';
  if (ch <= 43) return '08';
  if (ch <= 46) return '09';
  if (ch <= 49) return '10';
  if (ch <= 63) return '11';
  if (ch <= 67) return '12';
  if (ch <= 70) return '13';
  if (ch === 71) return '14';
  if (ch <= 83) return '15';
  if (ch <= 85) return '16';
  if (ch <= 89) return '17';
  if (ch <= 92) return '18';
  if (ch === 93) return '19';
  if (ch <= 96) return '20';
  return '21';
}

async function fetchOecComtrade(hsn) {
  const clean = String(hsn).replace(/\D/g, '');
  const level = clean.length >= 6 ? 'HS6' : 'HS4';
  const code = clean.length >= 6 ? clean.slice(0, 6) : clean.slice(0, 4);
  const oecCode = `${getHsSection(code)}${code}`;

  for (const year of ['2024', '2023']) {
    const url = `https://api-v2.oec.world/tesseract/data.jsonrecords?cube=trade_i_baci_a_22&drilldowns=Importer+Country,${level},Year&measures=Trade+Value,Quantity&Exporter+Country=asind&${level}=${oecCode}&Year=${year}`;
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': 'IIA-Export-Connect/1.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(10000)
      });
      if (!r.ok) continue;
      const json = await r.json();
      const data = Array.isArray(json.data) ? json.data : [];
      if (!data.length) continue;

      const productTitle = data[0][level] || null;
      const partners = data.filter((d) => Number(d['Trade Value']) > 0);
      const totalVal = partners.reduce((s, d) => s + (Number(d['Trade Value']) || 0), 0);
      const rows = partners
        .sort((a, b) => (Number(b['Trade Value']) || 0) - (Number(a['Trade Value']) || 0))
        .slice(0, 12)
        .map((d) => {
          const name = d['Importer Country'] || 'Unknown';
          const val = Number(d['Trade Value']) || 0;
          const qty = d['Quantity'] != null ? Number(d['Quantity']) : null;
          return {
            partnerCode: d['Importer Country ID'] || '',
            partnerName: name,
            ftaName: COUNTRY_FTA_BY_NAME[name] || null,
            period: String(d.Year || year),
            valueUsdM: Number((val / 1e6).toFixed(2)),
            sharePct: totalVal > 0 ? Number(((val / totalVal) * 100).toFixed(1)) : null,
            netWgtTonnes: qty != null ? Number(qty.toFixed(1)) : null
          };
        });
      return {
        hsn: code,
        productTitle,
        period: year,
        totalPartners: partners.length,
        totalIndiaExportUsdM: Number((totalVal / 1e6).toFixed(2)),
        source: 'UN Comtrade BACI Live API',
        liveRows: rows
      };
    } catch (_) {}
  }
  return null;
}

async function fetchComtradeYear(hsn, year) {
  const url = `https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode=699&period=${year}&cmdCode=${hsn}&flowCode=X&partner2Code=0&customsCode=C00&motCode=0`;
  const r = await fetch(url, {
    headers: { 'User-Agent': 'IIA-Export-Connect/1.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(8000)
  });
  if (!r.ok) return null;
  const json = await r.json();
  return Array.isArray(json.data) ? json.data : [];
}

app.get('/api/comtrade/:hsn', async (req, res) => {
  const hsn = String(req.params.hsn || '').replace(/\D/g, '').slice(0, 6);
  if (hsn.length < 4) return res.status(400).json({ error: 'Enter at least a 4-digit HSN code.' });
  recordActivity({ action: 'COMTRADE_LOOKUP', category: 'HSN_DATA', hsn, details: `Live UN Comtrade lookup for HSN ${hsn}`, req });

  const cached = comtradeCache.get(hsn);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json(cached.payload);
  }

  const localMatch = CATALOG.hsnCatalog.find((h) => hsn.startsWith(h.hsn) || h.hsn.startsWith(hsn));

  // Primary: UN Comtrade BACI Live API (fast, covers all 5,000+ 4-digit & 6-digit HSN codes with 2024 data)
  const oec = await fetchOecComtrade(hsn);
  if (oec && oec.liveRows.length) {
    const payload = { ...oec, localMatch: localMatch || null };
    comtradeCache.set(hsn, { payload, expiresAt: Date.now() + 6 * 60 * 60 * 1000 });
    return res.json(payload);
  }

  // Fallback: UN Comtrade Direct Preview API
  try {
    await ensurePartnerMap();
    let periodUsed = '2024';
    let data = await fetchComtradeYear(hsn, '2024');
    if (!data || !data.length) {
      periodUsed = '2023';
      data = await fetchComtradeYear(hsn, '2023');
    }
    if (data && data.length) {
      const worldRow = data.find((d) => Number(d.partnerCode) === 0);
      const partners = data.filter((d) => Number(d.partnerCode) > 0 && Number(d.primaryValue) > 0);
      const totalVal = worldRow?.primaryValue || partners.reduce((s, d) => s + (Number(d.primaryValue) || 0), 0);
      const rows = partners
        .sort((a, b) => (b.primaryValue || 0) - (a.primaryValue || 0))
        .slice(0, 12)
        .map((d) => {
          const pCode = Number(d.partnerCode);
          const val = Number(d.primaryValue) || 0;
          return {
            partnerCode: pCode,
            partnerName: partnerMap[pCode] || `Partner #${pCode}`,
            ftaName: PARTNER_FTA_MAP[pCode] || null,
            period: d.period || periodUsed,
            valueUsdM: Number((val / 1e6).toFixed(2)),
            sharePct: totalVal > 0 ? Number(((val / totalVal) * 100).toFixed(1)) : null,
            netWgtTonnes: d.netWgt ? Number((Number(d.netWgt) / 1000).toFixed(1)) : null
          };
        });
      const payload = {
        hsn,
        period: periodUsed,
        totalPartners: partners.length,
        totalIndiaExportUsdM: Number((totalVal / 1e6).toFixed(2)),
        source: 'UN Comtrade Live API',
        liveRows: rows,
        localMatch: localMatch || null
      };
      comtradeCache.set(hsn, { payload, expiresAt: Date.now() + 6 * 60 * 60 * 1000 });
      return res.json(payload);
    }
  } catch (_) {}

  return res.json({
    hsn,
    source: localMatch ? 'IIA Curated Trade Database' : 'Reference Lookup',
    liveRows: [],
    localMatch: localMatch || null
  });
});

// FTA Duty Savings Calculator
app.post('/api/fta/calculate', (req, res) => {
  const { hsn, ftaCode, fobUsd = 50000 } = req.body;
  const item = CATALOG.hsnCatalog.find((h) => h.hsn === String(hsn).slice(0, 4)) || CATALOG.hsnCatalog[0];
  const fta = CATALOG.ftas.find((f) => f.code === ftaCode) || CATALOG.ftas[0];
  const rate = (item.ftaRates && item.ftaRates[fta.code]) || { mfnDuty: 5.0, ftaDuty: 0.0, rule: fta.rulesOfOrigin };

  const fob = Math.max(100, Number(fobUsd) || 50000);
  const mfnCost = (fob * rate.mfnDuty) / 100;
  const ftaCost = (fob * rate.ftaDuty) / 100;
  const dutySavedUsd = Number((mfnCost - ftaCost).toFixed(2));
  const rodtepBenefitUsd = Number(((fob * (item.rodtepPct || 1.2)) / 100).toFixed(2));
  const drawbackBenefitUsd = Number(((fob * (item.drawbackPct || 1.5)) / 100).toFixed(2));

  res.json({
    hsn: item.hsn,
    title: item.title,
    ftaName: fta.name,
    cooType: fta.cooType,
    mfnDutyPct: rate.mfnDuty,
    ftaDutyPct: rate.ftaDuty,
    ruleOfOrigin: rate.rule,
    fobUsd: fob,
    dutySavedUsd,
    rodtepBenefitUsd,
    drawbackBenefitUsd,
    totalExportAdvantageUsd: Number((dutySavedUsd + rodtepBenefitUsd + drawbackBenefitUsd).toFixed(2))
  });
});

// Foreign Buyer Leads + Bulk CSV Upload (IEFC Admin)
app.get('/api/buyers', (req, res) => {
  const custom = readJson(BUYERS_FILE, []);
  const all = [...custom, ...CATALOG.seedBuyers];
  const { hsn = '', country = '', fta = '' } = req.query;
  const filtered = all.filter((b) => {
    const mHsn = !hsn || String(b.hsn).includes(hsn) || String(b.productNeed || '').toLowerCase().includes(hsn.toLowerCase());
    const mCountry = !country || String(b.country || '').toLowerCase().includes(country.toLowerCase());
    const mFta = !fta || b.fta === fta;
    return mHsn && mCountry && mFta;
  });
  res.json({ count: filtered.length, buyers: filtered });
});

const ADMIN_PASSCODE = process.env.ADMIN_PASSCODE || 'IIAHO2026';
function requireAdmin(req, res, next) {
  const code = String(req.headers['x-admin-passcode'] || req.query.passcode || req.body?.passcode || '').trim();
  if (code !== ADMIN_PASSCODE) {
    return res.status(401).json({ ok: false, error: 'Invalid IEFC Admin passcode.' });
  }
  next();
}

app.post('/api/admin/login', (req, res) => {
  const code = String(req.body?.passcode || '').trim();
  if (code !== ADMIN_PASSCODE) {
    return res.status(401).json({ ok: false, error: 'Invalid passcode. Please check with IIA HO.' });
  }
  res.json({ ok: true, role: 'IEFC_ADMIN' });
});

app.post('/api/admin/buyers/bulk', requireAdmin, (req, res) => {
  const incoming = Array.isArray(req.body.buyers) ? req.body.buyers : [];
  if (!incoming.length) return res.status(400).json({ error: 'Provide a non-empty buyers array.' });
  const existing = readJson(BUYERS_FILE, []);
  const existingKeys = new Set(
    existing.map((b) => `${String(b.company || '').toLowerCase().trim()}|${String(b.country || '').toLowerCase().trim()}|${String(b.hsn || '').trim()}`)
  );
  let skippedDuplicates = 0;
  const stamped = [];
  incoming.forEach((b, i) => {
    const company = String(b.company || '').trim() || 'Overseas Importer';
    const country = String(b.country || '').trim() || 'United Arab Emirates';
    const hsn = String(b.hsn || '').replace(/\D/g, '').slice(0, 8);
    const key = `${company.toLowerCase()}|${country.toLowerCase()}|${hsn}`;
    if (existingKeys.has(key)) {
      skippedDuplicates++;
      return;
    }
    existingKeys.add(key);
    const iso2 = COUNTRY_NAME_TO_ISO2[country] || '';
    const inferredFta = b.fta && b.fta !== 'AUTO' ? b.fta : (ISO2_TO_FTA[iso2] || 'MFN');
    stamped.push({
      id: `IEFC-${Date.now()}-${i + 1}`,
      company,
      country,
      city: String(b.city || '').trim(),
      hsn: hsn || 'Export',
      productNeed: String(b.productNeed || '').trim(),
      fta: inferredFta,
      annualImportUsd: String(b.annualImportUsd || 'Verified Importer').trim(),
      contactName: String(b.contactName || 'Procurement Team').trim(),
      email: String(b.email || '').trim(),
      website: String(b.website || '').trim(),
      linkedin: String(b.linkedin || '').trim(),
      source: String(b.source || 'IIA IEFC Bulk Upload').trim(),
      verified: true
    });
  });
  const merged = [...stamped, ...existing];
  writeJson(BUYERS_FILE, merged);
  res.json({ ok: true, added: stamped.length, skippedDuplicates, totalCustom: merged.length });
});

app.post('/api/buyers/save', (req, res) => {
  const b = req.body || {};
  const company = String(b.company || '').trim();
  if (!company) return res.status(400).json({ error: 'Company name is required.' });
  const existing = readJson(BUYERS_FILE, []);
  const idx = existing.findIndex(
    (x) => x.id === b.id || (x.company.toLowerCase() === company.toLowerCase() && String(x.country || '').toLowerCase() === String(b.country || '').toLowerCase())
  );
  const country = String(b.country || 'United Arab Emirates').trim();
  const iso2 = COUNTRY_NAME_TO_ISO2[country] || '';
  const record = {
    id: b.id || `IEFC-SAVE-${Date.now()}`,
    company,
    country,
    city: String(b.city || '').trim(),
    hsn: String(b.hsn || 'Export').replace(/\D/g, '').slice(0, 8) || 'Export',
    productNeed: String(b.productNeed || '').trim(),
    fta: b.fta || ISO2_TO_FTA[iso2] || 'MFN',
    annualImportUsd: String(b.annualImportUsd || 'Verified Importer').trim(),
    contactName: String(b.contactName || 'Procurement / Import Desk').trim(),
    email: String(b.email || '').trim(),
    website: String(b.website || '').trim(),
    linkedin: String(b.linkedin || '').trim(),
    source: String(b.source || 'IIA Saved Buyer Directory').trim(),
    verified: true
  };
  if (idx >= 0) {
    existing[idx] = { ...existing[idx], ...record };
  } else {
    existing.unshift(record);
  }
  writeJson(BUYERS_FILE, existing);
  recordActivity({ action: 'BUYER_SAVED', category: 'BUYERS', hsn: record.hsn, country: record.country, company: record.company, details: `Saved to IIA Buyer Directory (${record.fta})`, req });
  createDailyBackup('buyer_save');
  res.json({ ok: true, saved: record, totalCustom: existing.length });
});

// Live Real Global Foreign Buyer Discovery via GLEIF Official Legal Entity Registry (2.5M+ verified global companies)
const gleifCache = new Map();
const COUNTRY_NAME_TO_ISO2 = {
  'United Arab Emirates': 'AE', 'United States': 'US', 'Germany': 'DE', 'United Kingdom': 'GB',
  'Australia': 'AU', 'Switzerland': 'CH', 'Japan': 'JP', 'South Korea': 'KR', 'France': 'FR',
  'Netherlands': 'NL', 'Singapore': 'SG', 'Malaysia': 'MY', 'Canada': 'CA', 'Italy': 'IT',
  'Spain': 'ES', 'Belgium': 'BE', 'Sweden': 'SE', 'Saudi Arabia': 'SA', 'Mauritius': 'MU',
  'Norway': 'NO', 'Vietnam': 'VN', 'Thailand': 'TH', 'Indonesia': 'ID'
};
const ISO2_TO_COUNTRY = Object.fromEntries(Object.entries(COUNTRY_NAME_TO_ISO2).map(([k, v]) => [v, k]));
const ISO2_TO_FTA = {
  AE: 'UAE_CEPA', AU: 'AUS_ECTA', CH: 'EFTA_TEPA', NO: 'EFTA_TEPA', IS: 'EFTA_TEPA',
  JP: 'JAPAN_CEPA', KR: 'KOREA_CEPA', MU: 'MAURITIUS_CECPA',
  SG: 'ASEAN_AIFTA', MY: 'ASEAN_AIFTA', VN: 'ASEAN_AIFTA', TH: 'ASEAN_AIFTA', ID: 'ASEAN_AIFTA', PH: 'ASEAN_AIFTA'
};
const HSN_TO_BUYER_KEYWORD = {
  '6402': 'footwear', '6403': 'footwear', '6404': 'footwear', '6405': 'footwear',
  '3919': 'packaging', '4819': 'packaging', '3923': 'packaging', '3920': 'plastics',
  '4016': 'rubber', '4011': 'rubber', '4009': 'rubber',
  '4201': 'leather', '4202': 'leather', '4203': 'leather', '4107': 'leather',
  '7318': 'fasteners', '7326': 'steel', '8708': 'automotive', '8483': 'engineering',
  '8537': 'electrical', '8504': 'electrical', '8544': 'cables',
  '5701': 'carpets', '5702': 'carpets', '5703': 'carpets',
  '6109': 'apparel', '6205': 'apparel', '6302': 'textiles', '5208': 'textiles',
  '7419': 'brass', '8306': 'handicrafts', '9506': 'sports', '7013': 'glass',
  '6911': 'ceramics', '4420': 'furniture', '9403': 'furniture',
  '2001': 'foods', '0910': 'spices', '1006': 'rice', '3004': 'pharma', '2942': 'chemicals'
};

app.get('/api/buyers/discover-live', async (req, res) => {
  const rawQ = String(req.query.q || 'footwear').trim();
  const countryName = String(req.query.country || '').trim();
  const page = Math.max(1, Math.min(20, Number(req.query.page) || 1));
  const hsnDigits = rawQ.replace(/\D/g, '').slice(0, 6);
  recordActivity({ action: 'BUYER_LIVE_SEARCH', category: 'BUYERS', hsn: hsnDigits, country: countryName || 'Top 15 Markets', details: `Query="${rawQ}", Page=${page}`, req });
  const hsn4 = hsnDigits.slice(0, 4);

  let keyword = rawQ;
  if (hsn4 && HSN_TO_BUYER_KEYWORD[hsn4]) {
    keyword = HSN_TO_BUYER_KEYWORD[hsn4];
  } else if (hsn4) {
    const cat = CATALOG.hsnCatalog.find((h) => h.hsn === hsn4);
    keyword = cat ? cat.title.split(/[,&]/)[0].trim().split(/\s+/).slice(0, 2).join(' ') : rawQ;
  }

  const iso2 = COUNTRY_NAME_TO_ISO2[countryName] || '';
  const cacheKey = `${keyword.toLowerCase()}|${iso2}|p${page}`;
  const cached = gleifCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json(cached.payload);
  }

  const countryFilter = iso2
    ? `&filter[entity.legalAddress.country]=${iso2}`
    : `&filter[entity.legalAddress.country]=US,DE,GB,AU,AE,FR,NL,CH,JP,SG,CA,IT,ES,BE,SE`;

  const url = `https://api.gleif.org/api/v1/lei-records?filter[fulltext]=${encodeURIComponent(keyword)}&filter[entity.status]=ACTIVE${countryFilter}&page[size]=25&page[number]=${page}`;

  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'IIA-Export-Connect/1.0', Accept: 'application/vnd.api+json' },
      signal: AbortSignal.timeout(12000)
    });
    if (!r.ok) return res.status(502).json({ ok: false, error: `GLEIF registry returned HTTP ${r.status}`, buyers: [] });
    const json = await r.json();
    const totalGlobal = json.meta?.pagination?.total || 0;
    const buyers = (json.data || [])
      .map((rec) => {
        const e = rec.attributes?.entity || {};
        const name = e.legalName?.name || '';
        const addr = e.legalAddress || {};
        const cCode = addr.country || '';
        if (!name || cCode === 'IN' || /pension|trustee|fund|holding/i.test(name)) return null;
        const cFull = ISO2_TO_COUNTRY[cCode] || cCode;
        return {
          id: `LEI-${rec.id}`,
          lei: rec.id,
          company: name,
          country: cFull,
          city: addr.city || '',
          hsn: hsnDigits || 'Export',
          productNeed: `${keyword} (${hsnDigits ? 'HSN ' + hsnDigits : 'Active Importer/Distributor'})`,
          fta: ISO2_TO_FTA[cCode] || 'MFN',
          annualImportUsd: 'Verified Active Entity (LEI)',
          contactName: 'Procurement / Import Desk',
          email: '',
          source: `GLEIF Global Registry (LEI: ${rec.id})`,
          verified: true,
          liveRegistry: true
        };
      })
      .filter(Boolean);

    const payload = {
      ok: true,
      keyword,
      hsn: hsnDigits || null,
      country: countryName || 'Top 15 Export Markets',
      page,
      hasMore: totalGlobal > page * 25,
      totalGlobal,
      count: buyers.length,
      buyers
    };
    gleifCache.set(cacheKey, { payload, expiresAt: Date.now() + 6 * 60 * 60 * 1000 });
    return res.json(payload);
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message || 'Live buyer discovery failed', buyers: [] });
  }
});

// Phase 2 Free Live Company Website & Public Procurement Email Finder (Zero API Key Required)
const freeEnrichCache = new Map();
function cleanCompanyNameForLookup(name) {
  return String(name || '')
    .replace(/\b(pty\.?\s*ltd\.?|private\s+limited|pvt\.?\s*ltd\.?|limited|ltd\.?|inc\.?|incorporated|corp\.?|corporation|llc|l\.l\.c\.?|gmbh|b\.v\.?|n\.v\.?|k\.k\.?|a\.g\.?|ag|s\.a\.?|s\.r\.l\.?|ab|co\.?)\b/gi, '')
    .replace(/[.,()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractPublicEmails(html, domain) {
  const matches = String(html || '').match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
  const bad = /(noreply|no-reply|donotreply|example\.com|sentry|wixpress|schema\.org|\.png|\.jpg|\.svg|\.webp|privacy@|gdpr@|abuse@|postmaster@|webmaster@)/i;
  const unique = [];
  const seen = new Set();
  for (const raw of matches) {
    const e = raw.toLowerCase().trim();
    if (seen.has(e) || bad.test(e) || e.length > 75) continue;
    seen.add(e);
    unique.push(e);
  }
  const priority = /(procurement|purchasing|sourcing|import|buying|supply|vendor|buyer|trade|sales|contact|info|enquir)/i;
  unique.sort((a, b) => {
    const aDom = domain && a.endsWith('@' + domain) ? 2 : 0;
    const bDom = domain && b.endsWith('@' + domain) ? 2 : 0;
    const aPri = priority.test(a) ? 1 : 0;
    const bPri = priority.test(b) ? 1 : 0;
    return (bDom + bPri) - (aDom + aPri);
  });
  return unique.slice(0, 5);
}

app.post('/api/buyers/enrich-free', async (req, res) => {
  const company = String(req.body?.company || '').trim();
  const country = String(req.body?.country || '').trim();
  const inputDomain = String(req.body?.domain || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (!company && !inputDomain) {
    return res.status(400).json({ ok: false, error: 'Company name or domain is required.' });
  }

  const cacheKey = `${company.toLowerCase()}|${inputDomain.toLowerCase()}`;
  const cached = freeEnrichCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json(cached.payload);
  }

  const cleanName = cleanCompanyNameForLookup(company);
  let domain = inputDomain;
  let logo = '';
  let matchedName = company;

  if (!domain && cleanName) {
    const candidates = [
      cleanName,
      cleanName.replace(/\b(trading|imports?|exports?|supplies|enterprises?|industries|international|global|worldwide|group|holdings?|logistics|distribution|distributors?|footwear|packaging|rubber|leather|hardware|systems?)\b/gi, '').replace(/\s+/g, ' ').trim()
    ].filter((v, idx, arr) => v && v.length >= 3 && arr.indexOf(v) === idx);
    for (const qName of candidates) {
      try {
        const r = await fetch(`https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(qName)}`, {
          headers: { 'User-Agent': 'IIA-Export-Connect/1.0' },
          signal: AbortSignal.timeout(6000)
        });
        if (r.ok) {
          const list = await r.json();
          if (Array.isArray(list) && list.length) {
            domain = list[0].domain || '';
            logo = list[0].logo || '';
            matchedName = list[0].name || company;
            if (domain) break;
          }
        }
      } catch (_) {}
    }
  }

  let verifiedEmails = [];
  let contactUrl = '';
  if (domain) {
    const urlsToTry = [`https://${domain}`, `https://${domain}/contact`, `https://${domain}/contact-us`];
    for (const u of urlsToTry) {
      try {
        const r = await fetch(u, {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; IIA-Export-Connect/1.0)' },
          redirect: 'follow',
          signal: AbortSignal.timeout(4500)
        });
        if (!r.ok) continue;
        const ct = r.headers.get('content-type') || '';
        if (!ct.includes('text/html')) continue;
        const text = (await r.text()).slice(0, 180000);
        const found = extractPublicEmails(text, domain);
        if (found.length) {
          verifiedEmails = Array.from(new Set([...verifiedEmails, ...found])).slice(0, 5);
          if (!contactUrl) contactUrl = u;
        }
        if (verifiedEmails.length >= 2) break;
      } catch (_) {}
    }
  }

  const suggestedPatterns = domain
    ? [`procurement@${domain}`, `purchasing@${domain}`, `info@${domain}`]
    : [];

  const payload = {
    ok: true,
    company,
    matchedName,
    domain: domain || null,
    website: domain ? `https://${domain}` : null,
    contactUrl: contactUrl || (domain ? `https://${domain}` : null),
    logo: logo || null,
    verifiedEmails,
    primaryEmail: verifiedEmails[0] || '',
    suggestedPatterns,
    importYetiUrl: `https://www.importyeti.com/search?q=${encodeURIComponent(cleanName || company)}`,
    linkedinUrl: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`"${cleanName || company}" ("Procurement" OR "Import" OR "Sourcing" OR "Buyer")`)}`
  };
  freeEnrichCache.set(cacheKey, { payload, expiresAt: Date.now() + 12 * 60 * 60 * 1000 });
  recordActivity({ action: 'BUYER_ENRICH_FREE', category: 'BUYERS', country, company, details: `Domain: ${domain || 'none'} | Public emails: ${verifiedEmails.length}`, req });
  return res.json(payload);
});

// Apollo.io Live Foreign Buyer Contact Enrichment (Supports both Per-Company & HSN/Country Search)
app.post('/api/buyers/enrich-apollo', async (req, res) => {
  const apiKey = process.env.APOLLO_API_KEY;
  const { hsn = '', product = '', country = 'United Arab Emirates', company = '', domain = '' } = req.body || {};
  if (!apiKey) {
    return res.json({
      ok: false,
      configured: false,
      message: 'Apollo.io API key not configured yet on Render. Add APOLLO_API_KEY in Render Environment Variables to unlock verified direct Procurement Manager emails — or use the free "🔍 Find Website & Email" button on each buyer card right now!'
    });
  }
  try {
    const bodyPayload = {
      person_titles: ['Procurement Manager', 'Import Manager', 'Head of Sourcing', 'Purchasing Director', 'Buyer', 'Supply Chain Manager'],
      page: 1,
      per_page: company ? 5 : 10
    };
    if (domain) {
      bodyPayload.q_organization_domains = domain;
    } else if (company) {
      bodyPayload.q_keywords = cleanCompanyNameForLookup(company);
    } else {
      bodyPayload.q_keywords = `${product || 'import'} ${hsn}`.trim();
      if (country) bodyPayload.organization_locations = [country];
    }

    const r = await fetch('https://api.apollo.io/v1/mixed_people/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache', 'X-Api-Key': apiKey },
      body: JSON.stringify(bodyPayload),
      signal: AbortSignal.timeout(12000)
    });
    if (!r.ok) return res.status(502).json({ ok: false, configured: true, message: `Apollo API returned HTTP ${r.status}` });
    const data = await r.json();
    const iso2 = COUNTRY_NAME_TO_ISO2[country] || '';
    const leads = (data.people || []).map((p, idx) => ({
      id: `APOLLO-${Date.now()}-${idx}`,
      company: p.organization?.name || company || 'Overseas Importer',
      country: p.country || country,
      city: p.city || p.organization?.city || '',
      hsn: String(hsn || '').replace(/\D/g, '').slice(0, 8) || 'Export',
      productNeed: product || (company ? `Verified Procurement Contact at ${company}` : `HSN ${hsn} Imports`),
      fta: ISO2_TO_FTA[iso2] || 'MFN',
      annualImportUsd: 'Apollo Verified Lead',
      contactName: `${p.name || 'Procurement Lead'}${p.title ? ' (' + p.title + ')' : ''}`,
      email: p.email || '',
      website: p.organization?.website_url || (domain ? `https://${domain}` : ''),
      linkedin: p.linkedin_url || '',
      source: 'Apollo.io Live Enrichment',
      verified: true
    }));
    return res.json({ ok: true, configured: true, count: leads.length, buyers: leads });
  } catch (e) {
    return res.status(500).json({ ok: false, configured: true, message: e.message || 'Apollo enrichment failed' });
  }
});

// IIA Certificate of Origin (COO) Requests
app.get('/api/coo', (req, res) => {
  res.json({ requests: readJson(COO_FILE, []) });
});

app.post('/api/coo/request', (req, res) => {
  const { companyName, iecCode, gstin, phone, hsn, destinationCountry, ftaCode, invoiceValueUsd } = req.body;
  if (!companyName || !hsn || !destinationCountry) {
    return res.status(400).json({ error: 'companyName, hsn, and destinationCountry are required.' });
  }
  const list = readJson(COO_FILE, []);
  const item = {
    refNo: `IIA-COO-${String(Date.now()).slice(-6)}`,
    companyName,
    iecCode: iecCode || '',
    gstin: gstin || '',
    phone: cleanPhone10(phone),
    hsn,
    destinationCountry,
    ftaCode: ftaCode || 'NON_PREFERENTIAL',
    invoiceValueUsd: Number(invoiceValueUsd) || 0,
    status: 'Submitted to IIA IEFC / COO Desk (Lucknow HO)',
    createdAt: new Date().toISOString()
  };
  list.unshift(item);
  writeJson(COO_FILE, list);
  recordActivity({ action: 'COO_SUBMITTED', category: 'COO', memberPhone: item.phone, hsn: item.hsn, country: item.destinationCountry, company: item.companyName, details: `Ref ${item.refNo} | ${item.ftaCode} | FOB $${item.invoiceValueUsd}`, req });
  createDailyBackup('coo_submit');
  res.json({ ok: true, request: item });
});

// Commercial FTA Export Pitch Generator
app.post('/api/pitch/generate', (req, res) => {
  const { exporterCompany, senderName, buyerCompany, buyerContact, buyerCountry, hsn, productName, ftaName, mfnDutyPct = 5, ftaDutyPct = 0 } = req.body;
  const co = exporterCompany || '[Your Company Name]';
  const fta = ftaName || 'India Bilateral FTA';
  const delta = Number((Number(mfnDutyPct) - Number(ftaDutyPct)).toFixed(1));
  const firstName = String(buyerContact || '').split('(')[0].trim().split(/\s+/)[0] || 'Procurement Team';
  const subject = `Cutting landed cost on HSN ${hsn} by ${delta}% under ${fta} — ${co}`;
  const body =
    `Hi ${firstName},\n\n` +
    `I came across ${buyerCompany || 'your company'}'s active sourcing in ${buyerCountry || 'your market'} for ${productName || 'industrial products'} (HSN ${hsn}).\n\n` +
    `If you currently import this category from a non-FTA origin at the standard ${mfnDutyPct}% MFN tariff, qualifying your shipments from India under ${fta} reduces import duty to ${ftaDutyPct}% — an immediate ${delta}% landed-cost saving before commercial price negotiation.\n\n` +
    `At ${co} (India), we manufacture export-grade HSN ${hsn} lines directly in-house:\n` +
    `• Seamless Customs Clearance: Full ${fta} origin compliance backed by an official Preferential Certificate of Origin (COO) issued through the Indian Industries Association (IIA).\n` +
    `• Factory-Direct Quality & OEM Packing: Consistent batch QC, custom branding, and export-grade palletization.\n` +
    `• Commercial Flexibility: Trial-order MOQs with 18–25 day dispatch from JNPT / Mundra.\n\n` +
    `If you share your current spec sheet or one benchmark SKU, I will prepare a side-by-side FOB/CIF landed-cost comparison within 24 hours.\n\n` +
    `Best regards,\n${senderName || '[Your Name, Export Desk]'}\n${co} | India\nMember — Indian Industries Association (IIA Export Facilitation Centre)`;
  res.json({ subject, body });
});

app.delete('/api/admin/buyers/:id', requireAdmin, (req, res) => {
  const id = String(req.params.id || '').trim();
  const existing = readJson(BUYERS_FILE, []);
  const next = existing.filter((b) => b.id !== id);
  writeJson(BUYERS_FILE, next);
  res.json({ ok: true, removed: existing.length - next.length, totalCustom: next.length });
});

app.patch('/api/admin/coo/:refNo', requireAdmin, (req, res) => {
  const refNo = String(req.params.refNo || '').trim();
  const status = String(req.body?.status || '').trim();
  if (!status) return res.status(400).json({ ok: false, error: 'Status is required.' });
  const list = readJson(COO_FILE, []);
  const idx = list.findIndex((r) => r.refNo === refNo);
  if (idx < 0) return res.status(404).json({ ok: false, error: 'COO request not found.' });
  list[idx].status = status;
  list[idx].updatedAt = new Date().toISOString();
  writeJson(COO_FILE, list);
  res.json({ ok: true, request: list[idx] });
});

// Phase 3: Export Readiness, Compliance Assistant & MYIIA Integration
const COMPLIANCE_PILLARS = [
  { id: 'iec', code: 'IEC', title: '1. Import Export Code (IEC) — DGFT', authority: 'DGFT (dgft.gov.in)', cost: '₹500 Govt Fee', timeline: '1–2 Days (Instant e-IEC)', summary: 'Mandatory 10-digit PAN-based registration required before your first export invoice or customs shipping bill. Must be renewed/updated annually between April–June.', url: 'https://www.dgft.gov.in/' },
  { id: 'adcode', code: 'AD_CODE', title: '2. Bank AD Code & Port Registration (ICEGATE)', authority: 'Customs / ICEGATE', cost: 'Free (Bank Letter)', timeline: '2–4 Working Days', summary: 'Obtain a 14-digit Authorized Dealer (AD) Code letter from your current account bank and register it once on ICEGATE for the port (e.g., JNPT, Mundra, ICD Kanpur/Dadri) so Shipping Bills & Drawback credit automatically.', url: 'https://www.icegate.gov.in/' },
  { id: 'lut', code: 'GST_LUT', title: '3. GST LUT (Letter of Undertaking — 0% IGST Export)', authority: 'GST Portal (gst.gov.in)', cost: '₹0 (Online Form RFD-11)', timeline: 'Instant Auto-Approval', summary: 'Export without paying 18% IGST upfront (blocking working capital). File Form GST RFD-11 once every financial year.', url: 'https://www.gst.gov.in/' },
  { id: 'rcmc', code: 'RCMC_IIA', title: '4. IIA Membership & Export Promotion Council RCMC', authority: 'IIA IEFC / DGFT e-RCMC', cost: 'Nominal Annual Fee', timeline: '3–5 Days', summary: 'Required to claim DGFT incentives, MAI trade fair subsidies, and Preferential Certificates of Origin through IIA.', url: 'https://www.iiaonline.in/' },
  { id: 'rodtep', code: 'RODTEP', title: '5. RoDTEP & Duty Drawback Incentive Setup', authority: 'ICEGATE e-Credit Ledger', cost: 'Free (Select on Shipping Bill)', timeline: 'Auto-credit post-EGM', summary: 'Declare RoDTEP ("Y") and All-Industry Duty Drawback on every Shipping Bill to recover 2.5%–5.5% of FOB value directly into your bank / transferable e-scrip.', url: 'https://www.icegate.gov.in/' },
  { id: 'ecgc', code: 'ECGC', title: '6. ECGC Export Credit Risk Insurance', authority: 'ECGC Ltd (GOI)', cost: '~0.4%–0.8% of Shipment', timeline: '3–7 Days', summary: 'Protects MSME exporters up to 85–90% against foreign buyer default or bankruptcy, and unlocks higher bank packing credit limits.', url: 'https://www.ecgc.in/' },
  { id: 'finance', code: 'EXPORT_FINANCE', title: '7. Pre-Shipment (PCFC / EPC) & Post-Shipment Finance', authority: 'Scheduled Commercial Banks / SIDBI', cost: 'Subsidised Interest Rate', timeline: '7–15 Days', summary: 'Finance raw material & manufacturing against confirmed PO/LC at lower foreign-currency (PCFC) or rupee export credit rates.', url: 'https://www.sidbi.in/' },
  { id: 'coo', code: 'IIA_COO', title: '8. IIA Preferential Certificate of Origin (COO) & FTA Compliance', authority: 'IIA Export Facilitation Centre (IEFC)', cost: 'Member Preferential Fee', timeline: 'Same Day / 24 Hrs', summary: 'Issue Preferential COO (UAE CEPA, Australia ECTA, EFTA TEPA, ASEAN, Japan, Korea) so your foreign buyer pays 0% import duty.', url: 'https://www.iiaonline.in/' }
];

app.get('/api/compliance/guide', (req, res) => {
  res.json({ ok: true, pillars: COMPLIANCE_PILLARS });
});

app.post('/api/compliance/assess', (req, res) => {
  const {
    companyName = '',
    memberPhone = '',
    hsn = '',
    targetMarket = 'United Arab Emirates',
    plannedFobUsd = 50000,
    completedIds = []
  } = req.body || {};
  const doneSet = new Set(Array.isArray(completedIds) ? completedIds : []);
  const scorePct = Math.round((doneSet.size / COMPLIANCE_PILLARS.length) * 100);
  const tier = scorePct >= 85 ? 'Export Ready' : scorePct >= 50 ? 'Nearly Ready — Final Steps' : 'Starter — Setup Required';
  const missing = COMPLIANCE_PILLARS.filter((p) => !doneSet.has(p.id));
  const fob = Math.max(1000, Number(plannedFobUsd) || 50000);
  const estWorkingCapitalInrLakh = Number(((fob * 85 * 0.75) / 100000).toFixed(1));
  const estEcgcPremiumUsd = Number((fob * 0.006).toFixed(0));
  const estEcgcCoverUsd = Number((fob * 0.85).toFixed(0));

  const record = {
    id: `RDY-${Date.now()}`,
    createdAt: new Date().toISOString(),
    istTime: getIstTimestamp(),
    companyName: String(companyName || 'IIA Member Unit').trim(),
    memberPhone: cleanPhone10(memberPhone || req.headers['x-member-phone'] || '') || 'Guest',
    hsn: String(hsn || '').replace(/\D/g, '').slice(0, 6),
    targetMarket: String(targetMarket || '').trim(),
    plannedFobUsd: fob,
    scorePct,
    tier,
    completedCount: doneSet.size,
    totalPillars: COMPLIANCE_PILLARS.length,
    missingSteps: missing.map((m) => m.title)
  };

  const list = readJson(READINESS_FILE, []);
  list.unshift(record);
  if (list.length > 1000) list.length = 1000;
  writeJson(READINESS_FILE, list);

  recordActivity({
    action: 'EXPORT_READINESS_CHECK',
    category: 'PHASE3_COMPLIANCE',
    memberPhone: record.memberPhone,
    hsn: record.hsn,
    country: record.targetMarket,
    company: record.companyName,
    details: `Score: ${scorePct}% (${tier}) | Missing: ${missing.length} step(s) | Planned FOB $${fob}`,
    req
  });
  createDailyBackup('readiness_check');

  res.json({
    ok: true,
    assessment: record,
    missingPillars: missing,
    financeEstimate: {
      plannedFobUsd: fob,
      estWorkingCapitalInrLakh,
      estEcgcPremiumUsd,
      estEcgcCoverUsd
    }
  });
});

// Admin Activity Log, Readiness Assessments & Daily Backup Endpoints
app.get('/api/admin/activity', requireAdmin, (req, res) => {
  const { date = '', action = '', phone = '', limit = 300 } = req.query;
  const all = readJson(ACTIVITY_FILE, []);
  const filtered = all.filter((a) => {
    const mDate = !date || a.date === date;
    const mAct = !action || a.action === action;
    const mPhone = !phone || String(a.memberPhone || '').includes(phone);
    return mDate && mAct && mPhone;
  });
  const today = getIstDateStr();
  const todayEvents = all.filter((a) => a.date === today);
  const byAction = {};
  all.forEach((a) => { byAction[a.action] = (byAction[a.action] || 0) + 1; });
  res.json({
    ok: true,
    total: all.length,
    todayCount: todayEvents.length,
    uniqueMembers: Array.from(new Set(all.map((a) => a.memberPhone).filter((p) => p && p !== 'Guest'))).length,
    byAction,
    logs: filtered.slice(0, Math.min(1000, Number(limit) || 300))
  });
});

app.get('/api/admin/activity/csv', requireAdmin, (req, res) => {
  const all = readJson(ACTIVITY_FILE, []);
  const esc = (v) => '"' + String(v || '').replace(/"/g, '""') + '"';
  const rows = [
    ['Timestamp_IST', 'Date', 'Category', 'Action', 'Member_Phone', 'HSN', 'Country', 'Company', 'Details', 'IP'].join(','),
    ...all.map((a) => [esc(a.istTime), esc(a.date), esc(a.category), esc(a.action), esc(a.memberPhone), esc(a.hsn), esc(a.country), esc(a.company), esc(a.details), esc(a.ip)].join(','))
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="iia-export-activity-${getIstDateStr()}.csv"`);
  res.send(rows.join('\n'));
});

app.get('/api/admin/readiness', requireAdmin, (req, res) => {
  res.json({ ok: true, assessments: readJson(READINESS_FILE, []) });
});

app.get('/api/admin/backups', requireAdmin, (req, res) => {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  const files = fs.readdirSync(BACKUPS_DIR).filter((f) => f.startsWith('backup-') && f.endsWith('.json')).sort().reverse();
  const backups = files.map((f) => {
    const full = path.join(BACKUPS_DIR, f);
    const stat = fs.statSync(full);
    const parsed = readJson(full, {});
    return {
      fileName: f,
      date: parsed.date || f.replace(/^backup-|\.json$/g, ''),
      generatedAtIst: parsed.generatedAtIst || stat.mtime.toISOString(),
      trigger: parsed.trigger || 'auto',
      sizeKb: Number((stat.size / 1024).toFixed(1)),
      summary: parsed.summary || {}
    };
  });
  res.json({ ok: true, today: getIstDateStr(), backups });
});

app.post('/api/admin/backup/create', requireAdmin, (req, res) => {
  const snap = createDailyBackup('manual_admin');
  if (!snap) return res.status(500).json({ ok: false, error: 'Failed to create daily backup.' });
  res.json({ ok: true, date: snap.date, generatedAtIst: snap.generatedAtIst, summary: snap.summary });
});

app.get('/api/admin/backups/:date/download', requireAdmin, (req, res) => {
  const date = String(req.params.date || '').replace(/[^0-9-]/g, '');
  const file = path.join(BACKUPS_DIR, `backup-${date}.json`);
  if (!fs.existsSync(file)) return res.status(404).json({ ok: false, error: 'Backup not found for that date.' });
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="iia-export-connect-backup-${date}.json"`);
  res.send(fs.readFileSync(file, 'utf8'));
});

app.get('/admin', (req, res) => {
  const adminPath = path.join(PUBLIC_DIR, 'admin.html');
  if (fs.existsSync(adminPath)) return res.sendFile(adminPath);
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.get('*', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// Ensure today's daily backup exists on startup and refresh hourly
createDailyBackup('server_startup');
setInterval(() => createDailyBackup('hourly_auto'), 60 * 60 * 1000);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`IIA Export Connect (IEFC) running on port ${PORT}`);
});
