export interface LyricLine { t: number; text: string }

/** Время в LRC относится к исходной записи. Пустая строка с меткой гасит текст в проигрыше. */
export function parseLrc(source: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const row of source.split(/\r?\n/)) {
    const match = /^\[(\d+):([0-5]\d(?:\.\d{1,3})?)\]\s*(.*)$/.exec(row.trim());
    if (match) lines.push({ t: Number(match[1]) * 60 + Number(match[2]), text: match[3] });
  }
  return lines.sort((a, b) => a.t - b.t);
}

/** Ищем заново по времени, чтобы повтор с любого места сразу попал на нужную строку. */
export function lyricAt(lines: LyricLine[], t: number): string {
  let lo = 0, hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].t <= t) lo = mid + 1;
    else hi = mid;
  }
  return lines[lo - 1]?.text ?? '';
}
