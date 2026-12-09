// Razorpay integration for the application fee.
// - With RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET set: real Razorpay orders + signature verification.
// - Without them (local development only): a clearly labelled mock payment is used so the
//   full flow can be tested. Mock payments are refused when NODE_ENV=production.
const crypto = require('node:crypto');
const Razorpay = require('razorpay');

const KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const razorpay = KEY_ID && KEY_SECRET ? new Razorpay({ key_id: KEY_ID, key_secret: KEY_SECRET }) : null;

const mode = razorpay ? 'razorpay' : 'mock';

if (!razorpay) {
  console.warn('[payments] RAZORPAY_KEY_ID/RAZORPAY_KEY_SECRET not set: using MOCK payments (test only).');
}

/** Creates a payment order for `amountRupees`. Returns what the browser needs to open checkout. */
async function createOrder({ amountRupees, receipt }) {
  if (razorpay) {
    const order = await razorpay.orders.create({
      amount: Math.round(amountRupees * 100), // Razorpay works in paise
      currency: 'INR',
      receipt,
    });
    return { provider: 'razorpay', orderId: order.id, keyId: KEY_ID, amount: order.amount, currency: order.currency };
  }
  if (IS_PRODUCTION) throw new Error('Payment gateway is not configured.');
  return {
    provider: 'mock',
    orderId: `mock_${crypto.randomBytes(8).toString('hex')}`,
    keyId: null,
    amount: Math.round(amountRupees * 100),
    currency: 'INR',
  };
}

/** Verifies a successful Razorpay checkout callback. Returns the payment id. */
function verifyRazorpayPayment({ orderId, paymentId, signature }) {
  if (!KEY_SECRET) throw new Error('Payment gateway is not configured.');
  const expected = crypto.createHmac('sha256', KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature || ''));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('Payment signature could not be verified.');
  }
  return paymentId;
}

module.exports = { createOrder, verifyRazorpayPayment, mode, IS_PRODUCTION };
