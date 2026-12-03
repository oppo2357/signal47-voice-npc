import crypto from 'node:crypto';

/**
 * Escapes XML attribute and element values safely.
 */
export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Computes Twilio's HMAC-SHA1 X-Twilio-Signature for a webhook URL + POST form params.
 */
export function computeTwilioSignature(authToken, url, params = {}) {
  let payload = String(url);
  const sortedKeys = Object.keys(params).sort();
  for (const key of sortedKeys) {
    payload += key + String(params[key] ?? '');
  }
  return crypto.createHmac('sha1', authToken).update(payload, 'utf8').digest('base64');
}

/**
 * Constant-time signature verification.
 * When TWILIO_AUTH_TOKEN is unset, allows local/demo mode explicitly.
 */
export function verifyTwilioSignature({ authToken, signature, url, params }) {
  if (!authToken) {
    return { valid: true, mode: 'demo-unsigned' };
  }
  if (!signature || typeof signature !== 'string') {
    return { valid: false, mode: 'strict', reason: 'Missing X-Twilio-Signature header' };
  }
  const expected = computeTwilioSignature(authToken, url, params);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const receivedBuf = Buffer.from(signature.trim(), 'utf8');
  if (expectedBuf.length !== receivedBuf.length) {
    return { valid: false, mode: 'strict', reason: 'Signature length mismatch' };
  }
  const match = crypto.timingSafeEqual(expectedBuf, receivedBuf);
  return {
    valid: match,
    mode: 'strict',
    reason: match ? undefined : 'Signature mismatch',
  };
}

/**
 * Builds the ConversationRelay TwiML response for Signal 47: Orbital Airlock.
 */
export function buildConversationRelayTwiml({
  wsUrl,
  welcomeGreeting,
  ttsProvider = 'Google',
  voice = 'en-US-Journey-F',
  language = 'en-US',
  actionUrl = '',
}) {
  // Normalize legacy <Say> syntax like "Google.en-US-Journey-F" into ConversationRelay attributes
  let resolvedProvider = ttsProvider;
  let resolvedVoice = voice;
  if (typeof voice === 'string' && voice.includes('.')) {
    const [pref, ...rest] = voice.split('.');
    if (pref && rest.length > 0) {
      resolvedProvider = pref;
      resolvedVoice = rest.join('.');
    }
  }
  const attrs = [
    `url="${escapeXml(wsUrl)}"`,
    `welcomeGreeting="${escapeXml(welcomeGreeting)}"`,
    `welcomeInterruptible="true"`,
    `interruptible="true"`,
    `dtmfDetection="true"`,
    `language="${escapeXml(language)}"`,
    `ttsProvider="${escapeXml(resolvedProvider)}"`,
    `voice="${escapeXml(resolvedVoice)}"`,
  ];
  const connectAttrs = actionUrl ? ` action="${escapeXml(actionUrl)}"` : '';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Connect${connectAttrs}>`,
    `    <ConversationRelay ${attrs.join(' ')} />`,
    '  </Connect>',
    '</Response>',
  ].join('\n');
}
