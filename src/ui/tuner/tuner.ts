import './tuner.css';
import { h } from '../theme/dom';
import { action } from '../theme/icons';
import { onFrame } from '../theme/anim';
import { audioContext } from '../../audio/clock';
import { openMicSource, unavailableMicHint, type Source } from '../play/sources';
import { startPitchInput, type PitchInput } from '../../audio/tuner-input';
import { TuningSession } from '../../game/tuning-session';
import { midiToFreq } from '../../game/music';
import { BigGauge } from './big-gauge';
import { Neck } from '../fretboard/neck';
import type { GameConfig } from '../../game/config';

export function openTuner(root: HTMLElement, config: GameConfig) {
  const session = new TuningSession();
  const gauge = new BigGauge();
  const neck = new Neck();
  neck.flip = config.flipStrings;
  const close = action('utility.close', 'close', 'Закрыть', true);
  const listen = action('primary', 'mic', 'Включить микрофон');
  const status = h('div.tn-status', { role: 'status' });
  const buttons = session.strings.map(s => {
    const frequency = midiToFreq(s.midi);
    const button = h('button.string', { title: 'Послушать ' + s.name },
      h('small', null, String(s.string)), h('b', null, s.name), h('span', null, frequency.toFixed(1) + ' Гц'));
    button.onclick = async () => {
      const ctx = audioContext();
      await ctx.resume();
      const t = ctx.currentTime;
      const gain = ctx.createGain();
      gain.connect(ctx.destination);
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(.19, t + .012);
      gain.gain.exponentialRampToValueAtTime(.0001, t + 1.8);
      const tone = ctx.createOscillator();
      tone.type = 'triangle';
      tone.frequency.value = frequency;
      tone.connect(gain);
      tone.start(t);
      tone.stop(t + 1.85);
      tone.onended = () => { tone.disconnect(); gain.disconnect(); };
      neck.show(s.midi, performance.now() / 1000);
    };
    return button;
  });
  const dial = h('dialog.ah-panel.tuner', { 'aria-label': 'Тюнер' },
    h('div.fn-set__head', null, h('h2', null, 'Тюнер'), close),
    h('div.tn-main', null, gauge.el, h('div.tn-controls', null,
      h('h3', null, 'Стандартный строй'), h('p', null, 'Нажми на ноту, чтобы послушать струну. Для проверки сыграй её в микрофон.'),
      h('div.tn-strings', null, ...buttons), listen, status)), neck.el) as HTMLDialogElement;
  root.append(dial);
  dial.showModal();
  const resize = () => neck.resize();
  resize();
  window.addEventListener('resize', resize);
  let source: Source | undefined;
  let input: PitchInput | undefined;
  let lastMidi: number | null = null;
  const release = () => {
    input?.stop();
    source?.stop();
    input = source = undefined;
    listen.lastElementChild!.textContent = 'Включить микрофон';
    listen.setAttribute('aria-label', 'Включить микрофон');
  };
  listen.onclick = async () => {
    if (source) { release(); status.textContent = ''; return; }
    listen.disabled = true;
    status.textContent = 'Ожидание доступа…';
    try {
      const mic = await openMicSource(config.inputDeviceId || undefined);
      if (!dial.open) { mic.stop(); return; }
      source = mic;
      input = startPitchInput(audioContext(), source.node);
      await input.ready;
      listen.lastElementChild!.textContent = 'Выключить микрофон';
      listen.setAttribute('aria-label', 'Выключить микрофон');
    } catch (e) {
      release();
      status.textContent = unavailableMicHint(e) ?? 'Проверь доступ к микрофону в браузере.';
    } finally { listen.disabled = false; }
  };
  const stop = onFrame((dt, time) => {
    const r = input?.tracker.read();
    const sound = r?.midi != null && r.cents != null;
    gauge.set({ name: sound ? r.name : null, cents: sound ? r.cents : null, hz: sound ? r.hz : null, stable: !!r?.stable });
    session.update({ midi: r?.midi ?? null, cents: r?.cents ?? null, stable: !!(sound && r.stable) }, dt);
    if (input) status.textContent = session.tunedCount === 6 ? 'Гитара настроена!' : 'Настроено струн — ' + session.tunedCount + ' из 6';
    if (!sound) gauge.hint(input ? 'Сыграй открытую струну' : 'Ля первой октавы · 440 Гц');
    else if (r.stable) gauge.hint(!session.active ? 'Зажатая струна' : Math.abs(r.cents!) <= 5 ? 'Строит!' : r.cents! < 0 ? 'Подтяни струну ↑' : 'Ослабь струну ↓');
    const midi = sound && r.stable ? r.midi : null;
    if (midi != null && midi !== lastMidi) neck.show(midi, time);
    lastMidi = midi;
    neck.setSustain(midi != null, time);
    neck.draw(time);
    buttons.forEach((b, i) => {
      const string = session.strings[i];
      b.classList.toggle('active', session.active === string.string);
      b.classList.toggle('tuned', string.tuned);
    });
  });
  close.onclick = () => dial.close();
  dial.onclose = () => {
    window.removeEventListener('resize', resize);
    stop(); release(); gauge.dispose(); dial.remove();
  };
}
