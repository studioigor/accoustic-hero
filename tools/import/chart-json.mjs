// chart.json руками читаемый и правимый: каждое событие — одна строка.
const note = (n) => `{ "string": ${n.string}, "fret": ${n.fret}, "midi": ${n.midi} }`;

export function eventLine(e) {
  let s = `{ "t": ${e.t}, "dur": ${e.dur}, "notes": [${e.notes.map(note).join(', ')}]`;
  if (e.name) s += `, "name": ${JSON.stringify(e.name)}`;
  if (e.dir) s += `, "dir": ${JSON.stringify(e.dir)}`;
  return s + ' }';
}

const level = (list) => (list.length ? `[\n${list.map((e) => '      ' + eventLine(e)).join(',\n')}\n    ]` : '[]');

/** Текст chart.json. Порядок полей — как в договоре с экраном. */
export function stringifyChart(c) {
  const lines = ['{'];
  lines.push(`  "title": ${JSON.stringify(c.title)},`);
  lines.push(`  "bpm": ${c.bpm},`);
  lines.push(`  "offsetMs": ${c.offsetMs},`);
  lines.push(`  "tuning": [${c.tuning.join(', ')}],`);
  lines.push(`  "duration": ${c.duration},`);
  lines.push(`  "audio": {\n${Object.entries(c.audio).map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n  },`);
  lines.push('  "levels": {');
  lines.push(`    "hard": ${level(c.levels.hard)},`);
  lines.push(`    "medium": ${level(c.levels.medium)},`);
  lines.push(`    "easy": ${level(c.levels.easy)}`);
  lines.push('  },');
  const imp = c.import;
  const impLines = [];
  for (const [k, v] of Object.entries(imp)) {
    if (k === 'doubts') impLines.push(`    "doubts": ${v.length ? `[\n${v.map((d) => '      ' + JSON.stringify(d)).join(',\n')}\n    ]` : '[]'}`);
    else impLines.push(`    ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  }
  lines.push(`  "import": {\n${impLines.join(',\n')}\n  }`);
  lines.push('}');
  return lines.join('\n') + '\n';
}
