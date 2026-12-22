import { useEffect, useRef } from 'react';
import { tg } from './telegram';

/**
 * Кнопка «Назад» в шапке Telegram (и системная «Назад» на Android). Открытые экраны и шторки
 * складываются стопкой: кнопка закрывает верхний. Без поддержки в клиенте экран рисует свою стрелку.
 */
export const nativeBack = !!tg?.BackButton && tg.isVersionAtLeast('6.1');

const stack: Array<{ run: () => void }> = [];
let bound = false;
let queued = false;

function sync() {
  if (!nativeBack || queued) return;
  queued = true;
  // Переход между экранами снимает один обработчик и сразу ставит другой: кнопка не должна мигать.
  queueMicrotask(() => {
    queued = false;
    const b = tg!.BackButton!;
    if (!bound) { b.onClick(() => stack[stack.length - 1]?.run()); bound = true; }
    if (stack.length) b.show();
    else b.hide();
  });
}

export function useBack(fn: (() => void) | null) {
  const ref = useRef(fn);
  ref.current = fn;
  const on = !!fn;
  useEffect(() => {
    if (!on) return;
    const e = { run: () => ref.current?.() };
    stack.push(e);
    sync();
    return () => { stack.splice(stack.indexOf(e), 1); sync(); };
  }, [on]);
}
