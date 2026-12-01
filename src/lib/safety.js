import { automod } from '../../config/server.config.js';

// The AutoMod patterns, reused for text the bot posts on someone's behalf (form answers, email
// previews). AutoMod only checks messages members send, not the bot's own.
const patterns = automod.flatMap((r) => r.regexPatterns).map((p) => new RegExp(p, 'g'));

export const containsSensitive = (text = '') => patterns.some((re) => {
  re.lastIndex = 0;
  return re.test(text);
});

export const redactSensitive = (text = '') => patterns.reduce((t, re) => t.replace(re, '[redacted]'), text);

export const SENSITIVE_WARNING = 'That looks like an SSN or card number, so it wasn\'t posted. Remove it and try again. HR and Finance collect those through secure links only.';
