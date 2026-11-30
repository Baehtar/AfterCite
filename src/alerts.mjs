export async function deliverAlerts(store, channel, sendAlert, shouldStop = () => false) {
  for (let count = 0; count < 5 && !shouldStop(); count++) {
    const alert = store.claimAlert(channel);
    if (!alert) return;
    store.finishAlert(channel, alert, await sendAlert(alert));
  }
}
