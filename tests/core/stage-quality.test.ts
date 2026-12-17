import { describe, expect, it } from 'vitest';
import { QualityGovernor } from '../../src/ui/stage3d/quality';

type Q = 'high' | 'medium' | 'low';
/** «Машина»: сколько миллисекунд у неё уходит на кадр на каждом качестве. */
function make(cost: Record<Q, number>, start: Q = 'high') {
  const log: Q[] = [];
  const g = new QualityGovernor(start, (q) => log.push(q));
  /** прожить seconds секунд: каждый кадр длится столько, сколько стоит текущее качество */
  const run = (seconds: number) => { for (let t = 0; t < seconds;) { const dt = cost[g.quality] / 1000; g.frame(dt); t += dt; } };
  return { g, log, run, cost };
}
const FAST = { high: 16.7, medium: 16.7, low: 16.7 };

describe('автоупрощение сцены', () => {
  it('на быстрой машине остаётся на высоком', () => {
    const { g, log, run } = make(FAST);
    run(30);
    expect(g.quality).toBe('high');
    expect(log).toEqual([]);
    expect(Math.round(g.fps)).toBe(60);
  });

  it('кадр дольше 22 мс — шаг вниз через пару секунд, и только на одну ступень', () => {
    const { g, log, run } = make({ high: 30, medium: 12, low: 8 });
    run(1.5);
    expect(g.quality).toBe('high');      // окно в 2 с ещё не набралось
    run(1);
    expect(g.quality).toBe('medium');
    run(9);
    expect(log).toEqual(['medium']);     // medium машина тянет — дальше вниз не идём
  });

  it('пока идёт песня, вверх не поднимается — только после неё', () => {
    const m = make({ high: 30, medium: 10, low: 8 });
    m.g.holdUp = true;
    m.run(3);
    m.cost.high = 10;
    m.run(120);
    expect(m.log).toEqual(['medium']);
    m.g.holdUp = false;
    m.run(1);
    expect(m.g.quality).toBe('high');
  });

  it('совсем слабая машина доходит до низкого по ступенькам', () => {
    const { g, log, run } = make({ high: 60, medium: 40, low: 25 });
    run(3);
    expect(g.quality).toBe('medium');
    run(1);
    expect(g.quality).toBe('medium');    // сразу после смены — пауза 2,5 с: смена сама даёт рывок
    run(3);
    expect(g.quality).toBe('low');
    run(30);
    expect(log).toEqual(['medium', 'low']);
  });

  it('между 13 и 22 мс ничего не меняет', () => {
    const { log, run } = make({ high: 18, medium: 18, low: 18 }, 'medium');
    run(60);
    expect(log).toEqual([]);
  });

  it('вверх — только после шести быстрых секунд, и не раньше 12 с после шага вниз', () => {
    const m = make({ high: 30, medium: 10, low: 8 });
    m.run(2.5);
    expect(m.g.quality).toBe('medium');
    m.cost.high = 10;                    // нагрузка ушла (закрыли соседнюю вкладку)
    m.run(8);
    expect(m.g.quality).toBe('medium');  // быстро, но ещё рано
    m.run(8);
    expect(m.g.quality).toBe('high');
    m.run(60);
    expect(m.log).toEqual(['medium', 'high']);
  });

  it('если высокое машина не тянет — пробует вернуться не больше трёх раз: картинка не мигает', () => {
    const { g, log, run } = make({ high: 30, medium: 10, low: 8 });
    run(900);
    expect(log.filter((q) => q === 'high').length).toBe(3);
    expect(g.quality).toBe('medium');
    // и паузы между попытками растут
    expect(log.slice(0, 3)).toEqual(['medium', 'high', 'medium']);
  });

  it('одиночная заминка (вкладка была в фоне) качество не роняет', () => {
    const { g, log, run } = make(FAST);
    run(5);
    g.frame(3.5);
    run(5);
    g.frame(0.6);
    run(5);
    expect(log).toEqual([]);
    expect(g.quality).toBe('high');
  });

  it('без видеокарты, когда каждый кадр дольше четверти секунды, всё равно съезжает на низкое', () => {
    const { g, log, run } = make({ high: 900, medium: 600, low: 450 });
    run(12);
    expect(log).toEqual(['medium', 'low']);
    expect(g.fps).toBeLessThan(3);
  });

  it('ручной выбор отключает автоматику, «авто» включает снова', () => {
    const { g, log, run } = make({ high: 8, medium: 8, low: 8 });
    g.force('low');
    expect(g.auto).toBe(false);
    expect(log).toEqual(['low']);
    run(30);
    expect(g.quality).toBe('low');
    g.force('auto');
    expect(g.auto).toBe(true);
    run(10);
    expect(g.quality).toBe('medium');
    run(10);
    expect(g.quality).toBe('high');
  });
  it('посреди песни качество не меняет: сцена рисуется реже, шаг вниз — после песни', () => {
    const strides: number[] = [];
    const m = make({ high: 30, medium: 12, low: 8 });
    m.g.deferDown = true;
    // сцена через кадр — машина успевает, на каждом кадре — нет
    m.g.onStride = (n) => { strides.push(n); m.cost.high = n === 1 ? 30 : 14; };
    m.run(3);
    expect(m.log).toEqual([]);            // шейдеры и буферы посреди песни не пересобираются
    expect(strides).toEqual([2]);
    m.run(2);
    expect(strides).toEqual([2]);         // разгрузки хватило
    m.g.deferDown = false;
    m.g.settle();
    expect(m.log).toEqual(['medium']);    // долг возвращён между песнями
    expect(m.g.stride).toBe(1);
    expect(strides).toEqual([2, 1]);
  });

  it('если реже рисовать не помогает — после двух разгрузок качество всё же падает', () => {
    const strides: number[] = [];
    const m = make({ high: 40, medium: 12, low: 8 });
    m.g.deferDown = true;
    m.g.onStride = (n) => strides.push(n);
    m.run(12);
    expect(strides).toEqual([2, 4]);
    expect(m.log).toEqual(['medium']);
    m.g.settle();
    expect(m.g.stride).toBe(1);
    expect(m.log).toEqual(['medium']);    // настоящий шаг уже сделан — второй раз не штрафуем
  });

  it('песня прошла без просадок — после неё ничего не меняется', () => {
    const m = make(FAST);
    m.g.deferDown = true;
    m.run(60);
    m.g.settle();
    expect(m.log).toEqual([]);
    expect(m.g.quality).toBe('high');
  });
  it('чужая нагрузка прошла — сцена возвращается к полной частоте, качество после песни прежнее', () => {
    const strides: number[] = [];
    let busy = true;                      // соседняя программа заняла видеокарту
    const m = make({ high: 30, medium: 12, low: 8 });
    m.g.deferDown = true;
    // под чужой нагрузкой игра успевает, только когда сцена рисуется вчетверо реже
    m.g.onStride = (n) => { strides.push(n); m.cost.high = busy && n < 4 ? 30 : 16.7; };
    m.run(6);
    expect(strides).toEqual([2, 4]);
    busy = false;                         // и освободила
    m.run(20);
    expect(strides).toEqual([2, 4, 2, 1]);
    expect(m.log).toEqual([]);
    m.g.settle();
    expect(m.log).toEqual([]);            // долга нет — качество не трогаем
    expect(m.g.quality).toBe('high');
  });

  it('если полную частоту машина не держит — пробует вернуть её всё реже', () => {
    const strides: number[] = [];
    const m = make({ high: 30, medium: 12, low: 8 });
    m.g.deferDown = true;
    // сцена через кадр — успеваем, на каждом кадре — нет
    m.g.onStride = (n) => { strides.push(n); m.cost.high = n === 1 ? 30 : 16.7; };
    m.run(120);
    const tries = strides.filter((n) => n === 1).length;
    expect(tries).toBeGreaterThanOrEqual(2);
    expect(tries).toBeLessThanOrEqual(4);   // паузы между попытками растут: 4, 12, 36, 60 секунд
    expect(m.log).toEqual([]);
    m.g.settle();
    expect(m.log).toEqual(['medium']);
  });
});
