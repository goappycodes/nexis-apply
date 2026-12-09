// NEXIS School of Business - Admissions Portal (2027 batch)
// Express server: student portal API, admin API, and static pages.
require('dotenv').config({ quiet: true });
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const { db, init: initDb, getSetting, setSetting } = require('./db');
const storage = require('./services/storage');
const { sendOtpSms, notifyApplicant } = require('./services/messaging');
const payments = require('./services/payments');

const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const OTP_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_RESEND_MS = 30 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const STUDENT_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_MS = 8 * 60 * 60 * 1000;
const HELP_PHONE = process.env.HELP_PHONE || '9733124000';
const ADMISSIONS_URL = process.env.ADMISSIONS_URL || 'https://nexisschool.com/ug/admission-fee';

let ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
if (!ADMIN_PASSWORD) {
  if (IS_PRODUCTION) {
    console.error('ADMIN_PASSWORD must be set in production.');
    process.exit(1);
  }
  ADMIN_PASSWORD = 'nexis-admin-dev';
  console.warn('[security] ADMIN_PASSWORD not set; using the development password "nexis-admin-dev".');
}

// ---- Options shared with the front end --------------------------------------
const OPTIONS = {
  gender: ['Male', 'Female', 'Other', 'Prefer not to say'],
  board: ['CBSE', 'ICSE / ISC', 'State Board', 'Other'],
  stream: ['Science (PCM)', 'Science (PCB)', 'Commerce', 'Humanities', 'Other'],
  course: ['Business Management', 'Computer Science & AI', 'Digital Marketing & Commerce'],
  relation: ['Father', 'Mother', 'Guardian', 'Other'],
  heard: ['Instagram', 'Facebook / YouTube', 'Friend or family', 'Teacher / school counsellor', 'Google search', 'Event or campus visit', 'Other'],
  years: ['2024', '2025', '2026', '2027', '2028', '2029', '2030'],
};
const APPLICATION_STATUSES = ['Application Submitted', 'Under Review', 'Shortlisted'];

// ---- Helpers ----------------------------------------------------------------
const clean = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function normalizeMobile(input) {
  let digits = String(input || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `+91${digits}`;
  return null;
}

const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
const hashOtp = (mobile, code) => crypto.createHash('sha256').update(`${OTP_SECRET}:${mobile}:${code}`).digest('hex');

function getCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0 && part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

function setCookie(res, name, value, maxAgeMs) {
  const secure = IS_PRODUCTION ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure}`);
}

function clearCookie(res, name) {
  res.setHeader('Set-Cookie', `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

async function createSession(role, applicationPk, ttlMs) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.run('INSERT INTO sessions (token, role, application_pk, expires_at) VALUES (?, ?, ?, ?)', token, role, applicationPk, Date.now() + ttlMs);
  return token;
}

async function findSession(token, role) {
  if (!token) return null;
  const row = await db.get('SELECT * FROM sessions WHERE token = ? AND role = ?', token, role);
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    await db.run('DELETE FROM sessions WHERE token = ?', token);
    return null;
  }
  return row;
}

async function requireStudent(req, res, next) {
  const session = await findSession(getCookie(req, 'nx_sid'), 'student');
  if (!session) return res.status(401).json({ error: 'Please verify your mobile number to continue.' });
  req.appPk = session.application_pk;
  next();
}

async function requireAdmin(req, res, next) {
  const session = await findSession(getCookie(req, 'nx_admin'), 'admin');
  if (!session) return res.status(401).json({ error: 'Admin login required.' });
  next();
}

const loginAttempts = new Map();
function adminLoginAllowed(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip) || { count: 0, since: now };
  if (now - entry.since > 15 * 60 * 1000) { entry.count = 0; entry.since = now; }
  entry.count += 1;
  loginAttempts.set(ip, entry);
  return entry.count <= 10;
}

async function getApplicationByPk(pk) {
  return await db.get('SELECT * FROM applications WHERE id = ?', pk);
}

/** Maps a database row to the camelCase shape used by the front end. */
function presentApplication(row) {
  if (!row) return null;
  return {
    id: row.id,
    applicationId: row.application_id,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    mobile: row.mobile,
    status: row.status,
    paymentStatus: row.payment_status,
    paidAt: row.paid_at,
    profileCompleted: Boolean(row.profile_completed),
    profile: {
      dateOfBirth: row.date_of_birth || '',
      gender: row.gender || '',
      address: row.address || '',
      city: row.city || '',
      state: row.state || '',
      class12Year: row.class12_year || '',
      class12Board: row.class12_board || '',
      class12Stream: row.class12_stream || '',
      class12Percentage: row.class12_percentage ?? '',
      coursePreference: row.course_preference || '',
      guardianName: row.guardian_name || '',
      guardianRelation: row.guardian_relation || '',
      guardianMobile: row.guardian_mobile || '',
      guardianEmail: row.guardian_email || '',
      heardAbout: row.heard_about || '',
      whyNexis: row.why_nexis || '',
    },
    referralCode: row.referral_code,
    feeAmount: row.fee_amount,
    discountAmount: row.discount_amount,
    payableAmount: row.payable_amount,
    createdAt: row.created_at,
  };
}

async function presentDocuments(pk) {
  return (await db.all('SELECT id, doc_type, original_name, mime_type, size_bytes, created_at FROM documents WHERE application_pk = ? ORDER BY id', pk))
    .map((d) => ({ id: d.id, docType: d.doc_type, originalName: d.original_name, mimeType: d.mime_type, sizeBytes: d.size_bytes, createdAt: d.created_at }));
}

async function computeAmounts(referralCode) {
  const fee = Number(await getSetting('application_fee') || 500);
  let discount = 0;
  let codeInfo = null;
  if (referralCode) {
    const row = await db.get('SELECT * FROM referral_codes WHERE code = ? AND active = 1', referralCode.toUpperCase());
    if (row) {
      discount = row.discount_type === 'percent' ? Math.floor((fee * row.discount_value) / 100) : row.discount_value;
      discount = Math.max(0, Math.min(discount, fee - 1));
      codeInfo = { code: row.code, discountType: row.discount_type, discountValue: row.discount_value };
    }
  }
  return { fee, discount, payable: fee - discount, codeInfo };
}

