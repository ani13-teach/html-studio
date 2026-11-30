const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

export function toBeijingISO(value = Date.now()) {
  const date = new Date(value);
  return new Date(date.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, -1) + '+08:00';
}

export function beijingInputValue(value = Date.now()) {
  return toBeijingISO(value).slice(0, 16);
}

export function formatBeijingTime(value) {
  return toBeijingISO(value).slice(0, 19).replace('T', ' ') + '（北京时间）';
}

export function normalizeDegradationRecord(record) {
  if (typeof record?.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt))) return record;
  const createdAt = toBeijingISO(record.createdAt);
  return createdAt === record.createdAt ? record : { ...record, createdAt };
}
