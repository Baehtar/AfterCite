export async function deliverAlerts(store, channel, sendAlert, signal) {
  for (let count = 0; count < 5 && !signal?.aborted; count++) {
    const alert = store.claimAlert(channel);
    if (!alert) return;
    store.finishAlert(channel, alert, await sendAlert(alert, signal));
  }
}