function currentSteps(row) {
  const verified = Boolean(row && row.mobile_verified);
  const profileDone = Boolean(row && row.profile_completed);
  const paid = Boolean(row && row.payment_status === 'paid');
  return { verified, profileCompleted: profileDone, paid };
}

function stepsForSidebar(row) {
  const { verified, profileCompleted, paid } = currentSteps(row);
  const order = [
    { key: 'eligibility', label: 'Eligibility', done: verified },
    { key: 'profile', label: 'Profile', done: profileCompleted },
    { key: 'fee', label: 'Application Fee', done: paid },
    { key: 'status', label: 'Application Status', done: paid },
    { key: 'nexgen', label: 'NexGen Test', later: true },
    { key: 'interview', label: 'Interview', later: true },
    { key: 'offer', label: 'Offer Letter', later: true },
    { key: 'confirmation', label: 'Admission Confirmation', later: true },
  ];
  return order;
}

function generateApplicationId(pk) {
  return `NXS2027-${String(pk).padStart(6, '0')}`;
}

// ---- Uploads ----------------------------------------------------------------
// Files are held in memory by multer, then saved to Supabase Storage (or local disk in dev).
const DOC_MIME = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png' };
const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, Boolean(DOC_MIME[file.mimetype])),
});

const IMAGE_MIME = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, Boolean(IMAGE_MIME[file.mimetype])),
});

/** Runs a multer middleware as a promise so upload errors reach the error handler. */
const runUpload = (middleware, req, res) => new Promise((resolve, reject) => {
  middleware(req, res, (err) => (err ? reject(err) : resolve()));
});

// ---- App --------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));
if (storage.mode === 'local') app.use('/media/updates', express.static(path.join(storage.LOCAL_DIR, 'updates')));

// Public configuration for the front end.
app.get('/api/config', async (req, res) => {
  res.json({
    applicationFee: Number(await getSetting('application_fee') || 500),
    videoUrl: await getSetting('video_url') || '',
    helpPhone: HELP_PHONE,
    admissionsUrl: ADMISSIONS_URL,
    paymentMode: payments.mode,
    devMode: !IS_PRODUCTION && payments.mode === 'mock',
    options: OPTIONS,
  });
});

// Public list of NEXIS updates for the sidebar.
app.get('/api/updates', async (req, res) => {
  const rows = await db.all('SELECT id, category, description, image_file FROM nexis_updates WHERE active = 1 ORDER BY sort_order, id');
  res.json(rows.map((r) => ({
    id: r.id,
    category: r.category,
    description: r.description,
    imageUrl: storage.publicUrl(r.image_file),
  })));
});

