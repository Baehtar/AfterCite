import { canonicalDoi, sourceUrl } from './research.mjs';

export function telegramSender(env = process.env, fetcher = fetch) {
  if (env.TELEGRAM_ENABLED !== 'true') return undefined;
  const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chatId } = env;
  if (!/^\d+:[a-zA-Z0-9_-]+$/.test(token ?? '') || !/^-?[1-9]\d{0,15}$/.test(chatId ?? '')) {
    throw new Error('Telegram alerts need a bot token and a numeric chat ID. See README.');
  }
  const endpoint = 'https://api.telegram.org/bot' + token + '/sendMessage';
  return async ({ notice, title }, signal) => {
    const doi = canonicalDoi(notice.noticeDoi);
    if (!doi) return { status: 'failed', message: 'Publisher notice has no valid DOI.' };
    const label = notice.type.replaceAll('_', ' ');
    const cleanTitle = title.replace(/\s+/g, ' ').trim().slice(0, 240) || notice.doi;
    const text = ['Aftercite citation alert', '', cleanTitle, 'Publisher update: ' + label, sourceUrl(doi),
      '', 'Open Aftercite to review the affected citation.'].join('\n');
    try {
      const response = await fetcher(endpoint, {
        method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, link_preview_options: { is_disabled: true } }),
      });
      if (!response.ok) {
        return { status: response.status >= 500 || response.status === 408 ? 'unknown' : 'failed',
          message: 'Telegram Bot API returned HTTP ' + response.status + '.' };
      }
      const result = await response.json();
      if (result.ok && Number.isInteger(result.result?.message_id)) {
        return { status: 'accepted', message: 'Telegram accepted the alert.' };
      }
      if (result.ok === false) return { status: 'failed', message: 'Telegram rejected the alert.' };
    } catch {
      // Avoid recording provider errors, which may contain the token-bearing URL.
    }
    return { status: 'unknown', message: 'Telegram acceptance could not be confirmed.' };
  };
}
