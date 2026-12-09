import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startRestingPointer } from './resting-pointer';

function move(target: Element, x: number, y: number) {
  target.dispatchEvent(
    new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y, screenX: x, screenY: y }),
  );
}

/** Linux WebKit under Playwright reports `screenX` and `screenY` as 0 on every move (AJA-3577). */
function moveWithoutScreen(target: Element, x: number, y: number) {
  target.dispatchEvent(
    new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y, screenX: 0, screenY: 0 }),
  );
}

function key(name: string) {
  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: name }));
}

describe('duran işaretçi motoru', () => {
  let stop: () => void;
  let option: HTMLElement;
  let outside: HTMLElement;
  const heard = vi.fn();

  beforeEach(() => {
    document.body.innerHTML =
      '<div class="ant-select-dropdown"><div class="ant-select-item-option"></div></div><p></p>';
    option = document.querySelector<HTMLElement>('.ant-select-item-option')!;
    outside = document.querySelector<HTMLElement>('p')!;
    option.addEventListener('mousemove', heard);
    outside.addEventListener('mousemove', heard);
    heard.mockClear();
    stop = startRestingPointer();
  });

  afterEach(() => {
    stop();
    document.body.innerHTML = '';
  });

  it('klavyeden sonra yerinde duran işaretçinin hareketini seçeneğe iletmez', () => {
    move(outside, 60, 501);
    heard.mockClear();
    key('ArrowDown');
    move(option, 60, 501);
    expect(heard).not.toHaveBeenCalled();
  });

  it('işaretçi gerçekten oynayınca hareketi iletir', () => {
    move(outside, 60, 501);
    key('ArrowDown');
    heard.mockClear();
    move(option, 61, 501);
    expect(heard).toHaveBeenCalledTimes(1);
    // Gerçek hareketten sonra işaretçi yeniden söz sahibidir.
    move(option, 61, 501);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('ekran konumu hep 0 olsa da gerçek hareketi iletir', () => {
    moveWithoutScreen(outside, 69, 73);
    key('ArrowDown');
    heard.mockClear();
    moveWithoutScreen(option, 160, 484);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('ekran konumu hep 0 olsa da yerinde duran işaretçiyi engeller', () => {
    moveWithoutScreen(option, 160, 484);
    key('ArrowUp');
    heard.mockClear();
    moveWithoutScreen(option, 160, 484);
    expect(heard).not.toHaveBeenCalled();
  });

  it('klavye kullanılmadıysa yerinde duran işaretçiyi engellemez', () => {
    move(outside, 60, 501);
    heard.mockClear();
    move(option, 60, 501);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('tekerlek işaretçiyi yeniden söz sahibi yapar', () => {
    move(outside, 60, 501);
    key('ArrowDown');
    document.dispatchEvent(new Event('wheel', { bubbles: true }));
    heard.mockClear();
    move(option, 60, 501);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('açılır liste dışındaki öğeye dokunmaz', () => {
    move(outside, 60, 501);
    key('ArrowDown');
    heard.mockClear();
    move(outside, 60, 501);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('durdurulunca dinleyiciler kalkar', () => {
    stop();
    move(outside, 60, 501);
    key('ArrowDown');
    heard.mockClear();
    move(option, 60, 501);
    expect(heard).toHaveBeenCalledTimes(1);
    stop = startRestingPointer();
  });
});