// ---- Student: registration and OTP ------------------------------------------
app.post('/api/auth/start', async (req, res) => {
  const firstName = clean(req.body.firstName, 60);
  const lastName = clean(req.body.lastName, 60);
  const email = clean(req.body.email, 120).toLowerCase();
  const mobile = normalizeMobile(req.body.mobile);

  if (!mobile) return res.status(400).json({ error: 'Enter a valid 10-digit Indian mobile number.' });

  const existing = await db.get('SELECT * FROM applications WHERE mobile = ?', mobile);
  if (!existing) {
    if (!firstName || !lastName) return res.status(400).json({ error: 'Please enter your first and last name.' });
    if (!isEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  }

  const last = await db.get('SELECT * FROM otps WHERE mobile = ? ORDER BY id DESC LIMIT 1', mobile);
  if (last && Date.now() - last.created_at < OTP_RESEND_MS) {
    return res.status(429).json({ error: 'Please wait 30 seconds before requesting another OTP.' });
  }
  const recent = await db.get('SELECT COUNT(*)::int AS n FROM otps WHERE mobile = ? AND created_at > ?', mobile, Date.now() - 60 * 60 * 1000);
  if (recent.n >= 8) return res.status(429).json({ error: 'Too many OTP requests. Please try again after an hour.' });

  const code = String(crypto.randomInt(100000, 1000000));
  const payload = existing ? null : JSON.stringify({ firstName, lastName, email });
  await db.run('INSERT INTO otps (mobile, code_hash, expires_at, payload, created_at) VALUES (?, ?, ?, ?, ?)', mobile, hashOtp(mobile, code), Date.now() + OTP_TTL_MS, payload, Date.now());

  try {
    await sendOtpSms(mobile, code);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
  res.json({
    ok: true,
    resumed: Boolean(existing),
    mobile,
    expiresInSeconds: OTP_TTL_MS / 1000,
    // Only shown in local development, where no SMS provider is configured.
    devOtp: !IS_PRODUCTION && payments.mode === 'mock' && !(process.env.TWILIO_ACCOUNT_SID) ? code : undefined,
  });
});

app.post('/api/auth/verify', async (req, res) => {
  const mobile = normalizeMobile(req.body.mobile);
  const otp = clean(String(req.body.otp || ''), 6);
  if (!mobile || !/^\d{6}$/.test(otp)) return res.status(400).json({ error: 'Enter the 6-digit OTP.' });

  const row = await db.get('SELECT * FROM otps WHERE mobile = ? ORDER BY id DESC LIMIT 1', mobile);
  if (!row || row.expires_at < Date.now()) return res.status(400).json({ error: 'This OTP has expired. Please request a new one.' });
  if (row.attempts >= OTP_MAX_ATTEMPTS) return res.status(429).json({ error: 'Too many wrong attempts. Please request a new OTP.' });

  if (row.code_hash !== hashOtp(mobile, otp)) {
    await db.run('UPDATE otps SET attempts = attempts + 1 WHERE id = ?', row.id);
    return res.status(400).json({ error: 'That OTP is incorrect. Please check and try again.' });
  }

  await db.run('DELETE FROM otps WHERE mobile = ?', mobile);

  let application = await db.get('SELECT * FROM applications WHERE mobile = ?', mobile);
  if (!application) {
    const payload = row.payload ? JSON.parse(row.payload) : null;
    if (!payload) return res.status(400).json({ error: 'Please start your application again.' });
    // ON CONFLICT covers two OTP verifications for the same new number arriving at once.
    application = await db.get(`INSERT INTO applications (first_name, last_name, email, mobile, mobile_verified)
                             VALUES (?, ?, ?, ?, 1)
                             ON CONFLICT (mobile) DO UPDATE SET mobile_verified = 1
                             RETURNING *`, payload.firstName, payload.lastName, payload.email, mobile);
  } else {
    await db.run('UPDATE applications SET mobile_verified = 1, updated_at = now() WHERE id = ?', application.id);
    application = await getApplicationByPk(application.id);
  }

  const token = await createSession('student', application.id, STUDENT_SESSION_MS);
  setCookie(res, 'nx_sid', token, STUDENT_SESSION_MS);
  res.json({ ok: true, application: presentApplication(application) });
});

app.post('/api/auth/resend', async (req, res) => {
  const mobile = normalizeMobile(req.body.mobile);
  if (!mobile) return res.status(400).json({ error: 'Enter a valid mobile number.' });
  const last = await db.get('SELECT * FROM otps WHERE mobile = ? ORDER BY id DESC LIMIT 1', mobile);
  if (!last) return res.status(400).json({ error: 'Please start your application again.' });
  if (Date.now() - last.created_at < OTP_RESEND_MS) {
    return res.status(429).json({ error: 'Please wait 30 seconds before requesting another OTP.' });
  }
  const code = String(crypto.randomInt(100000, 1000000));
  await db.run('INSERT INTO otps (mobile, code_hash, expires_at, payload, created_at) VALUES (?, ?, ?, ?, ?)', mobile, hashOtp(mobile, code), Date.now() + OTP_TTL_MS, last.payload, Date.now());
  try {
    await sendOtpSms(mobile, code);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
  res.json({
    ok: true,
    expiresInSeconds: OTP_TTL_MS / 1000,
    devOtp: !IS_PRODUCTION && payments.mode === 'mock' && !(process.env.TWILIO_ACCOUNT_SID) ? code : undefined,
  });
});

app.post('/api/auth/logout', async (req, res) => {
  const token = getCookie(req, 'nx_sid');
  if (token) await db.run('DELETE FROM sessions WHERE token = ?', token);
  clearCookie(res, 'nx_sid');
  res.json({ ok: true });
});

// ---- Student: current state ---------------------------------------------------
app.get('/api/me', requireStudent, async (req, res) => {
  const row = await getApplicationByPk(req.appPk);
  if (!row) return res.status(401).json({ error: 'Session expired.' });
  res.json({
    application: presentApplication(row),
    documents: await presentDocuments(row.id),
    steps: stepsForSidebar(row),
    helpPhone: HELP_PHONE,
    admissionsUrl: ADMISSIONS_URL,
  });
});

// ---- Student: profile ---------------------------------------------------------
function validateProfile(body, hasIdentityDoc) {
  const errors = {};
  const req = (key, ok, msg) => { if (!ok) errors[key] = msg; };
  const rawPct = body.class12Percentage;
  const p = {
    date_of_birth: clean(body.dateOfBirth, 10),
    gender: clean(body.gender, 30),
    address: clean(body.address, 300),
    city: clean(body.city, 80),
    state: clean(body.state, 80),
    class12_year: clean(body.class12Year, 4),
    class12_board: clean(body.class12Board, 40),
    class12_stream: clean(body.class12Stream, 40),
    class12_percentage: rawPct === '' || rawPct === null || rawPct === undefined ? NaN : Number(rawPct),
    course_preference: clean(body.coursePreference, 80),
    guardian_name: clean(body.guardianName, 100),
    guardian_relation: clean(body.guardianRelation, 30),
    guardian_mobile: clean(body.guardianMobile, 20),
    guardian_email: clean(body.guardianEmail, 120).toLowerCase(),
    heard_about: clean(body.heardAbout, 80),
    why_nexis: clean(body.whyNexis, 600),
  };
  const dob = new Date(p.date_of_birth);
  req('dateOfBirth', /^\d{4}-\d{2}-\d{2}$/.test(p.date_of_birth) && !Number.isNaN(dob.getTime()) && dob < new Date(), 'Enter a valid date of birth.');
  req('gender', OPTIONS.gender.includes(p.gender), 'Select your gender.');
  req('address', p.address.length >= 5, 'Enter your address.');
  req('city', p.city.length >= 2, 'Enter your city.');
  req('state', p.state.length >= 2, 'Enter your state.');
  req('class12Year', OPTIONS.years.includes(p.class12_year), 'Select your Class 12 passing year.');
  req('class12Board', OPTIONS.board.includes(p.class12_board), 'Select your Class 12 board.');
  req('class12Stream', OPTIONS.stream.includes(p.class12_stream), 'Select your Class 12 stream.');
  req('class12Percentage', Number.isFinite(p.class12_percentage) && p.class12_percentage >= 0 && p.class12_percentage <= 100, 'Enter a percentage between 0 and 100.');
  req('coursePreference', OPTIONS.course.includes(p.course_preference), 'Select a course preference.');
  req('guardianName', p.guardian_name.length >= 2, 'Enter the parent or guardian name.');
  req('guardianRelation', OPTIONS.relation.includes(p.guardian_relation), 'Select the relationship.');
  req('guardianMobile', Boolean(normalizeMobile(p.guardian_mobile)), 'Enter a valid parent or guardian mobile number.');
  req('guardianEmail', !p.guardian_email || isEmail(p.guardian_email), 'Enter a valid email address.');
  req('heardAbout', OPTIONS.heard.includes(p.heard_about), 'Tell us how you heard about NEXIS.');
  req('whyNexis', p.why_nexis.length >= 10, 'Tell us in a sentence or two why you want to join NEXIS.');
  req('document', hasIdentityDoc, 'Upload one identity proof (Aadhaar card or another accepted ID).');
  if (p.guardian_mobile) p.guardian_mobile = normalizeMobile(p.guardian_mobile) || p.guardian_mobile;
  return { errors, values: p };
}

const PROFILE_COLUMNS = ['date_of_birth', 'gender', 'address', 'city', 'state', 'class12_year', 'class12_board', 'class12_stream',
  'class12_percentage', 'course_preference', 'guardian_name', 'guardian_relation', 'guardian_mobile', 'guardian_email', 'heard_about', 'why_nexis'];

async function saveProfile(pk, values, completed) {
  const sets = PROFILE_COLUMNS.map((c) => `${c} = ?`).join(', ');
  const params = PROFILE_COLUMNS.map((c) => {
    const v = values[c];
    return v === '' || (typeof v === 'number' && !Number.isFinite(v)) ? null : v;
  });
  await db.run(`UPDATE applications SET ${sets}, profile_completed = ?, updated_at = now() WHERE id = ?`, ...params, completed ? 1 : 0, pk);
}

async function identityDocExists(pk) {
  return Boolean(await db.get("SELECT 1 FROM documents WHERE application_pk = ? AND doc_type = 'identity_proof' LIMIT 1", pk));
}

// Save progress without full validation (students can come back later).
app.put('/api/profile/draft', requireStudent, async (req, res) => {
  const row = await getApplicationByPk(req.appPk);
  if (row.payment_status === 'paid') return res.status(403).json({ error: 'Your application is already paid and can no longer be edited here.' });
  const { values } = validateProfile(req.body, true);
  await saveProfile(req.appPk, values, false);
  res.json({ ok: true, savedAt: new Date().toISOString() });
});

// Save and continue: full validation.
app.put('/api/profile', requireStudent, async (req, res) => {
  const row = await getApplicationByPk(req.appPk);
  if (row.payment_status === 'paid') return res.status(403).json({ error: 'Your application is already paid and can no longer be edited here.' });
  const { errors, values } = validateProfile(req.body, await identityDocExists(req.appPk));
  if (Object.keys(errors).length) return res.status(400).json({ error: 'Please fix the highlighted fields.', errors });
  await saveProfile(req.appPk, values, true);
  res.json({ ok: true });
});

// ---- Student: documents -------------------------------------------------------
app.post('/api/documents', requireStudent, async (req, res) => {
  const row = await getApplicationByPk(req.appPk);
  if (row.payment_status === 'paid') return res.status(403).json({ error: 'Documents can no longer be changed after payment.' });
  await runUpload(documentUpload.single('file'), req, res);
  if (!req.file) return res.status(400).json({ error: 'Upload a PDF, JPG or PNG file (max 5 MB).' });
  const docType = clean(req.body.docType, 40) || 'identity_proof';
  if (docType !== 'identity_proof') return res.status(400).json({ error: 'Unsupported document type.' });

  // Stored per applicant: <application pk>/<random id>.<ext>
  const key = `${req.appPk}/${crypto.randomUUID()}${DOC_MIME[req.file.mimetype]}`;
  await storage.put('documents', key, req.file.buffer, req.file.mimetype);

  // Only one identity proof is kept: replace any earlier upload.
  const old = await db.all("SELECT * FROM documents WHERE application_pk = ? AND doc_type = 'identity_proof'", req.appPk);
  await db.run("DELETE FROM documents WHERE application_pk = ? AND doc_type = 'identity_proof'", req.appPk);
  await db.run(`INSERT INTO documents (application_pk, doc_type, original_name, stored_name, mime_type, size_bytes)
              VALUES (?, ?, ?, ?, ?, ?)`, req.appPk, docType, clean(req.file.originalname, 200), key, req.file.mimetype, req.file.size);
  for (const d of old) await storage.remove('documents', d.stored_name);
  res.json({ ok: true, documents: await presentDocuments(req.appPk) });
});

// ---- Student: referral codes and payment --------------------------------------
app.post('/api/referral/validate', requireStudent, async (req, res) => {
  const code = clean(req.body.code, 40).toUpperCase();
  if (!code) return res.status(400).json({ valid: false, message: 'Enter a referral code.' });
  const amounts = await computeAmounts(code);
  if (!amounts.codeInfo) return res.json({ valid: false, message: 'This referral code is not valid.' });
  res.json({ valid: true, code, message: 'Referral code applied.', fee: amounts.fee, discount: amounts.discount, payable: amounts.payable });
});

app.post('/api/payment/order', requireStudent, async (req, res) => {
  const row = await getApplicationByPk(req.appPk);
  if (!row.profile_completed) return res.status(400).json({ error: 'Complete your profile before paying the application fee.' });
  if (row.payment_status === 'paid') return res.status(400).json({ error: 'Your application fee is already paid.' });

  const code = clean(req.body.referralCode, 40).toUpperCase() || null;
  const amounts = await computeAmounts(code);
  if (code && !amounts.codeInfo) return res.status(400).json({ error: 'This referral code is not valid.' });

  try {
    const order = await payments.createOrder({ amountRupees: amounts.payable, receipt: `APP-${row.id}-${Date.now()}` });
    await db.run(`INSERT INTO payments (application_pk, provider, provider_order_id, amount, referral_code, discount_amount, status)
                VALUES (?, ?, ?, ?, ?, ?, 'created')`, row.id, order.provider, order.orderId, amounts.payable, code, amounts.discount);
    await db.run('UPDATE applications SET referral_code = ?, fee_amount = ?, discount_amount = ?, payable_amount = ?, updated_at = now() WHERE id = ?', code, amounts.fee, amounts.discount, amounts.payable, row.id);
    res.json({
      provider: order.provider,
      orderId: order.orderId,
      keyId: order.keyId,
      amountPaise: order.amount,
      currency: order.currency,
      name: 'NEXIS School of Business',
      description: 'Application fee - 2027 batch',
      prefill: { name: `${row.first_name} ${row.last_name}`, email: row.email, contact: row.mobile },
      breakdown: { fee: amounts.fee, discount: amounts.discount, payable: amounts.payable, referralCode: code },
    });
  } catch (err) {
    console.error('[payment] order failed:', err.message);
    res.status(502).json({ error: 'Could not start the payment. Please try again.' });
  }
});

app.post('/api/payment/verify', requireStudent, async (req, res) => {
  const orderId = clean(req.body.orderId, 100);
  const paymentId = clean(req.body.paymentId, 100);
  const signature = clean(req.body.signature, 200);
  const payment = await db.get("SELECT * FROM payments WHERE provider_order_id = ? AND application_pk = ?", orderId, req.appPk);
  if (!payment) return res.status(404).json({ error: 'Payment not found.' });

  const row = await getApplicationByPk(req.appPk);
  if (payment.status === 'paid' || row.payment_status === 'paid') {
    return res.json({ ok: true, application: presentApplication(row) });
  }

  try {
    if (payment.provider === 'razorpay') {
      payments.verifyRazorpayPayment({ orderId, paymentId, signature });
    } else {
      if (IS_PRODUCTION) return res.status(400).json({ error: 'Invalid payment.' });
    }
  } catch (err) {
    await db.run("UPDATE payments SET status = 'failed' WHERE id = ?", payment.id);
    return res.status(400).json({ error: err.message });
  }

  const finalPaymentId = payment.provider === 'razorpay' ? paymentId : orderId.replace('mock_', 'mockpay_');
  const receiptNo = `NXSR27-${String(payment.id).padStart(6, '0')}`;
  await db.run(`UPDATE payments SET status = 'paid', provider_payment_id = ?, receipt_no = ?, paid_at = now() WHERE id = ?`, finalPaymentId, receiptNo, payment.id);

  const applicationId = row.application_id || generateApplicationId(row.id);
  await db.run(`UPDATE applications SET payment_status = 'paid', paid_at = now(), application_id = ?,
              status = 'Application Submitted', updated_at = now() WHERE id = ?`, applicationId, row.id);
  await db.run("INSERT INTO status_history (application_pk, status, note, changed_by) VALUES (?, 'Application Submitted', 'Application fee paid', 'system')", row.id);

  const updated = await getApplicationByPk(row.id);
  notifyApplicant(updated, {
    subject: `NEXIS admissions: payment received (${applicationId})`,
    message: `Hi ${updated.first_name}, we have received your application fee of Rs. ${payment.amount}. Your Application ID is ${applicationId} and your receipt number is ${receiptNo}. You can track your application status at any time on the NEXIS admissions portal.`,
  }).catch((err) => console.error('[notify]', err.message));

  res.json({ ok: true, application: presentApplication(updated) });
});

// ---- Student: status and receipt ----------------------------------------------
app.get('/api/status', requireStudent, async (req, res) => {
  const row = await getApplicationByPk(req.appPk);
  if (row.payment_status !== 'paid') return res.status(403).json({ error: 'Pay the application fee to track your status.' });
  const history = await db.all('SELECT status, note, created_at FROM status_history WHERE application_pk = ? ORDER BY id', row.id);
  res.json({
    applicationId: row.application_id,
    status: row.status,
    stages: APPLICATION_STATUSES,
    history: history.map((h) => ({ status: h.status, note: h.note, createdAt: h.created_at })),
  });
});

app.get('/api/receipt', requireStudent, async (req, res) => {
  const row = await getApplicationByPk(req.appPk);
  const payment = await db.get("SELECT * FROM payments WHERE application_pk = ? AND status = 'paid' ORDER BY id DESC LIMIT 1", row.id);
  if (!payment) return res.status(404).send('No payment found.');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Payment receipt ${esc(payment.receipt_no)}</title>
<link rel="stylesheet" href="/css/styles.css">
<style>
 body{padding:32px 16px}
 .receipt{max-width:640px;margin:auto}
 .receipt img{height:44px;width:auto;display:block;margin-bottom:28px}
 .receipt h1{font-size:32px}
 table{width:100%;border-collapse:collapse;margin-top:18px}td{padding:11px 0;border-bottom:1px solid var(--hair);font-size:14.5px}
 td:last-child{text-align:right;font-weight:600}
 .actions-row{margin-top:24px}
 @media print{.actions-row{display:none}body{background:#fff}.card{border:0;padding:0}}
</style></head><body><div class="card receipt">
<img src="/assets/nexis-logo-on-light.png" alt="NEXIS School of Business">
<span class="eyebrow-label">Admissions 2027</span>
<h1>Payment <em>receipt</em></h1>
<p style="color:var(--body)">Application fee &middot; NEXIS School of Business</p>
<table>
<tr><td>Receipt number</td><td>${esc(payment.receipt_no)}</td></tr>
<tr><td>Application ID</td><td>${esc(row.application_id)}</td></tr>
<tr><td>Name</td><td>${esc(row.first_name)} ${esc(row.last_name)}</td></tr>
<tr><td>Mobile</td><td>${esc(row.mobile)}</td></tr>
<tr><td>Application fee</td><td>&#8377;${esc(row.fee_amount)}</td></tr>
<tr><td>Referral discount${row.referral_code ? ` (${esc(row.referral_code)})` : ''}</td><td>-&#8377;${esc(payment.discount_amount)}</td></tr>
<tr><td>Amount paid</td><td>&#8377;${esc(payment.amount)}</td></tr>
<tr><td>Payment reference</td><td>${esc(payment.provider_payment_id)}</td></tr>
<tr><td>Paid on</td><td>${esc(new Date(payment.paid_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }))} IST</td></tr>
</table>
<div class="actions-row"><button class="btn" onclick="window.print()">Print / save as PDF</button></div>
</div></body></html>`);
});

// ---- Admin -------------------------------------------------------------------
app.post('/api/admin/login', async (req, res) => {
  if (!adminLoginAllowed(req.ip)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const given = Buffer.from(String(req.body.password || ''));
  const expected = Buffer.from(ADMIN_PASSWORD);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return res.status(401).json({ error: 'Incorrect password.' });
  }
  const token = await createSession('admin', null, ADMIN_SESSION_MS);
  setCookie(res, 'nx_admin', token, ADMIN_SESSION_MS);
  res.json({ ok: true });
});

app.post('/api/admin/logout', async (req, res) => {
  const token = getCookie(req, 'nx_admin');
  if (token) await db.run('DELETE FROM sessions WHERE token = ?', token);
  clearCookie(res, 'nx_admin');
  res.json({ ok: true });
});

app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ ok: true }));

app.get('/api/admin/stats', requireAdmin, async (req, res) => {
  const byStatus = await db.all("SELECT status, COUNT(*)::int AS n FROM applications WHERE payment_status = 'paid' GROUP BY status");
  const total = (await db.get('SELECT COUNT(*)::int AS n FROM applications')).n;
  const paid = await db.get("SELECT COUNT(*)::int AS n, COALESCE(SUM(amount), 0)::int AS sum FROM payments WHERE status = 'paid'");
  const started = (await db.get("SELECT COUNT(*)::int AS n FROM applications WHERE payment_status = 'unpaid' AND profile_completed = 1")).n;
  res.json({
    total,
    paid: paid.n,
    revenue: paid.sum,
    awaitingPayment: started,
    byStatus: Object.fromEntries(APPLICATION_STATUSES.map((s) => [s, (byStatus.find((b) => b.status === s) || { n: 0 }).n])),
  });
});

app.get('/api/admin/applications', requireAdmin, async (req, res) => {
  const q = clean(req.query.q, 100);
  const status = clean(req.query.status, 60);
  const payment = clean(req.query.payment, 10);
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  const where = [];
  const params = [];
  if (q) {
    where.push("(first_name || ' ' || last_name ILIKE ? OR mobile ILIKE ? OR application_id ILIKE ? OR email ILIKE ?)");
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  if (status) { where.push('status = ?'); params.push(status); }
  if (payment) { where.push('payment_status = ?'); params.push(payment); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const total = (await db.get(`SELECT COUNT(*)::int AS n FROM applications ${clause}`, ...params)).n;
  const rows = await db.all(`SELECT * FROM applications ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
  res.json({ total, items: rows.map(presentApplication) });
});

app.get('/api/admin/applications/:id', requireAdmin, async (req, res) => {
  const row = await getApplicationByPk(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Application not found.' });
  const payments_ = (await db.all('SELECT * FROM payments WHERE application_pk = ? ORDER BY id DESC', row.id)).map((p) => ({
    id: p.id, provider: p.provider, orderId: p.provider_order_id, paymentId: p.provider_payment_id, amount: p.amount,
    referralCode: p.referral_code, discountAmount: p.discount_amount, status: p.status, receiptNo: p.receipt_no, paidAt: p.paid_at,
  }));
  const history = (await db.all('SELECT status, note, changed_by, created_at FROM status_history WHERE application_pk = ? ORDER BY id DESC', row.id))
    .map((h) => ({ status: h.status, note: h.note, changedBy: h.changed_by, createdAt: h.created_at }));
  const notes = (await db.all('SELECT channel, recipient, subject, message, delivery, created_at FROM notifications WHERE application_pk = ? ORDER BY id DESC LIMIT 50', row.id))
    .map((n) => ({ channel: n.channel, recipient: n.recipient, subject: n.subject, message: n.message, delivery: n.delivery, createdAt: n.created_at }));
  res.json({
    application: presentApplication(row),
    documents: await presentDocuments(row.id),
    payments: payments_,
    history,
    notifications: notes,
    statuses: APPLICATION_STATUSES,
  });
});

app.put('/api/admin/applications/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const row = await getApplicationByPk(id);
  if (!row) return res.status(404).json({ error: 'Application not found.' });
  const b = req.body || {};
  const firstName = clean(b.firstName, 60) || row.first_name;
  const lastName = clean(b.lastName, 60) || row.last_name;
  const email = clean(b.email, 120).toLowerCase() || row.email;
  const mobile = b.mobile ? normalizeMobile(b.mobile) : row.mobile;
  if (!isEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (!mobile) return res.status(400).json({ error: 'Enter a valid mobile number.' });
  if (mobile !== row.mobile && await db.get('SELECT 1 FROM applications WHERE mobile = ? AND id != ?', mobile, id)) {
    return res.status(400).json({ error: 'Another application already uses this mobile number.' });
  }
  const { values } = validateProfile({
    dateOfBirth: b.dateOfBirth ?? row.date_of_birth, gender: b.gender ?? row.gender, address: b.address ?? row.address,
    city: b.city ?? row.city, state: b.state ?? row.state, class12Year: b.class12Year ?? row.class12_year,
    class12Board: b.class12Board ?? row.class12_board, class12Stream: b.class12Stream ?? row.class12_stream,
    class12Percentage: b.class12Percentage ?? row.class12_percentage, coursePreference: b.coursePreference ?? row.course_preference,
    guardianName: b.guardianName ?? row.guardian_name, guardianRelation: b.guardianRelation ?? row.guardian_relation,
    guardianMobile: b.guardianMobile ?? row.guardian_mobile, guardianEmail: b.guardianEmail ?? row.guardian_email,
    heardAbout: b.heardAbout ?? row.heard_about, whyNexis: b.whyNexis ?? row.why_nexis,
  }, true);
  await saveProfile(id, values, Boolean(row.profile_completed));
  await db.run("UPDATE applications SET first_name = ?, last_name = ?, email = ?, mobile = ?, updated_at = now() WHERE id = ?", firstName, lastName, email, mobile, id);
  res.json({ ok: true, application: presentApplication(await getApplicationByPk(id)) });
});

app.put('/api/admin/applications/:id/status', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const row = await getApplicationByPk(id);
  if (!row) return res.status(404).json({ error: 'Application not found.' });
  if (row.payment_status !== 'paid') return res.status(400).json({ error: 'Status can be changed only after the application fee is paid.' });
  const status = clean(req.body.status, 60);
  if (!APPLICATION_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status.' });
  const note = clean(req.body.note, 300) || null;
  const changed = status !== row.status;
  await db.run("UPDATE applications SET status = ?, updated_at = now() WHERE id = ?", status, id);
  await db.run('INSERT INTO status_history (application_pk, status, note, changed_by) VALUES (?, ?, ?, ?)', id, status, note, 'admissions');
  if (changed) {
    notifyApplicant(await getApplicationByPk(id), {
      subject: `NEXIS admissions: your application is now "${status}"`,
      message: `Hi ${row.first_name}, your NEXIS application ${row.application_id} is now at the "${status}" stage.${note ? ` Note: ${note}` : ''} Log in to the admissions portal to see the latest update.`,
    }).catch((err) => console.error('[notify]', err.message));
  }
  res.json({ ok: true });
});

app.post('/api/admin/applications/:id/notify', requireAdmin, async (req, res) => {
  const row = await getApplicationByPk(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Application not found.' });
  const message = clean(req.body.message, 1000);
  const subject = clean(req.body.subject, 150) || 'Message from NEXIS admissions';
  if (!message) return res.status(400).json({ error: 'Write a message to send.' });
  const channels = await notifyApplicant(row, { subject, message });
  res.json({ ok: true, channels });
});

app.post('/api/admin/applications/:id/referral', requireAdmin, async (req, res) => {
  const row = await getApplicationByPk(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Application not found.' });
  if (row.payment_status === 'paid') return res.status(400).json({ error: 'The fee is already paid, so the referral code can no longer change.' });
  const code = clean(req.body.code, 40).toUpperCase() || null;
  const amounts = await computeAmounts(code);
  if (code && !amounts.codeInfo) return res.status(400).json({ error: 'That referral code is not active.' });
  await db.run("UPDATE applications SET referral_code = ?, fee_amount = ?, discount_amount = ?, payable_amount = ?, updated_at = now() WHERE id = ?", code, amounts.fee, amounts.discount, amounts.payable, row.id);
  res.json({ ok: true, application: presentApplication(await getApplicationByPk(row.id)) });
});

app.get('/api/admin/documents/:id', requireAdmin, async (req, res) => {
  const doc = await db.get('SELECT * FROM documents WHERE id = ?', Number(req.params.id));
  if (!doc) return res.status(404).json({ error: 'Document not found.' });
  const file = await storage.get('documents', doc.stored_name);
  if (!file) return res.status(404).json({ error: 'File is missing from storage.' });
  res.type(doc.mime_type);
  res.setHeader('Content-Disposition', `inline; filename="${doc.original_name.replace(/[^\w.\- ]/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(file);
});

// Referral codes
app.get('/api/admin/referral-codes', requireAdmin, async (req, res) => {
  const rows = await db.all(`SELECT rc.*,
      (SELECT COUNT(*) FROM applications a WHERE a.referral_code = rc.code AND a.payment_status = 'paid')::int AS paid_uses,
      (SELECT COUNT(*) FROM applications a WHERE a.referral_code = rc.code)::int AS total_uses
    FROM referral_codes rc ORDER BY rc.created_at DESC`);
  res.json(rows.map((r) => ({ code: r.code, discountType: r.discount_type, discountValue: r.discount_value, active: Boolean(r.active), note: r.note, paidUses: r.paid_uses, totalUses: r.total_uses })));
});

function parseCodeBody(b) {
  const code = clean(b.code, 40).toUpperCase().replace(/\s+/g, '');
  const discountType = b.discountType === 'flat' ? 'flat' : 'percent';
  const discountValue = Math.round(Number(b.discountValue));
  if (!/^[A-Z0-9_-]{3,40}$/.test(code)) return { error: 'Code must be 3-40 letters, numbers, dashes or underscores.' };
  if (!Number.isFinite(discountValue) || discountValue <= 0) return { error: 'Enter a discount greater than zero.' };
  if (discountType === 'percent' && discountValue > 100) return { error: 'A percentage discount cannot exceed 100.' };
  return { code, discountType, discountValue, active: b.active === false ? 0 : 1, note: clean(b.note, 200) || null };
}

app.post('/api/admin/referral-codes', requireAdmin, async (req, res) => {
  const parsed = parseCodeBody(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  if (await db.get('SELECT 1 FROM referral_codes WHERE code = ?', parsed.code)) return res.status(400).json({ error: 'That code already exists.' });
  await db.run('INSERT INTO referral_codes (code, discount_type, discount_value, active, note) VALUES (?, ?, ?, ?, ?)', parsed.code, parsed.discountType, parsed.discountValue, parsed.active, parsed.note);
  res.json({ ok: true });
});

app.put('/api/admin/referral-codes/:code', requireAdmin, async (req, res) => {
  const existing = await db.get('SELECT * FROM referral_codes WHERE code = ?', req.params.code.toUpperCase());
  if (!existing) return res.status(404).json({ error: 'Code not found.' });
  const parsed = parseCodeBody({ ...existing, code: existing.code, discountType: req.body.discountType ?? existing.discount_type,
    discountValue: req.body.discountValue ?? existing.discount_value, active: req.body.active ?? Boolean(existing.active), note: req.body.note ?? existing.note });
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  await db.run('UPDATE referral_codes SET discount_type = ?, discount_value = ?, active = ?, note = ? WHERE code = ?', parsed.discountType, parsed.discountValue, parsed.active, parsed.note, existing.code);
  res.json({ ok: true });
});

app.delete('/api/admin/referral-codes/:code', requireAdmin, async (req, res) => {
  await db.run('DELETE FROM referral_codes WHERE code = ?', req.params.code.toUpperCase());
  res.json({ ok: true });
});

// NexGen test slots
function parseSlot(b) {
  const title = clean(b.title, 120);
  const startsAt = clean(b.startsAt, 40);
  if (!title) return { error: 'Enter a title for the slot.' };
  if (Number.isNaN(Date.parse(startsAt))) return { error: 'Enter a valid start date and time.' };
  const mode = ['online', 'campus'].includes(b.mode) ? b.mode : 'online';
  const capacity = Math.max(1, Math.round(Number(b.capacity) || 50));
  return {
    title, startsAt, endsAt: clean(b.endsAt, 40) || null, mode, venue: clean(b.venue, 200) || null,
    capacity, details: clean(b.details, 1000) || null, active: b.active === false ? 0 : 1,
  };
}

app.get('/api/admin/slots', requireAdmin, async (req, res) => {
  const rows = await db.all('SELECT * FROM nexgen_slots ORDER BY starts_at');
  res.json(rows.map((r) => ({ id: r.id, title: r.title, startsAt: r.starts_at, endsAt: r.ends_at, mode: r.mode, venue: r.venue, capacity: r.capacity, booked: r.booked, details: r.details, active: Boolean(r.active) })));
});

app.post('/api/admin/slots', requireAdmin, async (req, res) => {
  const s = parseSlot(req.body);
  if (s.error) return res.status(400).json({ error: s.error });
  await db.run('INSERT INTO nexgen_slots (title, starts_at, ends_at, mode, venue, capacity, details, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', s.title, s.startsAt, s.endsAt, s.mode, s.venue, s.capacity, s.details, s.active);
  res.json({ ok: true });
});

app.put('/api/admin/slots/:id', requireAdmin, async (req, res) => {
  const s = parseSlot(req.body);
  if (s.error) return res.status(400).json({ error: s.error });
  await db.run('UPDATE nexgen_slots SET title = ?, starts_at = ?, ends_at = ?, mode = ?, venue = ?, capacity = ?, details = ?, active = ? WHERE id = ?', s.title, s.startsAt, s.endsAt, s.mode, s.venue, s.capacity, s.details, s.active, Number(req.params.id));
  res.json({ ok: true });
});

app.delete('/api/admin/slots/:id', requireAdmin, async (req, res) => {
  await db.run('DELETE FROM nexgen_slots WHERE id = ?', Number(req.params.id));
  res.json({ ok: true });
});

// NEXIS updates (sidebar)
app.get('/api/admin/updates', requireAdmin, async (req, res) => {
  const rows = await db.all('SELECT * FROM nexis_updates ORDER BY sort_order, id');
  res.json(rows.map((r) => ({ id: r.id, category: r.category, description: r.description, sortOrder: r.sort_order, active: Boolean(r.active),
    imageUrl: storage.publicUrl(r.image_file) })));
});

async function saveUpdatePhoto(file) {
  const key = `${crypto.randomUUID()}${IMAGE_MIME[file.mimetype]}`;
  await storage.put('updates', key, file.buffer, file.mimetype);
  return key;
}

app.post('/api/admin/updates', requireAdmin, async (req, res) => {
  await runUpload(imageUpload.single('image'), req, res);
  const description = clean(req.body.description, 300);
  if (!description) return res.status(400).json({ error: 'Add a short description.' });
  if (!req.file) return res.status(400).json({ error: 'Add a photograph (JPG, PNG or WebP, max 4 MB).' });
  const key = await saveUpdatePhoto(req.file);
  await db.run('INSERT INTO nexis_updates (category, description, image_file, sort_order, active) VALUES (?, ?, ?, ?, ?)',
    clean(req.body.category, 60) || null, description, key, Number(req.body.sortOrder) || 0, req.body.active === 'false' ? 0 : 1);
  res.json({ ok: true });
});

app.put('/api/admin/updates/:id', requireAdmin, async (req, res) => {
  await runUpload(imageUpload.single('image'), req, res);
  const id = Number(req.params.id);
  const row = await db.get('SELECT * FROM nexis_updates WHERE id = ?', id);
  if (!row) return res.status(404).json({ error: 'Update not found.' });
  const description = clean(req.body.description, 300) || row.description;
  const imageFile = req.file ? await saveUpdatePhoto(req.file) : row.image_file;
  await db.run('UPDATE nexis_updates SET category = ?, description = ?, image_file = ?, sort_order = ?, active = ? WHERE id = ?',
    clean(req.body.category, 60) || null, description, imageFile, Number(req.body.sortOrder) || 0,
    req.body.active === 'false' ? 0 : req.body.active === 'true' ? 1 : row.active, id);
  if (req.file && row.image_file) await storage.remove('updates', row.image_file);
  res.json({ ok: true });
});

app.delete('/api/admin/updates/:id', requireAdmin, async (req, res) => {
  const row = await db.get('SELECT * FROM nexis_updates WHERE id = ?', Number(req.params.id));
  await db.run('DELETE FROM nexis_updates WHERE id = ?', Number(req.params.id));
  if (row && row.image_file) await storage.remove('updates', row.image_file);
  res.json({ ok: true });
});

// Settings and notification log
app.get('/api/admin/settings', requireAdmin, async (req, res) => {
  res.json({ applicationFee: Number(await getSetting('application_fee') || 500), videoUrl: await getSetting('video_url') || '', paymentMode: payments.mode });
});

app.put('/api/admin/settings', requireAdmin, async (req, res) => {
  const fee = Math.round(Number(req.body.applicationFee));
  if (!Number.isFinite(fee) || fee < 1) return res.status(400).json({ error: 'Enter a valid application fee.' });
  await setSetting('application_fee', fee);
  await setSetting('video_url', clean(req.body.videoUrl, 300));
  res.json({ ok: true });
});

app.get('/api/admin/notifications', requireAdmin, async (req, res) => {
  const rows = await db.all(`SELECT n.*, a.application_id AS app_ref, a.first_name, a.last_name FROM notifications n
    LEFT JOIN applications a ON a.id = n.application_pk ORDER BY n.id DESC LIMIT 200`);
  res.json(rows.map((n) => ({ id: n.id, channel: n.channel, recipient: n.recipient, subject: n.subject, message: n.message,
    delivery: n.delivery, createdAt: n.created_at, applicationId: n.app_ref, name: n.first_name ? `${n.first_name} ${n.last_name}` : null })));
});

// Admin pages are served from /admin
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

// ---- Errors -------------------------------------------------------------------
app.use(async (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found.' });
  res.status(404).sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'The file is too large.' : 'The upload could not be processed.';
    return res.status(400).json({ error: msg });
  }
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

(async () => {
  try {
    const dbKind = await initDb();
    const storageMode = await storage.init();
    // Remove expired sessions and OTPs on startup and every hour.
    const sweep = async () => {
      await db.run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
      await db.run('DELETE FROM otps WHERE expires_at < ?', Date.now() - 60 * 60 * 1000);
    };
    await sweep();
    setInterval(() => sweep().catch((err) => console.error('[sweep]', err.message)), 60 * 60 * 1000).unref();

    app.listen(PORT, () => {
      console.log(`NEXIS admissions portal running on http://localhost:${PORT}`);
      console.log(`Admin panel: http://localhost:${PORT}/admin`);
      console.log(`Database: ${dbKind === 'postgres' ? 'Supabase Postgres (DATABASE_URL)' : 'local embedded Postgres (development)'}`);
      console.log(`File storage: ${storageMode === 'supabase' ? 'Supabase Storage' : 'local disk (development)'}`);
      console.log(`Payments: ${payments.mode} mode`);
    });
  } catch (err) {
    console.error('Startup failed:', err.message);
    process.exit(1);
  }
})();
