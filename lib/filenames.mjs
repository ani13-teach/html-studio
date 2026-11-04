export function resultFilename(providerName, sequence) {
  const name = String(providerName || '手动编辑').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().replace(/[. ]+$/, '') || '手动编辑';
  return name + '-' + sequence + '.html';
}

export function nextGenerationNumber(history, provider) {
  const records = history.filter(record => record.providerId
    ? record.providerId === provider?.id
    : record.providerName === (provider?.name || '手动编辑') && record.model === (provider?.model || ''));
  return records.reduce((max, record) => Math.max(max, Number.isSafeInteger(record.generationNumber) ? record.generationNumber : 0), records.length) + 1;
}
