// Outbound messaging: OTP SMS, WhatsApp and email.
// Each channel uses a real provider when its environment variables are set and
// otherwise logs the message to the server console (so local development works
// without any third-party accounts). Every attempt is recorded in `notifications`.
const nodemailer = require('nodemailer');
const { db } = require('../db');

const TWILIO_SID = process.env.TWILIO_ACCOUNT_SID;
const TWILIO_TOKEN = process.env.TWILIO_AUTH_TOKEN;
const TWILIO_SMS_FROM = process.env.TWILIO_SMS_FROM;          // e.g. +1xxxxxxxxxx
const TWILIO_WA_FROM = process.env.TWILIO_WHATSAPP_FROM;      // e.g. whatsapp:+14155238886
const SMTP_HOST = process.env.SMTP_HOST;
const MAIL_FROM = process.env.MAIL_FROM || 'NEXIS School of Business <admissions@nexisschool.com>';

let mailer = null;
if (SMTP_HOST) {
  mailer = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

async function logNotification({ applicationPk = null, channel, recipient, subject = null, message, delivery }) {
  await db.run(`INSERT INTO notifications (application_pk, channel, recipient, subject, message, delivery)
              VALUES (?, ?, ?, ?, ?, ?)`, applicationPk, channel, recipient, subject, message, delivery);
}

async function twilioSend({ from, to, body }) {
  const url = `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Messages.json`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${TWILIO_SID}:${TWILIO_TOKEN}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ From: from, To: to, Body: body }).toString(),
  });
  if (!res.ok) throw new Error(`Twilio ${res.status}: ${await res.text()}`);
}

const twilioReady = Boolean(TWILIO_SID && TWILIO_TOKEN);

/** Sends a one-time password by SMS. Returns the delivery mode used. */
async function sendOtpSms(mobile, code) {
  const body = `${code} is your NEXIS admissions OTP. It expires in 5 minutes. Do not share it with anyone.`;
  if (twilioReady && TWILIO_SMS_FROM) {
    try {
      await twilioSend({ from: TWILIO_SMS_FROM, to: mobile, body });
      await logNotification({ channel: 'sms', recipient: mobile, message: 'OTP sent', delivery: 'sent' });
      return 'sent';
    } catch (err) {
      console.error('[sms] failed:', err.message);
      await logNotification({ channel: 'sms', recipient: mobile, message: 'OTP send failed', delivery: 'failed' });
      throw new Error('Could not send the OTP right now. Please try again.');
    }
  }
  console.log(`[sms:dev] OTP for ${mobile}: ${code}`);
  await logNotification({ channel: 'sms', recipient: mobile, message: 'OTP (logged, no SMS provider configured)', delivery: 'logged' });
  return 'logged';
}

/** Sends a message to an applicant on every channel that is available. */
async function notifyApplicant(app, { subject, message }) {
  const results = [];

  if (mailer) {
    try {
      await mailer.sendMail({ from: MAIL_FROM, to: app.email, subject, text: message });
      await logNotification({ applicationPk: app.id, channel: 'email', recipient: app.email, subject, message, delivery: 'sent' });
      results.push('email');
    } catch (err) {
      console.error('[email] failed:', err.message);
      await logNotification({ applicationPk: app.id, channel: 'email', recipient: app.email, subject, message, delivery: 'failed' });
    }
  } else {
    console.log(`[email:dev] to ${app.email} | ${subject}\n${message}`);
    await logNotification({ applicationPk: app.id, channel: 'email', recipient: app.email, subject, message, delivery: 'logged' });
  }

  if (twilioReady && TWILIO_WA_FROM) {
    try {
      await twilioSend({ from: TWILIO_WA_FROM, to: `whatsapp:${app.mobile}`, body: message });
      await logNotification({ applicationPk: app.id, channel: 'whatsapp', recipient: app.mobile, message, delivery: 'sent' });
      results.push('whatsapp');
    } catch (err) {
      console.error('[whatsapp] failed:', err.message);
      await logNotification({ applicationPk: app.id, channel: 'whatsapp', recipient: app.mobile, message, delivery: 'failed' });
    }
  } else {
    console.log(`[whatsapp:dev] to ${app.mobile}: ${message}`);
    await logNotification({ applicationPk: app.id, channel: 'whatsapp', recipient: app.mobile, message, delivery: 'logged' });
  }
  return results;
}

module.exports = { sendOtpSms, notifyApplicant };
