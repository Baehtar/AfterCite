import { canonicalDoi, sourceUrl } from './research.mjs';

export function whatsappSender(env = process.env, fetcher = fetch) {
  if (env.WHATSAPP_ENABLED !== 'true') return undefined;
  const { WHATSAPP_TOKEN: token, WHATSAPP_PHONE_NUMBER_ID: phoneId, WHATSAPP_TO: to,
    WHATSAPP_API_VERSION: version, WHATSAPP_TEMPLATE: template = 'aftercite_citation_alert',
    WHATSAPP_LANGUAGE: language = 'en_US' } = env;
  if (!token || !/^\d{5,25}$/.test(phoneId ?? '') || !/^\+[1-9]\d{7,14}$/.test(to ?? '') ||
      !/^v\d{1,3}\.\d{1,2}$/.test(version ?? '') || !/^[a-z0-9_]{1,100}$/.test(template) ||
      !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(language)) {
    throw new Error('WhatsApp alerts need valid token, sender ID, opted-in recipient, API version and template settings. See README.');
  }
  const endpoint = 'https://graph.facebook.com/' + version + '/' + phoneId + '/messages';
  return async ({ notice, title }, signal) => {
    const doi = canonicalDoi(notice.noticeDoi);
    if (!doi) return { status: 'failed', message: 'Publisher notice has no valid DOI.' };
    const label = notice.type.replaceAll('_', ' ');
    const cleanTitle = title.replace(/\s+/g, ' ').trim().slice(0, 240) || notice.doi;
    try {
      const response = await fetcher(endpoint, {
        method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: to.slice(1), type: 'template',
          template: { name: template, language: { code: language }, components: [{ type: 'body',
            parameters: [label, cleanTitle, sourceUrl(doi)].map(text => ({ type: 'text', text })),
          }] },
        }),
      });
      if (!response.ok) {
        return { status: response.status >= 500 || response.status === 408 ? 'unknown' : 'failed',
          message: 'WhatsApp API returned HTTP ' + response.status + '.' };
      }
      const result = await response.json();
      if (typeof result.messages?.[0]?.id === 'string' && result.messages[0].id) {
        return { status: 'accepted', message: 'WhatsApp accepted the alert.' };
      }
    } catch {
      // Meta may have accepted the request before the connection or response failed.
    }
    return { status: 'unknown', message: 'WhatsApp acceptance could not be confirmed.' };
  };
}
