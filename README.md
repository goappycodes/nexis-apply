# NEXIS Admissions Portal (2027 batch)

One portal where students apply, verify their mobile, fill their profile, upload ID, pay the
application fee and track their status, plus an admin panel for the NEXIS admissions team.

## Run it locally

Requires Node.js 20 or newer.

```powershell
npm install
npm start
```

- Student portal: http://localhost:3000
- Admin panel: http://localhost:3000/admin (dev password `nexis-admin-dev` until you set `ADMIN_PASSWORD`)

With no `.env` file the portal runs in **local test mode**:
- OTPs are printed in the server console and shown on the OTP screen (no SMS is sent).
- Payments are simulated (no Razorpay call). This is refused when `NODE_ENV=production`.
- Emails and WhatsApp messages are printed to the console and listed in Admin > Notifications.
- The database is a local embedded Postgres in `data/pglite` and uploads go to `data/uploads`.

Copy `.env.example` to `.env` and fill in the keys to switch each of these to the real service.

## Database and file storage: Supabase

The portal stores all records in **Supabase Postgres** and all uploaded files in **Supabase Storage**.

1. Create a project at https://supabase.com (choose the Mumbai region for India).
2. In the dashboard click **Connect**, copy the **Session pooler** connection string and put it in
   `.env` as `DATABASE_URL`, with your database password filled in.
3. In **Project Settings > API** copy the **Project URL** into `SUPABASE_URL` and the
   **service_role** secret into `SUPABASE_SERVICE_ROLE_KEY`.
4. Run `npm start`. On first start the portal:
   - creates all tables (applications, documents, payments, referral_codes, status_history,
     notifications, nexgen_slots, nexis_updates, otps, sessions, settings) in the `public` schema,
   - turns on Row Level Security for every table, with no policies, so nothing can be read or
     written through Supabase's public API or anon key (only this server can access the data),
   - creates two Storage buckets: `applicant-documents` (private, ID proofs) and
     `nexis-updates` (public, sidebar photos).

The startup log confirms which database and storage are in use. You can browse the data in the
Supabase **Table Editor** and the files under **Storage**.

Keep `SUPABASE_SERVICE_ROLE_KEY` and `DATABASE_URL` secret: they give full access to the data.
Never put them in browser code or commit `.env`.

## Student flow

| Step | Page | Notes |
|---|---|---|
| 1 | Start Your Application | First/last name, email, mobile, **Get OTP**; highlight video on the left (set the URL in Admin > Settings) |
| 2 | OTP verification | 6-digit OTP, 5-minute expiry, **Resend OTP** after 30 s, 5 attempts max |
| 3 | Student Details | Personal, academic, course preference, parent/guardian, additional questions, identity proof upload; **Save progress** and **Save and Continue** |
| 4 | Application Fee | Fee, referral code + **Apply Code**, final payable amount, **Pay Now** (Razorpay). On success: Application ID, receipt, email + WhatsApp confirmation |
| 5 | Application Status | Application Submitted, Under Review, Shortlisted. Refreshes every 30 s; student is notified on every change |

Every page after login has the **Admission Process** sidebar (done / current / locked steps,
including NexGen Test, Interview, Offer Letter and Admission Confirmation as "coming later")
and the **NEXIS Updates** section. **Need help?** shows "Call us at 9733124000" and
"Go to admissions page" (https://nexisschool.com/ug/admission-fee).

Students resume later by entering the same mobile number and verifying the OTP.

## Admin panel

- Applications: search by name, mobile, email or Application ID; filter by status / payment
- Application drawer: view and edit details, open uploaded documents, payment history,
  apply a referral code (before payment), change status (notifies the student), send a message
- NexGen Test Slots: add, edit, delete slots
- NEXIS Updates: add, edit, hide, delete (photo + short description)
- Referral Codes: percentage or flat discounts, activate/deactivate, usage tracking
- Notifications: log of every email / WhatsApp / SMS
- Settings: application fee and highlight video URL

Interview details, offer letters, scholarships and admission-fee tracking are listed under
"Coming later" for the next phase.

## "Apply for 2027" button on nexisschool.com

`website-snippet/apply-button.html` has a ready-made button. Change its link to the URL where
this portal is deployed (for example `https://apply.nexisschool.com`).

## Going live checklist

1. Set `NODE_ENV=production`, a strong `ADMIN_PASSWORD` and `SESSION_SECRET`.
2. Add Razorpay live keys (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`).
3. Add Twilio (SMS OTP + WhatsApp) and SMTP settings. WhatsApp messages to students who have
   not messaged you first need approved WhatsApp templates.
4. The official NEXIS logos and fonts from the brand kit are in `public/assets` and `public/fonts`.
5. Connect Supabase (above) and turn on its backups (daily backups are included on paid plans).
6. Serve over HTTPS.

## Project layout

```
server.js              Express app: student API, admin API, receipts
db.js                  Postgres schema (Supabase or local embedded) and settings
services/storage.js    Supabase Storage for uploads (local disk fallback)
services/messaging.js  OTP SMS, WhatsApp, email (Twilio / SMTP, console fallback)
services/payments.js   Razorpay orders + signature verification (test-mode fallback)
public/index.html      Student portal (js/app.js)
public/admin.html      Admin panel (js/admin.js)
public/css/            Styles
data/                  Local development database and uploads only (not committed)
```
