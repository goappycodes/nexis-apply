// NEXIS admissions portal - admin panel (vanilla JS)
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const root = () => $('#admin');
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rupees = (n) => (n === null || n === undefined || n === '' ? '-' : '₹' + Number(n).toLocaleString('en-IN'));
  const when = (s) => (s ? new Date(String(s).replace(' ', 'T') + (String(s).includes('Z') || String(s).includes('+') ? '' : 'Z')).toLocaleString('en-IN') : '-');
  const tagClass = (s) => String(s || '').replace('Application ', '').replace(/\s+/g, '');

  const A = { tab: 'applications', q: '', status: '', payment: '', offset: 0, options: null };

  async function api(path, { method = 'GET', body, form } = {}) {
    const opts = { method, credentials: 'same-origin', headers: {} };
    if (form) opts.body = form;
    else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const res = await fetch(path, opts);
    let data = {};
    try { data = await res.json(); } catch (_) { /* empty */ }
    if (res.status === 401 && path !== '/api/admin/login') { renderLogin(); throw new Error('Please log in again.'); }
    if (!res.ok) throw new Error(data.error || 'Request failed.');
    return data;
  }

  let toastTimer;
  function toast(text, type = 'ok') {
    const el = $('#toast');
    el.textContent = text;
    el.className = 'toast' + (type === 'error' ? ' error' : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3000);
  }

  // ---------- Login ----------
  function renderLogin() {
    $('#logoutBtn').hidden = true;
    root().innerHTML = `
      <div class="card login-card">
        <h2>Admissions team <em>login</em></h2>
        <p class="hint">Sign in to manage applications, NexGen slots and NEXIS updates.</p>
        <form id="loginForm">
          <div class="field"><label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required></div>
          <div class="form-message error" id="loginMsg" hidden></div>
          <button class="btn btn-block" type="submit">Log in</button>
        </form>
      </div>`;
    $('#loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/login', { method: 'POST', body: { password: $('#pw').value } });
        start();
      } catch (err) {
        const m = $('#loginMsg'); m.hidden = false; m.textContent = err.message;
      }
    });
  }

  // ---------- Shell ----------
  const TABS = [
    ['applications', 'Applications'],
    ['slots', 'NexGen Test Slots'],
    ['updates', 'NEXIS Updates'],
    ['referrals', 'Referral Codes'],
    ['notifications', 'Notifications'],
    ['settings', 'Settings'],
    ['later', 'Coming later'],
  ];

  function renderShell() {
    $('#logoutBtn').hidden = false;
    root().innerHTML = `
      <div class="admin-wrap">
        <div class="stats" id="stats"></div>
        <nav class="tabs" role="tablist">${TABS.map(([k, l]) => `<button class="tab ${A.tab === k ? 'active' : ''}" data-tab="${k}" role="tab">${l}</button>`).join('')}</nav>
        <section id="tabBody"></section>
      </div>`;
    loadStats();
    renderTab();
  }

  async function loadStats() {
    try {
      const s = await api('/api/admin/stats');
      $('#stats').innerHTML = [
        [s.total, 'Total applicants'],
        [s.awaitingPayment, 'Profile done, fee pending'],
        [s.paid, 'Fees paid'],
        [rupees(s.revenue), 'Application fees collected'],
        [s.byStatus['Under Review'], 'Under review'],
        [s.byStatus.Shortlisted, 'Shortlisted'],
      ].map(([n, l]) => `<div class="stat"><div class="n">${esc(n)}</div><div class="l">${esc(l)}</div></div>`).join('');
    } catch (_) { /* handled */ }
  }

  function renderTab() {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === A.tab));
    const fn = { applications: tabApplications, slots: tabSlots, updates: tabUpdates, referrals: tabReferrals, notifications: tabNotifications, settings: tabSettings, later: tabLater }[A.tab];
    fn();
  }

  // ---------- Applications ----------
  async function tabApplications() {
    const body = $('#tabBody');
    body.innerHTML = `
      <div class="toolbar">
        <input id="q" type="search" placeholder="Search by name, mobile number, email or Application ID" value="${esc(A.q)}">
        <select id="fStatus">
          <option value="">All statuses</option>
          ${['Not Submitted', 'Application Submitted', 'Under Review', 'Shortlisted'].map((s) => `<option ${A.status === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
        <select id="fPayment">
          <option value="">Any payment</option>
          <option value="paid" ${A.payment === 'paid' ? 'selected' : ''}>Paid</option>
          <option value="unpaid" ${A.payment === 'unpaid' ? 'selected' : ''}>Unpaid</option>
        </select>
      </div>
      <div class="table-wrap" id="appTable"><div class="empty">Loading...</div></div>
      <div class="toolbar" style="justify-content:space-between;margin-top:12px" id="pager"></div>`;
    let t;
    $('#q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { A.q = e.target.value.trim(); A.offset = 0; loadApplications(); }, 250); });
    $('#fStatus').addEventListener('change', (e) => { A.status = e.target.value; A.offset = 0; loadApplications(); });
    $('#fPayment').addEventListener('change', (e) => { A.payment = e.target.value; A.offset = 0; loadApplications(); });
    loadApplications();
  }

  async function loadApplications() {
    const params = new URLSearchParams({ q: A.q, status: A.status, payment: A.payment, offset: A.offset, limit: 50 });
    const data = await api('/api/admin/applications?' + params);
    const wrap = $('#appTable');
    if (!wrap) return;
    if (!data.items.length) {
      wrap.innerHTML = '<div class="empty">No applications match your search.</div>';
    } else {
      wrap.innerHTML = `<table class="data"><thead><tr>
        <th>Application ID</th><th>Name</th><th>Mobile</th><th>Course</th><th>Profile</th><th>Fee</th><th>Status</th><th>Started</th>
      </tr></thead><tbody>${data.items.map((a) => `
        <tr class="clickable" data-open="${a.id}">
          <td>${esc(a.applicationId || '-')}</td>
          <td><strong>${esc(a.firstName)} ${esc(a.lastName)}</strong><br><span class="hint">${esc(a.email)}</span></td>
          <td>${esc(a.mobile)}</td>
          <td>${esc(a.profile.coursePreference || '-')}</td>
          <td>${a.profileCompleted ? 'Complete' : 'In progress'}</td>
          <td><span class="status-tag ${a.paymentStatus}">${a.paymentStatus === 'paid' ? 'Paid ' + rupees(a.payableAmount) : 'Unpaid'}</span></td>
          <td><span class="status-tag ${tagClass(a.status)}">${esc(a.status)}</span></td>
          <td>${esc(when(a.createdAt))}</td>
        </tr>`).join('')}</tbody></table>`;
    }
    const from = data.total ? A.offset + 1 : 0;
    const to = Math.min(A.offset + 50, data.total);
    $('#pager').innerHTML = `<span class="hint">Showing ${from}-${to} of ${data.total}</span>
      <span class="group" style="display:flex;gap:8px">
        <button class="btn btn-ghost btn-sm" data-page="-1" ${A.offset === 0 ? 'disabled' : ''}>Previous</button>
        <button class="btn btn-ghost btn-sm" data-page="1" ${to >= data.total ? 'disabled' : ''}>Next</button>
      </span>`;
  }

  async function openApplication(id) {
    let d;
    try { d = await api(`/api/admin/applications/${id}`); } catch (err) { toast(err.message, 'error'); return; }
    const a = d.application;
    const p = a.profile;
    const paid = a.paymentStatus === 'paid';
    $('#modalRoot').innerHTML = `
      <div class="drawer-backdrop" id="drawerBackdrop">
        <div class="drawer" role="dialog" aria-modal="true" aria-label="Application details">
          <div class="drawer-head">
            <div>
              <div class="hint">${esc(a.applicationId || 'No Application ID yet (fee unpaid)')}</div>
              <h2>${esc(a.firstName)} ${esc(a.lastName)}</h2>
              <span class="status-tag ${tagClass(a.status)}">${esc(a.status)}</span>
              <span class="status-tag ${a.paymentStatus}">${paid ? 'Fee paid' : 'Fee unpaid'}</span>
            </div>
            <button class="btn btn-ghost btn-sm" data-close type="button">Close</button>
          </div>

          <div class="card">
            <h3>Change application status</h3>
            ${paid ? `
              <div class="grid-2">
                <div class="field"><label for="newStatus">Status</label>
                  <select id="newStatus">${d.statuses.map((s) => `<option ${s === a.status ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
                <div class="field"><label for="statusNote">Note to student (optional)</label><input id="statusNote" type="text" maxlength="300"></div>
              </div>
              <button class="btn btn-sm" id="saveStatusBtn" type="button">Update status and notify student</button>`
              : '<p class="hint">Status can be changed once the application fee is paid.</p>'}
          </div>

          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
              <h3 style="margin:0">Student details</h3>
              <button class="btn btn-ghost btn-sm" id="editToggle" type="button">Edit details</button>
            </div>
            <div id="detailsView" style="margin-top:14px">
              <dl class="kv">
                <dt>Email</dt><dd>${esc(a.email)}</dd>
                <dt>Mobile</dt><dd>${esc(a.mobile)}</dd>
                <dt>Date of birth</dt><dd>${esc(p.dateOfBirth || '-')}</dd>
                <dt>Gender</dt><dd>${esc(p.gender || '-')}</dd>
                <dt>Address</dt><dd>${esc(p.address || '-')}</dd>
                <dt>City / State</dt><dd>${esc([p.city, p.state].filter(Boolean).join(', ') || '-')}</dd>
                <dt>Class 12</dt><dd>${esc([p.class12Year, p.class12Board, p.class12Stream].filter(Boolean).join(' · ') || '-')}${p.class12Percentage !== '' && p.class12Percentage !== null ? ` · ${esc(p.class12Percentage)}%` : ''}</dd>
                <dt>Course preference</dt><dd>${esc(p.coursePreference || '-')}</dd>
                <dt>Parent / guardian</dt><dd>${esc(p.guardianName || '-')}${p.guardianRelation ? ` (${esc(p.guardianRelation)})` : ''}<br>${esc(p.guardianMobile || '')} ${esc(p.guardianEmail || '')}</dd>
                <dt>Heard about NEXIS</dt><dd>${esc(p.heardAbout || '-')}</dd>
                <dt>Why NEXIS</dt><dd>${esc(p.whyNexis || '-')}</dd>
              </dl>
            </div>
            <form id="editForm" hidden style="margin-top:14px">${editFormHtml(a)}</form>
          </div>

          <div class="card">
            <h3>Documents</h3>
            ${d.documents.length ? `<ul>${d.documents.map((doc) => `
              <li><a href="/api/admin/documents/${doc.id}" target="_blank" rel="noopener">${esc(doc.originalName)}</a>
                <span class="hint">(${doc.docType === 'identity_proof' ? 'Identity proof' : esc(doc.docType)}, ${Math.round(doc.sizeBytes / 1024)} KB, ${esc(when(doc.createdAt))})</span></li>`).join('')}</ul>`
              : '<p class="hint">No documents uploaded yet.</p>'}
          </div>

          <div class="card">
            <h3>Application fee</h3>
            <dl class="kv" style="margin-bottom:12px">
              <dt>Payment status</dt><dd>${paid ? `Paid on ${esc(when(a.paidAt))}` : 'Not paid'}</dd>
              <dt>Fee / discount / payable</dt><dd>${rupees(a.feeAmount)} / ${rupees(a.discountAmount)} / ${rupees(a.payableAmount)}</dd>
              <dt>Referral code</dt><dd>${esc(a.referralCode || '-')}</dd>
            </dl>
            ${!paid ? `<div class="toolbar"><input id="adminRef" type="text" placeholder="Apply a referral code" value="${esc(a.referralCode || '')}" style="text-transform:uppercase">
              <button class="btn btn-ghost btn-sm" id="applyRefBtn" type="button">Apply code</button></div>` : ''}
            ${d.payments.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Receipt</th><th>Amount</th><th>Status</th><th>Provider ref</th><th>Paid at</th></tr></thead><tbody>
              ${d.payments.map((x) => `<tr><td>${esc(x.receiptNo || '-')}</td><td>${rupees(x.amount)}</td><td>${esc(x.status)}</td><td>${esc(x.paymentId || x.orderId)}</td><td>${esc(when(x.paidAt))}</td></tr>`).join('')}
            </tbody></table></div>` : '<p class="hint">No payment attempts yet.</p>'}
          </div>

          <div class="card">
            <h3>Send a notification</h3>
            <p class="hint">Sent to the student by email and WhatsApp.</p>
            <div class="field"><label for="nSubject">Subject (email)</label><input id="nSubject" type="text" maxlength="150" placeholder="Message from NEXIS admissions"></div>
            <div class="field"><label for="nMessage">Message</label><textarea id="nMessage" maxlength="1000"></textarea></div>
            <button class="btn btn-sm" id="sendNoteBtn" type="button">Send notification</button>
          </div>

          <div class="card">
            <h3>Status history</h3>
            ${d.history.length ? `<ul class="timeline" style="margin-top:12px">${d.history.map((h) => `<li><strong>${esc(h.status)}</strong> <span class="hint">by ${esc(h.changedBy)}</span>${h.note ? `<br>${esc(h.note)}` : ''}<div class="when">${esc(when(h.createdAt))}</div></li>`).join('')}</ul>` : '<p class="hint">No status changes yet.</p>'}
            <h3 style="margin-top:18px">Messages sent</h3>
            ${d.notifications.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>When</th><th>Channel</th><th>Message</th><th>Delivery</th></tr></thead><tbody>
              ${d.notifications.map((n) => `<tr><td>${esc(when(n.createdAt))}</td><td>${esc(n.channel)}</td><td>${esc(n.message)}</td><td>${esc(n.delivery)}</td></tr>`).join('')}
            </tbody></table></div>` : '<p class="hint">No messages yet.</p>'}
          </div>
        </div>
      </div>`;

    $('#editToggle').addEventListener('click', () => { $('#editForm').hidden = !$('#editForm').hidden; $('#detailsView').hidden = !$('#editForm').hidden; });
    $('#editForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api(`/api/admin/applications/${a.id}`, { method: 'PUT', body: Object.fromEntries(new FormData(e.currentTarget)) });
        toast('Details saved.');
        openApplication(a.id);
        loadApplications();
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#saveStatusBtn')?.addEventListener('click', async () => {
      try {
        await api(`/api/admin/applications/${a.id}/status`, { method: 'PUT', body: { status: $('#newStatus').value, note: $('#statusNote').value } });
        toast('Status updated. The student has been notified.');
        openApplication(a.id); loadApplications(); loadStats();
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#applyRefBtn')?.addEventListener('click', async () => {
      try {
        await api(`/api/admin/applications/${a.id}/referral`, { method: 'POST', body: { code: $('#adminRef').value } });
        toast('Referral code updated.');
        openApplication(a.id);
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#sendNoteBtn').addEventListener('click', async () => {
      const message = $('#nMessage').value.trim();
      if (!message) { toast('Write a message first.', 'error'); return; }
      try {
        await api(`/api/admin/applications/${a.id}/notify`, { method: 'POST', body: { subject: $('#nSubject').value, message } });
        toast('Notification sent.');
        openApplication(a.id);
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  function editFormHtml(a) {
    const p = a.profile;
    const o = A.options || {};
    const sel = (name, list, value) => `<select name="${name}"><option value="">-</option>${(list || []).map((v) => `<option ${v === value ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
    const inp = (name, value, type = 'text') => `<input name="${name}" type="${type}" value="${esc(value ?? '')}">`;
    const f = (label, control) => `<div class="field"><label>${label}</label>${control}</div>`;
    return `
      <div class="grid-2">
        ${f('First name', inp('firstName', a.firstName))}${f('Last name', inp('lastName', a.lastName))}
        ${f('Email', inp('email', a.email, 'email'))}${f('Mobile', inp('mobile', a.mobile, 'tel'))}
        ${f('Date of birth', inp('dateOfBirth', p.dateOfBirth, 'date'))}${f('Gender', sel('gender', o.gender, p.gender))}
        ${f('City', inp('city', p.city))}${f('State', inp('state', p.state))}
        ${f('Class 12 year', sel('class12Year', o.years, p.class12Year))}${f('Class 12 board', sel('class12Board', o.board, p.class12Board))}
        ${f('Class 12 stream', sel('class12Stream', o.stream, p.class12Stream))}${f('Class 12 %', inp('class12Percentage', p.class12Percentage, 'number'))}
        ${f('Course preference', sel('coursePreference', o.course, p.coursePreference))}${f('Heard about NEXIS', sel('heardAbout', o.heard, p.heardAbout))}
        ${f('Guardian name', inp('guardianName', p.guardianName))}${f('Relationship', sel('guardianRelation', o.relation, p.guardianRelation))}
        ${f('Guardian mobile', inp('guardianMobile', p.guardianMobile, 'tel'))}${f('Guardian email', inp('guardianEmail', p.guardianEmail, 'email'))}
      </div>
      ${f('Address', `<textarea name="address">${esc(p.address)}</textarea>`)}
      ${f('Why NEXIS', `<textarea name="whyNexis">${esc(p.whyNexis)}</textarea>`)}
      <button class="btn btn-sm" type="submit">Save details</button>`;
  }

  // ---------- NexGen slots ----------
  async function tabSlots() {
    const slots = await api('/api/admin/slots');
    $('#tabBody').innerHTML = `
      <div class="grid-2" style="align-items:start">
        <form class="card" id="slotForm">
          <h3 id="slotFormTitle">Add a NexGen test slot</h3>
          <input type="hidden" name="id">
          <div class="field"><label>Title</label><input name="title" type="text" required placeholder="NexGen Test - Batch 1"></div>
          <div class="grid-2">
            <div class="field"><label>Starts</label><input name="startsAt" type="datetime-local" required></div>
            <div class="field"><label>Ends</label><input name="endsAt" type="datetime-local"></div>
            <div class="field"><label>Mode</label><select name="mode"><option value="online">Online</option><option value="campus">On campus</option></select></div>
            <div class="field"><label>Capacity</label><input name="capacity" type="number" min="1" value="50"></div>
          </div>
          <div class="field"><label>Venue or link</label><input name="venue" type="text"></div>
          <div class="field"><label>Details for students</label><textarea name="details"></textarea></div>
          <label class="chip" style="display:inline-flex;gap:6px;margin-bottom:14px"><input type="checkbox" name="active" checked style="display:inline"> Active</label>
          <div class="actions" style="margin-top:6px"><button class="btn btn-ghost btn-sm" type="reset" id="slotReset">Clear</button><button class="btn btn-sm" type="submit">Save slot</button></div>
        </form>
        <div class="table-wrap">${slots.length ? `<table class="data"><thead><tr><th>Slot</th><th>When</th><th>Mode</th><th>Seats</th><th></th></tr></thead><tbody>
          ${slots.map((s) => `<tr><td><strong>${esc(s.title)}</strong>${s.active ? '' : ' <span class="status-tag">Inactive</span>'}<br><span class="hint">${esc(s.venue || '')}</span></td>
            <td>${esc(new Date(s.startsAt).toLocaleString('en-IN'))}</td><td>${esc(s.mode)}</td><td>${s.booked}/${s.capacity}</td>
            <td style="white-space:nowrap"><button class="btn btn-ghost btn-sm" data-edit-slot='${esc(JSON.stringify(s))}'>Edit</button>
              <button class="btn btn-danger btn-sm" data-del-slot="${s.id}">Delete</button></td></tr>`).join('')}
        </tbody></table>` : '<div class="empty">No NexGen test slots yet. Add the first one.</div>'}</div>
      </div>
      <p class="hint" style="margin-top:12px">Student booking of NexGen slots will open when the NexGen Test step goes live.</p>`;
    $('#slotForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      const body = Object.fromEntries(fd);
      body.active = fd.get('active') === 'on';
      try {
        if (body.id) await api(`/api/admin/slots/${body.id}`, { method: 'PUT', body });
        else await api('/api/admin/slots', { method: 'POST', body });
        toast('Slot saved.');
        tabSlots();
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#slotReset').addEventListener('click', () => { $('#slotFormTitle').textContent = 'Add a NexGen test slot'; $('#slotForm [name=id]').value = ''; });
  }

  function fillSlotForm(s) {
    const f = $('#slotForm');
    const el = (n) => f.elements.namedItem(n);
    $('#slotFormTitle').textContent = 'Edit slot';
    el('id').value = s.id;
    el('title').value = s.title;
    el('startsAt').value = (s.startsAt || '').slice(0, 16);
    el('endsAt').value = (s.endsAt || '').slice(0, 16);
    el('mode').value = s.mode || 'online';
    el('capacity').value = s.capacity;
    el('venue').value = s.venue || '';
    el('details').value = s.details || '';
    el('active').checked = s.active;
    f.scrollIntoView({ behavior: 'smooth' });
  }

  // ---------- NEXIS updates ----------
  async function tabUpdates() {
    const items = await api('/api/admin/updates');
    $('#tabBody').innerHTML = `
      <div class="grid-2" style="align-items:start">
        <form class="card" id="updForm" enctype="multipart/form-data">
          <h3 id="updFormTitle">Add a NEXIS update</h3>
          <p class="hint">Shown in the left sidebar of the student portal: one photograph and one short description.</p>
          <input type="hidden" name="id">
          <div class="field"><label>Category</label>
            <input name="category" list="updCats" type="text" placeholder="Masterclass, Internship, Startup Bootcamp...">
            <datalist id="updCats">${['Masterclass', 'Internship', 'Startup Bootcamp', 'Sports', 'Industry Visit', 'Student Event', 'Workshop'].map((c) => `<option value="${c}">`).join('')}</datalist></div>
          <div class="field"><label>Short description</label><textarea name="description" maxlength="300" required></textarea></div>
          <div class="field"><label>Photograph <span class="hint">(JPG, PNG or WebP, max 4 MB)</span></label><input name="image" type="file" accept="image/jpeg,image/png,image/webp"></div>
          <div class="grid-2">
            <div class="field"><label>Display order</label><input name="sortOrder" type="number" value="0"></div>
            <div class="field"><label>Visible</label><select name="active"><option value="true">Yes</option><option value="false">No (hidden)</option></select></div>
          </div>
          <div class="actions" style="margin-top:6px"><button class="btn btn-ghost btn-sm" type="reset" id="updReset">Clear</button><button class="btn btn-sm" type="submit">Save update</button></div>
        </form>
        <div class="update-admin">${items.length ? items.map((u) => `
          <article class="update-card">
            ${u.imageUrl ? `<img src="${esc(u.imageUrl)}" alt="">` : ''}
            <div class="body">
              ${u.category ? `<div class="cat">${esc(u.category)}</div>` : ''}
              <p>${esc(u.description)}</p>
              <div class="hint">Order ${u.sortOrder}${u.active ? '' : ' · Hidden'}</div>
              <div class="actions"><button class="btn btn-ghost btn-sm" data-edit-upd='${esc(JSON.stringify(u))}'>Edit</button>
                <button class="btn btn-danger btn-sm" data-del-upd="${u.id}">Delete</button></div>
            </div>
          </article>`).join('') : '<div class="empty">No updates yet. Add masterclasses, internships, events and more.</div>'}</div>
      </div>`;
    $('#updForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const id = form.get('id');
      if (!form.get('image')?.size) form.delete('image');
      try {
        if (id) await api(`/api/admin/updates/${id}`, { method: 'PUT', form });
        else await api('/api/admin/updates', { method: 'POST', form });
        toast('Update saved.');
        tabUpdates();
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#updReset').addEventListener('click', () => { $('#updFormTitle').textContent = 'Add a NEXIS update'; $('#updForm [name=id]').value = ''; });
  }

  function fillUpdateForm(u) {
    const f = $('#updForm');
    const el = (n) => f.elements.namedItem(n);
    $('#updFormTitle').textContent = 'Edit update (leave photo empty to keep it)';
    el('id').value = u.id;
    el('category').value = u.category || '';
    el('description').value = u.description;
    el('sortOrder').value = u.sortOrder;
    el('active').value = u.active ? 'true' : 'false';
    f.scrollIntoView({ behavior: 'smooth' });
  }

  // ---------- Referral codes ----------
  async function tabReferrals() {
    const codes = await api('/api/admin/referral-codes');
    $('#tabBody').innerHTML = `
      <div class="grid-2" style="align-items:start">
        <form class="card" id="refForm">
          <h3>Create a referral code</h3>
          <div class="field"><label>Code</label><input name="code" type="text" required placeholder="FRIEND20" style="text-transform:uppercase"></div>
          <div class="grid-2">
            <div class="field"><label>Discount type</label><select name="discountType"><option value="percent">Percentage (%)</option><option value="flat">Flat amount (&#8377;)</option></select></div>
            <div class="field"><label>Discount value</label><input name="discountValue" type="number" min="1" required></div>
          </div>
          <div class="field"><label>Note (who it belongs to, campaign...)</label><input name="note" type="text"></div>
          <button class="btn btn-sm" type="submit">Create code</button>
        </form>
        <div class="table-wrap">${codes.length ? `<table class="data"><thead><tr><th>Code</th><th>Discount</th><th>Used (paid / total)</th><th>Status</th><th></th></tr></thead><tbody>
          ${codes.map((c) => `<tr><td><strong>${esc(c.code)}</strong><br><span class="hint">${esc(c.note || '')}</span></td>
            <td>${c.discountType === 'percent' ? `${c.discountValue}%` : rupees(c.discountValue)}</td>
            <td>${c.paidUses} / ${c.totalUses}</td>
            <td>${c.active ? '<span class="status-tag paid">Active</span>' : '<span class="status-tag">Inactive</span>'}</td>
            <td style="white-space:nowrap"><button class="btn btn-ghost btn-sm" data-toggle-code="${esc(c.code)}" data-active="${c.active}">${c.active ? 'Deactivate' : 'Activate'}</button>
              <button class="btn btn-danger btn-sm" data-del-code="${esc(c.code)}">Delete</button></td></tr>`).join('')}
        </tbody></table>` : '<div class="empty">No referral codes yet.</div>'}</div>
      </div>`;
    $('#refForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/referral-codes', { method: 'POST', body: Object.fromEntries(new FormData(e.currentTarget)) });
        toast('Referral code created.');
        tabReferrals();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // ---------- Notifications ----------
  async function tabNotifications() {
    const rows = await api('/api/admin/notifications');
    $('#tabBody').innerHTML = `
      <p class="hint">Every email, WhatsApp and SMS the portal has sent (or logged, when a provider is not configured yet). To message a student, open their application.</p>
      <div class="table-wrap">${rows.length ? `<table class="data"><thead><tr><th>When</th><th>Student</th><th>Channel</th><th>To</th><th>Message</th><th>Delivery</th></tr></thead><tbody>
        ${rows.map((n) => `<tr><td style="white-space:nowrap">${esc(when(n.createdAt))}</td><td>${esc(n.name || '-')}<br><span class="hint">${esc(n.applicationId || '')}</span></td>
          <td>${esc(n.channel)}</td><td>${esc(n.recipient)}</td><td>${n.subject ? `<strong>${esc(n.subject)}</strong><br>` : ''}${esc(n.message)}</td><td>${esc(n.delivery)}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">Nothing sent yet.</div>'}</div>`;
  }

  // ---------- Settings ----------
  async function tabSettings() {
    const s = await api('/api/admin/settings');
    $('#tabBody').innerHTML = `
      <form class="card" id="setForm" style="max-width:640px">
        <h3>Portal settings</h3>
        <div class="field"><label>Application fee (&#8377;)</label><input name="applicationFee" type="number" min="1" value="${esc(s.applicationFee)}" required></div>
        <div class="field"><label>NEXIS highlight video URL</label><input name="videoUrl" type="url" value="${esc(s.videoUrl)}" placeholder="https://www.youtube.com/watch?v=... or a .mp4 link">
          <span class="hint">Shown beside the Start Your Application form. YouTube links and direct video files both work.</span></div>
        <p class="hint">Payment gateway: <strong>${s.paymentMode === 'razorpay' ? 'Razorpay (live keys configured)' : 'Test mode (Razorpay keys not configured)'}</strong></p>
        <button class="btn btn-sm" type="submit">Save settings</button>
      </form>`;
    $('#setForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/settings', { method: 'PUT', body: Object.fromEntries(new FormData(e.currentTarget)) });
        toast('Settings saved.');
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  function tabLater() {
    $('#tabBody').innerHTML = `
      <div class="later-note">
        <h3>Planned for the next phase</h3>
        <p>These admin tools are part of the post-admission process and will be added when those steps go live for students:</p>
        <ul>
          <li>Update interview details</li>
          <li>Upload offer letters</li>
          <li>Update scholarship details</li>
          <li>Track admission fee payments</li>
          <li>Student NexGen test slot booking (slots can already be managed in the NexGen Test Slots tab)</li>
        </ul>
      </div>`;
  }

  // ---------- Event delegation ----------
  document.addEventListener('click', async (e) => {
    const t = e.target;
    const tab = t.closest('[data-tab]');
    if (tab) { A.tab = tab.dataset.tab; renderTab(); return; }
    const row = t.closest('[data-open]');
    if (row) { openApplication(row.dataset.open); return; }
    if (t.closest('[data-close]') || t.id === 'drawerBackdrop') { $('#modalRoot').innerHTML = ''; return; }
    const page = t.closest('[data-page]');
    if (page && !page.disabled) { A.offset = Math.max(0, A.offset + Number(page.dataset.page) * 50); loadApplications(); return; }
    if (t.dataset.editSlot) { fillSlotForm(JSON.parse(t.dataset.editSlot)); return; }
    if (t.dataset.delSlot && confirm('Delete this NexGen slot?')) { await api(`/api/admin/slots/${t.dataset.delSlot}`, { method: 'DELETE' }); toast('Slot deleted.'); tabSlots(); return; }
    if (t.dataset.editUpd) { fillUpdateForm(JSON.parse(t.dataset.editUpd)); return; }
    if (t.dataset.delUpd && confirm('Delete this NEXIS update? Students will no longer see it.')) { await api(`/api/admin/updates/${t.dataset.delUpd}`, { method: 'DELETE' }); toast('Update deleted.'); tabUpdates(); return; }
    if (t.dataset.toggleCode) {
      await api(`/api/admin/referral-codes/${encodeURIComponent(t.dataset.toggleCode)}`, { method: 'PUT', body: { active: t.dataset.active !== 'true' } });
      tabReferrals(); return;
    }
    if (t.dataset.delCode && confirm(`Delete referral code ${t.dataset.delCode}?`)) { await api(`/api/admin/referral-codes/${encodeURIComponent(t.dataset.delCode)}`, { method: 'DELETE' }); tabReferrals(); }
  });

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#modalRoot').innerHTML = ''; });

  $('#logoutBtn').addEventListener('click', async () => {
    await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
    renderLogin();
  });

  async function start() {
    try {
      await api('/api/admin/me');
      if (!A.options) A.options = (await api('/api/config')).options;
      renderShell();
    } catch (_) {
      renderLogin();
    }
  }

  start();
})();
