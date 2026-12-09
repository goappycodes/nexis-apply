// NEXIS admissions portal - student side (vanilla JS, no build step)
(() => {
  'use strict';

  const S = {
    config: null,
    updates: [],
    me: null,           // { application, documents, steps }
    route: null,        // 'profile' | 'fee' | 'status'
    pendingMobile: null,
    otpDevCode: null,
    resendAt: 0,
    feeQuote: null,     // { code, discount, payable } after applying a referral code
    justPaid: false,
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const app = () => $('#app');
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rupees = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');

  async function api(path, { method = 'GET', body, form } = {}) {
    const opts = { method, credentials: 'same-origin', headers: {} };
    if (form) opts.body = form;
    else if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(path, opts);
    let data = {};
    try { data = await res.json(); } catch (_) { /* empty body */ }
    if (!res.ok) {
      const err = new Error(data.error || 'Something went wrong. Please try again.');
      err.status = res.status;
      err.errors = data.errors || null;
      throw err;
    }
    return data;
  }

  let toastTimer;
  function toast(text, type = 'ok') {
    const el = $('#toast');
    el.textContent = text;
    el.className = 'toast' + (type === 'error' ? ' error' : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
  }

  function setMsg(el, text, type = 'error') {
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.className = `form-message ${type}`;
    el.textContent = text;
  }

  function clearFieldErrors(root) {
    root.querySelectorAll('.invalid').forEach((n) => n.classList.remove('invalid'));
    root.querySelectorAll('.field-error').forEach((n) => n.remove());
  }

  function markFieldErrors(root, errors) {
    if (!errors) return;
    for (const [key, message] of Object.entries(errors)) {
      const target = root.querySelector(`[data-field="${key}"]`);
      if (!target) continue;
      target.classList.add('invalid');
      const note = document.createElement('div');
      note.className = 'field-error';
      note.textContent = message;
      target.closest('.field')?.appendChild(note);
    }
    const first = root.querySelector('.invalid');
    if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // ---------- Shared pieces ----------
  function videoHtml() {
    const url = S.config?.videoUrl || '';
    if (!url) {
      return `<div class="frame"><div class="placeholder">
        <div class="play" aria-hidden="true"></div>
        <h3 style="color:#fff">NEXIS highlights</h3>
        <p>Campus life, workshops, student experiences and more. The highlight video will appear here.</p>
      </div></div>`;
    }
    const yt = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,})/);
    if (yt) {
      return `<div class="frame"><iframe src="https://www.youtube-nocookie.com/embed/${yt[1]}" title="NEXIS highlight video"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div>`;
    }
    return `<div class="frame"><video src="${esc(url)}" controls playsinline preload="metadata" aria-label="NEXIS highlight video"></video></div>`;
  }

  function landingLayout(formHtml) {
    return `<section class="landing">
      <div class="video-panel">
        <div class="kicker">Admissions 2027</div>
        <p class="vp-head">A look at life <em>at NEXIS</em></p>
        ${videoHtml()}
        <p class="caption">See what student life at NEXIS looks like: workshops, masterclasses, internships and campus events.</p>
      </div>
      <div class="form-panel"><div class="form-card">${formHtml}</div></div>
    </section>`;
  }

  function updatesHtml() {
    if (!S.updates.length) {
      return '<p class="update-empty">New NEXIS updates will appear here soon.</p>';
    }
    return S.updates.map((u) => `
      <article class="update-card">
        ${u.imageUrl ? `<img src="${esc(u.imageUrl)}" alt="${esc(u.category || 'NEXIS update')}" loading="lazy">` : ''}
        <div class="body">
          ${u.category ? `<div class="cat">${esc(u.category)}</div>` : ''}
          <p>${esc(u.description)}</p>
        </div>
      </article>`).join('');
  }

  function stepStatus(me) {
    const a = me.application;
    const paid = a.paymentStatus === 'paid';
    const profileDone = a.profileCompleted;
    return {
      profile: { done: profileDone, current: !profileDone, enabled: true },
      fee: { done: paid, current: profileDone && !paid, enabled: profileDone },
      status: { done: false, current: paid, enabled: paid },
    };
  }

  function sidebarHtml(me) {
    const st = stepStatus(me);
    const rows = [
      { key: 'eligibility', label: 'Eligibility', sub: 'Done', done: true, enabled: false },
      { key: 'profile', label: 'Profile', sub: st.profile.done ? 'Done' : 'In progress', ...st.profile, route: 'profile' },
      { key: 'fee', label: 'Application Fee', sub: st.fee.done ? 'Paid' : st.fee.enabled ? (st.fee.current ? 'In progress' : '') : 'Unlocks after your profile', ...st.fee, route: 'fee' },
      { key: 'status', label: 'Application Status', sub: st.status.current ? 'Track your application' : 'Unlocks after payment', ...st.status, route: 'status' },
      { key: 'nexgen', label: 'NexGen Test', sub: 'Coming later', locked: true },
      { key: 'interview', label: 'Interview', sub: 'Coming later', locked: true },
      { key: 'offer', label: 'Offer Letter', sub: 'Coming later', locked: true },
      { key: 'confirm', label: 'Admission Confirmation', sub: 'Coming later', locked: true },
    ];
    const items = rows.map((r, i) => {
      const cls = ['step', r.done ? 'done' : '', r.current ? 'current' : '', (r.locked || r.enabled === false) && !r.done ? 'locked' : ''].join(' ');
      const inner = `<span class="dot">${r.done ? '&#10003;' : i + 1}</span>
        <span><span class="label">${esc(r.label)}</span><br><span class="sub">${esc(r.sub)}</span></span>`;
      const clickable = r.route && r.enabled !== false && !r.locked;
      return `<li class="${cls}">${clickable
        ? `<button class="step-btn" type="button" data-route="${r.route}">${inner}</button>`
        : `<div style="display:flex;gap:12px;flex:1">${inner}</div>`}</li>`;
    }).join('');
    return `<aside class="sidebar" aria-label="Admission process">
      <div class="eyebrow">ADMISSION PROCESS</div>
      <ol class="steps" style="list-style:none">${items}</ol>
      <div class="updates">
        <h3>NEXIS Updates <span class="tag-lime">LATEST</span></h3>
        ${updatesHtml()}
      </div>
    </aside>`;
  }

  function userChipHtml() {
    if (!S.me) return '';
    const a = S.me.application;
    const initial = esc((a.firstName || '?').charAt(0).toUpperCase());
    return `<div class="user-chip">
      <div><strong>${esc(a.firstName)} ${esc(a.lastName)}</strong>
        <small>${esc(a.applicationId || 'Application in progress')}</small></div>
      <span class="avatar">${initial}</span>
      <button class="btn btn-ghost btn-sm" type="button" data-action="logout">Log out</button>
    </div>`;
  }

  function shellLayout(pageHtml) {
    return `<section class="shell">
      ${sidebarHtml(S.me)}
      <div class="main">
        ${pageHtml}
        <div class="updates-mobile"><h3>NEXIS <em>Updates</em></h3>${updatesHtml()}</div>
        <p class="footer">Need help? Call <a href="tel:+91${S.config.helpPhone}">${esc(S.config.helpPhone)}</a> &middot;
          <a href="${esc(S.config.admissionsUrl)}" target="_blank" rel="noopener">Go to admissions page</a></p>
      </div>
    </section>`;
  }

  function renderUserChip() {
    $('#userChip').innerHTML = userChipHtml();
  }

  // ---------- Start / OTP ----------
  function renderStart(prefill = {}) {
    S.route = 'start';
    renderUserChip();
    app().innerHTML = landingLayout(`
      <span class="badge">Admissions 2027</span>
      <h1>Start your <em>application</em></h1>
      <p class="lede">Enter your basic details to begin. Already registered? Use the same mobile number to pick up where you left off.</p>
      <form id="startForm" novalidate>
        <div class="row">
          <div class="field"><label for="firstName">First name <span class="req">*</span></label>
            <input id="firstName" name="firstName" data-field="firstName" type="text" autocomplete="given-name" maxlength="60" value="${esc(prefill.firstName || '')}" required></div>
          <div class="field"><label for="lastName">Last name <span class="req">*</span></label>
            <input id="lastName" name="lastName" data-field="lastName" type="text" autocomplete="family-name" maxlength="60" value="${esc(prefill.lastName || '')}" required></div>
        </div>
        <div class="field"><label for="email">Email address <span class="req">*</span></label>
          <input id="email" name="email" data-field="email" type="email" autocomplete="email" maxlength="120" value="${esc(prefill.email || '')}" required></div>
        <div class="field"><label for="mobile">Mobile number <span class="req">*</span></label>
          <div class="phone-row"><div class="prefix">+91</div>
            <input id="mobile" name="mobile" data-field="mobile" type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="14" placeholder="10-digit mobile number" value="${esc(prefill.mobile || '')}" required></div>
        </div>
        <div class="form-message" id="startMsg" hidden></div>
        <button class="btn btn-block" type="submit" id="getOtpBtn">Get OTP &rarr;</button>
        <p class="consent">By continuing, you agree that NEXIS School of Business uses these details to run your application and to contact you about it.</p>
      </form>
    `);
    $('#startForm').addEventListener('submit', onStartSubmit);
  }

  async function onStartSubmit(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const msg = $('#startMsg');
    setMsg(msg, '');
    clearFieldErrors(form);
    const body = Object.fromEntries(new FormData(form));
    const problems = {};
    if (!body.firstName.trim()) problems.firstName = 'Enter your first name.';
    if (!body.lastName.trim()) problems.lastName = 'Enter your last name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(body.email.trim())) problems.email = 'Enter a valid email address.';
    if (!/^[6-9]\d{9}$/.test(body.mobile.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, ''))) problems.mobile = 'Enter a valid 10-digit mobile number.';
    if (Object.keys(problems).length) {
      markFieldErrors(form, problems);
      return;
    }
    const btn = $('#getOtpBtn');
    btn.disabled = true;
    btn.textContent = 'Sending OTP...';
    try {
      const res = await api('/api/auth/start', { method: 'POST', body: { ...body } });
      S.pendingMobile = res.mobile;
      S.otpDevCode = res.devOtp || null;
      S.resendAt = Date.now() + 30000;
      S.pendingForm = body;
      renderOtp(res);
    } catch (err) {
      setMsg(msg, err.message);
      btn.disabled = false;
      btn.innerHTML = 'Get OTP &rarr;';
    }
  }

  function renderOtp(res) {
    S.route = 'otp';
    const masked = S.pendingMobile.replace(/^\+91(\d{2})\d+(\d{2})$/, '+91 $1XXXX$2');
    app().innerHTML = landingLayout(`
      <span class="badge">Verify your number</span>
      <h1>Enter your <em>OTP</em></h1>
      <p class="lede">We sent a 6-digit code to <strong>${esc(masked)}</strong>. It expires in 5 minutes.</p>
      <form id="otpForm" novalidate>
        <div class="field"><label for="otp">One-time password <span class="req">*</span></label>
          <input id="otp" name="otp" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6"
            style="font-size:22px;letter-spacing:.4em;text-align:center" placeholder="------" data-field="otp" required></div>
        ${S.otpDevCode ? `<div class="form-message warn">Local test mode: your OTP is <strong>${esc(S.otpDevCode)}</strong> (no SMS provider is configured).</div>` : ''}
        <div class="form-message" id="otpMsg" hidden></div>
        <button class="btn btn-block" type="submit" id="verifyBtn">Verify &amp; continue &rarr;</button>
        <div class="actions" style="border:0;padding-top:12px;margin-top:8px">
          <button class="link-btn" type="button" id="backBtn">&larr; Change details</button>
          <span class="hint" id="resendHint"></span>
          <button class="link-btn" type="button" id="resendBtn" disabled>Resend OTP</button>
        </div>
      </form>
    `);
    $('#otpForm').addEventListener('submit', onVerify);
    $('#resendBtn').addEventListener('click', onResend);
    $('#backBtn').addEventListener('click', () => renderStart(S.pendingForm || {}));
    tickResend();
    $('#otp').focus();
  }

  let resendTimer;
  function tickResend() {
    clearInterval(resendTimer);
    const update = () => {
      const btn = $('#resendBtn');
      const hint = $('#resendHint');
      if (!btn) { clearInterval(resendTimer); return; }
      const left = Math.ceil((S.resendAt - Date.now()) / 1000);
      if (left > 0) {
        btn.disabled = true;
        hint.textContent = `Resend in ${left}s`;
      } else {
        btn.disabled = false;
        hint.textContent = '';
        clearInterval(resendTimer);
      }
    };
    update();
    resendTimer = setInterval(update, 500);
  }

  async function onResend() {
    const msg = $('#otpMsg');
    setMsg(msg, '');
    try {
      const res = await api('/api/auth/resend', { method: 'POST', body: { mobile: S.pendingMobile } });
      S.otpDevCode = res.devOtp || null;
      S.resendAt = Date.now() + 30000;
      renderOtp(res);
      setMsg($('#otpMsg'), 'A new OTP has been sent.', 'ok');
    } catch (err) {
      setMsg(msg, err.message);
    }
  }

  async function onVerify(e) {
    e.preventDefault();
    const msg = $('#otpMsg');
    setMsg(msg, '');
    const otp = $('#otp').value.trim();
    if (!/^\d{6}$/.test(otp)) { setMsg(msg, 'Enter the 6-digit OTP.'); return; }
    const btn = $('#verifyBtn');
    btn.disabled = true;
    try {
      const res = await api('/api/auth/verify', { method: 'POST', body: { mobile: S.pendingMobile, otp } });
      S.me = null;
      await loadMe();
      toast(`Welcome, ${res.application.firstName}!`);
      goToNextStep();
    } catch (err) {
      setMsg(msg, err.message);
      btn.disabled = false;
    }
  }

  // ---------- Loading and routing ----------
  async function loadMe() {
    const data = await api('/api/me');
    S.me = data;
    return data;
  }

  function goToNextStep() {
    const a = S.me.application;
    if (!a.profileCompleted) return go('profile');
    if (a.paymentStatus !== 'paid') return go('fee');
    return go('status');
  }

  function go(route) {
    S.route = route;
    renderUserChip();
    if (route === 'profile') return renderProfile();
    if (route === 'fee') return renderFee();
    if (route === 'status') return renderStatus();
    return renderStart();
  }

  // ---------- Profile ----------
  const opt = (list, selected) => list.map((v) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(v)}</option>`).join('');
  const radio = (name, list, selected) => list.map((v) => `
    <label class="chip"><input type="radio" name="${name}" value="${esc(v)}" ${v === selected ? 'checked' : ''}> ${esc(v)}</label>`).join('');

  function renderProfile() {
    const p = S.me.application.profile;
    const docs = S.me.documents.filter((d) => d.docType === 'identity_proof');
    const doc = docs[0];
    const o = S.config.options;
    const pct = p.class12Percentage === '' || p.class12Percentage === null ? '' : p.class12Percentage;
    app().innerHTML = shellLayout(`
      <div class="page-head">
        <div class="eyebrow-label">Step 2 of 4 &middot; Profile</div>
        <h1>Student <em>details</em></h1>
        <p>Tell us about yourself. You can save your progress and come back any time before you pay the fee.</p>
      </div>
      <form id="profileForm" class="card" novalidate>
        <div class="form-message" id="profileMsg" hidden></div>

        <div class="section-title first">Personal details</div>
        <div class="row">
          <div class="field"><label for="f-dateOfBirth">Date of birth <span class="req">*</span></label>
            <input id="f-dateOfBirth" type="date" name="dateOfBirth" data-field="dateOfBirth" value="${esc(p.dateOfBirth)}"></div>
          <div class="field"><span class="label">Gender <span class="req">*</span></span>
            <div class="radio-group" data-field="gender">${radio('gender', o.gender, p.gender)}</div></div>
        </div>
        <div class="field"><label for="f-address">Address <span class="req">*</span></label>
          <textarea id="f-address" name="address" data-field="address" maxlength="300">${esc(p.address)}</textarea></div>
        <div class="row">
          <div class="field"><label for="f-city">City <span class="req">*</span></label>
            <input id="f-city" type="text" name="city" data-field="city" maxlength="80" value="${esc(p.city)}"></div>
          <div class="field"><label for="f-state">State <span class="req">*</span></label>
            <input id="f-state" type="text" name="state" data-field="state" maxlength="80" value="${esc(p.state)}"></div>
        </div>

        <div class="section-title">Academic details</div>
        <div class="row">
          <div class="field"><label for="f-class12Year">Class 12 passing year <span class="req">*</span></label>
            <select id="f-class12Year" name="class12Year" data-field="class12Year"><option value="">Select year</option>${opt(o.years, p.class12Year)}</select></div>
          <div class="field"><label for="f-class12Board">Class 12 board <span class="req">*</span></label>
            <select id="f-class12Board" name="class12Board" data-field="class12Board"><option value="">Select board</option>${opt(o.board, p.class12Board)}</select></div>
        </div>
        <div class="row">
          <div class="field"><label for="f-class12Stream">Class 12 stream <span class="req">*</span></label>
            <select id="f-class12Stream" name="class12Stream" data-field="class12Stream"><option value="">Select stream</option>${opt(o.stream, p.class12Stream)}</select></div>
          <div class="field"><label for="f-class12Percentage">Class 12 percentage <span class="req">*</span></label>
            <input id="f-class12Percentage" type="number" name="class12Percentage" data-field="class12Percentage" min="0" max="100" step="0.01" inputmode="decimal" value="${esc(pct)}"></div>
        </div>
        <div class="field"><span class="label">Course preference <span class="req">*</span></span>
          <div class="radio-group" data-field="coursePreference">${radio('coursePreference', o.course, p.coursePreference)}</div></div>

        <div class="section-title">Parent / guardian details</div>
        <div class="row">
          <div class="field"><label for="f-guardianName">Parent / guardian name <span class="req">*</span></label>
            <input id="f-guardianName" type="text" name="guardianName" data-field="guardianName" maxlength="100" value="${esc(p.guardianName)}"></div>
          <div class="field"><label for="f-guardianRelation">Relationship <span class="req">*</span></label>
            <select id="f-guardianRelation" name="guardianRelation" data-field="guardianRelation"><option value="">Select</option>${opt(o.relation, p.guardianRelation)}</select></div>
        </div>
        <div class="row">
          <div class="field"><label for="f-guardianMobile">Mobile number <span class="req">*</span></label>
            <input id="f-guardianMobile" type="tel" name="guardianMobile" data-field="guardianMobile" inputmode="tel" maxlength="16" value="${esc(p.guardianMobile)}"></div>
          <div class="field"><label for="f-guardianEmail">Email address</label>
            <input id="f-guardianEmail" type="email" name="guardianEmail" data-field="guardianEmail" maxlength="120" value="${esc(p.guardianEmail)}"></div>
        </div>

        <div class="section-title">Additional questions</div>
        <div class="field"><label for="f-heardAbout">How did you hear about NEXIS? <span class="req">*</span></label>
          <select id="f-heardAbout" name="heardAbout" data-field="heardAbout"><option value="">Select</option>${opt(o.heard, p.heardAbout)}</select></div>
        <div class="field"><label for="f-whyNexis">Why do you want to join NEXIS? <span class="req">*</span></label>
          <textarea id="f-whyNexis" name="whyNexis" data-field="whyNexis" maxlength="600">${esc(p.whyNexis)}</textarea></div>

        <div class="section-title">Document upload</div>
        <div class="field" data-field="document">
          <span class="label">Identity proof (Aadhaar card or another accepted ID) <span class="req">*</span></span>
          <div class="doc-box ${doc ? 'has-file' : ''}">
            <div>
              ${doc
                ? `<div class="doc-name">&#10003; ${esc(doc.originalName)}</div><div class="hint">Uploaded. Upload again to replace it.</div>`
                : '<div class="hint">PDF, JPG or PNG, up to 5 MB.</div>'}
            </div>
            <label class="btn btn-ghost btn-sm" style="cursor:pointer">${doc ? 'Replace file' : 'Choose file'}
              <input type="file" id="docInput" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" hidden>
            </label>
          </div>
        </div>

        <div class="actions">
          <button class="btn btn-ghost" type="button" id="saveDraftBtn">Save progress</button>
          <button class="btn" type="submit" id="saveContinueBtn">Save and Continue &rarr;</button>
        </div>
      </form>
    `);

    $('#profileForm').addEventListener('submit', onProfileSubmit);
    $('#saveDraftBtn').addEventListener('click', onProfileDraft);
    $('#docInput').addEventListener('change', onDocumentUpload);
  }

  function readProfileForm() {
    const form = $('#profileForm');
    const d = Object.fromEntries(new FormData(form));
    return d;
  }

  async function onProfileDraft() {
    const btn = $('#saveDraftBtn');
    btn.disabled = true;
    try {
      await api('/api/profile/draft', { method: 'PUT', body: readProfileForm() });
      toast('Progress saved. You can come back and finish later.');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  async function onProfileSubmit(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const msg = $('#profileMsg');
    setMsg(msg, '');
    clearFieldErrors(form);
    const btn = $('#saveContinueBtn');
    btn.disabled = true;
    try {
      await api('/api/profile', { method: 'PUT', body: readProfileForm() });
      await loadMe();
      toast('Profile saved.');
      go('fee');
    } catch (err) {
      setMsg(msg, err.message);
      markFieldErrors(form, err.errors);
      btn.disabled = false;
    }
  }

  async function onDocumentUpload(e) {
    const file = e.currentTarget.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast('That file is larger than 5 MB.', 'error'); return; }
    const form = new FormData();
    form.append('file', file);
    form.append('docType', 'identity_proof');
    try {
      toast('Uploading...');
      await api('/api/documents', { method: 'POST', form });
      await loadMe();
      toast('Identity proof uploaded.');
      renderProfile();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ---------- Fee and payment ----------
  let razorpayLoader = null;
  function loadRazorpay() {
    if (window.Razorpay) return Promise.resolve();
    if (!razorpayLoader) {
      razorpayLoader = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://checkout.razorpay.com/v1/checkout.js';
        s.onload = resolve;
        s.onerror = () => reject(new Error('Could not load the payment window. Check your connection and try again.'));
        document.head.appendChild(s);
      });
    }
    return razorpayLoader;
  }

  function renderFee() {
    const a = S.me.application;
    if (a.paymentStatus === 'paid') return renderStatus();
    const fee = S.config.applicationFee;
    const q = S.feeQuote || { code: a.referralCode || '', discount: 0, payable: fee };
    const payable = q.payable ?? fee;
    const discount = q.discount ?? 0;
    const testMode = S.config.paymentMode === 'mock';
    app().innerHTML = shellLayout(`
      <div class="page-head">
        <div class="eyebrow-label">Step 3 of 4 &middot; Application fee</div>
        <h1>Application <em>fee</em></h1>
        <p>Pay the application fee online to generate your Application ID and receipt.</p>
      </div>
      <div class="two-col">
        <div class="card">
          <div class="field">
            <label for="refCode">Referral code <span class="hint" style="font-weight:400">(optional)</span></label>
            <div style="display:flex;gap:10px">
              <input id="refCode" type="text" maxlength="40" placeholder="Enter code" value="${esc(q.code || '')}" style="text-transform:uppercase">
              <button class="btn btn-ghost" type="button" id="applyCodeBtn" style="white-space:nowrap">Apply Code</button>
            </div>
            <div class="hint">If a friend or teacher referred you to NEXIS, add their code here.</div>
            <div class="form-message" id="codeMsg" hidden></div>
          </div>
          <table class="breakdown" aria-label="Fee breakdown">
            <tr><td>Application fee</td><td>${rupees(fee)}</td></tr>
            ${discount ? `<tr><td class="discount-text">Referral discount (${esc(q.code)})</td><td class="discount-text">&minus;${rupees(discount)}</td></tr>` : ''}
            <tr class="total"><td>Final payable amount</td><td>${rupees(payable)}</td></tr>
          </table>
          <p class="hint" style="margin-top:14px">The application fee is non-refundable.</p>
        </div>
        <div class="dark-card">
          <span class="pill on-dark">${discount ? 'Referral applied' : 'Secure payment'}</span>
          <div class="muted" style="margin-top:18px">Final payable amount</div>
          <div class="amount-big">${rupees(payable)}${discount ? `<s>${rupees(fee)}</s>` : ''}</div>
          ${discount ? `<div class="discount-text" style="color:#6fd38a">You save ${rupees(discount)}</div>` : '<div class="muted">Pay by UPI, cards, net banking or wallets.</div>'}
          <button class="btn btn-block" type="button" id="payNowBtn" style="margin-top:26px">Pay Now &rarr;</button>
          ${testMode ? '<p class="payment-mode-note" style="color:rgba(255,255,255,.65);margin-top:12px">Test mode: no real payment will be taken.</p>' : ''}
          <p class="muted" style="font-size:12.5px;margin-top:12px">Your payment receipt and Application ID will be sent to your email and WhatsApp.</p>
        </div>
      </div>
    `);
    $('#applyCodeBtn').addEventListener('click', onApplyCode);
    $('#payNowBtn').addEventListener('click', onPayNow);
  }

  async function onApplyCode() {
    const code = $('#refCode').value.trim();
    const msg = $('#codeMsg');
    setMsg(msg, '');
    if (!code) { S.feeQuote = null; renderFee(); return; }
    try {
      const res = await api('/api/referral/validate', { method: 'POST', body: { code } });
      if (!res.valid) { setMsg(msg, res.message); return; }
      S.feeQuote = { code: res.code, discount: res.discount, payable: res.payable };
      toast(res.message);
      renderFee();
    } catch (err) {
      setMsg(msg, err.message);
    }
  }

  async function onPayNow() {
    const btn = $('#payNowBtn');
    btn.disabled = true;
    btn.textContent = 'Opening payment...';
    try {
      const code = S.feeQuote?.code || '';
      const order = await api('/api/payment/order', { method: 'POST', body: { referralCode: code } });
      if (order.provider === 'mock') {
        // Local test mode (no Razorpay keys): simulate a successful payment.
        await finishPayment({ orderId: order.orderId });
        return;
      }
      await loadRazorpay();
      const rzp = new window.Razorpay({
        key: order.keyId,
        amount: order.amountPaise,
        currency: order.currency,
        name: order.name,
        description: order.description,
        order_id: order.orderId,
        prefill: order.prefill,
        theme: { color: '#d83755' },
        handler: (resp) => finishPayment({
          orderId: resp.razorpay_order_id,
          paymentId: resp.razorpay_payment_id,
          signature: resp.razorpay_signature,
        }),
        modal: { ondismiss: () => resetPayBtn() },
      });
      rzp.on('payment.failed', (resp) => {
        toast(resp?.error?.description || 'Payment failed. Please try again.', 'error');
        resetPayBtn();
      });
      rzp.open();
    } catch (err) {
      toast(err.message, 'error');
      resetPayBtn();
    }
  }

  function resetPayBtn() {
    const btn = $('#payNowBtn');
    if (btn) { btn.disabled = false; btn.textContent = 'Pay Now'; }
  }

  async function finishPayment(payload) {
    try {
      const res = await api('/api/payment/verify', { method: 'POST', body: payload });
      S.feeQuote = null;
      S.justPaid = true;
      await loadMe();
      toast('Payment successful. Your Application ID is ready.');
      renderPaid(res.application);
    } catch (err) {
      toast(err.message, 'error');
      resetPayBtn();
    }
  }

  function renderPaid(application) {
    S.route = 'fee';
    renderUserChip();
    app().innerHTML = shellLayout(`
      <div class="page-head">
        <div class="eyebrow-label">Step 3 of 4 &middot; Application fee</div>
        <h1>Payment <em>received</em></h1>
      </div>
      <div class="card success-box">
        <div class="tick">&#10003;</div>
        <h2>Thank you, ${esc(application.firstName)}!</h2>
        <p class="hint">Your Application ID</p>
        <div class="appid">${esc(application.applicationId)}</div>
        <p style="margin-top:12px">A payment receipt and confirmation have been sent to your email and WhatsApp.</p>
        <div class="actions" style="justify-content:center;border:0">
          <a class="btn btn-ghost" href="/api/receipt" target="_blank" rel="noopener">View receipt</a>
          <button class="btn" type="button" id="toStatusBtn">Track application status &rarr;</button>
        </div>
      </div>
    `);
    $('#toStatusBtn').addEventListener('click', () => go('status'));
  }

  // ---------- Status ----------
  // The status page refreshes itself every 30 seconds so changes made by the
  // admissions team appear without the student reloading.
  let statusPoll;
  async function renderStatus() {
    S.route = 'status';
    clearTimeout(statusPoll);
    renderUserChip();
    if (S.me.application.paymentStatus !== 'paid') return renderFee();
    let st;
    try {
      st = await api('/api/status');
    } catch (err) {
      toast(err.message, 'error');
      return;
    }
    statusPoll = setTimeout(() => { if (S.route === 'status' && !document.hidden) renderStatus(); }, 30000);
    if (S.route !== 'status') return;
    const idx = Math.max(0, st.stages.indexOf(st.status));
    const stages = st.stages.map((label, i) => `
      <div class="stage ${i <= idx ? 'reached' : ''} ${i === idx ? 'current' : ''}">${esc(label)}</div>`).join('');
    const history = st.history.slice().reverse().map((h) => `
      <li><strong>${esc(h.status)}</strong>${h.note ? ` &mdash; ${esc(h.note)}` : ''}
        <div class="when">${esc(new Date(h.createdAt).toLocaleString('en-IN'))}</div></li>`).join('');
    app().innerHTML = shellLayout(`
      <div class="page-head">
        <div class="eyebrow-label">Step 4 of 4 &middot; Application status</div>
        <h1>Application <em>status</em></h1>
        <p>This page updates automatically when our admissions team changes your status. We will also notify you by email and WhatsApp.</p>
      </div>
      <div class="card">
        <div style="display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;align-items:center">
          <div>
            <div class="hint">Application ID</div>
            <div class="appid" style="margin:4px 0 0">${esc(st.applicationId)}</div>
          </div>
          <span class="pill ok">${esc(st.status)}</span>
        </div>
        <div class="stage-track">${stages}</div>
        <div class="actions" style="border:0;margin-top:0;padding-top:0">
          <span class="hint">Receipt and Application ID are available any time.</span>
          <a class="btn btn-ghost btn-sm" href="/api/receipt" target="_blank" rel="noopener">View receipt</a>
        </div>
      </div>
      <div class="card" style="margin-top:18px">
        <h3>Activity</h3>
        <ul class="timeline" style="margin-top:14px">${history || '<li>No updates yet.</li>'}</ul>
      </div>
    `);
  }

  // ---------- Help ----------
  function openHelp() {
    const phone = S.config.helpPhone;
    $('#modalRoot').innerHTML = `
      <div class="modal-backdrop" id="helpBackdrop" role="dialog" aria-modal="true" aria-labelledby="helpTitle">
        <div class="modal">
          <button class="btn btn-ghost btn-sm close" type="button" data-action="close-modal" aria-label="Close">&times;</button>
          <h2 id="helpTitle">Need <em>help?</em></h2>
          <p class="lede">Our admissions team is happy to help you with your application.</p>
          <div class="contact">
            <a class="btn" href="tel:+91${esc(phone)}">Call us at ${esc(phone)}</a>
            <a class="btn btn-ghost" href="${esc(S.config.admissionsUrl)}" target="_blank" rel="noopener">Go to admissions page</a>
          </div>
        </div>
      </div>`;
  }

  function closeModal() { $('#modalRoot').innerHTML = ''; }

  // ---------- Event wiring ----------
  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-route],[data-action]');
    if (!t) return;
    if (t.dataset.route) return go(t.dataset.route);
    if (t.dataset.action === 'logout') {
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
      S.me = null; S.feeQuote = null; S.justPaid = false;
      renderUserChip();
      return renderStart();
    }
    if (t.dataset.action === 'close-modal') return closeModal();
  });

  document.addEventListener('click', (e) => {
    if (e.target.id === 'helpBackdrop') closeModal();
  });

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  $('#helpFab').addEventListener('click', openHelp);

  // ---------- Boot ----------
  async function boot() {
    try {
      const [config, updates] = await Promise.all([api('/api/config'), api('/api/updates')]);
      S.config = config;
      S.updates = updates;
    } catch (err) {
      app().innerHTML = '<div class="card" style="margin:40px auto;max-width:520px"><h2>Portal unavailable</h2><p>Please refresh the page in a moment.</p></div>';
      return;
    }
    try {
      await loadMe();
      renderUserChip();
      goToNextStep();
    } catch (_) {
      S.me = null;
      renderStart();
    }
  }

  boot();
})();
